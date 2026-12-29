import WebSocket from 'ws';
import {
  applyLayerFilters,
  type BoundingBox,
  type DataLayerProvider,
  type EntityCollection,
  type GeoEntityFeature,
  type ProviderContext,
  type ProviderHealth,
  type ProviderQuery,
  type ProviderStreamEvent,
  type TrailPoint,
} from '@openargos/shared';
import { advancePosition } from '../geo-utils.js';
import { TrailRingBuffer } from '../trail-buffer.js';

/** Maritime vessel classification categories. */
export type VesselType = 'cargo' | 'tanker' | 'passenger' | 'fishing' | 'patrol';

/** Maritime telemetry metadata attached to each normalized AIS entity. */
export interface VesselMetadata extends Record<string, unknown> {
  mmsi: string;
  imo: string;
  vesselName: string;
  vesselType: VesselType;
  flag: string;
  destination: string;
  draughtMeters: number;
  lengthMeters: number;
  navStatus: string;
  simulated: boolean;
}

/** Optional configuration & test injection hooks for `AisMaritimeProvider`. */
export interface AisProviderOptions {
  apiKey?: string;
  streamUrl?: string;
  boundingBoxes?: Array<[[number, number], [number, number]]>;
  flushIntervalMs?: number;
  reconnectBaseMs?: number;
  authErrorBackoffMs?: number;
  WebSocketCtor?: typeof WebSocket;
}

interface SimVessel {
  mmsi: string;
  imo: string;
  vesselName: string;
  vesselType: VesselType;
  flag: string;
  destination: string;
  draughtMeters: number;
  lengthMeters: number;
  navStatus: string;
  lon: number;
  lat: number;
  speedKnots: number;
  headingDeg: number;
  turnRateDegPerTick: number;
  trail: TrailPoint[];
}

interface StaticVesselInfo {
  vesselName?: string;
  imo?: string;
  vesselType?: VesselType;
  destination?: string;
  draughtMeters?: number;
  lengthMeters?: number;
}

const MAX_TRAIL_POINTS = 16;
const DEMO_TICK_MS = 3000;
const LIVE_FLUSH_MS = 3000;
const LIVE_MAX_VESSELS = 3000;
const LIVE_STALE_MS = 30 * 60 * 1000;
const DEFAULT_AUTH_ERROR_BACKOFF_MS = 5 * 60 * 1000; // 5 minutes
const KNOTS_TO_MPS = 0.514444;
const AISSTREAM_DEFAULT_URL = 'wss://stream.aisstream.io/v0/stream';
const DEFAULT_AIS_BBOXES: Array<[[number, number], [number, number]]> = [
  [
    [30, -20],
    [62, 32],
  ],
];

