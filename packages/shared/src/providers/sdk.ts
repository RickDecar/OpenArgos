import type { Point } from 'geojson';
import {
  entityCollectionSchema,
  geoEntityFeatureSchema,
  layerCategorySchema,
  layerFilterDefinitionSchema,
  layerStyleHintSchema,
  providerAttributionSchema,
  providerCapabilitiesSchema,
  type EntityCollection,
  type GeoEntityFeature,
  type LayerCategory,
  type LayerFilterDefinition,
  type LayerStyleHint,
  type ProviderAttribution,
  type ProviderCapabilities,
  type ProviderHealth,
} from '../schemas/entity.js';
import type {
  DataLayerProvider,
  ProviderContext,
  ProviderQuery,
  ProviderStreamEvent,
} from './contract.js';
import { applyLayerFilters } from '../utils/filters.js';

/** Input parameters for building a validated WGS84 point entity feature. */
export interface PointEntityInput<
  TMetadata extends Record<string, unknown> = Record<string, unknown>,
> {
  id: string;
  providerId: string;
  category: LayerCategory;
  label: string;
  lon: number;
  lat: number;
  timestamp: string | Date | number;
  sourceAttribution: string;
  metadata: TMetadata;
  headingDeg?: number;
  speedKnots?: number;
  altitudeMeters?: number;
  status?: 'active' | 'stale' | 'alert';
}

function toIsoUtc(value: string | Date | number): string | null {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/**
 * Builds and validates a normalized WGS84 Point `GeoEntityFeature`.
 * Returns `null` if coordinates are out of range, timestamp is invalid, or schema validation fails.
 */
export function createPointEntityFeature<
  TMetadata extends Record<string, unknown> = Record<string, unknown>,
>(input: PointEntityInput<TMetadata>): GeoEntityFeature<TMetadata, Point> | null {
  if (
    !Number.isFinite(input.lon) ||
    !Number.isFinite(input.lat) ||
    input.lon < -180 ||
    input.lon > 180 ||
    input.lat < -90 ||
    input.lat > 90
  ) {
    return null;
  }

  const timestamp = toIsoUtc(input.timestamp);
  if (!timestamp) return null;

  const candidate = {
    type: 'Feature' as const,
    id: input.id,
    geometry: {
      type: 'Point' as const,
      coordinates: [input.lon, input.lat] as [number, number],
    },
    properties: {
      id: input.id,
      providerId: input.providerId,
      category: input.category,
      label: input.label.trim(),
      timestamp,
      sourceAttribution: input.sourceAttribution,
      metadata: input.metadata,
      ...(input.headingDeg !== undefined ? { headingDeg: input.headingDeg } : {}),
      ...(input.speedKnots !== undefined ? { speedKnots: input.speedKnots } : {}),
      ...(input.altitudeMeters !== undefined
        ? { altitudeMeters: input.altitudeMeters }
        : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
    },
  };

  const parsed = geoEntityFeatureSchema.safeParse(candidate);
  if (!parsed.success) return null;

  return parsed.data as GeoEntityFeature<TMetadata, Point>;
}

/** Validates an entire `EntityCollection` against OpenArgos shared GeoJSON schemas. */
export function validateEntityCollection<
  TMetadata extends Record<string, unknown> = Record<string, unknown>,
>(collection: unknown): EntityCollection<TMetadata> {
  return entityCollectionSchema.parse(collection) as EntityCollection<TMetadata>;
}

/**
 * Thrown by a `PollingProviderConfig.fetchLive` callback when previously cached data
 * has aged past its validity window and must be cleared instead of served as degraded.
 */
export class StaleDataExpiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StaleDataExpiredError';
  }
}

/**
 * Declarative configuration accepted by `createPollingProvider`.
 * Both `fetchLive` and `fetchDemo` fetch the full feed snapshot (not query-specific slices);
 * the SDK caches that snapshot with in-flight deduplication and failure backoff, then applies
 * `bbox`, declarative `filters`, and `limit` deterministically per `fetchSnapshot(query)` call.
 */
export interface PollingProviderConfig<
  TMetadata extends Record<string, unknown> = Record<string, unknown>,
