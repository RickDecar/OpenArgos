import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import {
  APP_USER_AGENT,
  applyLayerFilters,
  distanceMeters,
  geoEntityFeatureSchema,
  splitAntimeridianLine,
  type DataLayerProvider,
  type EntityCollection,
  type GeoEntityFeature,
  type LayerFilterDefinition,
  type LonLat,
  type ProviderContext,
  type ProviderHealth,
  type ProviderQuery,
  type ProviderStreamEvent,
} from '@openargos/shared';
import { readLimitedResponseBody } from '../../security/ssrf.js';
import { buildDemoSubmarineCables } from './cables.fixtures.js';

export const OVERPASS_API_URL = 'https://overpass-api.de/api/interpreter';
const PROVIDER_ID = 'osm-submarine-cables';
export const OSM_ODBL_CREDIT = '© OpenStreetMap contributors, ODbL';
const LIVE_ATTRIBUTION = `${OSM_ODBL_CREDIT} (via Overpass API)`;
const DEMO_ATTRIBUTION = `OpenArgos Simulated Submarine Cable Fixture (DEMO_MODE · live: ${OSM_ODBL_CREDIT})`;

/** Polite 6-hour polling interval so public Overpass API is never overloaded. */
const POLL_INTERVAL_MS = 6 * 60 * 60 * 1000;
const RATE_LIMIT_BACKOFF_MS = 30 * 60 * 1000;
const TRANSIENT_RETRY_MS = 60_000;
const MIN_RETRY_AFTER_MS = 60_000;
const MAX_RETRY_AFTER_MS = 2 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 25_000;
const MAX_PAYLOAD_BYTES = 6 * 1024 * 1024;
const MAX_CABLES = 400;
const MAX_VERTICES_PER_SEGMENT = 200;
const MAX_VERTICES_PER_CABLE = 600;

/**
 * Verified Overpass QL query returning named telecommunication / fiber-optic submarine
 * cable ways only (excludes electrical power cables; measured live: ~1.73 MB, 328 ways,
 * grouped into ~246 unique named cables).
 */
export const OVERPASS_SUBMARINE_CABLES_QUERY =
  '[out:json][timeout:25];(way["seamark:type"="cable_submarine"]["seamark:cable_submarine:category"~"^(telephone|fiber_optic)$"]["name"];way["communication"="line"]["submarine"="yes"]["name"];way["man_made"="submarine_cable"]["telecom"]["name"];);out geom;';

export type CableRegion =
  'atlantic' | 'mediterranean' | 'europe' | 'indo_pacific' | 'americas';

export interface SubmarineCableMetadata extends Record<string, unknown> {
  osmWayIds: number[];
  segmentCount: number;
  cableCategory: string;
  operator: string;
  ref?: string;
  region: CableRegion;
  lengthKm: number;
  vertexCount: number;
  simulated: boolean;
}

export interface OsmSubmarineCablesProviderOptions {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  overpassUrl?: string;
  cachePath?: string;
  maxCables?: number;
  pollIntervalMs?: number;
  retryDelayMs?: number;
  now?: () => number;
}

const overpassNodeSchema = z.object({
  lat: z.number().finite().min(-90).max(90),
  lon: z.number().finite().min(-180).max(180),
});

const overpassWaySchema = z.object({
  type: z.literal('way'),
  id: z.number().int().positive(),
  tags: z.record(z.string()).optional(),
  geometry: z.array(overpassNodeSchema).min(2),
});

const diskCacheSchema = z.object({
  fetchedAtMs: z.number().finite(),
  elements: z.array(z.unknown()),
});

const CABLE_FILTERS: readonly LayerFilterDefinition[] = [
  {
    id: 'search',
    label: 'Cable / Operator',
    type: 'search',
    searchFields: ['label', 'metadata.operator', 'metadata.ref'],
  },
  {
    id: 'region',
    label: 'Region',
    type: 'select',
    field: 'metadata.region',
    options: [
      { value: 'all', label: 'All Regions' },
      { value: 'atlantic', label: 'Atlantic' },
      { value: 'mediterranean', label: 'Mediterranean' },
      { value: 'europe', label: 'Northern Europe' },
      { value: 'indo_pacific', label: 'Indo-Pacific' },
      { value: 'americas', label: 'Americas' },
    ],
  },
];