/** Clearly synthetic/fictional vessels (reserved 999000xxx MMSIs & SIM- prefixed names). */
const INITIAL_VESSELS: Omit<SimVessel, 'trail'>[] = [
  {
    mmsi: '999000001',
    imo: '0000001',
    vesselName: 'SIM-CARGO-01',
    vesselType: 'cargo',
    flag: 'Synthetic',
    destination: 'NLRTM',
    draughtMeters: 15.8,
    lengthMeters: 380,
    navStatus: 'Under way using engine',
    lon: -5.48,
    lat: 35.98,
    speedKnots: 18.4,
    headingDeg: 262,
    turnRateDegPerTick: -0.04,
  },
  {
    mmsi: '999000002',
    imo: '0000002',
    vesselName: 'SIM-CARGO-02',
    vesselType: 'cargo',
    flag: 'Synthetic',
    destination: 'ESALG',
    draughtMeters: 14.5,
    lengthMeters: 350,
    navStatus: 'Under way using engine',
    lon: -6.22,
    lat: 36.12,
    speedKnots: 17.2,
    headingDeg: 102,
    turnRateDegPerTick: 0.03,
  },
  {
    mmsi: '999000003',
    imo: '0000003',
    vesselName: 'SIM-CARGO-03',
    vesselType: 'cargo',
    flag: 'Synthetic',
    destination: 'FRLEH',
    draughtMeters: 15.2,
    lengthMeters: 375,
    navStatus: 'Under way using engine',
    lon: -0.82,
    lat: 50.24,
    speedKnots: 19.1,
    headingDeg: 64,
    turnRateDegPerTick: 0.02,
  },
  {
    mmsi: '999000004',
    imo: '0000004',
    vesselName: 'SIM-CARGO-04',
    vesselType: 'cargo',
    flag: 'Synthetic',
    destination: 'DEHAM',
    draughtMeters: 16.0,
    lengthMeters: 390,
    navStatus: 'Under way using engine',
    lon: 2.95,
    lat: 52.18,
    speedKnots: 16.8,
    headingDeg: 38,
    turnRateDegPerTick: -0.02,
  },
  {
    mmsi: '999000005',
    imo: '0000005',
    vesselName: 'SIM-TANKER-01',
    vesselType: 'tanker',
    flag: 'Synthetic',
    destination: 'ESBCN',
    draughtMeters: 12.1,
    lengthMeters: 274,
    navStatus: 'Under way using engine',
    lon: 3.12,
    lat: 40.42,
    speedKnots: 13.6,
    headingDeg: 342,
    turnRateDegPerTick: 0.04,
  },
  {
    mmsi: '999000006',
    imo: '0000006',
    vesselName: 'SIM-TANKER-02',
    vesselType: 'tanker',
    flag: 'Synthetic',
    destination: 'EGPSD',
    draughtMeters: 13.4,
    lengthMeters: 250,
    navStatus: 'Under way using engine',
    lon: 16.85,
    lat: 35.12,
    speedKnots: 14.1,
    headingDeg: 112,
    turnRateDegPerTick: -0.03,
  },
  {
    mmsi: '999000007',
    imo: '0000007',
    vesselName: 'SIM-FERRY-01',
    vesselType: 'passenger',
    flag: 'Synthetic',
    destination: 'GBHRW',
    draughtMeters: 6.4,
    lengthMeters: 240,
    navStatus: 'Under way using engine',
    lon: 2.68,
    lat: 51.96,
    speedKnots: 21.5,
    headingDeg: 272,
    turnRateDegPerTick: 0.02,
  },
  {
    mmsi: '999000008',
    imo: '0000008',
    vesselName: 'SIM-LINER-02',
    vesselType: 'passenger',
    flag: 'Synthetic',
    destination: 'ITCVV',
    draughtMeters: 6.8,
    lengthMeters: 210,
    navStatus: 'Under way using engine',
    lon: 9.82,
    lat: 41.95,
    speedKnots: 17.8,
    headingDeg: 95,
    turnRateDegPerTick: 0.04,
  },
  {
    mmsi: '999000009',
    imo: '0000009',
    vesselName: 'SIM-TRAWLER-01',
    vesselType: 'fishing',
    flag: 'Synthetic',
    destination: 'ESVGO',
    draughtMeters: 4.2,
    lengthMeters: 62,
    navStatus: 'Engaged in fishing',
    lon: -9.85,
    lat: 42.34,
    speedKnots: 6.4,
    headingDeg: 18,
    turnRateDegPerTick: 0.2,
  },
  {
    mmsi: '999000010',
    imo: '0000010',
    vesselName: 'SIM-TANKER-03',
    vesselType: 'tanker',
    flag: 'Synthetic',
    destination: 'GRPIR',
    draughtMeters: 11.8,
    lengthMeters: 244,
    navStatus: 'Under way using engine',
    lon: 24.42,
    lat: 36.85,
    speedKnots: 13.2,
    headingDeg: 328,
    turnRateDegPerTick: -0.03,
  },
  {
    mmsi: '999000011',
    imo: '0000011',
    vesselName: 'SIM-SAR-01',
    vesselType: 'patrol',
    flag: 'Synthetic',
    destination: 'ESTAR',
    draughtMeters: 2.8,
    lengthMeters: 48,
    navStatus: 'Under way using engine',
    lon: -5.32,
    lat: 36.04,
    speedKnots: 24.0,
    headingDeg: 145,
    turnRateDegPerTick: 0.25,
  },
  {
    mmsi: '999000012',
    imo: '0000012',
    vesselName: 'SIM-PATROL-02',
    vesselType: 'patrol',
    flag: 'Synthetic',
    destination: 'GBPMH',
    draughtMeters: 5.5,
    lengthMeters: 89,
    navStatus: 'Under way using engine',
    lon: -1.42,
    lat: 50.48,
    speedKnots: 16.5,
    headingDeg: 240,
    turnRateDegPerTick: 0.15,
  },
  {
    mmsi: '999000013',
    imo: '0000013',
    vesselName: 'SIM-CARGO-05',
    vesselType: 'cargo',
    flag: 'Synthetic',
    destination: 'SEGOT',
    draughtMeters: 8.9,
    lengthMeters: 185,
    navStatus: 'Under way using engine',
    lon: 14.85,
    lat: 55.42,
    speedKnots: 15.2,
    headingDeg: 288,
    turnRateDegPerTick: 0.04,
  },
  {
    mmsi: '999000014',
    imo: '0000014',
    vesselName: 'SIM-CARGO-06',
    vesselType: 'cargo',
    flag: 'Synthetic',
    destination: 'USNYC',
    draughtMeters: 11.2,
    lengthMeters: 294,
    navStatus: 'Under way using engine',
    lon: -72.8,
    lat: 39.82,
    speedKnots: 16.9,
    headingDeg: 315,
    turnRateDegPerTick: -0.03,
  },
  {
    mmsi: '999000015',
    imo: '0000015',
    vesselName: 'SIM-FERRY-03',
    vesselType: 'passenger',
    flag: 'Synthetic',
    destination: 'ITOLB',
    draughtMeters: 6.5,
    lengthMeters: 214,
    navStatus: 'Under way using engine',
    lon: 10.65,
    lat: 41.22,
    speedKnots: 22.8,
    headingDeg: 256,
    turnRateDegPerTick: 0.03,
  },
];

