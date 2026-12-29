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

/** Aviation telemetry metadata attached to each normalized ADS-B entity. */
export interface AircraftMetadata extends Record<string, unknown> {
  icao24: string;
  callsign: string;
  aircraftType: string;
  origin: string;
  destination: string;
  squawk: string;
  verticalRateFpm: number;
  onGround: boolean;
  region: string;
  simulated: boolean;
}

interface SimAircraft {
  icao24: string;
  callsign: string;
  aircraftType: string;
  origin: string;
  destination: string;
  squawk: string;
  region: string;
  lon: number;
  lat: number;
  altitudeMeters: number;
  speedKnots: number;
  headingDeg: number;
  verticalRateFpm: number;
  turnRateDegPerTick: number;
  trail: TrailPoint[];
}

const MAX_TRAIL_POINTS = 18;
const TICK_MS = 2000;
const KNOTS_TO_MPS = 0.514444;

/** Clearly synthetic/fictional fleet (reserved f000xx hex IDs & SIMxxx callsigns). */
const INITIAL_FLEET: Omit<SimAircraft, 'trail'>[] = [
  {
    icao24: 'f00001',
    callsign: 'SIM001',
    aircraftType: 'A320',
    origin: 'LEMD',
    destination: 'EGLL',
    squawk: '7001',
    region: 'Iberia',
    lon: -3.56,
    lat: 40.82,
    altitudeMeters: 10970,
    speedKnots: 452,
    headingDeg: 8,
    verticalRateFpm: 0,
    turnRateDegPerTick: 0.12,
  },
  {
    icao24: 'f00002',
    callsign: 'SIM002',
    aircraftType: 'A21N',
    origin: 'EGLL',
    destination: 'LEMD',
    squawk: '7002',
    region: 'Western Europe',
    lon: -1.85,
    lat: 48.24,
    altitudeMeters: 11280,
    speedKnots: 468,
    headingDeg: 194,
    verticalRateFpm: -120,
    turnRateDegPerTick: -0.08,
  },
  {
    icao24: 'f00003',
    callsign: 'SIM003',
    aircraftType: 'A321',
    origin: 'EDDF',
    destination: 'EGLL',
    squawk: '7003',
    region: 'Central Europe',
    lon: 5.42,
    lat: 50.65,
    altitudeMeters: 9750,
    speedKnots: 438,
    headingDeg: 282,
    verticalRateFpm: -250,
    turnRateDegPerTick: 0.06,
  },
  {
    icao24: 'f00004',
    callsign: 'SIM004',
    aircraftType: 'A319',
    origin: 'LFPG',
    destination: 'LIRF',
    squawk: '7004',
    region: 'Alps',
    lon: 6.18,
    lat: 45.72,
    altitudeMeters: 10670,
    speedKnots: 446,
    headingDeg: 142,
    verticalRateFpm: 0,
    turnRateDegPerTick: 0.08,
  },
  {
    icao24: 'f00005',
    callsign: 'SIM005',
    aircraftType: 'B738',
    origin: 'EIDW',
    destination: 'LEBL',
    squawk: '7005',
    region: 'Bay of Biscay',
    lon: -4.12,
    lat: 46.91,
    altitudeMeters: 11580,
    speedKnots: 461,
    headingDeg: 152,
    verticalRateFpm: 0,
    turnRateDegPerTick: -0.04,
  },
  {
    icao24: 'f00006',
    callsign: 'SIM006',
    aircraftType: 'A320',
    origin: 'LEBL',
    destination: 'LFPO',
    squawk: '7006',
    region: 'Pyrenees',
    lon: 2.35,
    lat: 44.15,
    altitudeMeters: 10360,
    speedKnots: 440,
    headingDeg: 356,
    verticalRateFpm: 180,
    turnRateDegPerTick: 0.04,
  },
  {
    icao24: 'f00007',
    callsign: 'SIM007',
    aircraftType: 'A333',
    origin: 'LTFM',
    destination: 'LEMD',
    squawk: '7007',
    region: 'Mediterranean',
    lon: 14.85,
    lat: 41.25,
    altitudeMeters: 11890,
    speedKnots: 482,
    headingDeg: 274,
    verticalRateFpm: 0,
    turnRateDegPerTick: 0.03,
  },
  {
    icao24: 'f00008',
    callsign: 'SIM008',
    aircraftType: 'B739',
    origin: 'EHAM',
    destination: 'LPPT',
    squawk: '7010',
    region: 'Atlantic Arc',
    lon: -3.22,
    lat: 45.12,
    altitudeMeters: 11280,
    speedKnots: 455,
    headingDeg: 215,
    verticalRateFpm: 0,
    turnRateDegPerTick: -0.06,
  },
  {
    icao24: 'f00009',
    callsign: 'SIM009',
    aircraftType: 'A20N',
    origin: 'LPPT',
    destination: 'EDDF',
    squawk: '7011',
    region: 'Iberia',
    lon: -5.18,
    lat: 41.95,
    altitudeMeters: 10970,
    speedKnots: 464,
    headingDeg: 48,
    verticalRateFpm: 120,
    turnRateDegPerTick: 0.05,
  },
  {
    icao24: 'f00010',
    callsign: 'SIM010',
    aircraftType: 'B789',
    origin: 'LEMD',
    destination: 'KJFK',
    squawk: '7012',
    region: 'North Atlantic',
    lon: -14.25,
    lat: 42.65,
    altitudeMeters: 12190,
    speedKnots: 495,
    headingDeg: 286,
    verticalRateFpm: 0,
    turnRateDegPerTick: 0.02,
  },
  {
    icao24: 'f00011',
    callsign: 'SIM011',
    aircraftType: 'BCS3',
    origin: 'LSZH',
    destination: 'LEMD',
    squawk: '7013',
    region: 'Southern France',
    lon: 4.12,
    lat: 44.85,
    altitudeMeters: 10670,
    speedKnots: 448,
    headingDeg: 232,
    verticalRateFpm: 0,
    turnRateDegPerTick: -0.05,
  },
  {
    icao24: 'f00012',
    callsign: 'SIM012',
    aircraftType: 'A319',
    origin: 'EGKK',
    destination: 'LGAV',
    squawk: '7014',
    region: 'Northern Italy',
    lon: 11.45,
    lat: 44.92,
    altitudeMeters: 10970,
    speedKnots: 451,
    headingDeg: 132,
    verticalRateFpm: 0,
    turnRateDegPerTick: 0.06,
  },
  {
    icao24: 'f00013',
    callsign: 'SIM013',
    aircraftType: 'A20N',
    origin: 'EKCH',
    destination: 'LEMG',
    squawk: '7015',
    region: 'Northern Europe',
    lon: 7.82,
    lat: 51.34,
    altitudeMeters: 11580,
    speedKnots: 458,
    headingDeg: 208,
    verticalRateFpm: 0,
    turnRateDegPerTick: -0.03,
  },
  {
    icao24: 'f00014',
    callsign: 'SIM014',
    aircraftType: 'B772',
    origin: 'KIAD',
    destination: 'EGLL',
    squawk: '7016',
    region: 'North Atlantic',
    lon: -24.5,
    lat: 50.85,
    altitudeMeters: 11890,
    speedKnots: 512,
    headingDeg: 78,
    verticalRateFpm: 0,
    turnRateDegPerTick: 0.02,
  },
  {
    icao24: 'f00015',
    callsign: 'SIM015',
    aircraftType: 'A339',
    origin: 'KJFK',
    destination: 'LEMD',
    squawk: '7017',
    region: 'North Atlantic',
    lon: -32.4,
    lat: 41.8,
    altitudeMeters: 11580,
    speedKnots: 508,
    headingDeg: 85,
    verticalRateFpm: 0,
    turnRateDegPerTick: -0.02,
  },
  {
    icao24: 'f00016',
    callsign: 'SIM016',
    aircraftType: 'B788',
    origin: 'KMIA',
    destination: 'EGLL',
    squawk: '7020',
    region: 'Western Atlantic',
    lon: -58.2,
    lat: 36.4,
    altitudeMeters: 12190,
    speedKnots: 504,
    headingDeg: 52,
    verticalRateFpm: 0,
    turnRateDegPerTick: 0.03,
  },
  {
    icao24: 'f00017',
    callsign: 'SIM017',
    aircraftType: 'A35K',
    origin: 'OTHH',
    destination: 'EGLL',
    squawk: '7021',
    region: 'Balkans',
    lon: 22.8,
    lat: 45.1,
    altitudeMeters: 12490,
    speedKnots: 498,
    headingDeg: 308,
    verticalRateFpm: 0,
    turnRateDegPerTick: 0.02,
  },
  {
    icao24: 'f00018',
    callsign: 'SIM018',
    aircraftType: 'A388',
    origin: 'LEMD',
    destination: 'OMDB',
    squawk: '7022',
    region: 'Ionian Sea',
    lon: 18.4,
    lat: 37.9,
    altitudeMeters: 11890,
    speedKnots: 506,
    headingDeg: 108,
    verticalRateFpm: 0,
    turnRateDegPerTick: -0.02,
  },
  {
    icao24: 'f00019',
    callsign: 'SIM019',
    aircraftType: 'A339',
    origin: 'LIRF',
    destination: 'KJFK',
    squawk: '7023',
    region: 'Tyrrhenian',
    lon: 8.95,
    lat: 43.1,
    altitudeMeters: 10360,
    speedKnots: 472,
    headingDeg: 295,
    verticalRateFpm: 450,
    turnRateDegPerTick: 0.04,
  },
  {
    icao24: 'f00020',
    callsign: 'SIM020',
    aircraftType: 'A21N',
    origin: 'LGAV',
    destination: 'EGLL',
    squawk: '7024',
    region: 'Adriatic',
    lon: 19.65,
    lat: 40.42,
    altitudeMeters: 10970,
    speedKnots: 454,
    headingDeg: 312,
    verticalRateFpm: 0,
    turnRateDegPerTick: 0.05,
  },
  {
    icao24: 'f00021',
    callsign: 'SIM021',
    aircraftType: 'A21N',
    origin: 'KBOS',
    destination: 'KMIA',
    squawk: '7025',
    region: 'US East Coast',
    lon: -73.85,
    lat: 39.95,
    altitudeMeters: 10970,
    speedKnots: 459,
    headingDeg: 202,
    verticalRateFpm: 0,
    turnRateDegPerTick: -0.04,
  },
  {
    icao24: 'f00022',
    callsign: 'SIM022',
    aircraftType: 'B38M',
    origin: 'KMDW',
    destination: 'KATL',
    squawk: '7026',
    region: 'US Midwest',
    lon: -85.4,
    lat: 37.6,
    altitudeMeters: 11280,
    speedKnots: 465,
    headingDeg: 162,
    verticalRateFpm: 0,
    turnRateDegPerTick: 0.03,
  },
  {
    icao24: 'f00023',
    callsign: 'SIM023',
    aircraftType: 'CRJX',
    origin: 'LEMD',
    destination: 'LEZL',
    squawk: '7027',
    region: 'Iberia',
    lon: -4.85,
    lat: 38.92,
    altitudeMeters: 7920,
    speedKnots: 392,
    headingDeg: 218,
    verticalRateFpm: -600,
    turnRateDegPerTick: -0.08,
  },
  {
    icao24: 'f00024',
    callsign: 'SIM024',
    aircraftType: 'B738',
    origin: 'LFPO',
    destination: 'GMMN',
    squawk: '7030',
    region: 'Gibraltar Approach',
    lon: -5.42,
    lat: 36.45,
    altitudeMeters: 10970,
    speedKnots: 456,
    headingDeg: 204,
    verticalRateFpm: 0,
    turnRateDegPerTick: 0.04,
  },
];

