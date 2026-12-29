import {
  applyLayerFilters,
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

const MAX_TRAIL_POINTS = 16;
const TICK_MS = 3000;
const KNOTS_TO_MPS = 0.514444;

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
 * Normalizes a raw AISStream-like position report payload into a `GeoEntityFeature`,
 * returning `null` for malformed or out-of-range upstream frames.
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
  const sog =
    typeof report.Sog === 'number' && Number.isFinite(report.Sog) && report.Sog >= 0
      ? report.Sog
      : undefined;
  const cog =
    typeof report.Cog === 'number' && Number.isFinite(report.Cog)
      ? ((report.Cog % 360) + 360) % 360
      : undefined;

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
      timestamp: new Date().toISOString(),
      headingDeg: cog !== undefined ? Number(cog.toFixed(1)) : undefined,
      speedKnots: sog !== undefined ? Number(sog.toFixed(1)) : undefined,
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

/**
 * Maritime AIS provider implementing `DataLayerProvider`.
 * Milestone 1 runs an honest 1x-speed physical simulator; Milestone 2 bridges live AISStream WS.
 */
export class AisMaritimeProvider implements DataLayerProvider<VesselMetadata> {
  readonly id = 'ais-maritime';
  readonly name = 'AIS Maritime';
  readonly description =
    'Simulated maritime vessel telemetry (MMSI, class, heading, 1x-speed corridor trails). Live AISStream WebSocket bridge lands in Milestone 2.';
  readonly category = 'maritime' as const;
  readonly transport = 'stream' as const;
  readonly pollIntervalMs = 6000;
  readonly attribution = {
    name: 'OpenArgos Synthetic AIS Simulator (Live AISStream in M2)',
    url: 'https://aisstream.io',
    license: 'MIT / Simulated Data',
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

  private vessels: SimVessel[] = [];
  private lastUpdated: string | null = null;
  private readonly isDemo = true;

  constructor() {
    this.seedVessels();
  }

  private seedVessels(): void {
    const now = Date.now();
    const stepSeconds = 240; // 4-minute historical breadcrumbs at true 1x speed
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
  stepSimulation(dtSeconds = TICK_MS / 1000): void {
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

  private toFeature(v: SimVessel): GeoEntityFeature<VesselMetadata> {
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

  async initialize(ctx: ProviderContext): Promise<void> {
    if (!ctx.demoMode) {
      ctx.logger.warn(
        'DEMO_MODE=false requested, but live AISStream bridge lands in Milestone 2; staying in explicit DEMO status.',
        { providerId: this.id },
      );
    }
  }

  async fetchSnapshot(
    query: ProviderQuery,
    _ctx: ProviderContext,
  ): Promise<EntityCollection<VesselMetadata>> {
    const allFeatures = this.vessels.map((v) => this.toFeature(v));
    let filtered = applyLayerFilters(
      allFeatures,
      this.filters,
      query.filters,
      query.bbox,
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
    _ctx: ProviderContext,
  ): Promise<() => void> {
    const timer = setInterval(() => {
      this.stepSimulation();
      onEvent({
        type: 'snapshot',
        data: {
          type: 'FeatureCollection',
          features: this.vessels.map((v) => this.toFeature(v)),
        },
      });
    }, TICK_MS);

    return () => {
      clearInterval(timer);
    };
  }

  async fetchEntityDetail(
    entityId: string,
    _ctx: ProviderContext,
  ): Promise<GeoEntityFeature<VesselMetadata> | null> {
    const match = this.vessels.find((v) => v.mmsi === entityId);
    return match ? this.toFeature(match) : null;
  }

  async healthCheck(): Promise<ProviderHealth> {
    return {
      status: this.isDemo ? 'demo' : 'ok',
      lastUpdated: this.lastUpdated,
      entityCount: this.vessels.length,
      message: 'Synthetic AIS simulator active (1x physical speed)',
    };
  }
}