/**
 * Parses AISStream `MetaData.time_utc` strings (e.g. `"2026-12-29 14:22:10.123 +0000 UTC"`
 * or ISO-8601) into canonical ISO-8601 UTC format, returning `null` if invalid.
 */
export function parseAisUtcTimestamp(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const trimmed = raw.trim();
  // Normalize Go time.String() format: "2026-12-29 14:22:10.123456 +0000 UTC"
  const goMatch =
    /^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?)\s+\+0000\s+UTC$/i.exec(
      trimmed,
    );
  const candidate = goMatch ? `${goMatch[1]}T${goMatch[2]!.slice(0, 12)}Z` : trimmed;
  const ms = Date.parse(candidate);
  if (Number.isNaN(ms)) return null;
  return new Date(ms).toISOString();
}

/** Maps standard ITU AIS numeric ship-type code (0–99) into OpenArgos `VesselType`. */
export function mapAisShipTypeCode(code: unknown): VesselType {
  const num = typeof code === 'number' ? code : Number(code);
  if (!Number.isFinite(num)) return 'cargo';
  if (num === 30) return 'fishing';
  if (num >= 50 && num <= 59) return 'patrol';
  if (num >= 60 && num <= 69) return 'passenger';
  if (num >= 80 && num <= 89) return 'tanker';
  return 'cargo';
}

/**
 * Normalizes a raw AISStream `PositionReport` payload into a `GeoEntityFeature`:
 * - Preserves authentic `MetaData.time_utc` timestamp
 * - Filters ITU-R M.1371 sentinel values (`Sog >= 102.3` and `Cog >= 360` -> `undefined`)
 * - Returns `null` for malformed or out-of-range frames
 */
