import type {
  BoundingBox,
  EntityCollection,
  FilterValues,
  GeoEntityFeature,
  LayerCategory,
  LayerDescriptor,
  LayerFilterDefinition,
  LayerStyleHint,
  ProviderAttribution,
  ProviderCapabilities,
  ProviderHealth,
  TransportMode,
} from '../schemas/entity.js';

/** Query arguments passed to `DataLayerProvider.fetchSnapshot`. */
export interface ProviderQuery {
  bbox?: BoundingBox;
  filters?: FilterValues;
  limit?: number;
}

/** Structured logger contract injected into providers. */
export interface ProviderLogger {
  info: (msg: string, meta?: Record<string, unknown>) => void;
  warn: (msg: string, meta?: Record<string, unknown>) => void;
  error: (msg: string, meta?: Record<string, unknown>) => void;
}

/** Execution context injected into every `DataLayerProvider` lifecycle call. */
export interface ProviderContext {
  demoMode: boolean;
  signal?: AbortSignal;
  logger: ProviderLogger;
}

/** Streaming events emitted by `DataLayerProvider.subscribe`. */
export type ProviderStreamEvent<
  TMetadata extends Record<string, unknown> = Record<string, unknown>,
> =
  | { type: 'snapshot'; data: EntityCollection<TMetadata> }
  | { type: 'upsert'; features: GeoEntityFeature<TMetadata>[] }
  | { type: 'remove'; entityIds: string[] }
  | { type: 'health'; health: ProviderHealth };

/**
 * Common decoupled contract implemented by every OSINT data provider in OpenArgos.
 * Keeps ingestion independent of React/MapLibre while declaring UI filters and style hints.
 */
export interface DataLayerProvider<
  TMetadata extends Record<string, unknown> = Record<string, unknown>,
> {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly category: LayerCategory;
  readonly transport: TransportMode;
  readonly pollIntervalMs?: number;
  readonly attribution: ProviderAttribution;
  readonly capabilities: ProviderCapabilities;
  readonly filters: readonly LayerFilterDefinition[];
  readonly styleHint: LayerStyleHint;

  /** Optional asynchronous startup hook invoked by `ProviderRegistry.startAll`. */
  initialize?(ctx: ProviderContext): Promise<void>;

  /** Returns a normalized GeoJSON FeatureCollection matching optional bbox/filters. */
  fetchSnapshot(
    query: ProviderQuery,
    ctx: ProviderContext,
  ): Promise<EntityCollection<TMetadata>>;

  /** Optional live push subscription returning an unsubscribe callback. */
  subscribe?(
    onEvent: (event: ProviderStreamEvent<TMetadata>) => void,
    ctx: ProviderContext,
  ): Promise<() => void>;

  /** Optional detail lookup for a single entity by its normalized ID. */
  fetchEntityDetail?(
    entityId: string,
    ctx: ProviderContext,
  ): Promise<GeoEntityFeature<TMetadata> | null>;

  /** Reports current provider operational status and entity count. */
  healthCheck(): Promise<ProviderHealth>;

  /** Optional cleanup hook invoked during graceful shutdown. */
  dispose?(): Promise<void>;
}

/**
 * Serializes a `DataLayerProvider` and its latest `ProviderHealth` into a client-safe `LayerDescriptor`.
 */
export function toLayerDescriptor<TMetadata extends Record<string, unknown>>(
  provider: DataLayerProvider<TMetadata>,
  health: ProviderHealth,
): LayerDescriptor {
  return {
    id: provider.id,
    name: provider.name,
    description: provider.description,
    category: provider.category,
    transport: provider.transport,
    pollIntervalMs: provider.pollIntervalMs,
    attribution: provider.attribution,
    capabilities: provider.capabilities,
    filters: [...provider.filters],
    styleHint: provider.styleHint,
    health,
  };
}