/**
 * Normalizes a raw OpenSky-like state vector tuple into a `GeoEntityFeature`,
 * returning `null` for malformed or incomplete upstream records.
 */
export function normalizeOpenSkyVector(
  raw: unknown,
  providerId = 'adsb-aviation',
  attribution = 'OpenSky Network',
): GeoEntityFeature<AircraftMetadata> | null {
  if (!Array.isArray(raw) || raw.length < 11) return null;
  const icao24 = typeof raw[0] === 'string' ? raw[0].trim() : '';
  const callsign = typeof raw[1] === 'string' ? raw[1].trim() : '';
  const region = typeof raw[2] === 'string' ? raw[2].trim() : 'Unknown';
  const lon = typeof raw[5] === 'number' && Number.isFinite(raw[5]) ? raw[5] : null;
  const lat = typeof raw[6] === 'number' && Number.isFinite(raw[6]) ? raw[6] : null;
  if (
    !icao24 ||
    lon === null ||
    lat === null ||
    lon < -180 ||
    lon > 180 ||
    lat < -90 ||
    lat > 90
  ) {
    return null;
  }

  const altMeters =
    typeof raw[7] === 'number' && Number.isFinite(raw[7]) ? raw[7] : undefined;
  const onGround = Boolean(raw[8]);
  const velocityMps =
    typeof raw[9] === 'number' && Number.isFinite(raw[9]) && raw[9] >= 0
      ? raw[9]
      : undefined;
  const heading =
    typeof raw[10] === 'number' && Number.isFinite(raw[10])
      ? ((raw[10] % 360) + 360) % 360
      : undefined;
  const verticalRateMps =
    typeof raw[11] === 'number' && Number.isFinite(raw[11]) ? raw[11] : 0;

  return {
    type: 'Feature',
    id: icao24,
    geometry: {
      type: 'Point',
      coordinates: [lon, lat],
    },
    properties: {
      id: icao24,
      providerId,
      category: 'aviation',
      label: callsign || icao24.toUpperCase(),
      timestamp: new Date().toISOString(),
      headingDeg: heading !== undefined ? Number(heading.toFixed(1)) : undefined,
      speedKnots:
        velocityMps !== undefined
          ? Number((velocityMps / KNOTS_TO_MPS).toFixed(1))
          : undefined,
      altitudeMeters: altMeters,
      status: 'active',
      sourceAttribution: attribution,
      metadata: {
        icao24,
        callsign: callsign || icao24.toUpperCase(),
        aircraftType: 'UNKNOWN',
        origin: 'N/A',
        destination: 'N/A',
        squawk: typeof raw[14] === 'string' ? raw[14] : '0000',
        verticalRateFpm: Math.round(verticalRateMps * 196.85),
        onGround,
        region,
        simulated: false,
      },
    },
  };
}

