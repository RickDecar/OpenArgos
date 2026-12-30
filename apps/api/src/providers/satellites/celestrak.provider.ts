import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import {
  degreesLat,
  degreesLong,
  eciToGeodetic,
  gstime,
  json2satrec,
  propagate,
} from 'satellite.js';
import {
  APP_USER_AGENT,
  StaleDataExpiredError,
  createPointEntityFeature,
  createPollingProvider,
  initialBearingDeg,
  type DataLayerProvider,
  type GeoEntityFeature,
  type ProviderContext,
  type ProviderHealth,
  type TrailPoint,
} from '@openargos/shared';
import { readLimitedResponseBody } from '../../security/ssrf.js';
import { buildDemoElements } from './celestrak.fixtures.js';

const PROVIDER_ID = 'celestrak-satellites';
const BASE_URL = 'https://celestrak.org/NORAD/elements/gp.php';
/** CelesTrak refreshes GP data every two hours and blocks clients that poll faster. */
const ELEMENTS_TTL_MS = 2 * 60 * 60 * 1000;
/** Older SGP4 element sets drift materially; never serve cached GP elements past 48 hours. */
const MAX_ELEMENT_AGE_MS = 48 * 60 * 60 * 1000;
const RETRY_AFTER_FAILURE_MS = 30 * 60 * 1000;
const FETCH_TIMEOUT_MS = 15_000;
const MAX_PAYLOAD_BYTES = 5 * 1024 * 1024;
const POSITION_INTERVAL_MS = 10_000;
const TRAIL_MINUTES = 45;
const TRAIL_STEP_MINUTES = 3;
const KM_PER_S_TO_KNOTS = 1943.844;

/** CelesTrak groups and the number of objects kept from each. */
const GROUPS: ReadonlyArray<readonly [string, number]> = [
  ['stations', 40],
  ['visual', 100],
  ['gps-ops', 40],
  ['geo', 60],
];

const numeric = z.coerce.number().finite();

/** Subset of the CCSDS OMM record served by `FORMAT=json`. */
export const ommRecordSchema = z.object({
  OBJECT_NAME: z.string().trim().min(1),
  OBJECT_ID: z.string(),
  NORAD_CAT_ID: z.coerce.number().int().positive(),
  EPOCH: z.string().min(10),
  MEAN_MOTION: numeric.positive(),
  ECCENTRICITY: numeric.min(0).max(0.999),
  INCLINATION: numeric.min(0).max(180),
  RA_OF_ASC_NODE: numeric,
  ARG_OF_PERICENTER: numeric,
  MEAN_ANOMALY: numeric,
  BSTAR: numeric,
  MEAN_MOTION_DOT: numeric,
  MEAN_MOTION_DDOT: numeric,
  ELEMENT_SET_NO: numeric.default(999),
  REV_AT_EPOCH: numeric.default(0),
  EPHEMERIS_TYPE: z.literal(0).default(0),
  CLASSIFICATION_TYPE: z.enum(['U', 'C']).default('U'),
});
export type OmmRecord = z.infer<typeof ommRecordSchema>;

export type OrbitClass = 'LEO' | 'MEO' | 'GEO' | 'HEO';

export interface SatelliteMetadata extends Record<string, unknown> {
  noradId: string;
  internationalId: string;
  orbit: OrbitClass;
  altitudeKm: number;
  speedKmS: number;
  inclinationDeg: number;
  periodMinutes: number;
  elementEpoch: string;
  simulated: boolean;
}

/** Classifies an orbit by its current altitude. */
export function classifyOrbit(altitudeKm: number): OrbitClass {
  if (altitudeKm < 2000) return 'LEO';
  if (altitudeKm < 35_000) return 'MEO';
  if (altitudeKm <= 36_600) return 'GEO';
  return 'HEO';
}

/** Keeps the records of an OMM payload that pass validation. */
export function parseOmmPayload(payload: unknown): OmmRecord[] {
  if (!Array.isArray(payload)) return [];
  return payload.flatMap((item) => {
    const parsed = ommRecordSchema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });
}

type SatRec = ReturnType<typeof json2satrec>;

function stateAt(satrec: SatRec, timeMs: number) {
  const date = new Date(timeMs);
  const result = propagate(satrec, date);
  if (!result || typeof result.position !== 'object' || !result.position) return null;
  const geodetic = eciToGeodetic(result.position, gstime(date));
  const lon = degreesLong(geodetic.longitude);
  const lat = degreesLat(geodetic.latitude);
  const altitudeKm = geodetic.height;
  const velocity = result.velocity;
  if (![lon, lat, altitudeKm].every(Number.isFinite) || altitudeKm <= 0) return null;
  const speedKmS =
    typeof velocity === 'object' && velocity
      ? Math.hypot(velocity.x, velocity.y, velocity.z)
      : 0;
  return { lon, lat, altitudeKm, speedKmS };
}