> {
  id: string;
  name: string;
  description: string;
  category: LayerCategory;
  pollIntervalMs: number;
  attribution: ProviderAttribution;
  capabilities?: Partial<ProviderCapabilities>;
  filters?: readonly LayerFilterDefinition[];
  styleHint: LayerStyleHint;
  /** Live upstream fetcher returning the full normalized feed snapshot. */
  fetchLive: (ctx: ProviderContext) => Promise<GeoEntityFeature<TMetadata>[]>;
  /** Offline / zero-key demo data generator used when `ctx.demoMode === true`. */
  fetchDemo: (
    ctx: ProviderContext,
  ) => Promise<GeoEntityFeature<TMetadata>[]> | GeoEntityFeature<TMetadata>[];
  /** Optional custom clock for deterministic tests. */
  now?: () => number;
}

/**
 * Community Provider SDK factory for polling-based public OSINT layers.
 * Validates metadata at construction time, deduplicates concurrent in-flight fetches,
 * enforces TTL caching and failure backoff even on empty cache, filters invalid records via Zod,
 * applies shared bbox/declarative filters per query, and manages polling timers cleanly.
 */
export function createPollingProvider<
  TMetadata extends Record<string, unknown> = Record<string, unknown>,
>(config: PollingProviderConfig<TMetadata>): DataLayerProvider<TMetadata> {
  if (!/^[a-z0-9][a-z0-9-]{1,47}$/.test(config.id)) {
    throw new Error(
      `Invalid provider id "${config.id}": expected lowercase kebab-case (2-48 chars).`,
    );
  }
  if (!Number.isInteger(config.pollIntervalMs) || config.pollIntervalMs < 1_000) {
    throw new Error('pollIntervalMs must be an integer >= 1000 ms.');
  }

  const category = layerCategorySchema.parse(config.category);
  const attribution = providerAttributionSchema.parse(config.attribution);
  const styleHint = layerStyleHintSchema.parse(config.styleHint);
  const filters = layerFilterDefinitionSchema.array().parse(config.filters ?? []);
  const capabilities = providerCapabilitiesSchema.parse({
    supportsBbox: true,
    supportsTrails: false,
    supportsDetailFetch: true,
    supportsDemoMode: true,
    ...config.capabilities,
  });

  const now = config.now ?? (() => Date.now());
  const subscribers = new Set<(event: ProviderStreamEvent<TMetadata>) => void>();

  let cachedFeatures: GeoEntityFeature<TMetadata>[] = [];
  let cacheExpiresAt = 0;
  let lastModeDemo: boolean | null = null;
  let inFlight: Promise<GeoEntityFeature<TMetadata>[]> | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let health: ProviderHealth = {
    status: 'offline',
    lastUpdated: null,
    entityCount: 0,
    message: 'Not initialized',
  };

  function sanitizeFeatures(
    raw: readonly GeoEntityFeature<TMetadata>[],
    ctx: ProviderContext,
  ): GeoEntityFeature<TMetadata>[] {
    const valid: GeoEntityFeature<TMetadata>[] = [];
    let dropped = 0;
    for (const item of raw) {
      const parsed = geoEntityFeatureSchema.safeParse(item);
      if (parsed.success) {
        valid.push(parsed.data as GeoEntityFeature<TMetadata>);
      } else {
        dropped += 1;
      }
    }
    if (dropped > 0) {
      ctx.logger.warn('Dropped malformed features from provider payload', {
        providerId: config.id,
        dropped,
      });
    }
    return valid;
  }

  function applyQuery(
    features: readonly GeoEntityFeature<TMetadata>[],
    query: ProviderQuery,
  ): EntityCollection<TMetadata> {
    let filtered = applyLayerFilters(features, filters, query.filters, query.bbox);
    if (query.limit !== undefined && query.limit > 0) {
      filtered = filtered.slice(0, query.limit);
    }
    return { type: 'FeatureCollection', features: filtered };
  }

  async function runFetch(ctx: ProviderContext): Promise<GeoEntityFeature<TMetadata>[]> {
    lastModeDemo = ctx.demoMode;
    if (ctx.demoMode) {
      try {
        const demoRaw = await config.fetchDemo(ctx);
        cachedFeatures = sanitizeFeatures(demoRaw, ctx);
        cacheExpiresAt = now() + config.pollIntervalMs;
        health = {
          status: 'demo',
          lastUpdated: new Date(now()).toISOString(),
          entityCount: cachedFeatures.length,
          message: `Demo fixture active (${cachedFeatures.length} features)`,
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        ctx.logger.warn('Provider demo fetch failed', {
          providerId: config.id,
          error: message,
        });
        health = {
          status: cachedFeatures.length > 0 ? 'degraded' : 'offline',
          lastUpdated: health.lastUpdated,
          entityCount: cachedFeatures.length,
          message: `Demo generator failed: ${message}`,
        };
        cacheExpiresAt = now() + Math.min(config.pollIntervalMs, 30_000);
      }
      return cachedFeatures;
    }

    try {
      const liveRaw = await config.fetchLive(ctx);
      cachedFeatures = sanitizeFeatures(liveRaw, ctx);
      cacheExpiresAt = now() + config.pollIntervalMs;
      health = {
        status: 'ok',
        lastUpdated: new Date(now()).toISOString(),
        entityCount: cachedFeatures.length,
        message: `Live feed active (${attribution.name})`,
      };
      return cachedFeatures;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (err instanceof StaleDataExpiredError) {
        cachedFeatures = [];
      }
      ctx.logger.warn('Provider live fetch failed', {
        providerId: config.id,
        error: message,
      });
      health = {
        status: cachedFeatures.length > 0 ? 'degraded' : 'offline',
        lastUpdated: health.lastUpdated,
        entityCount: cachedFeatures.length,
        message: `Upstream unavailable: ${message}`,
      };
      // Enforce failure backoff even when cachedFeatures is empty (prevents retry storms)
      cacheExpiresAt = now() + Math.min(config.pollIntervalMs, 30_000);
      return cachedFeatures;
    }
  }

  async function refresh(
    ctx: ProviderContext,
    force = false,
  ): Promise<GeoEntityFeature<TMetadata>[]> {
    const modeMatches = lastModeDemo === ctx.demoMode;
    if (!force && modeMatches && cacheExpiresAt > 0 && now() < cacheExpiresAt) {
      return cachedFeatures;
    }

    // Coalesce concurrent requests when operating in the same mode
    if (inFlight && modeMatches) {
      return inFlight;
    }

    const promise = runFetch(ctx).finally(() => {
      if (inFlight === promise) {
        inFlight = null;
      }
    });
    inFlight = promise;
    return promise;
  }

  function emit(event: ProviderStreamEvent<TMetadata>): void {
    for (const listener of subscribers) {
      listener(event);
    }
  }

  return {
    id: config.id,
    name: config.name,
    description: config.description,
    category,
    transport: 'poll',
    pollIntervalMs: config.pollIntervalMs,
    attribution,
    capabilities,
    filters,
    styleHint,

    async initialize(ctx: ProviderContext): Promise<void> {
      await refresh(ctx, true);
    },

    async fetchSnapshot(
      query: ProviderQuery,
      ctx: ProviderContext,
    ): Promise<EntityCollection<TMetadata>> {
      const features = await refresh(ctx, false);
      return applyQuery(features, query);
    },

    async subscribe(
      onEvent: (event: ProviderStreamEvent<TMetadata>) => void,
      ctx: ProviderContext,
    ): Promise<() => void> {
      subscribers.add(onEvent);

      if (!timer) {
        timer = setInterval(() => {
          void refresh(ctx, true)
            .then((features) => {
              emit({ type: 'snapshot', data: { type: 'FeatureCollection', features } });
              emit({ type: 'health', health });
            })
            .catch((err: unknown) => {
              ctx.logger.error('Provider polling tick error', {
                providerId: config.id,
                error: err instanceof Error ? err.message : String(err),
              });
            });
        }, config.pollIntervalMs);
        if (typeof timer === 'object' && 'unref' in timer) {
          timer.unref();
        }
      }

      return () => {
        subscribers.delete(onEvent);
        if (subscribers.size === 0 && timer) {
          clearInterval(timer);
          timer = null;
        }
      };
    },

    async fetchEntityDetail(
      entityId: string,
      ctx: ProviderContext,
    ): Promise<GeoEntityFeature<TMetadata> | null> {
      const features = await refresh(ctx, false);
      return features.find((f) => f.properties.id === entityId) ?? null;
    },

    async healthCheck(): Promise<ProviderHealth> {
      return health;
    },

    async dispose(): Promise<void> {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      subscribers.clear();
    },
  };
}
