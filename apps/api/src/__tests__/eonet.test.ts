import { describe, expect, it, vi } from 'vitest';
import { APP_USER_AGENT } from '@openargos/shared';
import { loadEnv } from '../config/env.js';
import { createApp } from '../app.js';
import { ProviderRegistry, registerCommunityProviders } from '../providers/registry.js';
import {
  createNasaEonetProvider,
  normalizeEonetEvent,
  parseEonetPayload,
} from '../providers/eonet/eonet.provider.js';

const silentLogger = { info: () => {}, warn: () => {}, error: () => {} };

const RECORDED_EONET_PAYLOAD = {
  title: 'EONET Events',
  events: [
    {
      id: 'EONET_9001',
      title: 'Sierra Wildfire Complex',
      closed: null,
      categories: [{ id: 'wildfires', title: 'Wildfires' }],
      sources: [{ id: 'InciWeb', url: 'https://inciweb.wildfire.gov/incident/9001' }],
      geometry: [
        {
          date: '2026-12-28T10:00:00Z',
          type: 'Point',
          coordinates: [-119.4, 37.7],
          magnitudeValue: 300,
          magnitudeUnit: 'acres',
        },
        {
          date: '2026-12-29T18:00:00Z',
          type: 'Point',
          coordinates: [-119.52, 37.81],
          magnitudeValue: 1450,
          magnitudeUnit: 'acres',
        },
      ],
    },
    {
      id: 'EONET_9002',
      title: 'Antarctic Sea Ice Shelf Fracture',
      closed: null,
      categories: [{ id: 'seaLakeIce', title: 'Sea and Lake Ice' }],
      sources: [{ id: 'NSIDC', url: 'http://insecure.example/ignore-me' }],
      geometry: [
        {
          date: '2026-12-29T12:00:00Z',
          type: 'Polygon',
          coordinates: [
            [
              [-60, -64],
              [-58, -64],
              [-58, -62],
              [-60, -62],
              [-60, -64],
            ],
          ],
        },
      ],
    },
    // Malformed entries that must be dropped silently
    {
      id: '',
      title: 'Missing id',
      categories: [{ id: 'floods', title: 'Floods' }],
      geometry: [],
    },
    {
      id: 'EONET_BAD_COORD',
      title: 'Out of range',
      categories: [{ id: 'wildfires', title: 'Wildfires' }],
      geometry: [{ date: '2026-12-29T10:00:00Z', type: 'Point', coordinates: [250, 95] }],
    },
    {
      id: 'EONET_BAD_DATE',
      title: 'Bad timestamp',
      categories: [{ id: 'wildfires', title: 'Wildfires' }],
      geometry: [{ date: 'not-a-real-date', type: 'Point', coordinates: [10, 40] }],
    },
  ],
};

