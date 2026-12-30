import { z } from 'zod';
import {
  APP_USER_AGENT,
  createPointEntityFeature,
  createPollingProvider,
  type DataLayerProvider,
  type GeoEntityFeature,
} from '@openargos/shared';
import { readLimitedResponseBody } from '../../security/ssrf.js';
import { buildDemoEonetEvents } from './eonet.fixtures.js';

export const NASA_EONET_FEED_URL =
  'https://eonet.gsfc.nasa.gov/api/v3/events?status=open&days=30&limit=100';

const EONET_PROVIDER_ID = 'nasa-eonet-events';
const EONET_LIVE_ATTRIBUTION = 'NASA Earth Observatory Natural Event Tracker (EONET v3)';
const EONET_DEMO_ATTRIBUTION = 'OpenArgos Simulated Natural Event Fixture (DEMO_MODE)';
const DEFAULT_FETCH_TIMEOUT_MS = 10_000;
const MAX_PAYLOAD_BYTES = 3 * 1024 * 1024;
const MAX_FEATURES = 150;

const ALERT_CATEGORIES = new Set(['wildfires', 'volcanoes', 'severeStorms']);

const eonetCategorySchema = z.object({
  id: z.string().trim().min(1),
  title: z.string().trim().min(1),
});

const eonetSourceSchema = z.object({
  id: z.string().trim().min(1).optional(),
  url: z.string().trim().optional(),
});

const eonetGeometrySchema = z.object({
  date: z.string().min(10),
  type: z.enum(['Point', 'Polygon']),
  coordinates: z.unknown(),
  magnitudeValue: z.unknown().optional(),
  magnitudeUnit: z.unknown().optional(),
});

const eonetEventSchema = z.object({
  id: z.string().trim().min(1),
  title: z.string().trim().min(1),
  categories: z.array(eonetCategorySchema).min(1),
  sources: z.array(eonetSourceSchema).optional(),
  // Validate each geometry entry individually so one unsupported entry never drops valid points.
  geometry: z.array(z.unknown()).min(1),
});

export interface NaturalEventMetadata extends Record<string, unknown> {
  eventId: string;
  categoryId: string;
  categoryTitle: string;
  magnitudeValue?: number;
  magnitudeUnit?: string;
  observationCount: number;
  sourceUrl?: string;
  simulated: boolean;
}

export interface NasaEonetProviderOptions {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  feedUrl?: string;
  now?: () => number;
}

export interface NormalizeEonetOptions {
  simulated?: boolean;
}

function isValidWgs84(lon: unknown, lat: unknown): lon is number {
  return (
    typeof lon === 'number' &&
    typeof lat === 'number' &&
    Number.isFinite(lon) &&
    Number.isFinite(lat) &&
    lon >= -180 &&
    lon <= 180 &&
    lat >= -90 &&
    lat <= 90
  );
}

function wrapLon(lon: number): number {
  let wrapped = ((((lon + 180) % 360) + 360) % 360) - 180;
  if (wrapped === -180 && lon > 0) wrapped = 180;
  return wrapped;
}

/** Extracts a representative WGS84 `[lon, lat]` point from an EONET Point or Polygon geometry. */
function extractLonLat(
  type: 'Point' | 'Polygon',
  coordinates: unknown,
): [number, number] | null {
  if (type === 'Point') {
    if (!Array.isArray(coordinates) || coordinates.length < 2) return null;
    const lon: unknown = coordinates[0];
    const lat: unknown = coordinates[1];
    return isValidWgs84(lon, lat) ? [lon, lat as number] : null;
  }

  // Polygon: compute centroid of outer ring with antimeridian unwrapping, excluding closing duplicate
  if (!Array.isArray(coordinates) || !Array.isArray(coordinates[0])) return null;
  const ring = coordinates[0] as unknown[];
  if (ring.length < 3) return null;

  const first = ring[0];
  const last = ring[ring.length - 1];
  const isClosedRing =
    ring.length >= 4 &&
    Array.isArray(first) &&
    Array.isArray(last) &&
    first[0] === last[0] &&
    first[1] === last[1];
  const vertices = isClosedRing ? ring.slice(0, -1) : ring;

  let refLon: number | null = null;
  let sumLon = 0;
  let sumLat = 0;
  let count = 0;
  for (const pt of vertices) {
    if (!Array.isArray(pt) || pt.length < 2) return null;
    const rawLon: unknown = pt[0];
    const rawLat: unknown = pt[1];
    if (!isValidWgs84(rawLon, rawLat)) return null;
    let lon = rawLon;
    const lat = rawLat as number;
    if (refLon === null) {
      refLon = lon;
    } else {
      while (lon - refLon > 180) lon -= 360;
      while (lon - refLon < -180) lon += 360;
    }
    sumLon += lon;
    sumLat += lat;
    count += 1;
  }
  if (count === 0) return null;
  const avgLon = wrapLon(sumLon / count);
  const avgLat = sumLat / count;
  return isValidWgs84(avgLon, avgLat)
    ? [Number(avgLon.toFixed(4)), Number(avgLat.toFixed(4))]
    : null;
}

