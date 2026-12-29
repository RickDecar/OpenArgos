import {
  applyLayerFilters,
  isFeatureInBbox,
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

/** Aviation telemetry metadata attached to each normalized ADS-B entity. */
export interface AircraftMetadata extends Record<string, unknown> {
  icao24: string;
  callsign: string;
  aircraftType: string;
  registration?: string;
  origin: string;
  destination: string;
  squawk: string;
  verticalRateFpm: number;
  onGround: boolean;
  region: string;
  simulated: boolean;
}

/** Supported upstream live ADS-B feed sources. */
export type AdsbSourceMode = 'auto' | 'adsblol' | 'opensky';

type UpstreamSourceName = 'adsblol' | 'opensky';

/** Optional configuration & dependency overrides for `AdsbAviationProvider`. */
export interface AdsbProviderOptions {
  source?: AdsbSourceMode;
  defaultBbox?: BoundingBox;
  openskyClientId?: string;
  openskyClientSecret?: string;
  openskyTokenUrl?: string;
  pollIntervalMs?: number;
  cacheTtlMs?: number;
  staleMaxAgeMs?: number;
  fetchTimeoutMs?: number;
  maxRequestsPerMin?: number;
  fetchFn?: typeof fetch;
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

interface ZoneCacheEntry {
  features: GeoEntityFeature<AircraftMetadata>[];
  fetchedAtMs: number;
}

interface OAuthTokenCache {
  accessToken: string;
  expiresAtMs: number;
}

const MAX_TRAIL_POINTS = 20;
const DEMO_TICK_MS = 2000;
const LIVE_POLL_MS = 10_000;
const LIVE_CACHE_TTL_MS = 8_000;
const DEFAULT_STALE_MAX_AGE_MS = 5 * 60 * 1000;
const DEFAULT_FETCH_TIMEOUT_MS = 8_000;
const DEFAULT_MAX_REQUESTS_PER_MIN = 30;
const MAX_ZONE_CACHE_ENTRIES = 100;
const MAX_LIVE_TRACK_INDEX = 8_000;
const KNOTS_TO_MPS = 0.514444;
const FEET_TO_METERS = 0.3048;
const DEFAULT_EUROPE_BBOX: BoundingBox = [-12, 34, 26, 58];
const DEFAULT_LIVE_LIMIT = 600;
const OPENSKY_DEFAULT_TOKEN_URL =
  'https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token';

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

function combineTimeoutSignal(
  timeoutMs: number,
  externalSignal?: AbortSignal,
): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  return externalSignal
    ? AbortSignal.any([externalSignal, timeoutSignal])
    : timeoutSignal;
}

/**
 * Quantizes a WGS84 bounding box to a coarse degree grid (`stepDeg`) to coalesce
 * slightly shifted viewports onto shared cache keys.
 */
export function quantizeBbox(bbox: BoundingBox, stepDeg = 0.5): BoundingBox {
  const [west, south, east, north] = bbox;
  const qWest = Math.max(-180, Math.floor(west / stepDeg) * stepDeg);
  const qSouth = Math.max(-90, Math.floor(south / stepDeg) * stepDeg);
  const qEast = Math.min(180, Math.ceil(east / stepDeg) * stepDeg);
  const qNorth = Math.min(90, Math.ceil(north / stepDeg) * stepDeg);
  return [qWest, qSouth, qEast, qNorth];
}

/**
 * Normalizes a raw OpenSky Network state vector tuple into a `GeoEntityFeature`,
 * preserving the authentic `time_position` / `last_contact` source timestamp.
 */
export function normalizeOpenSkyVector(
  raw: unknown,
  providerId = 'adsb-aviation',
  attribution = 'OpenSky Network',
  fallbackTimestampIso = new Date().toISOString(),
): GeoEntityFeature<AircraftMetadata> | null {
  if (!Array.isArray(raw) || raw.length < 11) return null;
  const icao24 = typeof raw[0] === 'string' ? raw[0].trim().toLowerCase() : '';
  const callsign = typeof raw[1] === 'string' ? raw[1].trim() : '';
  const region = typeof raw[2] === 'string' ? raw[2].trim() : 'Unknown';
  const timePositionSec =
    typeof raw[3] === 'number' && Number.isFinite(raw[3]) && raw[3] > 0 ? raw[3] : null;
  const lastContactSec =
    typeof raw[4] === 'number' && Number.isFinite(raw[4]) && raw[4] > 0 ? raw[4] : null;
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

  const authenticSec = timePositionSec ?? lastContactSec;
  const timestampIso =
    authenticSec !== null
      ? new Date(authenticSec * 1000).toISOString()
      : fallbackTimestampIso;

  const altMeters =
    typeof raw[7] === 'number' && Number.isFinite(raw[7])
      ? Math.round(raw[7])
      : undefined;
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
      timestamp: timestampIso,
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
        squawk: typeof raw[14] === 'string' && raw[14] ? raw[14] : '0000',
        verticalRateFpm: Math.round(verticalRateMps * 196.85),
        onGround,
        region,
        simulated: false,
      },
    },
  };
}