/** Deterministically classifies a cable's geographic corridor from its midpoint. */
export function classifyCableRegion(lon: number, lat: number): CableRegion {
  if (
    lat >= 30 &&
    lat <= 45.8 &&
    lon >= -5.6 &&
    lon <= 37 &&
    !(lat > 42.5 && lon < 2.5)
  ) {
    return 'mediterranean';
  }
  if (lat > 42.5 && lat <= 72 && lon >= -12 && lon <= 35) return 'europe';
  if (lon >= -65 && lon <= -5 && lat >= -60 && lat <= 65) return 'atlantic';
  if (lon >= -125 && lon < -65) return 'americas';
  return 'indo_pacific';
}

function decimatePoints<T>(points: readonly T[], maxCount: number): T[] {
  if (points.length <= maxCount) return [...points];
  const target = Math.max(2, maxCount);
  const out: T[] = [];
  const step = (points.length - 1) / (target - 1);
  for (let i = 0; i < target; i++) {
    const idx = i === target - 1 ? points.length - 1 : Math.round(i * step);
    out.push(points[idx]!);
  }
  return out;
}

/**
 * Proportionally decimates all segments of a multi-way cable when total vertices exceed
 * `maxTotalVertices`, preserving 100% of segments (never silently dropping ways - m1).
 */
function decimateCableSegments(
  segments: readonly (readonly [number, number][])[],
  maxTotalVertices: number,
): Array<Array<[number, number]>> {
  const total = segments.reduce((sum, s) => sum + s.length, 0);
  if (total <= maxTotalVertices) {
    return segments.map((s) => [...s]);
  }
  // Allocate at least 2 vertices per segment, then distribute remaining budget proportionally
  const minBudget = segments.length * 2;
  if (minBudget >= maxTotalVertices) {
    return segments.map((s) => [s[0]!, s[s.length - 1]!]);
  }
  const extraBudget = maxTotalVertices - minBudget;
  const totalExtra = Math.max(1, total - minBudget);
  return segments.map((seg) => {
    const extra = Math.max(0, seg.length - 2);
    const target = 2 + Math.floor((extra / totalExtra) * extraBudget);
    return decimatePoints(seg, target);
  });
}

function computePathLengthKm(points: readonly LonLat[]): number {
  let meters = 0;
  for (let i = 1; i < points.length; i++) {
    meters += distanceMeters(points[i - 1]!, points[i]!);
  }
  return Math.round(meters / 1000);
}

function resolveCableCategory(tags: Record<string, string>): string {
  const seamarkCat = tags['seamark:cable_submarine:category']?.trim();
  if (seamarkCat) return seamarkCat;
  if (tags.telecom?.trim()) return tags.telecom.trim();
  if (tags.communication === 'line') return 'telecom';
  return 'submarine_telecom';
}

function slugifyCableKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

export interface ParsedCablesSummary {
  features: GeoEntityFeature<SubmarineCableMetadata>[];
  totalCables: number;
  totalWays: number;
  truncated: boolean;
}

/**
 * Parses an Overpass API JSON response, grouping ALL multi-way segments of the same named
 * submarine cable into a single `LineString` or RFC 7946 antimeridian-split
 * `MultiLineString` feature (proportionally decimating rather than dropping ways)
 * and reporting exact cable/way counts.
 */
