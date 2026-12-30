import {
  toLayerDescriptor,
  type DataLayerProvider,
  type LayerDescriptor,
  type ProviderContext,
  type ProviderHealth,
  type ProviderStreamEvent,
} from '@openargos/shared';
import { resolveFromMonorepoRoot } from '../config/env.js';
import { createUsgsEarthquakesProvider } from './earthquakes/usgs.provider.js';
import { createCelestrakSatellitesProvider } from './satellites/celestrak.provider.js';
import { createNoaaAuroraProvider } from './spaceweather/aurora.provider.js';
import { createNasaEonetProvider } from './eonet/eonet.provider.js';
import { createOsmSubmarineCablesProvider } from './infrastructure/osm-cables.provider.js';

/** Callback invoked when any registered provider emits a live stream event. */
export type ProviderEventListener = (layerId: string, event: ProviderStreamEvent) => void;

/**
 * Central lifecycle manager and event bus for all registered `DataLayerProvider` instances.
 * Isolates per-provider initialization and health errors so a failing upstream never crashes the BFF.
 */
export class ProviderRegistry {
  private readonly providers = new Map<string, DataLayerProvider>();
  private readonly unsubscribers: Array<() => void> = [];
  private readonly listeners = new Set<ProviderEventListener>();

  constructor(private readonly ctx: ProviderContext) {}

  /** Registers a new `DataLayerProvider`, throwing if its `id` is already taken. */
  register<TMetadata extends Record<string, unknown>>(
    provider: DataLayerProvider<TMetadata>,
  ): void {
    if (this.providers.has(provider.id)) {
      throw new Error(`Provider already registered: ${provider.id}`);
    }
    this.providers.set(provider.id, provider as DataLayerProvider);
  }

  /** Looks up a provider by ID. */
  get(id: string): DataLayerProvider | undefined {
    return this.providers.get(id);
  }

  /** Returns all registered providers in registration order. */
  getAll(): DataLayerProvider[] {
    return Array.from(this.providers.values());
  }

  /** Returns the shared provider execution context. */
  getContext(): ProviderContext {
    return this.ctx;
  }

  /** Subscribes to live stream events across all providers. */
  onEvent(listener: ProviderEventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Collects client-safe `LayerDescriptor` entries, catching individual healthCheck failures. */
  async listDescriptors(): Promise<LayerDescriptor[]> {
    const providers = this.getAll();
    return Promise.all(
      providers.map(async (provider) => {
        let health: ProviderHealth;
        try {
          health = await provider.healthCheck();
        } catch (err) {
          this.ctx.logger.error('Provider healthCheck failed', {
            providerId: provider.id,
            error: err instanceof Error ? err.message : String(err),
          });
          health = {
            status: 'offline',
            lastUpdated: null,
            entityCount: 0,
            message: 'Health check failed',
          };
        }
        return toLayerDescriptor(provider, health);
      }),
    );
  }

  /** Initializes and starts stream subscriptions for all providers with error isolation. */
  async startAll(): Promise<void> {
    for (const provider of this.getAll()) {
      try {
        await provider.initialize?.(this.ctx);
        if (provider.subscribe) {
          const unsub = await provider.subscribe((event) => {
            for (const listener of this.listeners) {
              listener(provider.id, event);
            }
          }, this.ctx);
          this.unsubscribers.push(unsub);
        }
      } catch (err) {
        this.ctx.logger.error('Provider failed to start', {
          providerId: provider.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  /** Unsubscribes all live streams and disposes every provider. */
  async stopAll(): Promise<void> {
    for (const unsub of this.unsubscribers) {
      try {
        unsub();
      } catch (err) {
        this.ctx.logger.error('Error unsubscribing provider', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    this.unsubscribers.length = 0;

    for (const provider of this.getAll()) {
      try {
        await provider.dispose?.();
      } catch (err) {
        this.ctx.logger.error('Error disposing provider', {
          providerId: provider.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }
}

/** Optional runtime settings forwarded to community providers. */
export interface CommunityProviderOptions {
  celestrakCachePath?: string;
  osmCablesCachePath?: string;
}

/**
 * Registers OpenArgos community reference plugins built on the Provider SDK.
 * Contributors can add new open OSINT providers here without touching the frontend.
 */
export function registerCommunityProviders(
  registry: ProviderRegistry,
  options: CommunityProviderOptions = {},
): void {
  registry.register(createUsgsEarthquakesProvider());
  registry.register(
    createCelestrakSatellitesProvider(
      options.celestrakCachePath?.trim()
        ? { cachePath: resolveFromMonorepoRoot(options.celestrakCachePath.trim()) }
        : {},
    ),
  );
  registry.register(createNasaEonetProvider());
  registry.register(createNoaaAuroraProvider());
  registry.register(
    createOsmSubmarineCablesProvider(
      options.osmCablesCachePath?.trim()
        ? { cachePath: resolveFromMonorepoRoot(options.osmCablesCachePath.trim()) }
        : {},
    ),
  );
}