/**
 * Normalizes a raw ADSB.lol v2 aircraft JSON object (`{ ac: [...] }`) into a `GeoEntityFeature`,
 * preserving authentic position age via `feedNowSec - (seen_pos ?? seen)`.
 */
export function normalizeAdsbLolAircraft(
  raw: unknown,
  providerId = 'adsb-aviation',
  attribution = 'ADSB.lol Open ADS-B Feed',
  feedNowSec?: number,
): GeoEntityFeature<AircraftMetadata> | null {
  if (!raw || typeof raw !== 'object') return null;
  const ac = raw as Record<string, unknown>;
  const hex = typeof ac.hex === 'string' ? ac.hex.trim().toLowerCase() : '';
  const lon = typeof ac.lon === 'number' && Number.isFinite(ac.lon) ? ac.lon : null;
  const lat = typeof ac.lat === 'number' && Number.isFinite(ac.lat) ? ac.lat : null;
  if (
    !hex ||
    lon === null ||
    lat === null ||
    lon < -180 ||
    lon > 180 ||
    lat < -90 ||
    lat > 90
  ) {
    return null;
  }

  const baseMs =
    typeof feedNowSec === 'number' && Number.isFinite(feedNowSec) && feedNowSec > 0
      ? feedNowSec * 1000
      : Date.now();
  const ageSec =
    typeof ac.seen_pos === 'number' && Number.isFinite(ac.seen_pos) && ac.seen_pos >= 0
      ? ac.seen_pos
      : typeof ac.seen === 'number' && Number.isFinite(ac.seen) && ac.seen >= 0
        ? ac.seen
        : 0;
  const timestampIso = new Date(Math.max(0, baseMs - ageSec * 1000)).toISOString();

  const callsign = typeof ac.flight === 'string' ? ac.flight.trim() : '';
  const onGround = ac.alt_baro === 'ground';
  const rawAltFeet =
    typeof ac.alt_baro === 'number' && Number.isFinite(ac.alt_baro)
      ? ac.alt_baro
      : typeof ac.alt_geom === 'number' && Number.isFinite(ac.alt_geom)
        ? ac.alt_geom
        : null;
  const altitudeMeters = onGround
    ? 0
    : rawAltFeet !== null
      ? Math.round(rawAltFeet * FEET_TO_METERS)
      : undefined;

  const speedKnots =
    typeof ac.gs === 'number' && Number.isFinite(ac.gs) && ac.gs >= 0
      ? Number(ac.gs.toFixed(1))
      : undefined;
  const heading =
    typeof ac.track === 'number' && Number.isFinite(ac.track)
      ? Number((((ac.track % 360) + 360) % 360).toFixed(1))
      : undefined;
  const verticalRateFpm =
    typeof ac.baro_rate === 'number' && Number.isFinite(ac.baro_rate)
      ? Math.round(ac.baro_rate)
      : 0;

  return {
    type: 'Feature',
    id: hex,
    geometry: {
      type: 'Point',
      coordinates: [lon, lat],
    },
    properties: {
      id: hex,
      providerId,
      category: 'aviation',
      label: callsign || hex.toUpperCase(),
      timestamp: timestampIso,
      headingDeg: heading,
      speedKnots,
      altitudeMeters,
      status: 'active',
      sourceAttribution: attribution,
      metadata: {
        icao24: hex,
        callsign: callsign || hex.toUpperCase(),
        aircraftType: typeof ac.t === 'string' && ac.t.trim() ? ac.t.trim() : 'UNKNOWN',
        registration: typeof ac.r === 'string' && ac.r.trim() ? ac.r.trim() : undefined,
        origin: 'N/A',
        destination: 'N/A',
        squawk:
          typeof ac.squawk === 'string' && ac.squawk.trim() ? ac.squawk.trim() : '0000',
        verticalRateFpm,
        onGround,
        region: typeof ac.category === 'string' ? `CAT-${ac.category}` : 'ADSB.lol',
        simulated: false,
      },
    },
  };
}