/**
 * Normalizes a single NASA EONET v3 event into a validated OpenArgos `GeoEntityFeature`.
 * Picks the latest valid observation by timestamp, supports Point and Polygon centroid geometries,
 * and marks simulated fixtures explicitly without leaking fake external URLs.
 */
export function normalizeEonetEvent(
  raw: unknown,
  options: NormalizeEonetOptions = {},
): GeoEntityFeature<NaturalEventMetadata> | null {
  const parsed = eonetEventSchema.safeParse(raw);
  if (!parsed.success) return null;
  const event = parsed.data;

  let latest: {
    lon: number;
    lat: number;
    timeMs: number;
    magnitudeValue?: number;
    magnitudeUnit?: string;
  } | null = null;
  let validObsCount = 0;

  for (const rawGeom of event.geometry) {
    const geomParsed = eonetGeometrySchema.safeParse(rawGeom);
    if (!geomParsed.success) continue;
    const geom = geomParsed.data;
    const timeMs = Date.parse(geom.date);
    if (!Number.isFinite(timeMs)) continue;
    const lonLat = extractLonLat(geom.type, geom.coordinates);
    if (!lonLat) continue;
    validObsCount += 1;
    const magnitudeValue =
      typeof geom.magnitudeValue === 'number' && Number.isFinite(geom.magnitudeValue)
        ? geom.magnitudeValue
        : undefined;
    const magnitudeUnit =
      typeof geom.magnitudeUnit === 'string' && geom.magnitudeUnit.trim().length > 0
        ? geom.magnitudeUnit.trim()
        : undefined;
    if (!latest || timeMs >= latest.timeMs) {
      latest = {
        lon: lonLat[0],
        lat: lonLat[1],
        timeMs,
        ...(magnitudeValue !== undefined ? { magnitudeValue } : {}),
        ...(magnitudeUnit !== undefined ? { magnitudeUnit } : {}),
      };
    }
  }

  if (!latest) return null;

  const simulated = options.simulated === true;
  const primaryCategory = event.categories[0]!;
  const sourceUrl = !simulated
    ? event.sources?.find(
        (s) => typeof s.url === 'string' && s.url.startsWith('https://'),
      )?.url
    : undefined;

  const prefix = simulated ? '[DEMO] ' : '';
  const label = `${prefix}${event.title}`.slice(0, 64);

  return createPointEntityFeature<NaturalEventMetadata>({
    id: `eonet-${event.id}`,
    providerId: EONET_PROVIDER_ID,
    category: 'hazards',
    label,
    lon: latest.lon,
    lat: latest.lat,
    timestamp: latest.timeMs,
    status: ALERT_CATEGORIES.has(primaryCategory.id) ? 'alert' : 'active',
    sourceAttribution: simulated ? EONET_DEMO_ATTRIBUTION : EONET_LIVE_ATTRIBUTION,
    metadata: {
      eventId: event.id,
      categoryId: primaryCategory.id,
      categoryTitle: primaryCategory.title,
      ...(latest.magnitudeValue !== undefined
        ? { magnitudeValue: latest.magnitudeValue }
        : {}),
      ...(latest.magnitudeUnit !== undefined
        ? { magnitudeUnit: latest.magnitudeUnit }
        : {}),
      observationCount: validObsCount,
      ...(sourceUrl !== undefined ? { sourceUrl } : {}),
      simulated,
    },
  });
}