export function normalizeAisPositionMessage(
  raw: unknown,
  providerId = 'ais-maritime',
  attribution = 'AISStream.io',
): GeoEntityFeature<VesselMetadata> | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const meta = record.MetaData as Record<string, unknown> | undefined;
  const msg = record.Message as Record<string, unknown> | undefined;
  const report = msg?.PositionReport as Record<string, unknown> | undefined;
  if (!meta || !report) return null;

  const mmsi = meta.MMSI !== undefined ? String(meta.MMSI).trim() : '';
  const lon =
    typeof report.Longitude === 'number' && Number.isFinite(report.Longitude)
      ? report.Longitude
      : null;
  const lat =
    typeof report.Latitude === 'number' && Number.isFinite(report.Latitude)
      ? report.Latitude
      : null;
  if (
    !mmsi ||
    lon === null ||
    lat === null ||
    lon < -180 ||
    lon > 180 ||
    lat < -90 ||
    lat > 90
  ) {
    return null;
  }

  const name =
    typeof meta.ShipName === 'string' && meta.ShipName.trim()
      ? meta.ShipName.trim()
      : `MMSI ${mmsi}`;

  // ITU-R M.1371: SOG 102.3 means "not available"; COG 360.0 means "not available"
  const sog =
    typeof report.Sog === 'number' &&
    Number.isFinite(report.Sog) &&
    report.Sog >= 0 &&
    report.Sog < 102.3
      ? Number(report.Sog.toFixed(1))
      : undefined;

  const cog =
    typeof report.Cog === 'number' &&
    Number.isFinite(report.Cog) &&
    report.Cog >= 0 &&
    report.Cog < 360
      ? Number(report.Cog.toFixed(1))
      : undefined;

  const timestampIso = parseAisUtcTimestamp(meta.time_utc) ?? new Date().toISOString();

  return {
    type: 'Feature',
    id: mmsi,
    geometry: {
      type: 'Point',
      coordinates: [lon, lat],
    },
    properties: {
      id: mmsi,
      providerId,
      category: 'maritime',
      label: name,
      timestamp: timestampIso,
      headingDeg: cog,
      speedKnots: sog,
      status: 'active',
      sourceAttribution: attribution,
      metadata: {
        mmsi,
        imo: 'N/A',
        vesselName: name,
        vesselType: 'cargo',
        flag: 'Unknown',
        destination: 'N/A',
        draughtMeters: 0,
        lengthMeters: 0,
        navStatus: String(report.NavigationalStatus ?? 'Unknown'),
        simulated: false,
      },
    },
  };
}

/** Extracts static ship metadata from an AISStream `ShipStaticData` message. */
export function parseAisStaticData(
  raw: unknown,
): { mmsi: string; info: StaticVesselInfo } | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const meta = record.MetaData as Record<string, unknown> | undefined;
  const msg = record.Message as Record<string, unknown> | undefined;
  const staticData = msg?.ShipStaticData as Record<string, unknown> | undefined;
  if (!meta || !staticData) return null;

  const mmsi = meta.MMSI !== undefined ? String(meta.MMSI).trim() : '';
  if (!mmsi) return null;

  const dim = staticData.Dimension as Record<string, unknown> | undefined;
  const lengthMeters =
    typeof dim?.A === 'number' && typeof dim?.B === 'number' ? dim.A + dim.B : undefined;

  return {
    mmsi,
    info: {
      vesselName:
        typeof staticData.Name === 'string' && staticData.Name.trim()
          ? staticData.Name.trim()
          : undefined,
      imo:
        typeof staticData.ImoNumber === 'number' && staticData.ImoNumber > 0
          ? String(staticData.ImoNumber)
          : undefined,
      vesselType: mapAisShipTypeCode(staticData.Type),
      destination:
        typeof staticData.Destination === 'string' && staticData.Destination.trim()
          ? staticData.Destination.trim()
          : undefined,
      draughtMeters:
        typeof staticData.MaximumStaticDraught === 'number' &&
        Number.isFinite(staticData.MaximumStaticDraught)
          ? staticData.MaximumStaticDraught
          : undefined,
      lengthMeters,
    },
  };
}

/**
 * Maritime AIS provider implementing `DataLayerProvider`.
 * - `DEMO_MODE=true` (or missing `AISSTREAM_API_KEY`): runs synthetic 1x simulator (`status: 'demo'`).
 * - `DEMO_MODE=false` with `AISSTREAM_API_KEY`: bridges live AISStream WebSocket messages
 *   with `ShipStaticData` enrichment, incremental `upsert`/`remove` flushes, authentic UTC
 *   timestamps, ITU sentinel filtering, and auth-aware exponential backoff.
 */
