import {
  APP_USER_AGENT,
  createPointEntityFeature,
  createPollingProvider,
  type DataLayerProvider,
  type GeoEntityFeature,
} from '@openargos/shared';
import { buildDemoUsgsFeed } from './usgs.fixtures.js';

export const USGS_FEED_URL =
  'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_day.geojson';

const USGS_PROVIDER_ID = 'usgs-earthquakes';
const USGS_LIVE_ATTRIBUTION = 'USGS Earthquake Hazards Program (Public Domain)';
const USGS_DEMO_ATTRIBUTION = 'OpenArgos Simulated Seismic Fixture (DEMO_MODE)';
const DEFAULT_FETCH_TIMEOUT_MS = 8_000;
const MAX_FEATURES = 250;

export interface EarthquakeMetadata extends Record<string, unknown> {
  magnitude: number;
  depthKm: number;
  place: string;
  tsunami: boolean;
  alert: string;
  feltReports: number;
  magType: string;
  reviewStatus: string;
  simulated: boolean;
  eventUrl?: string;
}

export interface UsgsProviderOptions {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  feedUrl?: string;
  now?: () => number;
}

export interface NormalizeUsgsOptions {
  simulated?: boolean;
}

/**
 * Normalizes a single raw USGS GeoJSON feature into a validated OpenArgos `GeoEntityFeature`.
 * Rejects malformed records, non-point geometries, out-of-range coordinates, and non-numeric fields.
 * When `simulated` is true, tags labels/attribution explicitly as DEMO and never emits fake agency URLs.
 */
export function normalizeUsgsFeature(
  raw: unknown,
  options: NormalizeUsgsOptions = {},
): GeoEntityFeature<EarthquakeMetadata> | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const id = typeof record.id === 'string' ? record.id.trim() : '';
  const geometry = record.geometry as Record<string, unknown> | undefined;
  const props = record.properties as Record<string, unknown> | undefined;
  if (!id || !geometry || geometry.type !== 'Point' || !props) return null;

  const coords = geometry.coordinates;
  if (!Array.isArray(coords) || coords.length < 2) return null;
  const lon = Number(coords[0]);
  const lat = Number(coords[1]);
  const rawDepth = coords.length >= 3 ? Number(coords[2]) : 0;
  const depthKm = Number.isFinite(rawDepth) ? Number(rawDepth.toFixed(1)) : 0;

  const mag =
    typeof props.mag === 'number' && Number.isFinite(props.mag) ? props.mag : null;
  const time =
    typeof props.time === 'number' && Number.isFinite(props.time) ? props.time : null;
  if (mag === null || time === null) return null;

  const simulated = options.simulated === true;
  const place =
    typeof props.place === 'string' && props.place.trim().length > 0
      ? props.place.trim()
      : 'Unknown region';
  const tsunami = props.tsunami === 1 || props.tsunami === true;
  const alert = typeof props.alert === 'string' ? props.alert : 'none';
  const feltReports =
    typeof props.felt === 'number' && Number.isFinite(props.felt) ? props.felt : 0;
  const magType = typeof props.magType === 'string' ? props.magType : 'ml';
  const reviewStatus = simulated
    ? 'simulated'
    : typeof props.status === 'string'
      ? props.status
      : 'automatic';

  const eventUrl =
    !simulated && typeof props.url === 'string' && props.url.startsWith('https://')
      ? props.url
      : undefined;

  const prefix = simulated ? '[DEMO] ' : '';
  const label = `${prefix}M${mag.toFixed(1)} ${place}`.slice(0, 64);

  return createPointEntityFeature<EarthquakeMetadata>({
    id: `eq-${id}`,
    providerId: USGS_PROVIDER_ID,
    category: 'hazards',
    label,
    lon,
    lat,
    altitudeMeters: -Math.max(0, depthKm) * 1000,
    timestamp: time,
    status: mag >= 5.0 || tsunami ? 'alert' : 'active',
    sourceAttribution: simulated ? USGS_DEMO_ATTRIBUTION : USGS_LIVE_ATTRIBUTION,
    metadata: {
      magnitude: Number(mag.toFixed(2)),
      depthKm,
      place,
      tsunami,
      alert,
      feltReports,
      magType,
      reviewStatus,
      simulated,
      ...(eventUrl !== undefined ? { eventUrl } : {}),
    },
  });
}