/** Parses a NASA EONET v3 payload, sorting newest events first and capping output size. */
export function parseEonetPayload(
  payload: unknown,
  options: NormalizeEonetOptions = {},
): GeoEntityFeature<NaturalEventMetadata>[] {
  if (!payload || typeof payload !== 'object') return [];
  const rawEvents = (payload as { events?: unknown }).events;
  if (!Array.isArray(rawEvents)) return [];

  const normalized: GeoEntityFeature<NaturalEventMetadata>[] = [];
  for (const item of rawEvents) {
    const feature = normalizeEonetEvent(item, options);
    if (feature) normalized.push(feature);
  }
  normalized.sort(
    (a, b) => Date.parse(b.properties.timestamp) - Date.parse(a.properties.timestamp),
  );
  return normalized.slice(0, MAX_FEATURES);
}

/**
 * Community Provider SDK plugin for NASA EONET v3 open natural events
 * (wildfires, volcanoes, severe storms, sea ice, floods) — zero API keys required.
 */
export function createNasaEonetProvider(
  options: NasaEonetProviderOptions = {},
): DataLayerProvider<NaturalEventMetadata> {
  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
  const feedUrl = options.feedUrl ?? NASA_EONET_FEED_URL;
  const now = options.now ?? (() => Date.now());

  return createPollingProvider<NaturalEventMetadata>({
    id: EONET_PROVIDER_ID,
    name: 'NASA Natural Events (EONET)',
    description:
      'Active wildfires, volcanoes, severe storms, floods and sea ice from NASA EONET v3',
    category: 'hazards',
    pollIntervalMs: 300_000,
    attribution: {
      name: 'NASA Earth Observatory (EONET)',
      url: 'https://eonet.gsfc.nasa.gov/docs/v3',
      license: 'Public Domain (NASA)',
    },
    capabilities: {
      supportsBbox: true,
      supportsTrails: false,
      supportsDetailFetch: true,
      supportsDemoMode: true,
      rateLimitPerMin: 1,
    },
    filters: [
      {
        id: 'search',
        label: 'Event / Category',
        type: 'search',
        searchFields: ['label', 'metadata.categoryTitle', 'metadata.eventId'],
      },
      {
        id: 'eventType',
        label: 'Event Type',
        type: 'select',
        field: 'metadata.categoryId',
        options: [
          { value: 'all', label: 'All Events' },
          { value: 'wildfires', label: 'Wildfires' },
          { value: 'volcanoes', label: 'Volcanoes' },
          { value: 'severeStorms', label: 'Severe Storms' },
          { value: 'seaLakeIce', label: 'Sea & Lake Ice' },
          { value: 'floods', label: 'Floods' },
        ],
      },
    ],
    styleHint: {
      color: '#fb923c',
      icon: 'flame',
      clusterable: false,
      rotateByHeading: false,
      showTrailOnSelect: false,
    },
    now: options.now,

    fetchDemo() {
      const demoRaw = buildDemoEonetEvents(now());
      return parseEonetPayload({ events: demoRaw }, { simulated: true });
    },

    async fetchLive(ctx) {
      const timeout = AbortSignal.timeout(timeoutMs);
      const signal = ctx.signal ? AbortSignal.any([ctx.signal, timeout]) : timeout;
      const res = await fetchFn(feedUrl, {
        headers: {
          Accept: 'application/json',
          'User-Agent': APP_USER_AGENT,
        },
        redirect: 'error',
        signal,
      });
      if (!res.ok) {
        throw new Error(`NASA EONET returned HTTP ${res.status}`);
      }
      const body = await readLimitedResponseBody(res, MAX_PAYLOAD_BYTES);
      const json: unknown = JSON.parse(body.toString('utf8'));
      if (
        !json ||
        typeof json !== 'object' ||
        !Array.isArray((json as { events?: unknown }).events)
      ) {
        throw new Error('NASA EONET returned an invalid payload');
      }
      return parseEonetPayload(json, { simulated: false });
    },
  });
}