describe('NASA EONET natural events provider', () => {
  it('normalizes Point (picking latest observation) and Polygon centroid geometries while dropping malformed entries', () => {
    const features = parseEonetPayload(RECORDED_EONET_PAYLOAD, { simulated: false });
    expect(features).toHaveLength(2);

    const fire = features[0]!;
    expect(fire.properties.id).toBe('eonet-EONET_9001');
    expect(fire.properties.status).toBe('alert');
    expect(fire.geometry).toEqual({ type: 'Point', coordinates: [-119.52, 37.81] });
    expect(fire.properties.timestamp).toBe('2026-12-29T18:00:00.000Z');
    expect(fire.properties.metadata.magnitudeValue).toBe(1450);
    expect(fire.properties.metadata.observationCount).toBe(2);
    expect(fire.properties.metadata.sourceUrl).toBe(
      'https://inciweb.wildfire.gov/incident/9001',
    );
    expect(fire.properties.metadata.simulated).toBe(false);

    const ice = features[1]!;
    expect(ice.properties.id).toBe('eonet-EONET_9002');
    expect(ice.properties.status).toBe('active');
    expect(ice.properties.metadata.categoryId).toBe('seaLakeIce');
    // Only https:// URLs are forwarded
    expect(ice.properties.metadata.sourceUrl).toBeUndefined();
    expect(ice.geometry.type).toBe('Point');
    if (ice.geometry.type === 'Point') {
      const [lon, lat] = ice.geometry.coordinates;
      expect(lon).toBeGreaterThanOrEqual(-60);
      expect(lon).toBeLessThanOrEqual(-58);
      expect(lat).toBeGreaterThanOrEqual(-64);
      expect(lat).toBeLessThanOrEqual(-62);
    }

    expect(normalizeEonetEvent(null)).toBeNull();
    expect(parseEonetPayload({ invalid: true })).toEqual([]);
  });

  it('rejects null/string coordinates, unwraps antimeridian Polygon centroids, and validates each geometry entry independently (I3, m5)', () => {
    // [null, null] and ["", ""] must NEVER coerce to [0, 0]
    expect(
      normalizeEonetEvent({
        id: 'EONET_NULL',
        title: 'Null coords',
        categories: [{ id: 'wildfires', title: 'Wildfires' }],
        geometry: [
          { date: '2026-12-29T10:00:00Z', type: 'Point', coordinates: [null, null] },
          { date: '2026-12-29T11:00:00Z', type: 'Point', coordinates: ['', ''] },
        ],
      }),
    ).toBeNull();

    // Polygon crossing the antimeridian (179 / -179) must average at ±180°, NOT 0°
    const antiPoly = normalizeEonetEvent({
      id: 'EONET_ANTI',
      title: 'Pacific Antimeridian Event',
      categories: [{ id: 'severeStorms', title: 'Severe Storms' }],
      geometry: [
        {
          date: '2026-12-29T12:00:00Z',
          type: 'Polygon',
          coordinates: [
            [
              [179, 10],
              [-179, 10],
              [-179, 12],
              [179, 12],
              [179, 10],
            ],
          ],
        },
      ],
    });
    expect(antiPoly).not.toBeNull();
    if (antiPoly?.geometry.type === 'Point') {
      const [lon, lat] = antiPoly.geometry.coordinates;
      expect(Math.abs(lon!)).toBe(180);
      expect(lat).toBe(11);
    }

    // Unsupported geometry entry or string magnitudeValue must not drop valid sibling Point observations
    const partial = normalizeEonetEvent({
      id: 'EONET_MIXED_GEOM',
      title: 'Mixed geometry event',
      categories: [{ id: 'volcanoes', title: 'Volcanoes' }],
      geometry: [
        {
          date: '2026-12-29T08:00:00Z',
          type: 'LineString',
          coordinates: [
            [10, 20],
            [11, 21],
          ],
        },
        {
          date: '2026-12-29T09:00:00Z',
          type: 'Point',
          coordinates: [14.99, 37.75],
          magnitudeValue: 'N/A',
          magnitudeUnit: null,
        },
      ],
    });
    expect(partial).not.toBeNull();
    expect(partial?.geometry).toEqual({ type: 'Point', coordinates: [14.99, 37.75] });
    expect(partial?.properties.metadata.magnitudeValue).toBeUndefined();
    expect(partial?.properties.metadata.observationCount).toBe(1);
  });

  it('operates offline in DEMO_MODE with honest [DEMO] labels and no fake external URLs', async () => {
    const fetchSpy = vi.fn();
    const provider = createNasaEonetProvider({ fetchFn: fetchSpy });
    const ctx = { demoMode: true, logger: silentLogger };

    await provider.initialize!(ctx);
    const snap = await provider.fetchSnapshot({}, ctx);

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(snap.features.length).toBe(8);
    for (const f of snap.features) {
      expect(f.properties.label.startsWith('[DEMO] ')).toBe(true);
      expect(f.properties.sourceAttribution).toContain('DEMO_MODE');
      expect(f.properties.sourceAttribution).not.toContain('NASA');
      expect(f.properties.metadata.simulated).toBe(true);
      expect(f.properties.metadata.sourceUrl).toBeUndefined();
    }

    const wildfires = await provider.fetchSnapshot(
      { filters: { eventType: 'wildfires' } },
      ctx,
    );
    expect(wildfires.features.length).toBe(2);
    expect(
      wildfires.features.every((f) => f.properties.metadata.categoryId === 'wildfires'),
    ).toBe(true);

    const etna = await provider.fetchSnapshot({ filters: { search: 'Etna' } }, ctx);
    expect(etna.features).toHaveLength(1);

    expect((await provider.healthCheck()).status).toBe('demo');
    await provider.dispose!();
  });

  it('fetches live EONET data with User-Agent and degrades gracefully on HTTP 500 or timeout', async () => {
    let clock = 1_767_000_000_000;
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify(RECORDED_EONET_PAYLOAD), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(new Response('Service Unavailable', { status: 503 }));

    const provider = createNasaEonetProvider({
      fetchFn: fetchMock,
      now: () => clock,
      timeoutMs: 200,
    });
    const ctx = { demoMode: false, logger: silentLogger };

    const first = await provider.fetchSnapshot({}, ctx);
    expect(first.features).toHaveLength(2);
    expect((await provider.healthCheck()).status).toBe('ok');
    expect(fetchMock.mock.calls[0]?.[1]?.headers).toMatchObject({
      'User-Agent': APP_USER_AGENT,
    });

    // Cached within 5-minute TTL
    const cached = await provider.fetchSnapshot({}, ctx);
    expect(cached.features).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // After TTL expires, HTTP 503 degrades gracefully while preserving last known features
    clock += 305_000;
    const degraded = await provider.fetchSnapshot({}, ctx);
    expect(degraded.features).toHaveLength(2);
    expect((await provider.healthCheck()).status).toBe('degraded');
    await provider.dispose!();
  });

  it('is registered in registerCommunityProviders and served over REST', async () => {
    const registry = new ProviderRegistry({ demoMode: true, logger: silentLogger });
    registerCommunityProviders(registry);
    await registry.startAll();

    const app = createApp(registry, loadEnv({ DEMO_MODE: 'true' }));
    const layersRes = await app.request('/api/layers');
    expect(layersRes.status).toBe(200);
    const layersBody = (await layersRes.json()) as { layers: Array<{ id: string }> };
    expect(layersBody.layers.map((l) => l.id)).toContain('nasa-eonet-events');

    const snapRes = await app.request(
      '/api/layers/nasa-eonet-events/snapshot?eventType=volcanoes',
    );
    expect(snapRes.status).toBe(200);
    const snapBody = (await snapRes.json()) as {
      data: { features: Array<{ properties: { metadata: { categoryId: string } } }> };
    };
    expect(snapBody.data.features.length).toBe(2);
    expect(
      snapBody.data.features.every(
        (f) => f.properties.metadata.categoryId === 'volcanoes',
      ),
    ).toBe(true);

    await registry.stopAll();
  });
});
