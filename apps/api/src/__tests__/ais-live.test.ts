import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import {
  AisMaritimeProvider,
  mapAisShipTypeCode,
  normalizeAisPositionMessage,
  parseAisUtcTimestamp,
} from '../providers/ais/ais.provider.js';

const silentLogger = { info: () => {}, warn: () => {}, error: () => {} };

describe('Live AISStream WebSocket bridge, auth backoff, timestamps, and ITU sentinels', () => {
  let server: http.Server | null = null;
  let wss: WebSocketServer | null = null;
  let provider: AisMaritimeProvider | null = null;

  afterEach(async () => {
    if (provider) await provider.dispose();
    if (wss) {
      for (const c of wss.clients) c.terminate();
      await new Promise<void>((resolve) => wss?.close(() => resolve()));
    }
    if (server && server.listening) {
      await new Promise<void>((resolve) => server?.close(() => resolve()));
    }
    provider = null;
    wss = null;
    server = null;
  });

  it('maps ITU AIS ship types, filters Sog 102.3 / Cog 360 sentinels (h4), and parses time_utc (H9)', () => {
    expect(mapAisShipTypeCode(70)).toBe('cargo');
    expect(mapAisShipTypeCode(82)).toBe('tanker');
    expect(mapAisShipTypeCode(61)).toBe('passenger');
    expect(mapAisShipTypeCode(30)).toBe('fishing');
    expect(mapAisShipTypeCode(55)).toBe('patrol');

    expect(parseAisUtcTimestamp('2026-12-29 14:22:10.123456 +0000 UTC')).toBe(
      '2026-12-29T14:22:10.123Z',
    );

    const feat = normalizeAisPositionMessage({
      MetaData: {
        MMSI: 224111222,
        ShipName: 'SENTINEL TEST',
        time_utc: '2026-12-29 14:22:10.000 +0000 UTC',
      },
      Message: {
        PositionReport: {
          Longitude: -5.4,
          Latitude: 36.0,
          Sog: 102.3,
          Cog: 360,
        },
      },
    });
    expect(feat).not.toBeNull();
    expect(feat?.properties.speedKnots).toBeUndefined();
    expect(feat?.properties.headingDeg).toBeUndefined();
    expect(feat?.properties.timestamp).toBe('2026-12-29T14:22:10.000Z');
  });

  it('stays honestly in DEMO status when DEMO_MODE=false without AISSTREAM_API_KEY', async () => {
    provider = new AisMaritimeProvider({});
    await provider.initialize({ demoMode: false, logger: silentLogger });
    const health = await provider.healthCheck();
    expect(health.status).toBe('demo');
    expect(health.message).toContain('AISSTREAM_API_KEY');
  });

  it('handles rejected API keys with offline status and long backoff without reconnect storm (H1)', async () => {
    server = http.createServer();
    wss = new WebSocketServer({ server });

    let connectionCount = 0;
    wss.on('connection', (socket) => {
      connectionCount += 1;
      socket.on('message', () => {
        socket.send(JSON.stringify({ error: 'API Key is not valid' }));
        socket.close();
      });
    });

    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;

    provider = new AisMaritimeProvider({
      apiKey: 'bad-key',
      streamUrl: `ws://127.0.0.1:${port}`,
      reconnectBaseMs: 50,
      authErrorBackoffMs: 5000,
    });
    const ctx = { demoMode: false, logger: silentLogger };
    await provider.initialize(ctx);
    await provider.subscribe(() => {}, ctx);

    await new Promise((r) => setTimeout(r, 350));

    expect(connectionCount).toBe(1);
    const health = await provider.healthCheck();
    expect(health.status).toBe('offline');
    expect(health.message).toContain('API Key is not valid');
  });

  it('authenticates, enriches ShipStaticData, and emits incremental upsert deltas (h5)', async () => {
    server = http.createServer();
    wss = new WebSocketServer({ server });

    let receivedSubPayload: Record<string, unknown> | null = null;
    wss.on('connection', (socket) => {
      socket.on('message', (raw) => {
        receivedSubPayload = JSON.parse(raw.toString()) as Record<string, unknown>;
        socket.send(
          JSON.stringify({
            MessageType: 'ShipStaticData',
            MetaData: { MMSI: 224123456, time_utc: '2026-12-29 14:20:00.000 +0000 UTC' },
            Message: {
              ShipStaticData: {
                Name: 'LIVE TANGIER TANKER',
                ImoNumber: 9876543,
                Type: 80,
                Destination: 'ESALG',
                MaximumStaticDraught: 12.4,
                Dimension: { A: 180, B: 60 },
              },
            },
          }),
        );
        socket.send(
          JSON.stringify({
            MessageType: 'PositionReport',
            MetaData: {
              MMSI: 224123456,
              ShipName: 'LIVE TANGIER TANKER',
              time_utc: '2026-12-29 14:21:00.000 +0000 UTC',
            },
            Message: {
              PositionReport: {
                Longitude: -5.5,
                Latitude: 36.0,
                Sog: 14.2,
                Cog: 88,
                NavigationalStatus: 0,
              },
            },
          }),
        );
        socket.send(
          JSON.stringify({
            MessageType: 'PositionReport',
            MetaData: {
              MMSI: 224123456,
              ShipName: 'LIVE TANGIER TANKER',
              time_utc: '2026-12-29 14:22:00.000 +0000 UTC',
            },
            Message: {
              PositionReport: {
                Longitude: -5.45,
                Latitude: 36.01,
                Sog: 14.5,
                Cog: 90,
                NavigationalStatus: 0,
              },
            },
          }),
        );
      });
    });

    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;

    provider = new AisMaritimeProvider({
      apiKey: 'test-ais-key-123',
      streamUrl: `ws://127.0.0.1:${port}`,
      flushIntervalMs: 50,
    });
    const ctx = { demoMode: false, logger: silentLogger };
    await provider.initialize(ctx);

    const upsertCount = await new Promise<number>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('AIS live stream timeout')), 4000);
      void provider!.subscribe((ev) => {
        if (ev.type === 'upsert' && ev.features.length > 0) {
          clearTimeout(t);
          resolve(ev.features.length);
        }
      }, ctx);
    });

    expect(upsertCount).toBe(1);
    expect(receivedSubPayload).toMatchObject({
      APIKey: 'test-ais-key-123',
      FilterMessageTypes: ['PositionReport', 'ShipStaticData'],
    });

    const snap = await provider.fetchSnapshot({}, ctx);
    const ship = snap.features[0];
    expect(ship?.properties.label).toBe('LIVE TANGIER TANKER');
    expect(ship?.properties.timestamp).toBe('2026-12-29T14:22:00.000Z');
    expect(ship?.properties.metadata.vesselType).toBe('tanker');
    expect(ship?.properties.metadata.imo).toBe('9876543');
    expect(ship?.properties.metadata.lengthMeters).toBe(240);
    expect(ship?.properties.trail).toHaveLength(2);
    expect((await provider.healthCheck()).status).toBe('ok');
  });
});