function buildSatrec(record: OmmRecord): SatRec | null {
  try {
    return json2satrec(record as Parameters<typeof json2satrec>[0]);
  } catch {
    return null;
  }
}

/** Ground track over the 45 minutes before `timeMs` (UTC), oldest point first. */
export function toSatelliteTrail(record: OmmRecord, timeMs: number): TrailPoint[] {
  const satrec = buildSatrec(record);
  if (!satrec) return [];
  const trail: TrailPoint[] = [];
  for (let minutes = TRAIL_MINUTES; minutes >= 0; minutes -= TRAIL_STEP_MINUTES) {
    const at = timeMs - minutes * 60_000;
    const past = stateAt(satrec, at);
    if (!past) continue;
    // Four decimals (~11 m) is enough for a track drawn at orbital scale.
    trail.push({
      lon: Number(past.lon.toFixed(4)),
      lat: Number(past.lat.toFixed(4)),
      altitudeMeters: Math.round(past.altitudeKm * 1000),
      timestamp: new Date(at).toISOString(),
    });
  }
  return trail;
}

/**
 * Propagates one element set with SGP4 to `timeMs` (UTC) and returns its ground
 * position and altitude, or `null` when it cannot be propagated. The track is not
 * included: it is served per entity to keep the periodic snapshot small.
 */
export function toSatelliteFeature(
  record: OmmRecord,
  timeMs: number,
  simulated: boolean,
): GeoEntityFeature<SatelliteMetadata> | null {
  const satrec = buildSatrec(record);
  if (!satrec) return null;
  const now = stateAt(satrec, timeMs);
  if (!now) return null;
  const ahead = stateAt(satrec, timeMs + 10_000);

  const noradId = String(record.NORAD_CAT_ID);
  const feature = createPointEntityFeature<SatelliteMetadata>({
    id: `sat-${noradId}`,
    providerId: PROVIDER_ID,
    category: 'space',
    label: `${simulated ? '[DEMO] ' : ''}${record.OBJECT_NAME}`.slice(0, 64),
    lon: now.lon,
    lat: now.lat,
    altitudeMeters: Math.round(now.altitudeKm * 1000),
    speedKnots: Math.round(now.speedKmS * KM_PER_S_TO_KNOTS),
    ...(ahead ? { headingDeg: Math.round(initialBearingDeg(now, ahead)) % 360 } : {}),
    timestamp: timeMs,
    sourceAttribution: simulated
      ? 'OpenArgos Simulated Orbit Fixture (DEMO_MODE)'
      : 'CelesTrak GP data',
    metadata: {
      noradId,
      internationalId: record.OBJECT_ID,
      orbit: classifyOrbit(now.altitudeKm),
      altitudeKm: Math.round(now.altitudeKm),
      speedKmS: Number(now.speedKmS.toFixed(2)),
      inclinationDeg: record.INCLINATION,
      periodMinutes: Number((1440 / record.MEAN_MOTION).toFixed(1)),
      elementEpoch: record.EPOCH,
      simulated,
    },
  });
  return feature;
}

export interface CelestrakProviderOptions {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  now?: () => number;
  /** Optional path to persist downloaded GP elements across restarts within the 2h TTL. */
  cachePath?: string;
}

const diskCacheSchema = z.object({
  fetchedAt: z.number().finite().positive(),
  records: z.array(ommRecordSchema),
});

/**
 * Satellite positions from public CelesTrak GP elements. Elements are downloaded at
 * most every two hours; positions are re-propagated locally on every poll.
 */
