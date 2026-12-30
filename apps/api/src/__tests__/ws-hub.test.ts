import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it, afterEach } from 'vitest';
import WebSocket from 'ws';
import {
  isPointInBbox,
  type DataLayerProvider,
  type ProviderStreamEvent,
} from '@openargos/shared';
import { loadEnv, parseAllowedOrigins } from '../config/env.js';
import { ProviderRegistry } from '../providers/registry.js';
import { TelemetryWsHub } from '../ws/hub.js';

const silentLogger = { info: () => {}, warn: () => {}, error: () => {} };

function createControllableProvider() {
  let emitFn: ((ev: ProviderStreamEvent) => void) | null = null;
  const twoPoints = {
    type: 'FeatureCollection' as const,
    features: [
      {
        type: 'Feature' as const,
        id: 'inside',
        geometry: { type: 'Point' as const, coordinates: [-3.7, 40.4] },
        properties: {
          id: 'inside',
          providerId: 'test-stream',
          category: 'aviation' as const,
          label: 'IN-MADRID',
          timestamp: new Date().toISOString(),
          sourceAttribution: 'test',
          metadata: {},
        },
      },
      {
        type: 'Feature' as const,
        id: 'outside',
        geometry: { type: 'Point' as const, coordinates: [25.0, 55.0] },
        properties: {
          id: 'outside',
          providerId: 'test-stream',
          category: 'aviation' as const,
          label: 'FAR-EAST',
          timestamp: new Date().toISOString(),
          sourceAttribution: 'test',
          metadata: {},
        },
      },
    ],
  };

  const provider: DataLayerProvider = {
    id: 'test-stream',
    name: 'Test Stream',
    description: 'Controllable stream provider',
    category: 'aviation',
    transport: 'stream',
    attribution: { name: 'Test', url: 'https://example.org', license: 'MIT' },
    capabilities: {
      supportsBbox: true,
      supportsTrails: false,
      supportsDetailFetch: false,
      supportsDemoMode: true,
    },
    filters: [],
    styleHint: { color: '#38bdf8', icon: 'plane' },
    fetchSnapshot: async (query) => ({
      type: 'FeatureCollection',
      features: twoPoints.features.filter((f) => {
        const [lon, lat] = f.geometry.coordinates;
        return (
          lon !== undefined && lat !== undefined && isPointInBbox(lon, lat, query.bbox)
        );
      }),
    }),
    subscribe: async (onEvent) => {
      emitFn = onEvent;
      return () => {
        emitFn = null;
      };
    },
    healthCheck: async () => ({
      status: 'demo',
      lastUpdated: new Date().toISOString(),
      entityCount: 2,
    }),
  };

  return {
    provider,
    emitTick: () => emitFn?.({ type: 'snapshot', data: twoPoints }),
  };
}

