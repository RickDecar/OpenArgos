import { describe, expect, it, vi } from 'vitest';
import {
  StaleDataExpiredError,
  createPointEntityFeature,
  createPollingProvider,
  validateEntityCollection,
} from '../providers/sdk.js';
import type { ProviderContext } from '../providers/contract.js';

const silentLogger = { info: () => {}, warn: () => {}, error: () => {} };

describe('OpenArgos Community Provider SDK', () => {
  it('builds validated WGS84 point features and rejects invalid coords or timestamps', () => {
    const valid = createPointEntityFeature({
      id: 'item-1',
      providerId: 'sample-feed',
      category: 'hazards',
      label: '  Sample Event  ',
      lon: -3.7038,
      lat: 40.4168,
      timestamp: 1_700_000_000_000,
      sourceAttribution: 'Open Sample (CC0)',
      metadata: { severity: 4 },
    });

    expect(valid).not.toBeNull();
    expect(valid?.geometry.coordinates).toEqual([-3.7038, 40.4168]);
    expect(valid?.properties.label).toBe('Sample Event');
    expect(valid?.properties.timestamp).toBe('2023-11-14T22:13:20.000Z');

    expect(
      createPointEntityFeature({
        id: 'bad-lon',
        providerId: 'sample-feed',
        category: 'hazards',
        label: 'Bad',
        lon: 200,
        lat: 40,
        timestamp: Date.now(),
        sourceAttribution: 'Test',
        metadata: {},
      }),
    ).toBeNull();

    expect(
      createPointEntityFeature({
        id: 'bad-time',
        providerId: 'sample-feed',
        category: 'hazards',
        label: 'Bad',
        lon: 0,
        lat: 0,
        timestamp: 'not-a-date',
        sourceAttribution: 'Test',
        metadata: {},
      }),
    ).toBeNull();
  });

  it('validates provider metadata on construction and rejects malformed ids/URLs', () => {
    expect(() =>
      createPollingProvider({
        id: 'Bad ID!',
        name: 'Bad',
        description: 'Invalid id',
        category: 'custom',
        pollIntervalMs: 5_000,
        attribution: { name: 'X', url: 'https://example.org', license: 'MIT' },
        styleHint: { color: '#fff', icon: 'dot' },
        fetchLive: async () => [],
        fetchDemo: () => [],
      }),
    ).toThrow(/Invalid provider id/);

    expect(() =>
      createPollingProvider({
        id: 'valid-id',
        name: 'Bad Attribution',
        description: 'Invalid url',
        category: 'custom',
        pollIntervalMs: 5_000,
        attribution: { name: 'X', url: 'not-a-url', license: 'MIT' },
        styleHint: { color: '#fff', icon: 'dot' },
        fetchLive: async () => [],
        fetchDemo: () => [],
      }),
    ).toThrow();
  });

  it('caches snapshots, filters invalid features, serves distinct bboxes from cache, and degrades gracefully', async () => {
    let clock = 10_000;
    const warn = vi.fn();
    const liveFetcher = vi.fn(async () => {
      const eu = createPointEntityFeature({
        id: 'ok-eu',
        providerId: 'test-sdk',
        category: 'hazards',
        label: 'Europe Hazard',
        lon: 10,
        lat: 45,
        timestamp: clock,
        sourceAttribution: 'Test Source',
        metadata: { score: 8 },
      })!;
      const us = createPointEntityFeature({
        id: 'ok-us',
        providerId: 'test-sdk',
        category: 'hazards',
        label: 'US Hazard',
        lon: -100,
        lat: 40,
        timestamp: clock,
        sourceAttribution: 'Test Source',
        metadata: { score: 4 },
      })!;
      const bad = { type: 'Feature', geometry: { type: 'Point', coordinates: [NaN, 0] } };
      return [eu, us, bad as unknown as typeof eu];
    });

    const provider = createPollingProvider({
      id: 'test-sdk',
      name: 'Test SDK Layer',
      description: 'SDK test provider',
      category: 'hazards',
      pollIntervalMs: 60_000,
      attribution: {
        name: 'Test Source',
        url: 'https://example.org',
        license: 'CC0-1.0',
      },
      filters: [
        {
          id: 'minScore',
          label: 'Min Score',
          type: 'range',
          field: 'metadata.score',
          operator: 'gte',
        },
      ],
      styleHint: { color: '#f43f5e', icon: 'hazard' },
      fetchLive: liveFetcher,
      fetchDemo: () => [
        createPointEntityFeature({
          id: 'demo-1',
          providerId: 'test-sdk',
          category: 'hazards',
          label: '[DEMO] Hazard',
          lon: 1,
          lat: 2,
          timestamp: clock,
          sourceAttribution: 'OpenArgos Demo Fixture',
          metadata: { score: 5 },
        })!,
      ],
      now: () => clock,
    });

    const liveCtx: ProviderContext = {
      demoMode: false,
      logger: { ...silentLogger, warn },
    };
    const first = validateEntityCollection(await provider.fetchSnapshot({}, liveCtx));
    expect(first.features).toHaveLength(2);
    expect(warn).toHaveBeenCalledTimes(1);
    expect((await provider.healthCheck()).status).toBe('ok');

    // Distinct bbox queries reuse the cached full snapshot cleanly (I3)
    const euOnly = await provider.fetchSnapshot({ bbox: [-10, 35, 30, 60] }, liveCtx);
    const usOnly = await provider.fetchSnapshot({ bbox: [-130, 25, -70, 50] }, liveCtx);
    expect(euOnly.features.map((f) => f.properties.id)).toEqual(['ok-eu']);
    expect(usOnly.features.map((f) => f.properties.id)).toEqual(['ok-us']);
    expect(liveFetcher).toHaveBeenCalledTimes(1);

    // Filter + detail lookup
    const filtered = await provider.fetchSnapshot({ filters: { minScore: 9 } }, liveCtx);
    expect(filtered.features).toHaveLength(0);
    expect(await provider.fetchEntityDetail?.('ok-eu', liveCtx)).not.toBeNull();

    // Advance past TTL and simulate upstream failure -> degrades while preserving last good features
    clock += 70_000;
    liveFetcher.mockRejectedValueOnce(new Error('HTTP 503'));
    const degraded = await provider.fetchSnapshot({}, liveCtx);
    expect(degraded.features).toHaveLength(2);
    expect((await provider.healthCheck()).status).toBe('degraded');

    // Throwing StaleDataExpiredError clears cached features and transitions to offline (r1)
    clock += 70_000;
    liveFetcher.mockRejectedValueOnce(
      new StaleDataExpiredError('Cached telemetry expired'),
    );
    const expired = await provider.fetchSnapshot({}, liveCtx);
    expect(expired.features).toEqual([]);
    const expiredHealth = await provider.healthCheck();
    expect(expiredHealth.status).toBe('offline');
    expect(expiredHealth.entityCount).toBe(0);

    // Demo mode never calls liveFetcher
    const demoCtx: ProviderContext = { demoMode: true, logger: silentLogger };
    const demo = await provider.fetchSnapshot({}, demoCtx);
    expect(demo.features[0]?.properties.id).toBe('demo-1');
    expect((await provider.healthCheck()).status).toBe('demo');
    await provider.dispose?.();
  });

  it('enforces failure backoff on empty cache and deduplicates concurrent in-flight fetches (I1, I2, m2)', async () => {
    let clock = 50_000;
    const failingLive = vi.fn(async () => {
      throw new Error('Upstream down from startup');
    });

    const failingProvider = createPollingProvider({
      id: 'failing-sdk',
      name: 'Failing Feed',
      description: 'Tests empty-cache backoff',
      category: 'custom',
      pollIntervalMs: 60_000,
      attribution: { name: 'Test', url: 'https://example.org', license: 'MIT' },
      styleHint: { color: '#fff', icon: 'dot' },
      fetchLive: failingLive,
      fetchDemo: () => {
        throw new Error('Demo boom');
      },
      now: () => clock,
    });

    const liveCtx: ProviderContext = { demoMode: false, logger: silentLogger };
    await failingProvider.initialize?.(liveCtx);
    for (let i = 0; i < 20; i += 1) {
      await failingProvider.fetchSnapshot({}, liveCtx);
    }
    // initialize + 20 fetchSnapshot during backoff window = exactly 1 upstream attempt (I1)
    expect(failingLive).toHaveBeenCalledTimes(1);
    expect((await failingProvider.healthCheck()).status).toBe('offline');

    // Demo failure is caught cleanly without unhandled rejection (m2)
    const demoCtx: ProviderContext = { demoMode: true, logger: silentLogger };
    const demoRes = await failingProvider.fetchSnapshot({}, demoCtx);
    expect(demoRes.features).toEqual([]);
    expect((await failingProvider.healthCheck()).status).toBe('offline');

    // Concurrent cold-cache fetches coalesce into a single in-flight call (I2)
    let resolveSlow!: () => void;
    const slowLive = vi.fn(
      () =>
        new Promise<[]>((resolve) => {
          resolveSlow = () => resolve([]);
        }),
    );
    const coalescingProvider = createPollingProvider({
      id: 'coalesce-sdk',
      name: 'Coalescing Feed',
      description: 'Tests in-flight deduplication and empty-feed caching',
      category: 'custom',
      pollIntervalMs: 60_000,
      attribution: { name: 'Test', url: 'https://example.org', license: 'MIT' },
      styleHint: { color: '#fff', icon: 'dot' },
      fetchLive: slowLive,
      fetchDemo: () => [],
      now: () => clock,
    });

    const pending = Promise.all(
      Array.from({ length: 20 }, () => coalescingProvider.fetchSnapshot({}, liveCtx)),
    );
    resolveSlow();
    await pending;
    expect(slowLive).toHaveBeenCalledTimes(1);

    // Legitimately empty feed is also cached for TTL without refetching (I1)
    await coalescingProvider.fetchSnapshot({}, liveCtx);
    expect(slowLive).toHaveBeenCalledTimes(1);

    clock += 65_000;
    const second = coalescingProvider.fetchSnapshot({}, liveCtx);
    resolveSlow();
    await second;
    expect(slowLive).toHaveBeenCalledTimes(2);
  });
});