/**
 * Aviation telemetry provider implementing `DataLayerProvider`.
 * Milestone 1 runs an honest 1x-speed physical simulator; Milestone 2 wires live OpenSky / ADSB.lol.
 */
export class AdsbAviationProvider implements DataLayerProvider<AircraftMetadata> {
  readonly id = 'adsb-aviation';
  readonly name = 'ADS-B Aviation';
  readonly description =
    'Simulated aviation telemetry (callsign, ICAO24, altitude, heading, 1x-speed trajectory). Live OpenSky / ADSB.lol upstream lands in Milestone 2.';
  readonly category = 'aviation' as const;
  readonly transport = 'stream' as const;
  readonly pollIntervalMs = 5000;
  readonly attribution = {
    name: 'OpenArgos Synthetic ADS-B Simulator (Live OpenSky/ADSB.lol in M2)',
    url: 'https://opensky-network.org',
    license: 'MIT / Simulated Data',
  };
  readonly capabilities = {
    supportsBbox: true,
    supportsTrails: true,
    supportsDetailFetch: true,
    supportsDemoMode: true,
    rateLimitPerMin: 60,
  };
  readonly filters = [
    {
      id: 'callsign',
      label: 'Callsign / ICAO24',
      type: 'search' as const,
      searchFields: ['label', 'id', 'metadata.callsign'],
    },
    {
      id: 'minAltitude',
      label: 'Min Altitude',
      type: 'range' as const,
      field: 'altitudeMeters',
      operator: 'gte' as const,
      min: 0,
      max: 13000,
      step: 500,
      unit: 'm',
    },
  ];
  readonly styleHint = {
    color: '#38bdf8',
    icon: 'plane' as const,
    clusterable: false,
    rotateByHeading: true,
    showTrailOnSelect: true,
  };