export function createCelestrakSatellitesProvider(
  options: CelestrakProviderOptions = {},
): DataLayerProvider<SatelliteMetadata> {
  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? FETCH_TIMEOUT_MS;
  const now = options.now ?? (() => Date.now());
  const cachePath = options.cachePath?.trim() || undefined;

  let elementEntries = new Map<number, { record: OmmRecord; fetchedAt: number }>();
  let staleAfterFailure = false;
  let lastFailedGroups = 0;
  let elementsExpired = false;
  let nextDownloadAt = 0;
  let diskCacheChecked = false;
  /** Element sets behind the current snapshot, keyed by entity id. */
  let propagated = new Map<string, OmmRecord>();

  function oldestEntryFetchedAt(): number | null {
    let oldest: number | null = null;
    for (const entry of elementEntries.values()) {
      if (oldest === null || entry.fetchedAt < oldest) oldest = entry.fetchedAt;
    }
    return oldest;
  }

  function formatElementAge(ageMs: number): string {
    if (ageMs < 60 * 60 * 1000) {
      const minutes = Math.max(1, Math.round(ageMs / 60_000));
      return `${minutes}m old`;
    }
    const hours = Math.max(1, Math.round(ageMs / (60 * 60 * 1000)));
    return `${hours}h old`;
  }

  function adjustHealth(base: ProviderHealth): ProviderHealth {
    const oldest = oldestEntryFetchedAt();
    if (
      base.status === 'ok' &&
      staleAfterFailure &&
      oldest !== null &&
      elementEntries.size > 0
    ) {
      const ageMs = Math.max(0, now() - oldest);
      const message =
        lastFailedGroups < GROUPS.length
          ? `Partial CelesTrak refresh (${lastFailedGroups}/${GROUPS.length} groups failed; oldest data ${formatElementAge(ageMs)})`
          : `CelesTrak refresh failed; serving cached GP elements (${formatElementAge(ageMs)})`;
      return {
        ...base,
        status: 'degraded',
        message,
      };
    }
    return base;
  }

  function loadDiskCache(ctx: ProviderContext): void {
    if (!cachePath || diskCacheChecked) return;
    diskCacheChecked = true;
    try {
      if (!fs.existsSync(cachePath)) return;
      const raw = fs.readFileSync(cachePath, 'utf8');
      const parsed = diskCacheSchema.safeParse(JSON.parse(raw));
      if (!parsed.success || parsed.data.records.length === 0) {
        ctx.logger.warn('Ignoring invalid CelesTrak disk cache file', { cachePath });
        return;
      }
      const currentMs = now();
      const ageMs = currentMs - parsed.data.fetchedAt;
      if (parsed.data.fetchedAt > currentMs + 60_000 || ageMs > MAX_ELEMENT_AGE_MS) {
        ctx.logger.warn('Discarding expired CelesTrak disk cache file', {
          cachePath,
          ageHours: Math.round(ageMs / (60 * 60 * 1000)),
        });
        return;
      }
      elementEntries = new Map(
        parsed.data.records.map((record) => [
          record.NORAD_CAT_ID,
          { record, fetchedAt: parsed.data.fetchedAt },
        ]),
      );
      if (ageMs < ELEMENTS_TTL_MS) {
        nextDownloadAt = parsed.data.fetchedAt + ELEMENTS_TTL_MS;
      }
    } catch (err) {
      ctx.logger.warn('Could not read CelesTrak disk cache', {
        cachePath,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  function saveDiskCache(
    records: readonly OmmRecord[],
    fetchedAt: number,
    ctx: ProviderContext,
  ): void {
    if (!cachePath || records.length === 0) return;
    const tmpPath = `${cachePath}.tmp-${process.pid}-${fetchedAt}`;
    try {
      fs.mkdirSync(path.dirname(cachePath), { recursive: true });
      fs.writeFileSync(tmpPath, JSON.stringify({ fetchedAt, records }), 'utf8');
      fs.renameSync(tmpPath, cachePath);
    } catch (err) {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // ignore cleanup error
      }
      ctx.logger.warn('Could not write CelesTrak disk cache', {
        cachePath,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  async function downloadGroup(group: string, ctx: ProviderContext) {
    const timeout = AbortSignal.timeout(timeoutMs);
    const res = await fetchFn(`${BASE_URL}?GROUP=${group}&FORMAT=json`, {
      headers: { Accept: 'application/json', 'User-Agent': APP_USER_AGENT },
      redirect: 'error',
      signal: ctx.signal ? AbortSignal.any([ctx.signal, timeout]) : timeout,
    });
    if (!res.ok) throw new Error(`CelesTrak returned HTTP ${res.status}`);
    const body = await readLimitedResponseBody(res, MAX_PAYLOAD_BYTES);
    return parseOmmPayload(JSON.parse(body.toString('utf8')));
  }

  async function refreshElements(ctx: ProviderContext): Promise<void> {
    loadDiskCache(ctx);
    const beforeMs = now();
    let prunedExpired = false;
    for (const [id, entry] of elementEntries) {
      if (beforeMs - entry.fetchedAt > MAX_ELEMENT_AGE_MS) {
        elementEntries.delete(id);
        prunedExpired = true;
      }
    }
    if (prunedExpired && elementEntries.size === 0) {
      staleAfterFailure = false;
      lastFailedGroups = 0;
      elementsExpired = true;
      propagated = new Map();
    }
    if (beforeMs < nextDownloadAt) return;

    const currentMs = now();
    const nextEntries = new Map<number, { record: OmmRecord; fetchedAt: number }>();
    let failures = 0;
    for (const [group, limit] of GROUPS) {
      try {
        for (const record of (await downloadGroup(group, ctx)).slice(0, limit)) {
          nextEntries.set(record.NORAD_CAT_ID, { record, fetchedAt: currentMs });
        }
      } catch (err) {
        failures += 1;
        ctx.logger.warn('CelesTrak group download failed', {
          group,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    // A partial or failed refresh keeps individual previous records still within 48 h.
    if (failures > 0) {
      for (const [id, entry] of elementEntries) {
        if (!nextEntries.has(id) && currentMs - entry.fetchedAt <= MAX_ELEMENT_AGE_MS) {
          nextEntries.set(id, entry);
        }
      }
    }

    elementEntries = nextEntries;
    lastFailedGroups = failures;
    nextDownloadAt =
      currentMs + (failures > 0 ? RETRY_AFTER_FAILURE_MS : ELEMENTS_TTL_MS);

    if (failures === 0 && elementEntries.size > 0) {
      staleAfterFailure = false;
      elementsExpired = false;
      saveDiskCache(
        [...elementEntries.values()].map((e) => e.record),
        currentMs,
        ctx,
      );
    } else if (failures > 0 && elementEntries.size > 0) {
      staleAfterFailure = true;
      elementsExpired = false;
    } else if (elementEntries.size === 0 && prunedExpired) {
      elementsExpired = true;
      propagated = new Map();
    }
  }

  function propagateAll(records: readonly OmmRecord[], simulated: boolean) {
    const timeMs = now();
    const next = new Map<string, OmmRecord>();
    const features = records.flatMap((record) => {
      const feature = toSatelliteFeature(record, timeMs, simulated);
      if (!feature) return [];
      next.set(feature.properties.id, record);
      return [feature];
    });
    propagated = next;
    return features;
  }

  const provider = createPollingProvider<SatelliteMetadata>({
    id: PROVIDER_ID,
    name: 'Satellites (TLE/GP)',
    description: 'Orbital positions propagated with SGP4 from public GP elements',
    category: 'space',
    pollIntervalMs: POSITION_INTERVAL_MS,
    attribution: {
      name: 'CelesTrak',
      url: 'https://celestrak.org/NORAD/elements/',
      license: 'Public GP data (CelesTrak usage policy)',
    },
    capabilities: { supportsTrails: true },
    filters: [
      {
        id: 'search',
        label: 'Name / NORAD ID',
        type: 'search',
        searchFields: ['label', 'metadata.noradId'],
      },
      {
        id: 'orbit',
        label: 'Orbit',
        type: 'select',
        field: 'metadata.orbit',
        options: [
          { value: 'all', label: 'All Orbits' },
          ...['LEO', 'MEO', 'GEO', 'HEO'].map((v) => ({ value: v, label: v })),
        ],
      },
      {
        id: 'minAltitudeKm',
        label: 'Min Altitude',
        type: 'range',
        field: 'metadata.altitudeKm',
        operator: 'gte',
        min: 0,
        max: 36_000,
        step: 500,
        unit: 'km',
      },
    ],
    styleHint: {
      color: '#c084fc',
      icon: 'satellite',
      showTrailOnSelect: true,
    },
    now: options.now,

    fetchDemo() {
      return propagateAll(buildDemoElements(now()), true);
    },

    async fetchLive(ctx) {
      await refreshElements(ctx);
      const features = propagateAll(
        [...elementEntries.values()].map((e) => e.record),
        false,
      );
      if (features.length === 0) {
        if (elementsExpired) {
          throw new StaleDataExpiredError(
            'CelesTrak GP elements expired (>48h old) and refresh failed',
          );
        }
        throw new Error('No CelesTrak elements available');
      }
      return features;
    },
  });

  return {
    ...provider,
    async subscribe(onEvent, ctx) {
      return provider.subscribe!((event) => {
        onEvent(
          event.type === 'health'
            ? { type: 'health', health: adjustHealth(event.health) }
            : event,
        );
      }, ctx);
    },
    async healthCheck() {
      return adjustHealth(await provider.healthCheck());
    },
    async fetchEntityDetail(entityId, ctx) {
      const feature = (await provider.fetchEntityDetail?.(entityId, ctx)) ?? null;
      const record = propagated.get(entityId);
      if (!feature || !record) return feature;
      const trail = toSatelliteTrail(record, Date.parse(feature.properties.timestamp));
      return { ...feature, properties: { ...feature.properties, trail } };
    },
  };
}