export class AisMaritimeProvider implements DataLayerProvider<VesselMetadata> {
  readonly id = 'ais-maritime';
  readonly name = 'AIS Maritime';
  readonly description =
    'Live maritime vessel positions via AISStream WebSocket (synthetic 1x simulator when DEMO_MODE=true or no key is set).';
  readonly category = 'maritime' as const;
  readonly transport = 'stream' as const;
  readonly pollIntervalMs = 6000;
  readonly attribution = {
    name: 'AISStream.io (Open Maritime AIS WebSocket)',
    url: 'https://aisstream.io',
    license: 'Open API / Community Feed',
  };
  readonly capabilities = {
    supportsBbox: true,
    supportsTrails: true,
    supportsDetailFetch: true,
    supportsDemoMode: true,
  };
  readonly filters = [
    {
      id: 'vesselType',
      label: 'Vessel Class',
      type: 'select' as const,
      field: 'metadata.vesselType',
      options: [
        { value: 'all', label: 'All Classes' },
        { value: 'cargo', label: 'Cargo' },
        { value: 'tanker', label: 'Tanker' },
        { value: 'passenger', label: 'Passenger' },
        { value: 'fishing', label: 'Fishing' },
        { value: 'patrol', label: 'Patrol / SAR' },
      ],
    },
    {
      id: 'minSpeed',
      label: 'Min Speed',
      type: 'range' as const,
      field: 'speedKnots',
      operator: 'gte' as const,
      min: 0,
      max: 25,
      step: 1,
      unit: 'kt',
    },
  ];
  readonly styleHint = {
    color: '#34d399',
    icon: 'ship' as const,
    clusterable: false,
    rotateByHeading: true,
    showTrailOnSelect: true,
  };

  private readonly apiKey?: string;
  private readonly streamUrl: string;
  private readonly boundingBoxes: Array<[[number, number], [number, number]]>;
  private readonly flushIntervalMs: number;
  private readonly reconnectBaseMs: number;
  private readonly authErrorBackoffMs: number;
  private readonly WebSocketCtor: typeof WebSocket;

  private vessels: SimVessel[] = [];
  private readonly liveVessels = new Map<
    string,
    { feature: GeoEntityFeature<VesselMetadata>; lastSeenMs: number }
  >();
  private readonly staticCache = new Map<string, StaticVesselInfo>();
  private readonly trailBuffer = new TrailRingBuffer(
    MAX_TRAIL_POINTS,
    LIVE_MAX_VESSELS,
    LIVE_STALE_MS,
  );
  private readonly dirtyVesselIds = new Set<string>();

  private upstreamWs: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private flushTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectAttempt = 0;
  private authErrorDetected = false;
  private disposed = false;

  private lastUpdated: string | null = null;
  private isDemo = true;
  private healthStatus: ProviderHealth['status'] = 'demo';
  private healthMessage = 'Synthetic AIS simulator active (1x physical speed)';

  constructor(options: AisProviderOptions = {}) {
    this.apiKey = options.apiKey?.trim() || undefined;
    this.streamUrl = options.streamUrl ?? AISSTREAM_DEFAULT_URL;
    this.boundingBoxes = options.boundingBoxes ?? DEFAULT_AIS_BBOXES;
    this.flushIntervalMs = options.flushIntervalMs ?? LIVE_FLUSH_MS;
    this.reconnectBaseMs = options.reconnectBaseMs ?? 1500;
    this.authErrorBackoffMs = options.authErrorBackoffMs ?? DEFAULT_AUTH_ERROR_BACKOFF_MS;
    this.WebSocketCtor = options.WebSocketCtor ?? WebSocket;
    this.seedVessels();
  }

  private seedVessels(): void {
    const now = Date.now();
    const stepSeconds = 240;
    this.vessels = INITIAL_VESSELS.map((item) => {
      const trail: TrailPoint[] = [];
      let backLon = item.lon;
      let backLat = item.lat;
      const metersPerStep = item.speedKnots * KNOTS_TO_MPS * stepSeconds;
      const reverseHeading = (item.headingDeg + 180) % 360;

      for (let i = 1; i <= 8; i++) {
        [backLon, backLat] = advancePosition(
          backLon,
          backLat,
          reverseHeading,
          metersPerStep,
        );
        trail.unshift({
          lon: backLon,
          lat: backLat,
          timestamp: new Date(now - i * stepSeconds * 1000).toISOString(),
        });
      }
      trail.push({
        lon: item.lon,
        lat: item.lat,
        timestamp: new Date(now).toISOString(),
      });

      return { ...item, trail };
    });
    this.lastUpdated = new Date(now).toISOString();
  }