describe('TelemetryWsHub security, bbox filtering, and graceful shutdown', () => {
  let server: http.Server | null = null;
  let hub: TelemetryWsHub | null = null;
  let registry: ProviderRegistry | null = null;

  afterEach(async () => {
    if (hub) await hub.close();
    if (registry) await registry.stopAll();
    if (server && server.listening) {
      await new Promise<void>((resolve) => server?.close(() => resolve()));
    }
    hub = null;
    registry = null;
    server = null;
  });

  async function bootHub() {
    const ctrl = createControllableProvider();
    registry = new ProviderRegistry({ demoMode: true, logger: silentLogger });
    registry.register(ctrl.provider);
    await registry.startAll();

    server = http.createServer();
    hub = new TelemetryWsHub(server, registry, {
      demoMode: true,
      allowedOrigins: parseAllowedOrigins(loadEnv({}).CORS_ORIGIN),
      maxPayloadBytes: 1024,
    });

    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    return { url: `ws://127.0.0.1:${port}/ws`, emitTick: ctrl.emitTick };
  }

  it('accepts both localhost and 127.0.0.1 by default while rejecting foreign Origins (R3)', async () => {
    const { url } = await bootHub();

    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(url, { headers: { origin: 'http://127.0.0.1:5173' } });
      ws.on('open', () => {
        ws.close();
        resolve();
      });
      ws.on('error', reject);
    });

    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(url, { headers: { origin: 'https://evil.example' } });
      ws.on('unexpected-response', (_req, res) => {
        expect(res.statusCode).toBe(403);
        resolve();
      });
      ws.on('open', () => reject(new Error('Should have rejected foreign origin')));
    });
  });

  it('clears sticky session.bbox when subscribing with bbox: null (m2)', async () => {
    const { url, emitTick } = await bootHub();
    const ws = new WebSocket(url, { headers: { origin: 'http://localhost:5173' } });

    const counts: number[] = [];

    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('WS bbox reset timeout')), 4000);
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString()) as {
          type: string;
          data?: { features: unknown[] };
        };
        if (msg.type === 'layers:catalog') {
          ws.send(
            JSON.stringify({
              type: 'subscribe',
              layerIds: ['test-stream'],
              bbox: [-4.5, 39.5, -3.0, 41.0],
            }),
          );
        } else if (msg.type === 'layer:snapshot') {
          counts.push(msg.data?.features.length ?? -1);
          if (counts.length === 1) {
            // Explicitly clear bbox with null
            ws.send(
              JSON.stringify({
                type: 'subscribe',
                layerIds: ['test-stream'],
                bbox: null,
              }),
            );
          } else if (counts.length === 2) {
            emitTick();
          } else if (counts.length === 3) {
            clearTimeout(timeout);
            resolve();
          }
        }
      });
      ws.on('error', reject);
    });

    expect(counts).toEqual([1, 2, 2]);
    ws.close();
  });

  it('applies bbox filtering to initial snapshot AND every subsequent streamed tick', async () => {
    const { url, emitTick } = await bootHub();
    const ws = new WebSocket(url, { headers: { origin: 'http://localhost:5173' } });

    const snapshots: number[] = [];

    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('WS bbox test timeout')), 4000);
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString()) as {
          type: string;
          data?: { features: unknown[] };
        };
        if (msg.type === 'layers:catalog') {
          ws.send(
            JSON.stringify({
              type: 'subscribe',
              layerIds: ['test-stream'],
              bbox: [-4.5, 39.5, -3.0, 41.0],
            }),
          );
        } else if (msg.type === 'layer:snapshot') {
          snapshots.push(msg.data?.features.length ?? -1);
          if (snapshots.length === 1) {
            emitTick();
          } else if (snapshots.length === 2) {
            clearTimeout(timeout);
            resolve();
          }
        }
      });
      ws.on('error', reject);
    });

    // Both initial snapshot AND pushed tick must stay filtered to 1 entity
    expect(snapshots).toEqual([1, 1]);
    ws.close();
  });

  it('negotiates permessage-deflate compression by default while delivering snapshots cleanly', async () => {
    const { url } = await bootHub();
    const ws = new WebSocket(url, {
      headers: { origin: 'http://localhost:5173' },
      perMessageDeflate: true,
    });

    const negotiated = await new Promise<string>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('WS deflate timeout')), 4000);
      ws.on('open', () => {
        clearTimeout(timeout);
        resolve(ws.extensions);
      });
      ws.on('error', reject);
    });

    expect(negotiated).toContain('permessage-deflate');
    ws.close();
  });

  it('rejects oversized frames exceeding maxPayloadBytes', async () => {
    const { url } = await bootHub();
    const ws = new WebSocket(url);

    const closeCode = await new Promise<number>((resolve) => {
      ws.on('open', () => {
        ws.send('x'.repeat(2048));
      });
      ws.on('close', (code) => resolve(code));
      ws.on('error', () => {});
    });

    expect(closeCode).toBe(1009);
  });

  it('terminates active clients cleanly on hub.close() so server.close() never hangs', async () => {
    const { url } = await bootHub();
    const ws = new WebSocket(url);

    await new Promise<void>((resolve) => ws.on('open', resolve));

    const start = Date.now();
    await hub!.close();
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    const elapsedMs = Date.now() - start;

    expect(elapsedMs).toBeLessThan(1000);
    hub = null;
    server = null;
  });
});
