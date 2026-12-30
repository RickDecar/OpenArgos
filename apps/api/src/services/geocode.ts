import { z } from 'zod';
import {
  APP_USER_AGENT,
  geocodeResultSchema,
  type GeocodeResponse,
  type GeocodeResult,
} from '@openargos/shared';

/** Fixed upstream host: user input only ever reaches the encoded `q` parameter. */
const SEARCH_URL = 'https://nominatim.openstreetmap.org/search';
const ATTRIBUTION = '© OpenStreetMap contributors · Nominatim';
const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX_ENTRIES = 200;
/** Nominatim usage policy: at most one request per second. */
const MIN_INTERVAL_MS = 1000;
const MAX_QUEUED = 4;
const FETCH_TIMEOUT_MS = 8000;

const DEMO_PLACES: readonly GeocodeResult[] = [
  { label: 'Madrid, Spain', lat: 40.4168, lon: -3.7038 },
  { label: 'London, United Kingdom', lat: 51.5074, lon: -0.1278 },
  { label: 'Paris, France', lat: 48.8566, lon: 2.3522 },
  { label: 'New York, United States', lat: 40.7128, lon: -74.006 },
  { label: 'Tokyo, Japan', lat: 35.6762, lon: 139.6503 },
  { label: 'Gibraltar', lat: 36.1408, lon: -5.3536 },
  { label: 'Santiago, Chile', lat: -33.4489, lon: -70.6693 },
  { label: 'Sydney, Australia', lat: -33.8688, lon: 151.2093 },
];

const nominatimItemSchema = z.object({
  display_name: z.string().min(1),
  lat: z.coerce.number(),
  lon: z.coerce.number(),
});

export class GeocodeBusyError extends Error {}

/** Keeps the valid entries of a Nominatim `format=jsonv2` payload. */
export function parseNominatimPayload(payload: unknown): GeocodeResult[] {
  if (!Array.isArray(payload)) throw new Error('Unexpected Nominatim payload');
  return payload.slice(0, 5).flatMap((item) => {
    const raw = nominatimItemSchema.safeParse(item);
    if (!raw.success) return [];
    const result = geocodeResultSchema.safeParse({
      label: raw.data.display_name.slice(0, 300),
      lat: raw.data.lat,
      lon: raw.data.lon,
    });
    return result.success ? [result.data] : [];
  });
}

export interface GeocodeServiceOptions {
  demoMode: boolean;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  minIntervalMs?: number;
  now?: () => number;
}

/**
 * Place search with TTL cache, request coalescing and a serialized upstream queue
 * that honours Nominatim's rate limit. `DEMO_MODE` never touches the network.
 */
export function createGeocodeService(options: GeocodeServiceOptions) {
  const fetchFn = options.fetchFn ?? fetch;
  const minIntervalMs = options.minIntervalMs ?? MIN_INTERVAL_MS;
  const now = options.now ?? (() => Date.now());
  const cache = new Map<string, { results: GeocodeResult[]; expiresAt: number }>();
  const inFlight = new Map<string, Promise<GeocodeResult[]>>();
  let queue: Promise<unknown> = Promise.resolve();
  let lastStart = Number.NEGATIVE_INFINITY;

  async function request(query: string): Promise<GeocodeResult[]> {
    const wait = lastStart + minIntervalMs - now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    lastStart = now();

    const url = new URL(SEARCH_URL);
    url.searchParams.set('q', query);
    url.searchParams.set('format', 'jsonv2');
    url.searchParams.set('limit', '5');
    const res = await fetchFn(url.toString(), {
      headers: { Accept: 'application/json', 'User-Agent': APP_USER_AGENT },
      redirect: 'error',
      signal: AbortSignal.timeout(options.timeoutMs ?? FETCH_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`Nominatim returned HTTP ${res.status}`);
    return parseNominatimPayload(await res.json());
  }

  function enqueue(key: string): Promise<GeocodeResult[]> {
    const pending = inFlight.get(key);
    if (pending) return pending;
    if (inFlight.size >= MAX_QUEUED) {
      return Promise.reject(new GeocodeBusyError('Geocoder is busy, retry shortly'));
    }

    const run = queue.then(() => request(key));
    queue = run.catch(() => undefined);
    const tracked = run
      .then((results) => {
        if (cache.size >= CACHE_MAX_ENTRIES) {
          const oldest = cache.keys().next().value;
          if (oldest !== undefined) cache.delete(oldest);
        }
        cache.set(key, { results, expiresAt: now() + CACHE_TTL_MS });
        return results;
      })
      .finally(() => inFlight.delete(key));
    inFlight.set(key, tracked);
    return tracked;
  }

  return {
    async search(query: string): Promise<GeocodeResponse> {
      const key = query.trim().toLowerCase();
      if (options.demoMode) {
        return {
          source: 'demo',
          attribution: 'OpenArgos demo place catalog (offline)',
          results: DEMO_PLACES.filter((p) => p.label.toLowerCase().includes(key)),
        };
      }
      const hit = cache.get(key);
      const results = hit && hit.expiresAt > now() ? hit.results : await enqueue(key);
      return { source: 'nominatim', attribution: ATTRIBUTION, results };
    },
  };
}
