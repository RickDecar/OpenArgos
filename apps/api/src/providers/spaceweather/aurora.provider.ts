import { z } from 'zod';
import {
  APP_USER_AGENT,
  StaleDataExpiredError,
  createPointEntityFeature,
  createPollingProvider,
  type DataLayerProvider,
  type GeoEntityFeature,
} from '@openargos/shared';
import { readLimitedResponseBody } from '../../security/ssrf.js';
import { buildDemoAuroraSamples } from './aurora.fixtures.js';

export const AURORA_FEED_URL =
  'https://services.swpc.noaa.gov/json/ovation_aurora_latest.json';

const PROVIDER_ID = 'noaa-aurora';
const POLL_INTERVAL_MS = 10 * 60 * 1000;
const FETCH_TIMEOUT_MS = 15_000;
const MAX_PAYLOAD_BYTES = 4 * 1024 * 1024;
/** The nowcast is refreshed every few minutes; older observations are not "now". */
const MAX_OBSERVATION_AGE_MS = 3 * 60 * 60 * 1000;
/** The 1-degree source grid (65k samples) is reduced to the maximum of each cell. */
const CELL_LON_DEG = 10;
const CELL_LAT_DEG = 3;
const MIN_PROBABILITY = 10;

const payloadSchema = z.object({
  'Observation Time': z.string().datetime(),
  'Forecast Time': z.string().datetime(),
  coordinates: z.array(z.unknown()),
});

const sampleSchema = z.tuple([
  z.number().min(-180).max(360),
  z.number().min(-90).max(90),
  z.number().min(0).max(100),
]);

export interface AuroraMetadata extends Record<string, unknown> {
  probability: number;
  hemisphere: 'north' | 'south';
  forecastTime: string;
  simulated: boolean;
}

/** Reduces raw samples to one feature per grid cell at or above the probability floor. */
export function aggregateAurora(
  samples: readonly unknown[],
  observedAt: string,
  forecastTime: string,
  simulated: boolean,
): GeoEntityFeature<AuroraMetadata>[] {
  const cells = new Map<string, { lon: number; lat: number; probability: number }>();
  for (const raw of samples) {
    const parsed = sampleSchema.safeParse(raw);
    if (!parsed.success) continue;
    const [rawLon, lat, probability] = parsed.data;
    if (probability < MIN_PROBABILITY) continue;
    const lon = rawLon > 180 ? rawLon - 360 : rawLon;
    const key = `${Math.floor((lon + 180) / CELL_LON_DEG)}-${Math.floor((lat + 90) / CELL_LAT_DEG)}`;
    if (probability > (cells.get(key)?.probability ?? 0)) {
      cells.set(key, { lon, lat, probability });
    }
  }

  return [...cells].flatMap(([key, cell]) => {
    const feature = createPointEntityFeature<AuroraMetadata>({
      id: `aurora-${key}`,
      providerId: PROVIDER_ID,
      category: 'space',
      label: `${simulated ? '[DEMO] ' : ''}Aurora ${Math.round(cell.probability)}%`,
      lon: cell.lon,
      lat: cell.lat,
      timestamp: observedAt,
      sourceAttribution: simulated
        ? 'OpenArgos Simulated Aurora Fixture (DEMO_MODE)'
        : 'NOAA Space Weather Prediction Center (OVATION)',
      metadata: {
        probability: Math.round(cell.probability),
        hemisphere: cell.lat >= 0 ? 'north' : 'south',
        forecastTime,
        simulated,
      },
    });
    return feature ? [feature] : [];
  });
}

export interface AuroraProviderOptions {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  now?: () => number;
}

/** Aurora nowcast from NOAA SWPC (public domain, no API key). */
export function createNoaaAuroraProvider(
  options: AuroraProviderOptions = {},
): DataLayerProvider<AuroraMetadata> {
  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? FETCH_TIMEOUT_MS;
  const now = options.now ?? (() => Date.now());
  let lastObservationMs: number | null = null;

  const isExpired = (observationMs: number) =>
    now() - observationMs > MAX_OBSERVATION_AGE_MS;

  async function download(signal?: AbortSignal) {
    const timeout = AbortSignal.timeout(timeoutMs);
    const res = await fetchFn(AURORA_FEED_URL, {
      headers: { Accept: 'application/json', 'User-Agent': APP_USER_AGENT },
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!res.ok) throw new Error(`NOAA SWPC returned HTTP ${res.status}`);
    const body = await readLimitedResponseBody(res, MAX_PAYLOAD_BYTES);
    return payloadSchema.parse(JSON.parse(body.toString('utf8')));
  }

  return createPollingProvider<AuroraMetadata>({
    id: PROVIDER_ID,
    name: 'Aurora Forecast (NOAA)',
    description: 'Short-term auroral probability from the NOAA SWPC OVATION model',
    category: 'space',
    pollIntervalMs: POLL_INTERVAL_MS,
    attribution: {
      name: 'NOAA Space Weather Prediction Center',
      url: 'https://www.swpc.noaa.gov/products/aurora-30-minute-forecast',
      license: 'Public Domain (NOAA)',
    },
    filters: [
      {
        id: 'minProbability',
        label: 'Min Probability',
        type: 'range',
        field: 'metadata.probability',
        operator: 'gte',
        min: 0,
        max: 90,
        step: 5,
        unit: '%',
      },
    ],
    styleHint: { color: '#4ade80', icon: 'aurora' },
    now: options.now,

    fetchDemo() {
      const at = new Date(now()).toISOString();
      return aggregateAurora(buildDemoAuroraSamples(), at, at, true);
    },

    async fetchLive(ctx) {
      try {
        const payload = await download(ctx.signal);
        const observedMs = Date.parse(payload['Observation Time']);
        if (isExpired(observedMs)) {
          throw new StaleDataExpiredError('NOAA aurora observation is more than 3h old');
        }
        lastObservationMs = observedMs;
        return aggregateAurora(
          payload.coordinates,
          payload['Observation Time'],
          payload['Forecast Time'],
          false,
        );
      } catch (err) {
        // A long outage must not leave an old oval on the map.
        if (lastObservationMs !== null && isExpired(lastObservationMs)) {
          throw new StaleDataExpiredError(
            'NOAA SWPC unavailable and the last aurora observation expired',
          );
        }
        throw err;
      }
    },
  });
}