  /** Advances simulated vessel positions by `dtSeconds` at physically accurate 1x speed. */
  stepSimulation(dtSeconds = DEMO_TICK_MS / 1000): void {
    const nowIso = new Date().toISOString();

    for (const v of this.vessels) {
      v.headingDeg = (v.headingDeg + v.turnRateDegPerTick + 360) % 360;
      const distanceMeters = v.speedKnots * KNOTS_TO_MPS * dtSeconds;
      const [nextLon, nextLat] = advancePosition(
        v.lon,
        v.lat,
        v.headingDeg,
        distanceMeters,
      );
      v.lon = nextLon;
      v.lat = nextLat;

      v.trail.push({
        lon: v.lon,
        lat: v.lat,
        timestamp: nowIso,
      });
      if (v.trail.length > MAX_TRAIL_POINTS) {
        v.trail.shift();
      }
    }
    this.lastUpdated = nowIso;
  }

  private toDemoFeature(v: SimVessel): GeoEntityFeature<VesselMetadata> {
    const timestamp = this.lastUpdated ?? new Date().toISOString();
    return {
      type: 'Feature',
      id: v.mmsi,
      geometry: {
        type: 'Point',
        coordinates: [v.lon, v.lat],
      },
      properties: {
        id: v.mmsi,
        providerId: this.id,
        category: this.category,
        label: v.vesselName,
        timestamp,
        headingDeg: Number(v.headingDeg.toFixed(1)),
        speedKnots: v.speedKnots,
        status: 'active',
        trail: v.trail,
        sourceAttribution: 'OpenArgos Synthetic AIS Simulator (DEMO)',
        metadata: {
          mmsi: v.mmsi,
          imo: v.imo,
          vesselName: v.vesselName,
          vesselType: v.vesselType,
          flag: v.flag,
          destination: v.destination,
          draughtMeters: v.draughtMeters,
          lengthMeters: v.lengthMeters,
          navStatus: v.navStatus,
          simulated: true,
        },
      },
    };
  }