/** Parses an entire USGS GeoJSON payload, sorting strongest events first and capping output size. */
export function parseUsgsFeedPayload(
  payload: unknown,
  options: NormalizeUsgsOptions = {},
): GeoEntityFeature<EarthquakeMetadata>[] {
  if (!payload || typeof payload !== 'object') return [];
  const rawFeatures = (payload as { features?: unknown }).features;
  if (!Array.isArray(rawFeatures)) return [];

  const normalized: GeoEntityFeature<EarthquakeMetadata>[] = [];
  for (const item of rawFeatures) {
    const feature = normalizeUsgsFeature(item, options);
    if (feature) normalized.push(feature);
  }
  normalized.sort(
    (a, b) => b.properties.metadata.magnitude - a.properties.metadata.magnitude,
  );
  return normalized.slice(0, MAX_FEATURES);
}

/**
 * Reference Community Plugin built with the OpenArgos Provider SDK (`createPollingProvider`).
 * Streams public 24-hour seismic activity from USGS Earthquake Hazards Program without API keys.
 */
export function createUsgsEarthquakesProvider(
  options: UsgsProviderOptions = {},
): DataLayerProvider<EarthquakeMetadata> {
  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
  const feedUrl = options.feedUrl ?? USGS_FEED_URL;

  return createPollingProvider<EarthquakeMetadata>({
    id: USGS_PROVIDER_ID,
    name: 'USGS Earthquakes (24h)',
    description: 'Public 24-hour global seismic activity from the USGS GeoJSON feed',
    category: 'hazards',
    pollIntervalMs: 60_000,
    attribution: {
      name: 'USGS Earthquake Hazards Program',
      url: 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/geojson.php',
      license: 'Public Domain (U.S. Government)',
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
        label: 'Region / ID',
        type: 'search',
        searchFields: ['label', 'metadata.place', 'id'],
      },
      {
        id: 'minMagnitude',
        label: 'Min Magnitude',
        type: 'range',
        field: 'metadata.magnitude',
        operator: 'gte',
        min: 0,
        max: 8,
        step: 0.5,
        unit: 'M',
      },
      {
        id: 'tsunamiOnly',
        label: 'Tsunami Advisory Only',
        type: 'boolean',
        field: 'metadata.tsunami',
        operator: 'eq',
      },
    ],
    styleHint: {
      color: '#f43f5e',
      icon: 'hazard',
      clusterable: false,
      rotateByHeading: false,
      showTrailOnSelect: false,
    },
    now: options.now,

    async fetchDemo() {
      const demoRaw = buildDemoUsgsFeed(options.now ? options.now() : Date.now());
      return parseUsgsFeedPayload(
        { type: 'FeatureCollection', features: demoRaw },
        { simulated: true },
      );
    },

    async fetchLive(ctx) {
      const signal = ctx.signal
        ? AbortSignal.any([ctx.signal, AbortSignal.timeout(timeoutMs)])
        : AbortSignal.timeout(timeoutMs);
      const res = await fetchFn(feedUrl, {
        headers: {
          Accept: 'application/geo+json, application/json',
          'User-Agent': APP_USER_AGENT,
        },
        signal,
      });
      if (!res.ok) {
        throw new Error(`USGS feed returned HTTP ${res.status}`);
      }
      const json: unknown = await res.json();
      const features = parseUsgsFeedPayload(json, { simulated: false });
      if (features.length === 0) {
        throw new Error('USGS feed returned zero valid features');
      }
      return features;
    },
  });
}
