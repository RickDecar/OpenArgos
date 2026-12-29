import { describe, expect, it, vi } from 'vitest';
import { entityCollectionSchema } from '@openargos/shared';
import { createApp } from '../app.js';
import { loadEnv } from '../config/env.js';
import { ProviderRegistry, registerCommunityProviders } from '../providers/registry.js';
import {
  createUsgsEarthquakesProvider,
  normalizeUsgsFeature,
  parseUsgsFeedPayload,
} from '../providers/earthquakes/usgs.provider.js';

const silentLogger = { info: () => {}, warn: () => {}, error: () => {} };

const RECORDED_USGS_FIXTURE = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      id: 'nc75485581',
      geometry: {
        type: 'Point',
        coordinates: [-122.8155, 38.818, 2.12],
      },
      properties: {
        mag: 4.7,
        place: '7 km NW of The Geysers, CA',
        time: 1_767_000_000_000,
        url: 'https://earthquake.usgs.gov/earthquakes/eventpage/nc75485581',
        felt: 15,
        alert: 'green',
        status: 'reviewed',
        tsunami: 0,
        sig: 340,
        magType: 'mw',
        title: 'M 4.7 - 7 km NW of The Geysers, CA',
      },
    },
    {
      type: 'Feature',
      id: 'us7000tsunami',
      geometry: {
        type: 'Point',
        coordinates: [142.37, 38.32, 34.5],
      },
      properties: {
        mag: 6.4,
        place: 'Off the east coast of Honshu, Japan',
        time: 1_767_001_000_000,
        url: 'https://earthquake.usgs.gov/earthquakes/eventpage/us7000tsunami',
        felt: 210,
        alert: 'yellow',
        status: 'reviewed',
        tsunami: 1,
        sig: 710,
        magType: 'mww',
        title: 'M 6.4 - Off the east coast of Honshu, Japan',
      },
    },
    // Malformed entries that must be dropped safely
    {
      type: 'Feature',
      id: 'bad-coords',
      geometry: { type: 'Point', coordinates: [999, 120, 5] },
      properties: { mag: 3.0, place: 'Invalid', time: 1_767_000_000_000 },
    },
    {
      type: 'Feature',
      id: 'missing-mag',
      geometry: { type: 'Point', coordinates: [10, 20, 5] },
      properties: { mag: null, place: 'No mag', time: 1_767_000_000_000 },
    },
    { type: 'Broken', id: '' },
  ],
};