function bboxToCenterAndNm(bbox: BoundingBox): {
  lat: number;
  lon: number;
  distNm: number;
  capped: boolean;
} {
  const [west, south, east, north] = bbox;
  const lat = Number(((south + north) / 2).toFixed(4));
  const lon =
    west <= east
      ? Number(((west + east) / 2).toFixed(4))
      : Number(((((west + east + 360) / 2) % 360) - 180).toFixed(4));
  const latSpanNm = Math.abs(north - south) * 60;
  const lonSpanDeg = west <= east ? east - west : 360 - west + east;
  const lonSpanNm = lonSpanDeg * 60 * Math.cos((lat * Math.PI) / 180);
  const halfDiagNm = Math.hypot(latSpanNm, lonSpanNm) / 2;
  const capped = halfDiagNm > 250;
  const distNm = Math.max(25, Math.min(250, Math.round(halfDiagNm)));
  return { lat, lon, distNm, capped };
}

class UpstreamRateLimitError extends Error {
  constructor(
    message: string,
    public readonly retryAfterMs: number,
  ) {
    super(message);
    this.name = 'UpstreamRateLimitError';
  }
}

/**
 * Aviation ADS-B provider implementing `DataLayerProvider`.
 * - `DEMO_MODE=true`: runs a 1x physical-speed synthetic fleet simulator (`status: 'demo'`).
 * - `DEMO_MODE=false`: connects to live ADSB.lol / OpenSky Network (OAuth2 Client Credentials)
 *   with quantized per-zone caching, in-flight deduplication, per-source rate limiting & backoff,
 *   request timeouts, authentic source timestamps, and stale-track expiration.
 */
