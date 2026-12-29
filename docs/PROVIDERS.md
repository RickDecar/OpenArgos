# Community Provider SDK Guide

OpenArgos uses a decoupled `DataLayerProvider` contract (`packages/shared`) so contributors can add new public OSINT layers (earthquakes, wildfires, TLE satellites, submarine cables, maritime advisories, etc.) **without modifying any frontend code**.

The frontend automatically renders icons, live entity counters, declarative filters, entity inspection cards, and GeoJSON exports from each provider's `LayerDescriptor`.

---

## Quick Start: Creating a Polling Provider

Use `createPollingProvider` and `createPointEntityFeature` from `@openargos/shared`. See the built-in reference plugin at [`apps/api/src/providers/earthquakes/usgs.provider.ts`](../apps/api/src/providers/earthquakes/usgs.provider.ts) for a complete working example.

```ts
import {
  createPointEntityFeature,
  createPollingProvider,
  type DataLayerProvider,
} from '@openargos/shared';

export interface MyMetadata extends Record<string, unknown> {
  severity: number;
}

export function createMyFeedProvider(): DataLayerProvider<MyMetadata> {
  return createPollingProvider<MyMetadata>({
    id: 'my-open-feed', // lowercase kebab-case (2-48 chars)
    name: 'My Public Feed',
    description: 'Short description shown in LayerPanel',
    category: 'hazards', // aviation | maritime | cameras | space | hazards | infrastructure | custom
    pollIntervalMs: 60_000,
    attribution: {
      name: 'Upstream Public Agency',
      url: 'https://example.org/open-data',
      license: 'CC0-1.0 / Public Domain',
    },
    filters: [
      {
        id: 'minSeverity',
        label: 'Min Severity',
        type: 'range',
        field: 'metadata.severity',
        operator: 'gte',
        min: 0,
        max: 10,
        step: 1,
      },
    ],
    styleHint: {
      color: '#f43f5e',
      icon: 'hazard', // plane | ship | camera | satellite | hazard | dot
    },
    async fetchDemo() {
      return [
        createPointEntityFeature({
          id: 'demo-1',
          providerId: 'my-open-feed',
          category: 'hazards',
          label: '[DEMO] Simulated Event',
          lon: -3.7038,
          lat: 40.4168,
          timestamp: Date.now(),
          sourceAttribution: 'OpenArgos Simulated Fixture (DEMO_MODE)',
          metadata: { severity: 5, simulated: true },
        }),
      ].filter((f) => f !== null);
    },
    async fetchLive(ctx) {
      const signal = ctx.signal
        ? AbortSignal.any([ctx.signal, AbortSignal.timeout(8_000)])
        : AbortSignal.timeout(8_000);
      const res = await fetch('https://example.org/feed.geojson', { signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const payload: unknown = await res.json();
      // Normalize the full feed snapshot; the SDK caches it and applies bbox/filters per query.
      return normalizePayload(payload);
    },
  });
}
```

### What `createPollingProvider` Gives You Automatically

- **Schema & metadata validation:** Rejects invalid IDs, malformed URLs, and missing license/attribution at startup.
- **Zero-key `DEMO_MODE=true` support:** Never touches the network when `ctx.demoMode` is `true`.
- **TTL caching, in-flight deduplication & failure backoff:** Caches the full feed snapshot for `pollIntervalMs`, coalesces concurrent cold-cache requests into a single upstream fetch, preserves the last known snapshot (`degraded`) if the upstream fails, and backs off even on empty caches to prevent retry storms.
- **Runtime GeoJSON sanitization:** Validates every emitted feature against `geoEntityFeatureSchema` and safely drops malformed records with a warning log.
- **Shared filtering & detail lookup:** Applies `bbox` (including antimeridian wrap), declarative `filters`, `limit`, and `fetchEntityDetail(entityId)` locally against the cached snapshot. Providers requiring server-side bbox pagination should implement `DataLayerProvider` directly (see `AdsbAviationProvider`).
- **Clean lifecycle:** Unrefs polling intervals and clears timers in `dispose()`.

---

## Registration

Register your provider in `registerCommunityProviders` inside [`apps/api/src/providers/registry.ts`](../apps/api/src/providers/registry.ts):

```ts
export function registerCommunityProviders(registry: ProviderRegistry): void {
  registry.register(createUsgsEarthquakesProvider());
  registry.register(createMyFeedProvider());
}
```

No React or MapLibre changes are required—the BFF broadcasts the new `LayerDescriptor` automatically over `/api/layers` and WebSocket `/ws`.

---

## Contribution Checklist

Before opening a Pull Request for a new provider:

1. **Public & Open Data Only:** Confirm the source is public, openly licensed, and does not bypass authentication, paywalls, or rate limits.
2. **Explicit Attribution & License:** Populate `attribution.name`, `attribution.url`, `attribution.license`, and per-feature `sourceAttribution`.
3. **SSRF & Timeout Safety:** Never fetch arbitrary user-supplied URLs. Use `AbortSignal.timeout(...)` on all upstream calls, and use `assertSafePublicUrl` / `fetchPinnedHttpsMedia` (`apps/api/src/security/ssrf.ts`) for any media proxy.
4. **Offline `DEMO_MODE=true` Fixtures:** Provide realistic deterministic fixtures so `DEMO_MODE=true pnpm dev` works without network access or API keys.
5. **Offline Vitest Tests:** Add unit tests in `apps/api/src/__tests__/` covering:
   - Normalization of recorded upstream fixtures
   - Malformed / missing / out-of-range payload rejection
   - `DEMO_MODE=true` zero-network execution
   - HTTP error & timeout graceful degradation
   - Declarative filter evaluation
6. **Clean Gate:** Run `pnpm clean && pnpm format:check && pnpm lint && pnpm typecheck && pnpm test && pnpm build`.