export function parseOverpassCablesPayload(
  payload: unknown,
  options: { simulated?: boolean; timestampIso?: string; maxCables?: number } = {},
): ParsedCablesSummary {
  if (!payload || typeof payload !== 'object') {
    return { features: [], totalCables: 0, totalWays: 0, truncated: false };
  }
  const rawElements = (payload as { elements?: unknown }).elements;
  if (!Array.isArray(rawElements)) {
    return { features: [], totalCables: 0, totalWays: 0, truncated: false };
  }

  const simulated = options.simulated === true;
  const timestamp = options.timestampIso ?? new Date().toISOString();
  const maxCables = options.maxCables ?? MAX_CABLES;

  interface GroupedCable {
    key: string;
    name: string;
    operator: string;
    ref?: string;
    cableCategory: string;
    wayIds: number[];
    segments: Array<Array<[number, number]>>;
    midpoints: LonLat[];
    lengthKm: number;
  }

  const seenWayIds = new Set<number>();
  const groups = new Map<string, GroupedCable>();

  for (const raw of rawElements) {
    const parsed = overpassWaySchema.safeParse(raw);
    if (!parsed.success) continue;
    const way = parsed.data;
    if (seenWayIds.has(way.id)) continue;
    seenWayIds.add(way.id);

    const tags = way.tags ?? {};
    const rawName = tags.name?.trim() || tags.ref?.trim() || `OSM Cable #${way.id}`;
    const groupKey = tags.name?.trim()
      ? `name:${rawName.toLowerCase()}`
      : `way:${way.id}`;

    const rawPoints: LonLat[] = way.geometry.map((pt) => ({
      lon: Number(pt.lon.toFixed(4)),
      lat: Number(pt.lat.toFixed(4)),
    }));
    const decimated = decimatePoints(rawPoints, MAX_VERTICES_PER_SEGMENT);
    if (decimated.length < 2) continue;

    const splitSegs = splitAntimeridianLine(decimated).filter((s) => s.length >= 2);
    if (splitSegs.length === 0) continue;

    const segLengthKm = computePathLengthKm(decimated);
    const segMid = decimated[Math.floor(decimated.length / 2)]!;

    let group = groups.get(groupKey);
    if (!group) {
      group = {
        key: groupKey,
        name: rawName,
        operator: tags.operator?.trim() || 'OpenStreetMap Community Mapped',
        ref: tags.ref?.trim() || undefined,
        cableCategory: resolveCableCategory(tags),
        wayIds: [],
        segments: [],
        midpoints: [],
        lengthKm: 0,
      };
      groups.set(groupKey, group);
    } else if (
      group.operator === 'OpenStreetMap Community Mapped' &&
      tags.operator?.trim()
    ) {
      group.operator = tags.operator.trim();
    }

    group.wayIds.push(way.id);
    group.segments.push(...splitSegs);
    group.midpoints.push(segMid);
    group.lengthKm += segLengthKm;
  }

  const allGroups = Array.from(groups.values());
  const totalCables = allGroups.length;
  const truncated = totalCables > maxCables;
  const selected = allGroups.slice(0, maxCables);

  const features: GeoEntityFeature<SubmarineCableMetadata>[] = [];
  for (const g of selected) {
    if (g.segments.length === 0) continue;
    // Proportionally decimate across ALL segments so 0 ways are dropped silently (m1)
    const boundedSegments = decimateCableSegments(g.segments, MAX_VERTICES_PER_CABLE);
    const vertexCount = boundedSegments.reduce((sum, s) => sum + s.length, 0);
    const geometry =
      boundedSegments.length === 1
        ? { type: 'LineString' as const, coordinates: boundedSegments[0]! }
        : { type: 'MultiLineString' as const, coordinates: boundedSegments };
    const anchor = g.midpoints[Math.floor(g.midpoints.length / 2)]!;
    const region = classifyCableRegion(anchor.lon, anchor.lat);
    const slug = slugifyCableKey(g.name) || String(g.wayIds[0] ?? 'cable');
    const id = `osm-cable-${slug}-${g.wayIds[0] ?? 0}`;
    const label = `${simulated ? '[DEMO] ' : ''}${g.name}`.slice(0, 72);

    const candidate = {
      type: 'Feature' as const,
      id,
      geometry,
      properties: {
        id,
        providerId: PROVIDER_ID,
        category: 'infrastructure' as const,
        label,
        timestamp,
        status: 'active' as const,
        sourceAttribution: simulated ? DEMO_ATTRIBUTION : LIVE_ATTRIBUTION,
        metadata: {
          osmWayIds: g.wayIds,
          segmentCount: boundedSegments.length,
          cableCategory: g.cableCategory,
          operator: g.operator,
          ...(g.ref ? { ref: g.ref } : {}),
          region,
          lengthKm: g.lengthKm,
          vertexCount,
          simulated,
        },
      },
    };

    if (geoEntityFeatureSchema.safeParse(candidate).success) {
      features.push(candidate);
    }
  }

  return {
    features,
    totalCables,
    totalWays: seenWayIds.size,
    truncated,
  };
}

/** Normalizes a single Overpass API `way` element into a validated cable feature. */
export function normalizeOverpassCableWay(
  raw: unknown,
  options: { simulated?: boolean; timestampIso?: string } = {},
): GeoEntityFeature<SubmarineCableMetadata> | null {
  const res = parseOverpassCablesPayload({ elements: [raw] }, options);
  return res.features[0] ?? null;
}