  private fleet: SimAircraft[] = [];
  private lastUpdated: string | null = null;
  private readonly isDemo = true;

  constructor() {
    this.seedFleet();
  }

  private seedFleet(): void {
    const now = Date.now();
    const stepSeconds = 12;
    this.fleet = INITIAL_FLEET.map((item) => {
      const trail: TrailPoint[] = [];
      let backLon = item.lon;
      let backLat = item.lat;
      // 1x physically consistent spacing matching speedKnots * stepSeconds
      const metersPerStep = item.speedKnots * KNOTS_TO_MPS * stepSeconds;
      const reverseHeading = (item.headingDeg + 180) % 360;

      for (let i = 1; i <= 10; i++) {
        [backLon, backLat] = advancePosition(
          backLon,
          backLat,
          reverseHeading,
          metersPerStep,
        );
        trail.unshift({
          lon: backLon,
          lat: backLat,
          altitudeMeters: item.altitudeMeters,
          timestamp: new Date(now - i * stepSeconds * 1000).toISOString(),
        });
      }
      trail.push({
        lon: item.lon,
        lat: item.lat,
        altitudeMeters: item.altitudeMeters,
        timestamp: new Date(now).toISOString(),
      });

      return { ...item, trail };
    });
    this.lastUpdated = new Date(now).toISOString();
  }

