import { describe, expect, it, vi } from 'vitest';
import { waybackCatalogSchema } from '@openargos/shared';
import { createApp } from '../app.js';
import { loadEnv } from '../config/env.js';
import { ProviderRegistry } from '../providers/registry.js';
import { createWaybackService, parseWaybackConfig } from '../services/wayback.js';

const TILE =
  'https://wayback.maptiles.arcgis.com/arcgis/rest/services/World_Imagery/WMTS/1.0.0/default028mm/MapServer/tile/';

const CONFIG = {
  '10': {
    itemTitle: 'World Imagery (Wayback 2014-02-20)',
    itemURL: `${TILE}10/{level}/{row}/{col}`,
  },
  '20': {
    itemTitle: 'World Imagery (Wayback 2020-06-10)',
    itemURL: `${TILE}20/{level}/{row}/{col}`,
  },
  '30': { itemTitle: 'No date here', itemURL: `${TILE}30/{level}/{row}/{col}` },
  '40': {
    itemTitle: 'World Imagery (Wayback 2021-01-01)',
    itemURL: 'https://evil.example/{level}/{row}/{col}',
  },
};

describe('wayback catalog', () => {
  it('parses newest first, rewrites placeholders and drops bad or foreign entries', () => {
    const releases = parseWaybackConfig(CONFIG);
    expect(releases.map((r) => r.releaseNum)).toEqual([20, 10]);
    expect(releases[0]?.tileUrlTemplate).toBe(`${TILE}20/{z}/{y}/{x}`);
    expect(parseWaybackConfig(null)).toEqual([]);
  });

  it('drops templates without all tile placeholders', () => {
    const broken = {
      '50': { itemTitle: '(Wayback 2022-01-01)', itemURL: `${TILE}50/{level}/{row}` },
    };
    expect(parseWaybackConfig(broken)).toEqual([]);
  });

  it('falls back to the bundled list when Esri times out', async () => {
    const fetchFn = vi.fn(
      (_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('timeout')));
        }),
    );
    const service = createWaybackService({ demoMode: false, fetchFn, timeoutMs: 20 });
    expect((await service.getCatalog()).source).toBe('bundled');
  });

  it('serves the catalog over HTTP with CORS', async () => {
    const registry = new ProviderRegistry({
      demoMode: false,
      logger: { info() {}, warn() {}, error() {} },
    });
    const env = loadEnv({ DEMO_MODE: 'false' });
    const app = createApp(registry, env, {
      waybackFetchFn: async () => new Response(JSON.stringify(CONFIG)),
    });
    const res = await app.request('/api/wayback/releases', {
      headers: { Origin: 'http://localhost:5173' },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
    expect(waybackCatalogSchema.parse(await res.json()).source).toBe('live');
  });

  it('never touches the network in demo mode', async () => {
    const fetchFn = vi.fn();
    const service = createWaybackService({ demoMode: true, fetchFn });
    const catalog = waybackCatalogSchema.parse(await service.getCatalog());
    expect(catalog.source).toBe('bundled');
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('coalesces concurrent requests and caches the live list', async () => {
    const fetchFn = vi.fn(async () => new Response(JSON.stringify(CONFIG)));
    const service = createWaybackService({ demoMode: false, fetchFn });
    const [a, b] = await Promise.all([service.getCatalog(), service.getCatalog()]);
    await service.getCatalog();
    expect(a.source).toBe('live');
    expect(b).toBe(a);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['HTTP error', async () => new Response('', { status: 500 })],
    ['malformed JSON', async () => new Response('<html>')],
    ['empty config', async () => new Response('{}')],
  ])(
    'falls back to the bundled list on %s and does not retry at once',
    async (_n, impl) => {
      const fetchFn = vi.fn(impl);
      const service = createWaybackService({ demoMode: false, fetchFn });
      expect((await service.getCatalog()).source).toBe('bundled');
      await service.getCatalog();
      expect(fetchFn).toHaveBeenCalledTimes(1);
    },
  );
});
