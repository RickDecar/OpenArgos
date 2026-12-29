import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import type { DataLayerProvider } from '@openargos/shared';
import { createApp } from '../app.js';
import { loadEnv } from '../config/env.js';
import { ProviderRegistry } from '../providers/registry.js';
import { AdsbAviationProvider } from '../providers/opensky/adsb.provider.js';
import { AisMaritimeProvider } from '../providers/ais/ais.provider.js';
import { PublicCamerasProvider } from '../providers/cameras/cameras.provider.js';

const silentLogger = { info: () => {}, warn: () => {}, error: () => {} };

describe('OpenArgos BFF HTTP API', () => {
  let registry: ProviderRegistry;
  let app: ReturnType<typeof createApp>;

  beforeEach(async () => {
    const env = loadEnv({ NODE_ENV: 'test', DEMO_MODE: 'true' });
    registry = new ProviderRegistry({ demoMode: true, logger: silentLogger });
    registry.register(new AdsbAviationProvider());
    registry.register(new AisMaritimeProvider());
    registry.register(new PublicCamerasProvider());
    await registry.startAll();
    app = createApp(registry, env);
  });

  afterEach(async () => {
    await registry.stopAll();
  });

  it('returns health status and all 3 registered demo providers', async () => {
    const res = await app.request('/api/health');
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      status: string;
      demoMode: boolean;
      providers: Array<{ id: string; status: string; entityCount: number }>;
    };
    expect(body.status).toBe('ok');
    expect(body.demoMode).toBe(true);
    expect(body.providers.map((p) => p.id)).toEqual([
      'adsb-aviation',
      'ais-maritime',
      'public-cameras',
    ]);
    expect(body.providers.every((p) => p.status === 'demo')).toBe(true);
  });

  it('still reports demoMode:true when DEMO_MODE=false if any provider falls back to demo', async () => {
    const nonDemoEnv = loadEnv({ NODE_ENV: 'test', DEMO_MODE: 'false' });
    const reg = new ProviderRegistry({ demoMode: false, logger: silentLogger });
    // AIS without API key honestly falls back to 'demo'; public cameras run live ('ok')
    reg.register(new AisMaritimeProvider());
    reg.register(new PublicCamerasProvider());
    await reg.startAll();

    const nonDemoApp = createApp(reg, nonDemoEnv);
    const res = await nonDemoApp.request('/api/layers');
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      demoMode: boolean;
      dataMode: string;
      layers: Array<{ id: string; health: { status: string } }>;
    };
    expect(body.demoMode).toBe(true);
    expect(body.dataMode).toBe('mixed');
    expect(body.layers.find((l) => l.id === 'ais-maritime')?.health.status).toBe('demo');
    expect(body.layers.find((l) => l.id === 'public-cameras')?.health.status).toBe('ok');
    await reg.stopAll();
  });

  it('rejects empty bbox (?bbox=,,,) with 400 and accepts antimeridian bbox with 200', async () => {
    const emptyBbox = await app.request('/api/layers/adsb-aviation/snapshot?bbox=,,,');
    expect(emptyBbox.status).toBe(400);

    const invertedLat = await app.request(
      '/api/layers/adsb-aviation/snapshot?bbox=-10,55,20,35',
    );
    expect(invertedLat.status).toBe(400);

    const antimeridian = await app.request(
      '/api/layers/adsb-aviation/snapshot?bbox=170,-10,-170,10',
    );
    expect(antimeridian.status).toBe(200);
  });

  it('applies REST filter query parameters via shared declarative filter engine', async () => {
    const res = await app.request('/api/layers/adsb-aviation/snapshot?callsign=SIM001');
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: { features: Array<{ properties: { label: string } }> };
    };
    expect(body.data.features).toHaveLength(1);
    expect(body.data.features[0]?.properties.label).toBe('SIM001');

    const maritimeRes = await app.request(
      '/api/layers/ais-maritime/snapshot?vesselType=patrol&minSpeed=20',
    );
    expect(maritimeRes.status).toBe(200);
    const maritimeBody = (await maritimeRes.json()) as {
      data: { features: Array<{ properties: { speedKnots?: number } }> };
    };
    expect(maritimeBody.data.features.length).toBeGreaterThan(0);
    expect(
      maritimeBody.data.features.every((f) => (f.properties.speedKnots ?? 0) >= 20),
    ).toBe(true);
  });

  it('returns entity detail by id and 404 for unknown entities', async () => {
    const res = await app.request('/api/layers/public-cameras/entities/cam-mad-sol');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { entity: { properties: { label: string } } };
    expect(body.entity.properties.label).toContain('Madrid');

    const missing = await app.request('/api/layers/public-cameras/entities/nonexistent');
    expect(missing.status).toBe(404);
  });

  it('isolates failing provider errors into 502 responses and offline health', async () => {
    const brokenProvider: DataLayerProvider = {
      id: 'broken-feed',
      name: 'Broken Feed',
      description: 'Throws on snapshot and health',
      category: 'custom',
      transport: 'poll',
      attribution: { name: 'Test', url: 'https://example.org', license: 'MIT' },
      capabilities: {
        supportsBbox: false,
        supportsTrails: false,
        supportsDetailFetch: false,
        supportsDemoMode: true,
      },
      filters: [],
      styleHint: { color: '#fff', icon: 'dot' },
      fetchSnapshot: async () => {
        throw new Error('Upstream exploded');
      },
      healthCheck: async () => {
        throw new Error('Health failed');
      },
    };

    registry.register(brokenProvider);

    const layersRes = await app.request('/api/layers');
    expect(layersRes.status).toBe(200);
    const layersBody = (await layersRes.json()) as {
      layers: Array<{ id: string; health: { status: string } }>;
    };
    const brokenDesc = layersBody.layers.find((l) => l.id === 'broken-feed');
    expect(brokenDesc?.health.status).toBe('offline');

    const snapRes = await app.request('/api/layers/broken-feed/snapshot');
    expect(snapRes.status).toBe(502);
  });
});