function parseRetryAfterMs(headerVal: string | null, defaultMs: number): number {
  if (!headerVal) return defaultMs;
  const secs = Number(headerVal.trim());
  if (Number.isFinite(secs) && secs > 0) {
    return Math.min(MAX_RETRY_AFTER_MS, Math.max(MIN_RETRY_AFTER_MS, secs * 1000));
  }
  const dateMs = Date.parse(headerVal);
  if (Number.isFinite(dateMs)) {
    const delta = dateMs - Date.now();
    if (delta > 0) {
      return Math.min(MAX_RETRY_AFTER_MS, Math.max(MIN_RETRY_AFTER_MS, delta));
    }
  }
  return defaultMs;
}

function computeSnapshotSignature(
  features: readonly GeoEntityFeature<SubmarineCableMetadata>[],
): string {
  return features
    .map((f) => `${f.properties.id}:${f.properties.metadata.vertexCount}`)
    .join('|');
}

/**
 * Community Provider plugin for OpenStreetMap ODbL Submarine Cables.
 * - Non-blocking startup (`initialize()` never stalls BFF boot behind Overpass - I2)
 * - Automatic retry timer after transient/backoff failures pushing updates to existing WS subscribers (I1)
 * - Serves expired disk cache as `degraded` if Overpass fails (D3, I1)
 * - Proportionally decimates long multi-way cables without silently dropping segments (m1)
 * - Suppresses redundant WS geometry rebroadcasts when the dataset is unchanged (D3)
 */