describe('USGS Earthquakes reference community plugin', () => {
  it('normalizes recorded USGS GeoJSON fixtures and drops malformed payloads', () => {
    const parsed = parseUsgsFeedPayload(RECORDED_USGS_FIXTURE);
    expect(parsed).toHaveLength(2);
    // Sorted strongest first
    expect(parsed[0]?.properties.id).toBe('eq-us7000tsunami');
    expect(parsed[0]?.properties.status).toBe('alert');
    expect(parsed[0]?.properties.metadata.tsunami).toBe(true);
    expect(parsed[0]?.properties.metadata.magnitude).toBe(6.4);
    expect(parsed[0]?.properties.sourceAttribution).toContain('USGS');

    expect(parsed[1]?.properties.id).toBe('eq-nc75485581');
    expect(parsed[1]?.properties.metadata.depthKm).toBe(2.1);

    expect(normalizeUsgsFeature(null)).toBeNull();
    expect(parseUsgsFeedPayload({ broken: true })).toEqual([]);
  });

  it('runs in DEMO_MODE without network access, tags fixtures honestly as simulated, and supports declarative filters', async () => {
    const fetchFn = vi.fn();
    const provider = createUsgsEarthquakesProvider({ fetchFn });
    const ctx = { demoMode: true, logger: silentLogger };

    const all = entityCollectionSchema.parse(await provider.fetchSnapshot({}, ctx));
    expect(all.features.length).toBeGreaterThanOrEqual(5);
    expect(fetchFn).not.toHaveBeenCalled();
    expect((await provider.healthCheck()).status).toBe('demo');
    expect(provider.attribution.license).toContain('Public Domain');

    // B1: Simulated demo earthquakes must NEVER masquerade as live USGS bulletins or fake usgs.gov links
    for (const feat of all.features) {
      expect(feat.properties.label).toContain('[DEMO]');
      expect(feat.properties.sourceAttribution).toMatch(/DEMO|Simulated/i);
      expect(feat.properties.metadata.simulated).toBe(true);
      expect(feat.properties.metadata.eventUrl).toBeUndefined();
    }

    const strong = await provider.fetchSnapshot({ filters: { minMagnitude: 5.5 } }, ctx);
    expect(strong.features.length).toBeGreaterThan(0);
    expect(strong.features.every((f) => f.properties.metadata.magnitude >= 5.5)).toBe(
      true,
    );

    const tsunamiOnly = await provider.fetchSnapshot(
      { filters: { tsunamiOnly: true } },
      ctx,
    );
    expect(tsunamiOnly.features).toHaveLength(1);
    expect(tsunamiOnly.features[0]?.properties.metadata.tsunami).toBe(true);
  });

  it('fetches live USGS GeoJSON, caches within TTL, and degrades safely on HTTP 500 or timeout', async () => {
    let clock = 100_000;
    const fetchFn = vi.fn(
      async () => new Response(JSON.stringify(RECORDED_USGS_FIXTURE)),
    );
    const provider = createUsgsEarthquakesProvider({
      fetchFn,
      timeoutMs: 30,
      now: () => clock,
    });
    const ctx = { demoMode: false, logger: silentLogger };

    const first = await provider.fetchSnapshot({}, ctx);
    expect(first.features).toHaveLength(2);
    expect((await provider.healthCheck()).status).toBe('ok');

    // Cached call
    await provider.fetchSnapshot({}, ctx);
    expect(fetchFn).toHaveBeenCalledTimes(1);

    // Expire cache and trigger HTTP 500 -> degrades gracefully while preserving last snapshot
    clock += 65_000;
    fetchFn.mockResolvedValueOnce(new Response('error', { status: 500 }));
    const degraded = await provider.fetchSnapshot({}, ctx);
    expect(degraded.features).toHaveLength(2);
    expect((await provider.healthCheck()).status).toBe('degraded');

    // Timeout on a fresh provider -> offline with empty list, never throws
    const hangingFetch = vi.fn(
      (_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_res, rej) => {
          init?.signal?.addEventListener('abort', () => rej(new Error('timeout')));
        }),
    );
    const offlineProvider = createUsgsEarthquakesProvider({
      fetchFn: hangingFetch,
      timeoutMs: 20,
    });
    const empty = await offlineProvider.fetchSnapshot({}, ctx);
    expect(empty.features).toHaveLength(0);
    expect((await offlineProvider.healthCheck()).status).toBe('offline');
  });

  it('registers via registerCommunityProviders and serves REST snapshot + entity detail routes', async () => {
    const env = loadEnv({ NODE_ENV: 'test', DEMO_MODE: 'true' });
    const registry = new ProviderRegistry({ demoMode: true, logger: silentLogger });
    registerCommunityProviders(registry);
    await registry.startAll();

    const app = createApp(registry, env);
    const snapRes = await app.request(
      '/api/layers/usgs-earthquakes/snapshot?minMagnitude=5',
    );
    expect(snapRes.status).toBe(200);
    const snapBody = (await snapRes.json()) as {
      data: { features: Array<{ properties: { id: string } }> };
    };
    expect(snapBody.data.features.length).toBeGreaterThan(0);

    const firstId = snapBody.data.features[0]!.properties.id;
    const detailRes = await app.request(
      `/api/layers/usgs-earthquakes/entities/${firstId}`,
    );
    expect(detailRes.status).toBe(200);

    await registry.stopAll();
  });
});
