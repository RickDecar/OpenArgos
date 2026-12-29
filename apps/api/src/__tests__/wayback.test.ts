import { describe, expect, it, vi } from 'vitest';
import { waybackCatalogSchema } from '@openargos/shared';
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