  /** Advances simulated aircraft positions by `dtSeconds` at physically accurate 1x speed. */
  stepSimulation(dtSeconds = TICK_MS / 1000): void {
    const nowIso = new Date().toISOString();

    for (const ac of this.fleet) {
      ac.headingDeg = (ac.headingDeg + ac.turnRateDegPerTick + 360) % 360;
      const distanceMeters = ac.speedKnots * KNOTS_TO_MPS * dtSeconds;
      const [nextLon, nextLat] = advancePosition(
        ac.lon,
        ac.lat,
        ac.headingDeg,
        distanceMeters,
      );
      ac.lon = nextLon;
      ac.lat = nextLat;

      ac.trail.push({
        lon: ac.lon,
        lat: ac.lat,
        altitudeMeters: ac.altitudeMeters,
        timestamp: nowIso,
      });
      if (ac.trail.length > MAX_TRAIL_POINTS) {
        ac.trail.shift();
      }
    }
    this.lastUpdated = nowIso;
  }

  private toFeature(ac: SimAircraft): GeoEntityFeature<AircraftMetadata> {
    const timestamp = this.lastUpdated ?? new Date().toISOString();
    return {
      type: 'Feature',
      id: ac.icao24,
      geometry: {
        type: 'Point',
        coordinates: [ac.lon, ac.lat],
      },
      properties: {
        id: ac.icao24,
        providerId: this.id,
        category: this.category,
        label: ac.callsign,
        timestamp,
        headingDeg: Number(ac.headingDeg.toFixed(1)),
        speedKnots: ac.speedKnots,
        altitudeMeters: ac.altitudeMeters,
        status: 'active',
        trail: ac.trail,
        sourceAttribution: 'OpenArgos Synthetic ADS-B Simulator (DEMO)',
        metadata: {
          icao24: ac.icao24,
          callsign: ac.callsign,
          aircraftType: ac.aircraftType,
          origin: ac.origin,
          destination: ac.destination,
          squawk: ac.squawk,
          verticalRateFpm: ac.verticalRateFpm,
          onGround: ac.altitudeMeters < 50,
          region: ac.region,
          simulated: true,
        },
      },
    };
  }

  async initialize(ctx: ProviderContext): Promise<void> {
    if (!ctx.demoMode) {
      ctx.logger.warn(
        'DEMO_MODE=false requested, but live ADS-B upstream lands in Milestone 2; staying in explicit DEMO status.',
        { providerId: this.id },
      );
    }
  }

  async fetchSnapshot(
    query: ProviderQuery,
    _ctx: ProviderContext,
  ): Promise<EntityCollection<AircraftMetadata>> {
    const allFeatures = this.fleet.map((ac) => this.toFeature(ac));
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
    onEvent: (event: ProviderStreamEvent<AircraftMetadata>) => void,
    _ctx: ProviderContext,
  ): Promise<() => void> {
    const timer = setInterval(() => {
      this.stepSimulation();
      onEvent({
        type: 'snapshot',
        data: {
          type: 'FeatureCollection',
          features: this.fleet.map((ac) => this.toFeature(ac)),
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
  ): Promise<GeoEntityFeature<AircraftMetadata> | null> {
    const match = this.fleet.find((ac) => ac.icao24 === entityId);
    return match ? this.toFeature(match) : null;
  }

  async healthCheck(): Promise<ProviderHealth> {
    return {
      status: this.isDemo ? 'demo' : 'ok',
      lastUpdated: this.lastUpdated,
      entityCount: this.fleet.length,
      message: 'Synthetic ADS-B simulator active (1x physical speed)',
    };
  }
}