  private ingestUpstreamMessage(
    rawText: string,
    onHealthChange: (health: ProviderHealth) => void,
    ctx: ProviderContext,
  ): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return;
    }

    if (parsed && typeof parsed === 'object') {
      const rec = parsed as Record<string, unknown>;
      const errMsg =
        typeof rec.error === 'string'
          ? rec.error
          : typeof rec.Error === 'string'
            ? rec.Error
            : null;
      if (errMsg) {
        this.authErrorDetected = true;
        this.healthStatus = 'offline';
        this.healthMessage = `AISStream error: ${errMsg}`;
        ctx.logger.error('AISStream rejected subscription/key', {
          providerId: this.id,
          error: errMsg,
        });
        void this.healthCheck().then(onHealthChange);
        this.upstreamWs?.close();
        return;
      }
    }

    const markHealthyOnValidFrame = () => {
      const wasHealthy = this.healthStatus === 'ok';
      this.reconnectAttempt = 0;
      this.authErrorDetected = false;
      this.healthStatus = 'ok';
      this.healthMessage = `Connected to AISStream.io (${this.liveVessels.size} vessels)`;
      if (!wasHealthy) {
        void this.healthCheck().then(onHealthChange);
      }
    };

    const staticUpdate = parseAisStaticData(parsed);
    if (staticUpdate) {
      const merged: StaticVesselInfo = {
        ...(this.staticCache.get(staticUpdate.mmsi) ?? {}),
        ...staticUpdate.info,
      };
      this.staticCache.set(staticUpdate.mmsi, merged);

      const existing = this.liveVessels.get(staticUpdate.mmsi);
      if (existing) {
        existing.feature = {
          ...existing.feature,
          properties: {
            ...existing.feature.properties,
            label: merged.vesselName ?? existing.feature.properties.label,
            metadata: {
              ...existing.feature.properties.metadata,
              vesselName:
                merged.vesselName ?? existing.feature.properties.metadata.vesselName,
              imo: merged.imo ?? existing.feature.properties.metadata.imo,
              vesselType:
                merged.vesselType ?? existing.feature.properties.metadata.vesselType,
              destination:
                merged.destination ?? existing.feature.properties.metadata.destination,
              draughtMeters:
                merged.draughtMeters ??
                existing.feature.properties.metadata.draughtMeters,
              lengthMeters:
                merged.lengthMeters ?? existing.feature.properties.metadata.lengthMeters,
            },
          },
        };
        this.dirtyVesselIds.add(staticUpdate.mmsi);
      }
      markHealthyOnValidFrame();
      return;
    }

    const feat = normalizeAisPositionMessage(
      parsed,
      this.id,
      'AISStream.io Live WebSocket',
    );
    if (!feat || feat.geometry.type !== 'Point') return;

    const nowMs = Date.now();
    const mmsi = feat.properties.id;
    const [lon, lat] = feat.geometry.coordinates;
    if (lon === undefined || lat === undefined) return;

    const trail = this.trailBuffer.record(
      mmsi,
      { lon, lat, timestamp: feat.properties.timestamp },
      nowMs,
    );
    const staticInfo = this.staticCache.get(mmsi);
    const enriched: GeoEntityFeature<VesselMetadata> = {
      ...feat,
      properties: {
        ...feat.properties,
        label: staticInfo?.vesselName ?? feat.properties.label,
        trail: [...trail],
        metadata: {
          ...feat.properties.metadata,
          vesselName: staticInfo?.vesselName ?? feat.properties.metadata.vesselName,
          imo: staticInfo?.imo ?? feat.properties.metadata.imo,
          vesselType: staticInfo?.vesselType ?? feat.properties.metadata.vesselType,
          destination: staticInfo?.destination ?? feat.properties.metadata.destination,
          draughtMeters:
            staticInfo?.draughtMeters ?? feat.properties.metadata.draughtMeters,
          lengthMeters: staticInfo?.lengthMeters ?? feat.properties.metadata.lengthMeters,
        },
      },
    };

    if (this.liveVessels.size >= LIVE_MAX_VESSELS && !this.liveVessels.has(mmsi)) {
      this.pruneStaleLiveVessels(nowMs);
      if (this.liveVessels.size >= LIVE_MAX_VESSELS) {
        const oldestKey = this.liveVessels.keys().next().value;
        if (oldestKey !== undefined) {
          this.liveVessels.delete(oldestKey);
        }
      }
    }

    this.liveVessels.set(mmsi, { feature: enriched, lastSeenMs: nowMs });
    this.lastUpdated = feat.properties.timestamp;
    this.dirtyVesselIds.add(mmsi);
    markHealthyOnValidFrame();
  }

  private pruneStaleLiveVessels(nowMs = Date.now()): string[] {
    const removed: string[] = [];
    for (const [mmsi, entry] of this.liveVessels.entries()) {
      if (nowMs - entry.lastSeenMs > LIVE_STALE_MS) {
        this.liveVessels.delete(mmsi);
        removed.push(mmsi);
      }
    }
    this.trailBuffer.prune(nowMs);
    return removed;
  }

  private connectUpstream(
    onHealthChange: (health: ProviderHealth) => void,
    ctx: ProviderContext,
  ): void {
    if (this.disposed || !this.apiKey) return;

    const ws = new this.WebSocketCtor(this.streamUrl);
    this.upstreamWs = ws;

    ws.on('open', () => {
      // Do NOT reset reconnectAttempt or mark status 'ok' until a valid AIS message arrives.
      this.healthStatus = 'degraded';
      this.healthMessage = 'Authenticating with AISStream.io...';
      ws.send(
        JSON.stringify({
          APIKey: this.apiKey,
          BoundingBoxes: this.boundingBoxes,
          FilterMessageTypes: ['PositionReport', 'ShipStaticData'],
        }),
      );
      void this.healthCheck().then(onHealthChange);
    });

    ws.on('message', (data) => {
      this.ingestUpstreamMessage(data.toString(), onHealthChange, ctx);
    });

    ws.on('error', (err) => {
      ctx.logger.warn('AISStream WebSocket error', {
        providerId: this.id,
        error: err.message,
      });
    });

    ws.on('close', () => {
      if (this.disposed) return;
      this.reconnectAttempt += 1;

      const delayMs = this.authErrorDetected
        ? this.authErrorBackoffMs
        : Math.min(this.reconnectBaseMs * Math.pow(2, this.reconnectAttempt - 1), 60_000);

      if (!this.authErrorDetected) {
        this.healthStatus = this.liveVessels.size > 0 ? 'degraded' : 'offline';
        this.healthMessage = `AISStream disconnected; retrying in ${Math.round(delayMs / 1000)}s`;
      }
      void this.healthCheck().then(onHealthChange);

      this.reconnectTimer = setTimeout(() => {
        this.connectUpstream(onHealthChange, ctx);
      }, delayMs);
    });
  }

  private getLiveFeatureList(): GeoEntityFeature<VesselMetadata>[] {
    this.pruneStaleLiveVessels();
    return Array.from(this.liveVessels.values(), (entry) => entry.feature);
  }

  async initialize(ctx: ProviderContext): Promise<void> {
    this.disposed = false;
    this.authErrorDetected = false;
    this.reconnectAttempt = 0;

    if (ctx.demoMode) {
      this.isDemo = true;
      this.healthStatus = 'demo';
      this.healthMessage = 'Synthetic AIS simulator active (1x physical speed)';
      return;
    }

    if (!this.apiKey) {
      this.isDemo = true;
      this.healthStatus = 'demo';
      this.healthMessage =
        'AISSTREAM_API_KEY not configured — synthetic DEMO fallback active';
      ctx.logger.warn(
        'DEMO_MODE=false requested without AISSTREAM_API_KEY; running explicit DEMO fallback.',
        { providerId: this.id },
      );
      return;
    }

    this.isDemo = false;
    this.healthStatus = 'degraded';
    this.healthMessage = 'Connecting to AISStream.io WebSocket...';
  }

  async fetchSnapshot(
    query: ProviderQuery,
    _ctx: ProviderContext,
  ): Promise<EntityCollection<VesselMetadata>> {
    const allFeatures = this.isDemo
      ? this.vessels.map((v) => this.toDemoFeature(v))
      : this.getLiveFeatureList();

    let filtered = applyLayerFilters(
      allFeatures,
      this.filters,
      query.filters,
      query.bbox as BoundingBox | undefined,
    );

    if (query.limit && query.limit > 0) {
      filtered = filtered.slice(0, query.limit);
    }

    return {
      type: 'FeatureCollection',
      features: filtered,
    };
  }

  async subscribe(
    onEvent: (event: ProviderStreamEvent<VesselMetadata>) => void,
    ctx: ProviderContext,
  ): Promise<() => void> {
    if (this.isDemo) {
      const timer = setInterval(() => {
        this.stepSimulation();
        onEvent({
          type: 'snapshot',
          data: {
            type: 'FeatureCollection',
            features: this.vessels.map((v) => this.toDemoFeature(v)),
          },
        });
      }, DEMO_TICK_MS);

      return () => clearInterval(timer);
    }

    this.connectUpstream((health) => onEvent({ type: 'health', health }), ctx);

    // Flush incremental `upsert` + `remove` deltas instead of resending all 3000 vessels
    this.flushTimer = setInterval(() => {
      const removedIds = this.pruneStaleLiveVessels();
      if (removedIds.length > 0) {
        onEvent({ type: 'remove', entityIds: removedIds });
      }

      if (this.dirtyVesselIds.size === 0) return;
      const changed: GeoEntityFeature<VesselMetadata>[] = [];
      for (const id of this.dirtyVesselIds) {
        const entry = this.liveVessels.get(id);
        if (entry) changed.push(entry.feature);
      }
      this.dirtyVesselIds.clear();

      if (changed.length > 0) {
        onEvent({ type: 'upsert', features: changed });
      }
    }, this.flushIntervalMs);

    return () => {
      this.closeUpstream();
    };
  }

  private closeUpstream(): void {
    this.disposed = true;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.flushTimer !== null) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.upstreamWs) {
      this.upstreamWs.removeAllListeners();
      this.upstreamWs.terminate();
      this.upstreamWs = null;
    }
  }

  async fetchEntityDetail(
    entityId: string,
    _ctx: ProviderContext,
  ): Promise<GeoEntityFeature<VesselMetadata> | null> {
    if (this.isDemo) {
      const match = this.vessels.find((v) => v.mmsi === entityId);
      return match ? this.toDemoFeature(match) : null;
    }
    return this.liveVessels.get(entityId)?.feature ?? null;
  }

  async healthCheck(): Promise<ProviderHealth> {
    return {
      status: this.isDemo ? 'demo' : this.healthStatus,
      lastUpdated: this.lastUpdated,
      entityCount: this.isDemo ? this.vessels.length : this.liveVessels.size,
      message: this.healthMessage,
    };
  }

  async dispose(): Promise<void> {
    this.closeUpstream();
  }
}