export function createOsmSubmarineCablesProvider(
  options: OsmSubmarineCablesProviderOptions = {},
): DataLayerProvider<SubmarineCableMetadata> {
  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? FETCH_TIMEOUT_MS;
  const overpassUrl = options.overpassUrl ?? OVERPASS_API_URL;
  const cachePath = options.cachePath?.trim() || undefined;
  const maxCables = options.maxCables ?? MAX_CABLES;
  const pollIntervalMs = options.pollIntervalMs ?? POLL_INTERVAL_MS;
  const defaultTransientRetryMs = options.retryDelayMs ?? TRANSIENT_RETRY_MS;
  const now = options.now ?? (() => Date.now());

  const subscribers = new Set<
    (event: ProviderStreamEvent<SubmarineCableMetadata>) => void
  >();
  let cachedFeatures: GeoEntityFeature<SubmarineCableMetadata>[] = [];
  let cacheExpiresAt = 0;
  let backoffUntilMs = 0;
  let consecutiveFailures = 0;
  let lastSummary: { displayed: number; total: number; ways: number } | null = null;
  let lastBroadcastSignature = '';
  let lastModeDemo: boolean | null = null;
  let inFlight: Promise<GeoEntityFeature<SubmarineCableMetadata>[]> | null = null;
  let abortController = new AbortController();
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  let health: ProviderHealth = {
    status: 'offline',
    lastUpdated: null,
    entityCount: 0,
    message: 'Initializing submarine cables feed…',
  };

  function readDiskCache(
    ctx: ProviderContext,
    allowExpired = false,
  ): { elements: unknown[]; expired: boolean; fetchedAtMs: number } | null {
    if (!cachePath) return null;
    try {
      if (!fs.existsSync(cachePath)) return null;
      const raw = JSON.parse(fs.readFileSync(cachePath, 'utf8')) as unknown;
      const parsed = diskCacheSchema.safeParse(raw);
      if (!parsed.success) return null;
      const expired = now() - parsed.data.fetchedAtMs > pollIntervalMs;
      if (expired && !allowExpired) return null;
      return {
        elements: parsed.data.elements,
        expired,
        fetchedAtMs: parsed.data.fetchedAtMs,
      };
    } catch (err) {
      ctx.logger.warn('Failed to read OSM submarine cables disk cache', {
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  }

  function writeDiskCache(elements: unknown[], ctx: ProviderContext): void {
    if (!cachePath) return;
    try {
      fs.mkdirSync(path.dirname(cachePath), { recursive: true });
      const tmp = `${cachePath}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ fetchedAtMs: now(), elements }), 'utf8');
      fs.renameSync(tmp, cachePath);
    } catch (err) {
      ctx.logger.warn('Failed to write OSM submarine cables disk cache', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  function formatHealthMessage(
    status: ProviderHealth['status'],
    detail?: string,
  ): string {
    if (!lastSummary || status === 'offline') {
      return detail ?? `Offline · ${OSM_ODBL_CREDIT}`;
    }
    const countNote =
      lastSummary.displayed < lastSummary.total
        ? `Showing ${lastSummary.displayed} of ${lastSummary.total} cables (${lastSummary.ways} ways)`
        : `${lastSummary.displayed} cables (${lastSummary.ways} ways)`;
    const prefix = status === 'demo' ? 'DEMO · ' : '';
    const extra = status === 'degraded' && detail ? ` · ${detail}` : '';
    return `${prefix}${countNote} · ${OSM_ODBL_CREDIT}${extra}`;
  }

  function emitUpdate(forceSnapshot = false): void {
    if (disposed || subscribers.size === 0) return;
    const sig = computeSnapshotSignature(cachedFeatures);
    const shouldPushSnapshot =
      forceSnapshot || (cachedFeatures.length > 0 && sig !== lastBroadcastSignature);
    if (shouldPushSnapshot) {
      lastBroadcastSignature = sig;
      const event: ProviderStreamEvent<SubmarineCableMetadata> = {
        type: 'snapshot',
        data: { type: 'FeatureCollection', features: cachedFeatures },
      };
      for (const listener of subscribers) listener(event);
    }
    const healthEvent: ProviderStreamEvent<SubmarineCableMetadata> = {
      type: 'health',
      health,
    };
    for (const listener of subscribers) listener(healthEvent);
  }

  function clearRetryTimer(): void {
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  }

  function scheduleRetry(delayMs: number, ctx: ProviderContext): void {
    if (disposed || ctx.demoMode) return;
    clearRetryTimer();
    const clamped = Math.max(10, delayMs);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (disposed) return;
      void refresh(ctx, true);
    }, clamped);
    if (typeof retryTimer === 'object' && 'unref' in retryTimer) {
      retryTimer.unref();
    }
  }

  function loadDemoData(): GeoEntityFeature<SubmarineCableMetadata>[] {
    const ts = new Date(now()).toISOString();
    const parsed = parseOverpassCablesPayload(
      { elements: buildDemoSubmarineCables() },
      { simulated: true, timestampIso: ts, maxCables },
    );
    cachedFeatures = parsed.features;
    cacheExpiresAt = now() + pollIntervalMs;
    lastSummary = {
      displayed: parsed.features.length,
      total: parsed.totalCables,
      ways: parsed.totalWays,
    };
    health = {
      status: 'demo',
      lastUpdated: ts,
      entityCount: cachedFeatures.length,
      message: formatHealthMessage('demo'),
    };
    return cachedFeatures;
  }

  function seedFromDiskCache(
    ctx: ProviderContext,
    allowExpired: boolean,
  ): { loaded: boolean; expired: boolean } {
    const disk = readDiskCache(ctx, allowExpired);
    if (!disk) return { loaded: false, expired: false };
    const ts = new Date(disk.fetchedAtMs).toISOString();
    const parsed = parseOverpassCablesPayload(
      { elements: disk.elements },
      { simulated: false, timestampIso: ts, maxCables },
    );
    if (parsed.features.length === 0) return { loaded: false, expired: false };
    cachedFeatures = parsed.features;
    lastSummary = {
      displayed: parsed.features.length,
      total: parsed.totalCables,
      ways: parsed.totalWays,
    };
    if (!disk.expired) {
      cacheExpiresAt = disk.fetchedAtMs + pollIntervalMs;
      health = {
        status: 'ok',
        lastUpdated: ts,
        entityCount: cachedFeatures.length,
        message: formatHealthMessage('ok'),
      };
      return { loaded: true, expired: false };
    }
    health = {
      status: 'degraded',
      lastUpdated: ts,
      entityCount: cachedFeatures.length,
      message: formatHealthMessage(
        'degraded',
        'Serving cached OSM snapshot while refreshing',
      ),
    };
    return { loaded: true, expired: true };
  }

  async function fetchLiveOnce(
    ctx: ProviderContext,
  ): Promise<GeoEntityFeature<SubmarineCableMetadata>[]> {
    const currentMs = now();
    if (backoffUntilMs > currentMs) {
      const remainingMs = backoffUntilMs - currentMs;
      const waitMin = Math.ceil(remainingMs / 60_000);
      if (cachedFeatures.length === 0) seedFromDiskCache(ctx, true);
      const status = cachedFeatures.length > 0 ? 'degraded' : 'offline';
      health = {
        status,
        lastUpdated: health.lastUpdated,
        entityCount: cachedFeatures.length,
        message: formatHealthMessage(
          status,
          `Overpass rate-limit backoff active (~${waitMin}m remaining)`,
        ),
      };
      scheduleRetry(remainingMs, ctx);
      emitUpdate(false);
      return cachedFeatures;
    }

    // Use warm disk cache if available
    const warm = seedFromDiskCache(ctx, false);
    if (warm.loaded && !warm.expired) {
      clearRetryTimer();
      emitUpdate(false);
      return cachedFeatures;
    }

    const ts = new Date(currentMs).toISOString();
    let retryDelayMs = defaultTransientRetryMs;
    try {
      const timeout = AbortSignal.timeout(timeoutMs);
      const signals = [timeout, abortController.signal];
      if (ctx.signal) signals.push(ctx.signal);
      const signal = AbortSignal.any(signals);

      const body = new URLSearchParams({ data: OVERPASS_SUBMARINE_CABLES_QUERY });
      const res = await fetchFn(overpassUrl, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
          'User-Agent': APP_USER_AGENT,
        },
        body: body.toString(),
        redirect: 'error',
        signal,
      });

      if (res.status === 429 || res.status === 503 || res.status === 504) {
        retryDelayMs = parseRetryAfterMs(
          res.headers.get('retry-after'),
          options.retryDelayMs ?? RATE_LIMIT_BACKOFF_MS,
        );
        backoffUntilMs = now() + retryDelayMs;
        throw new Error(
          `Overpass API returned HTTP ${res.status} (retry in ${Math.max(1, Math.round(retryDelayMs / 60_000))}m)`,
        );
      }
      if (!res.ok) {
        throw new Error(`Overpass API returned HTTP ${res.status}`);
      }

      const rawBuf = await readLimitedResponseBody(res, MAX_PAYLOAD_BYTES);
      const json: unknown = JSON.parse(rawBuf.toString('utf8'));
      const elements =
        json &&
        typeof json === 'object' &&
        Array.isArray((json as { elements?: unknown }).elements)
          ? (json as { elements: unknown[] }).elements
          : null;
      if (!elements) {
        throw new Error('Overpass API returned an invalid payload');
      }

      const parsed = parseOverpassCablesPayload(json, {
        simulated: false,
        timestampIso: ts,
        maxCables,
      });
      if (parsed.features.length === 0) {
        throw new Error('Overpass API returned zero valid submarine cable ways');
      }

      cachedFeatures = parsed.features;
      cacheExpiresAt = now() + pollIntervalMs;
      backoffUntilMs = 0;
      consecutiveFailures = 0;
      lastSummary = {
        displayed: parsed.features.length,
        total: parsed.totalCables,
        ways: parsed.totalWays,
      };
      health = {
        status: 'ok',
        lastUpdated: ts,
        entityCount: cachedFeatures.length,
        message: formatHealthMessage('ok'),
      };
      clearRetryTimer();
      writeDiskCache(elements, ctx);
      emitUpdate(false);
      return cachedFeatures;
    } catch (err) {
      if (disposed) return cachedFeatures;
      const message = err instanceof Error ? err.message : String(err);
      ctx.logger.warn('OSM submarine cables live fetch failed', {
        providerId: PROVIDER_ID,
        error: message,
      });
      // Serve expired disk cache as `degraded` if in-memory cache is empty (D3, I1)
      if (cachedFeatures.length === 0) {
        seedFromDiskCache(ctx, true);
      }
      const status: ProviderHealth['status'] =
        cachedFeatures.length > 0 ? 'degraded' : 'offline';
      health = {
        status,
        lastUpdated: health.lastUpdated,
        entityCount: cachedFeatures.length,
        message: formatHealthMessage(status, `Upstream unavailable: ${message}`),
      };
      cacheExpiresAt = now() + Math.min(pollIntervalMs, retryDelayMs);
      // Exponential backoff capped at 30 min for persistent non-429 failures (12.3 optional)
      if (backoffUntilMs <= now()) {
        consecutiveFailures += 1;
        const expDelay = Math.min(
          RATE_LIMIT_BACKOFF_MS,
          defaultTransientRetryMs * Math.pow(2, consecutiveFailures - 1),
        );
        retryDelayMs = Math.max(retryDelayMs, expDelay);
      }
      scheduleRetry(retryDelayMs, ctx);
      emitUpdate(false);
      return cachedFeatures;
    }
  }

  async function refresh(
    ctx: ProviderContext,
    force = false,
  ): Promise<GeoEntityFeature<SubmarineCableMetadata>[]> {
    const modeMatches = lastModeDemo === ctx.demoMode;
    if (!force && modeMatches && cacheExpiresAt > 0 && now() < cacheExpiresAt) {
      return cachedFeatures;
    }
    if (inFlight && modeMatches) return inFlight;

    lastModeDemo = ctx.demoMode;
    if (ctx.demoMode) {
      clearRetryTimer();
      const features = loadDemoData();
      emitUpdate(false);
      return features;
    }

    const promise = fetchLiveOnce(ctx).finally(() => {
      if (inFlight === promise) inFlight = null;
    });
    inFlight = promise;
    return promise;
  }

  function applyQuery(
    features: readonly GeoEntityFeature<SubmarineCableMetadata>[],
    query: ProviderQuery,
  ): EntityCollection<SubmarineCableMetadata> {
    let filtered = applyLayerFilters(features, CABLE_FILTERS, query.filters, query.bbox);
    if (query.limit !== undefined && query.limit > 0) {
      filtered = filtered.slice(0, query.limit);
    }
    return { type: 'FeatureCollection', features: filtered };
  }

  return {
    id: PROVIDER_ID,
    name: 'Submarine Cables (OSM)',
    description:
      'Open-data telecom submarine cables from OpenStreetMap (ODbL 1.0 via Overpass API)',
    category: 'infrastructure',
    transport: 'poll',
    pollIntervalMs,
    attribution: {
      name: OSM_ODBL_CREDIT,
      url: 'https://www.openstreetmap.org/copyright',
      license: 'ODbL 1.0',
    },
    capabilities: {
      supportsBbox: true,
      supportsTrails: false,
      supportsDetailFetch: true,
      supportsDemoMode: true,
      rateLimitPerMin: 1,
    },
    filters: [...CABLE_FILTERS],
    styleHint: {
      color: '#14b8a6',
      icon: 'cable',
      clusterable: false,
      rotateByHeading: false,
      showTrailOnSelect: false,
    },

    async initialize(ctx: ProviderContext): Promise<void> {
      disposed = false;
      abortController = new AbortController();
      lastModeDemo = ctx.demoMode;

      if (ctx.demoMode) {
        loadDemoData();
        return;
      }

      // Non-blocking startup (I2): serve warm or stale disk cache immediately if present,
      // and run Overpass HTTP fetch asynchronously so `/api/health` never stalls on boot.
      const disk = seedFromDiskCache(ctx, true);
      if (disk.loaded && !disk.expired) return;

      health =
        cachedFeatures.length > 0
          ? health
          : {
              status: 'degraded',
              lastUpdated: null,
              entityCount: 0,
              message: `Loading live cables from Overpass… · ${OSM_ODBL_CREDIT}`,
            };
      void refresh(ctx, true);
    },

    async fetchSnapshot(
      query: ProviderQuery,
      ctx: ProviderContext,
    ): Promise<EntityCollection<SubmarineCableMetadata>> {
      const features = await refresh(ctx, false);
      return applyQuery(features, query);
    },

    async subscribe(
      onEvent: (event: ProviderStreamEvent<SubmarineCableMetadata>) => void,
      ctx: ProviderContext,
    ): Promise<() => void> {
      subscribers.add(onEvent);

      if (!pollTimer) {
        pollTimer = setInterval(() => {
          if (disposed) return;
          void refresh(ctx, true);
        }, pollIntervalMs);
        if (typeof pollTimer === 'object' && 'unref' in pollTimer) {
          pollTimer.unref();
        }
      }

      return () => {
        subscribers.delete(onEvent);
        if (subscribers.size === 0 && pollTimer) {
          clearInterval(pollTimer);
          pollTimer = null;
        }
      };
    },

    async fetchEntityDetail(
      entityId: string,
      ctx: ProviderContext,
    ): Promise<GeoEntityFeature<SubmarineCableMetadata> | null> {
      const features = await refresh(ctx, false);
      return features.find((f) => f.properties.id === entityId) ?? null;
    },

    async healthCheck(): Promise<ProviderHealth> {
      return health;
    },

    async dispose(): Promise<void> {
      disposed = true;
      abortController.abort();
      clearRetryTimer();
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      subscribers.clear();
    },
  };
}