export class AdsbAviationProvider implements DataLayerProvider<AircraftMetadata> {
  readonly id = 'adsb-aviation';
  readonly name = 'ADS-B Aviation';
  readonly description =
    'Live ADS-B aviation telemetry via ADSB.lol / OpenSky Network (synthetic 1x simulator in DEMO_MODE).';
  readonly category = 'aviation' as const;
  readonly transport = 'stream' as const;
  readonly pollIntervalMs: number;
  readonly attribution = {
    name: 'ADSB.lol / OpenSky Network (Public Open ADS-B)',
    url: 'https://api.adsb.lol',
    license: 'ODbL / CC-BY-SA',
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

  private readonly sourceMode: AdsbSourceMode;
  private readonly defaultBbox: BoundingBox;
  private readonly openskyClientId?: string;
  private readonly openskyClientSecret?: string;
  private readonly openskyTokenUrl: string;
  private readonly cacheTtlMs: number;
  private readonly staleMaxAgeMs: number;
  private readonly fetchTimeoutMs: number;
  private readonly maxRequestsPerMin: number;
  private readonly fetchFn: typeof fetch;

  private readonly zoneCache = new Map<string, ZoneCacheEntry>();
  private readonly liveTracksById = new Map<
    string,
    { feature: GeoEntityFeature<AircraftMetadata>; lastSeenMs: number }
  >();
  private readonly inFlightByZone = new Map<
    string,
    Promise<GeoEntityFeature<AircraftMetadata>[]>
  >();
  private readonly trailBuffer = new TrailRingBuffer(
    MAX_TRAIL_POINTS,
    MAX_LIVE_TRACK_INDEX,
    15 * 60 * 1000,
  );
  private readonly backoffUntilBySource: Record<UpstreamSourceName, number> = {
    adsblol: 0,
    opensky: 0,
  };
  private readonly requestWindowBySource: Record<UpstreamSourceName, number[]> = {
    adsblol: [],
    opensky: [],
  };
  private oauthToken: OAuthTokenCache | null = null;

  private fleet: SimAircraft[] = [];
  private lastUpdated: string | null = null;
  private isDemo = true;
  private initialized = false;
  private healthStatus: ProviderHealth['status'] = 'demo';
  private healthMessage = 'Synthetic ADS-B simulator active (1x physical speed)';

  constructor(options: AdsbProviderOptions = {}) {
    this.sourceMode = options.source ?? 'auto';
    this.defaultBbox = options.defaultBbox ?? DEFAULT_EUROPE_BBOX;
    this.openskyClientId = options.openskyClientId?.trim() || undefined;
    this.openskyClientSecret = options.openskyClientSecret?.trim() || undefined;
    this.openskyTokenUrl = options.openskyTokenUrl ?? OPENSKY_DEFAULT_TOKEN_URL;
    this.pollIntervalMs = options.pollIntervalMs ?? LIVE_POLL_MS;
    this.cacheTtlMs = options.cacheTtlMs ?? LIVE_CACHE_TTL_MS;
    this.staleMaxAgeMs = options.staleMaxAgeMs ?? DEFAULT_STALE_MAX_AGE_MS;
    this.fetchTimeoutMs = options.fetchTimeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
    this.maxRequestsPerMin = options.maxRequestsPerMin ?? DEFAULT_MAX_REQUESTS_PER_MIN;
    this.fetchFn =
      options.fetchFn ??
      ((...args: Parameters<typeof fetch>) => globalThis.fetch(...args));
    this.seedFleet();
  }

  private seedFleet(): void {
    const now = Date.now();
    const stepSeconds = 12;
    this.fleet = INITIAL_FLEET.map((item) => {
      const trail: TrailPoint[] = [];
      let backLon = item.lon;
      let backLat = item.lat;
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
  stepSimulation(dtSeconds = DEMO_TICK_MS / 1000): void {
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

  private toDemoFeature(ac: SimAircraft): GeoEntityFeature<AircraftMetadata> {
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

  private consumeRateQuota(source: UpstreamSourceName, nowMs: number): boolean {
    const windowStart = nowMs - 60_000;
    const timestamps = this.requestWindowBySource[source].filter((t) => t > windowStart);
    if (timestamps.length >= this.maxRequestsPerMin) {
      this.requestWindowBySource[source] = timestamps;
      return false;
    }
    timestamps.push(nowMs);
    this.requestWindowBySource[source] = timestamps;
    return true;
  }

  private pruneExpiredLiveState(nowMs = Date.now()): void {
    for (const [key, entry] of this.zoneCache.entries()) {
      if (nowMs - entry.fetchedAtMs > this.staleMaxAgeMs) {
        this.zoneCache.delete(key);
      }
    }
    for (const [id, entry] of this.liveTracksById.entries()) {
      if (nowMs - entry.lastSeenMs > this.staleMaxAgeMs) {
        this.liveTracksById.delete(id);
      }
    }
    this.trailBuffer.prune(nowMs);
  }

  private getStaleTracksForZone(
    zoneKey: string,
    bbox: BoundingBox,
    nowMs = Date.now(),
  ): GeoEntityFeature<AircraftMetadata>[] {
    this.pruneExpiredLiveState(nowMs);
    const zoneEntry = this.zoneCache.get(zoneKey);
    const sourceList =
      zoneEntry !== undefined
        ? zoneEntry.features
        : Array.from(this.liveTracksById.values(), (entry) => entry.feature).filter((f) =>
            isFeatureInBbox(f, bbox),
          );

    return sourceList.map((f) => ({
      ...f,
      properties: {
        ...f.properties,
        status: 'stale' as const,
      },
    }));
  }

  private storeZoneAndIndex(
    zoneKey: string,
    features: GeoEntityFeature<AircraftMetadata>[],
    nowMs: number,
  ): void {
    if (this.zoneCache.size >= MAX_ZONE_CACHE_ENTRIES && !this.zoneCache.has(zoneKey)) {
      this.pruneExpiredLiveState(nowMs);
      if (this.zoneCache.size >= MAX_ZONE_CACHE_ENTRIES) {
        const oldestKey = this.zoneCache.keys().next().value;
        if (oldestKey !== undefined) this.zoneCache.delete(oldestKey);
      }
    }
    this.zoneCache.set(zoneKey, { features, fetchedAtMs: nowMs });

    for (const feat of features) {
      if (
        this.liveTracksById.size >= MAX_LIVE_TRACK_INDEX &&
        !this.liveTracksById.has(feat.properties.id)
      ) {
        const oldestId = this.liveTracksById.keys().next().value;
        if (oldestId !== undefined) this.liveTracksById.delete(oldestId);
      }
      this.liveTracksById.set(feat.properties.id, {
        feature: feat,
        lastSeenMs: nowMs,
      });
    }
  }

  private attachTrails(
    features: GeoEntityFeature<AircraftMetadata>[],
    nowMs: number,
  ): GeoEntityFeature<AircraftMetadata>[] {
    this.trailBuffer.prune(nowMs);
    return features.map((f) => {
      if (f.geometry.type !== 'Point') return f;
      const [lon, lat] = f.geometry.coordinates;
      if (lon === undefined || lat === undefined) return f;
      const trail = this.trailBuffer.record(
        f.properties.id,
        {
          lon,
          lat,
          altitudeMeters: f.properties.altitudeMeters,
          timestamp: f.properties.timestamp,
        },
        nowMs,
      );
      return {
        ...f,
        properties: {
          ...f.properties,
          trail: [...trail],
        },
      };
    });
  }

  private parseRetryAfterMs(headers: Headers): number {
    const raw =
      headers.get('x-rate-limit-retry-after-seconds') ?? headers.get('retry-after');
    if (raw) {
      const secs = Number(raw);
      if (Number.isFinite(secs) && secs > 0) {
        return Math.min(secs * 1000, 120_000);
      }
    }
    return 30_000;
  }

  private async getOpenSkyBearerToken(signal?: AbortSignal): Promise<string | null> {
    if (!this.openskyClientId || !this.openskyClientSecret) return null;
    const nowMs = Date.now();
    if (this.oauthToken && nowMs < this.oauthToken.expiresAtMs) {
      return this.oauthToken.accessToken;
    }

    const body = new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: this.openskyClientId,
      client_secret: this.openskyClientSecret,
    });

    const res = await this.fetchFn(this.openskyTokenUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: body.toString(),
      signal: combineTimeoutSignal(this.fetchTimeoutMs, signal),
    });

    if (!res.ok) {
      throw new Error(`OpenSky OAuth2 token HTTP ${res.status}`);
    }

    const json = (await res.json()) as {
      access_token?: unknown;
      expires_in?: unknown;
    };
    if (typeof json.access_token !== 'string' || !json.access_token) {
      throw new Error('OpenSky OAuth2 token response missing access_token');
    }

    const expiresInSec =
      typeof json.expires_in === 'number' && Number.isFinite(json.expires_in)
        ? json.expires_in
        : 1800;
    this.oauthToken = {
      accessToken: json.access_token,
      expiresAtMs: nowMs + Math.max(30, expiresInSec - 60) * 1000,
    };
    return this.oauthToken.accessToken;
  }

  private async fetchFromAdsbLol(
    bbox: BoundingBox,
    signal?: AbortSignal,
  ): Promise<{ features: GeoEntityFeature<AircraftMetadata>[]; coverageNote: string }> {
    const { lat, lon, distNm, capped } = bboxToCenterAndNm(bbox);
    const url = `https://api.adsb.lol/v2/lat/${lat}/lon/${lon}/dist/${distNm}`;
    const res = await this.fetchFn(url, {
      headers: { Accept: 'application/json', 'User-Agent': 'OpenArgos/0.2' },
      signal: combineTimeoutSignal(this.fetchTimeoutMs, signal),
    });

    if (res.status === 429) {
      throw new UpstreamRateLimitError(
        'ADSB.lol rate limit (HTTP 429)',
        this.parseRetryAfterMs(res.headers),
      );
    }
    if (!res.ok) {
      throw new Error(`ADSB.lol HTTP ${res.status}`);
    }

    const body = (await res.json()) as { ac?: unknown; now?: unknown };
    const list = Array.isArray(body?.ac) ? body.ac : [];
    const feedNowSec =
      typeof body?.now === 'number' && Number.isFinite(body.now) ? body.now : undefined;

    const normalized: GeoEntityFeature<AircraftMetadata>[] = [];
    for (const item of list) {
      const feat = normalizeAdsbLolAircraft(
        item,
        this.id,
        'ADSB.lol Live Feed',
        feedNowSec,
      );
      if (feat) normalized.push(feat);
    }

    const coverageNote = capped
      ? `ADSB.lol (${normalized.length} tracks, capped to ${distNm} nm radius around ${lat.toFixed(1)}°, ${lon.toFixed(1)}°)`
      : `ADSB.lol (${normalized.length} tracks within ${distNm} nm)`;

    return { features: normalized, coverageNote };
  }

  private async fetchFromOpenSky(
    bbox: BoundingBox,
    signal?: AbortSignal,
  ): Promise<{ features: GeoEntityFeature<AircraftMetadata>[]; coverageNote: string }> {
    const [west, south, east, north] = bbox;
    const params = new URLSearchParams({
      lamin: String(south),
      lomin: String(west),
      lamax: String(north),
      lomax: String(east),
    });
    const url = `https://opensky-network.org/api/states/all?${params.toString()}`;
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'User-Agent': 'OpenArgos/0.2',
    };

    const bearer = await this.getOpenSkyBearerToken(signal);
    if (bearer) {
      headers.Authorization = `Bearer ${bearer}`;
    }

    const res = await this.fetchFn(url, {
      headers,
      signal: combineTimeoutSignal(this.fetchTimeoutMs, signal),
    });
    if (res.status === 429) {
      throw new UpstreamRateLimitError(
        'OpenSky Network rate limit (HTTP 429)',
        this.parseRetryAfterMs(res.headers),
      );
    }
    if (!res.ok) {
      throw new Error(`OpenSky HTTP ${res.status}`);
    }

    const body = (await res.json()) as { states?: unknown; time?: unknown };
    const states = Array.isArray(body?.states) ? body.states : [];
    const fallbackIso =
      typeof body?.time === 'number' && Number.isFinite(body.time)
        ? new Date(body.time * 1000).toISOString()
        : new Date().toISOString();

    const normalized: GeoEntityFeature<AircraftMetadata>[] = [];
    for (const row of states) {
      const feat = normalizeOpenSkyVector(
        row,
        this.id,
        'OpenSky Network Live Feed',
        fallbackIso,
      );
      if (feat) normalized.push(feat);
    }

    return {
      features: normalized,
      coverageNote: `OpenSky Network (${normalized.length} tracks)`,
    };
  }

  private async pullLiveFeatures(
    rawBbox: BoundingBox,
    ctx: ProviderContext,
  ): Promise<GeoEntityFeature<AircraftMetadata>[]> {
    const quantized = quantizeBbox(rawBbox);
    const zoneKey = quantized.join(',');
    const nowMs = Date.now();

    const existingZone = this.zoneCache.get(zoneKey);
    if (existingZone && nowMs - existingZone.fetchedAtMs <= this.cacheTtlMs) {
      return existingZone.features;
    }

    // Deduplicate concurrent requests for the same quantized zone
    const inFlight = this.inFlightByZone.get(zoneKey);
    if (inFlight) {
      return inFlight;
    }

    const task = this.executeUpstreamFetch(quantized, zoneKey, ctx).finally(() => {
      this.inFlightByZone.delete(zoneKey);
    });
    this.inFlightByZone.set(zoneKey, task);
    return task;
  }

  private async executeUpstreamFetch(
    bbox: BoundingBox,
    zoneKey: string,
    ctx: ProviderContext,
  ): Promise<GeoEntityFeature<AircraftMetadata>[]> {
    const order: UpstreamSourceName[] =
      this.sourceMode === 'adsblol'
        ? ['adsblol']
        : this.sourceMode === 'opensky'
          ? ['opensky']
          : ['adsblol', 'opensky'];

    let lastErr: unknown = null;
    let skippedDueToBackoffOrThrottle = false;

    for (const source of order) {
      const nowMs = Date.now();
      if (nowMs < this.backoffUntilBySource[source]) {
        skippedDueToBackoffOrThrottle = true;
        continue;
      }
      if (!this.consumeRateQuota(source, nowMs)) {
        skippedDueToBackoffOrThrottle = true;
        ctx.logger.warn('ADS-B local rate-limit throttle reached for source', {
          providerId: this.id,
          source,
          maxRequestsPerMin: this.maxRequestsPerMin,
        });
        continue;
      }

      try {
        const result =
          source === 'adsblol'
            ? await this.fetchFromAdsbLol(bbox, ctx.signal)
            : await this.fetchFromOpenSky(bbox, ctx.signal);

        const doneMs = Date.now();
        const withTrails = this.attachTrails(result.features, doneMs).slice(
          0,
          DEFAULT_LIVE_LIMIT,
        );
        this.storeZoneAndIndex(zoneKey, withTrails, doneMs);
        this.lastUpdated = new Date(doneMs).toISOString();
        this.healthStatus = 'ok';
        this.healthMessage = `Live ${result.coverageNote}`;
        return withTrails;
      } catch (err) {
        lastErr = err;
        if (err instanceof UpstreamRateLimitError) {
          this.backoffUntilBySource[source] = Date.now() + err.retryAfterMs;
          ctx.logger.warn('ADS-B upstream rate-limited (per-source backoff)', {
            providerId: this.id,
            source,
            retryAfterMs: err.retryAfterMs,
          });
        } else {
          ctx.logger.warn('ADS-B upstream fetch failed', {
            providerId: this.id,
            source,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }

    const staleFeatures = this.getStaleTracksForZone(zoneKey, bbox);
    this.healthStatus = staleFeatures.length > 0 ? 'degraded' : 'offline';
    if (skippedDueToBackoffOrThrottle && !lastErr) {
      this.healthMessage = `ADS-B throttled / in backoff (serving ${staleFeatures.length} stale cached tracks)`;
    } else {
      this.healthMessage = `ADS-B upstream degraded: ${
        lastErr instanceof Error ? lastErr.message : 'unavailable'
      }`;
    }
    return staleFeatures;
  }

  async initialize(ctx: ProviderContext): Promise<void> {
    this.initialized = true;
    this.isDemo = ctx.demoMode;
    if (this.isDemo) {
      this.healthStatus = 'demo';
      this.healthMessage = 'Synthetic ADS-B simulator active (1x physical speed)';
      return;
    }

    this.healthStatus = 'degraded';
    this.healthMessage = `Warming up live ADS-B (${this.sourceMode})...`;
    // Non-blocking warm-up so slow/hung upstreams never block BFF server startup
    void this.pullLiveFeatures(this.defaultBbox, ctx).catch((err) => {
      ctx.logger.warn('Initial non-blocking ADS-B warm-up failed', {
        providerId: this.id,
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }

  async fetchSnapshot(
    query: ProviderQuery,
    ctx: ProviderContext,
  ): Promise<EntityCollection<AircraftMetadata>> {
    if (!this.initialized) {
      this.isDemo = ctx.demoMode;
    }
    const baseFeatures = this.isDemo
      ? this.fleet.map((ac) => this.toDemoFeature(ac))
      : await this.pullLiveFeatures(query.bbox ?? this.defaultBbox, ctx);

    let filtered = applyLayerFilters(
      baseFeatures,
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
    ctx: ProviderContext,
  ): Promise<() => void> {
    if (this.isDemo) {
      const timer = setInterval(() => {
        this.stepSimulation();
        onEvent({
          type: 'snapshot',
          data: {
            type: 'FeatureCollection',
            features: this.fleet.map((ac) => this.toDemoFeature(ac)),
          },
        });
      }, DEMO_TICK_MS);

      return () => clearInterval(timer);
    }

    let stopped = false;
    const pollOnce = async () => {
      if (stopped) return;
      const features = await this.pullLiveFeatures(this.defaultBbox, ctx);
      if (stopped) return;
      onEvent({
        type: 'snapshot',
        data: { type: 'FeatureCollection', features },
      });
      onEvent({
        type: 'health',
        health: await this.healthCheck(),
      });
    };

    const timer = setInterval(() => {
      void pollOnce();
    }, this.pollIntervalMs);

    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }

  async fetchEntityDetail(
    entityId: string,
    _ctx: ProviderContext,
  ): Promise<GeoEntityFeature<AircraftMetadata> | null> {
    if (this.isDemo) {
      const match = this.fleet.find((ac) => ac.icao24 === entityId);
      return match ? this.toDemoFeature(match) : null;
    }
    this.pruneExpiredLiveState();
    return this.liveTracksById.get(entityId)?.feature ?? null;
  }

  async healthCheck(): Promise<ProviderHealth> {
    if (!this.isDemo) {
      this.pruneExpiredLiveState();
    }
    return {
      status: this.isDemo ? 'demo' : this.healthStatus,
      lastUpdated: this.lastUpdated,
      entityCount: this.isDemo ? this.fleet.length : this.liveTracksById.size,
      message: this.healthMessage,
    };
  }
}
