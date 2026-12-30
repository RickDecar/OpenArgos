import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { APP_USER_AGENT, type ProviderStreamEvent } from '@openargos/shared';
import {
  OSM_ODBL_CREDIT,
  classifyCableRegion,
  createOsmSubmarineCablesProvider,
  normalizeOverpassCableWay,
  parseOverpassCablesPayload,
  type SubmarineCableMetadata,
} from '../providers/infrastructure/osm-cables.provider.js';

const silentLogger = { info: () => {}, warn: () => {}, error: () => {} };

/** Recorded real Overpass API telecom/fiber_optic ways for CANTAT 3 (2026-12-30). */
const REAL_OVERPASS_CANTAT3_FIXTURE = {
  elements: [
    {
      type: 'way',
      id: 78419326,
      geometry: [
        { lat: 63.400583, lon: -20.284167 },
        { lat: 63.216833, lon: -20.30145 },
        { lat: 62.7673, lon: -20.234367 },
      ],
      tags: {
        communication: 'line',
        description: 'Iceland Branch',
        name: 'CANTAT 3',
        operator: 'BT',
        'seamark:cable_submarine:category': 'fiber_optic',
        'seamark:type': 'cable_submarine',
        submarine: 'yes',
      },
    },
    {
      type: 'way',
      id: 78419327,
      geometry: [
        { lat: 63.1894, lon: -6.516981 },
        { lat: 63.2495, lon: -9.6665 },
        { lat: 62.773, lon: -20.243667 },
      ],
      tags: {
        communication: 'line',
        description: 'North West to BU1',
        name: 'CANTAT 3',
        operator: 'BT',
        'seamark:cable_submarine:category': 'fiber_optic',
        'seamark:type': 'cable_submarine',
        submarine: 'yes',
      },
    },
  ],
};

describe('OpenStreetMap ODbL submarine cables provider (osm-submarine-cables)', () => {
  it('groups real recorded Overpass ways of the same cable into one MultiLineString with ODbL credit (D1, D2, D4)', () => {
    const parsed = parseOverpassCablesPayload(REAL_OVERPASS_CANTAT3_FIXTURE, {
      simulated: false,
      timestampIso: '2026-12-30T12:00:00.000Z',
    });

    expect(parsed.totalWays).toBe(2);
    expect(parsed.totalCables).toBe(1);
    expect(parsed.truncated).toBe(false);
    expect(parsed.features).toHaveLength(1);

    const cantat = parsed.features[0]!;
    expect(cantat.geometry.type).toBe('MultiLineString');
    expect(cantat.properties.label).toBe('CANTAT 3');
    expect(cantat.properties.metadata.operator).toBe('BT');
    expect(cantat.properties.metadata.cableCategory).toBe('fiber_optic');
    expect(cantat.properties.metadata.segmentCount).toBe(2);
    expect(cantat.properties.metadata.osmWayIds).toEqual([78419326, 78419327]);
    expect(cantat.properties.sourceAttribution).toContain(OSM_ODBL_CREDIT);
  });

  it('proportionally decimates large multi-way cables keeping 100% of ways/segments within 600-vertex cap (m1)', () => {
    const elements = Array.from({ length: 10 }, (_, wIdx) => ({
      type: 'way',
      id: 10_000 + wIdx,
      tags: { name: 'Tampnet Ring', operator: 'Tampnet' },
      geometry: Array.from({ length: 120 }, (_, pIdx) => ({
        lat: 57 + wIdx * 0.2 + pIdx * 0.001,
        lon: 2 + wIdx * 0.2 + pIdx * 0.001,
      })),
    }));

    const parsed = parseOverpassCablesPayload({ elements });
    expect(parsed.totalWays).toBe(10);
    expect(parsed.features).toHaveLength(1);
    const tampnet = parsed.features[0]!;
    expect(tampnet.properties.metadata.osmWayIds).toHaveLength(10);
    expect(tampnet.properties.metadata.segmentCount).toBe(10);
    expect(tampnet.properties.metadata.vertexCount).toBeLessThanOrEqual(600);
  });

  it('splits antimeridian lines into MultiLineString and reports explicit cable truncation (D2)', () => {
    const transPacific = normalizeOverpassCableWay(
      {
        type: 'way',
        id: 12345,
        tags: {
          name: 'FASTER Cable',
          operator: 'FASTER Consortium',
          ref: 'FST-1',
        },
        geometry: [
          { lat: 35.6, lon: 140.4 },
          { lat: 41.0, lon: 178.0 },
          { lat: 42.0, lon: -165.0 },
          { lat: 45.5, lon: -124.0 },
        ],
      },
      { simulated: false, timestampIso: '2026-12-30T12:00:00.000Z' },
    );

    expect(transPacific?.geometry.type).toBe('MultiLineString');
    expect(transPacific?.properties.metadata.lengthKm).toBeGreaterThan(7000);
    expect(transPacific?.properties.metadata.region).toBe('indo_pacific');
    expect(classifyCableRegion(10, 38)).toBe('mediterranean');
    expect(classifyCableRegion(-30, 40)).toBe('atlantic');
    expect(classifyCableRegion(-4.2, 45.6)).toBe('europe');

    const truncated = parseOverpassCablesPayload(
      {
        elements: [
          {
            type: 'way',
            id: 1,
            tags: { name: 'Cable A' },
            geometry: [
              { lat: 40, lon: -5 },
              { lat: 41, lon: -4 },
            ],
          },
          {
            type: 'way',
            id: 2,
            tags: { name: 'Cable B' },
            geometry: [
              { lat: 42, lon: -5 },
              { lat: 43, lon: -4 },
            ],
          },
        ],
      },
      { maxCables: 1 },
    );
    expect(truncated.truncated).toBe(true);
    expect(truncated.totalCables).toBe(2);
    expect(truncated.features).toHaveLength(1);
  });

  it('serves honest [DEMO] fixtures offline with zero network calls and filters by region', async () => {
    const fetchFn = vi.fn();
    const provider = createOsmSubmarineCablesProvider({
      fetchFn: fetchFn as unknown as typeof fetch,
      now: () => Date.parse('2026-12-30T12:00:00.000Z'),
    });
    const ctx = { demoMode: true, logger: silentLogger };
    await provider.initialize?.(ctx);

    const all = await provider.fetchSnapshot({}, ctx);
    expect(all.features.length).toBe(6);
    expect(all.features.every((f) => f.properties.label.startsWith('[DEMO] '))).toBe(
      true,
    );
    expect(all.features.every((f) => f.properties.metadata.simulated === true)).toBe(
      true,
    );
    expect(fetchFn).not.toHaveBeenCalled();

    const health = await provider.healthCheck();
    expect(health.status).toBe('demo');
    expect(health.message).toContain(OSM_ODBL_CREDIT);

    const med = await provider.fetchSnapshot(
      { filters: { region: 'mediterranean' } },
      ctx,
    );
    expect(med.features).toHaveLength(1);
    expect(med.features[0]?.properties.label).toContain('SIM-CABLE-MED-01');
    await provider.dispose?.();
  });

  it('does not block BFF startup when Overpass is slow (I2), retries after transient failure pushing to existing subscriber (I1), and serves expired disk cache as degraded (D3)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openargos-cables-'));
    const cachePath = path.join(tmpDir, 'osm-cables.json');

    try {
      // 1. Non-blocking initialize() when Overpass stalls (I2)
      let resolveSlowFetch: ((r: Response) => void) | null = null;
      const slowFetch = vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            resolveSlowFetch = resolve;
          }),
      );
      const nonBlocking = createOsmSubmarineCablesProvider({
        fetchFn: slowFetch as unknown as typeof fetch,
      });
      const liveCtx = { demoMode: false, logger: silentLogger };
      const t0 = performance.now();
      await nonBlocking.initialize?.(liveCtx);
      const initMs = performance.now() - t0;
      expect(initMs).toBeLessThan(100);

      const receivedEvents: ProviderStreamEvent<SubmarineCableMetadata>[] = [];
      const unsub = await nonBlocking.subscribe!(
        (ev) => receivedEvents.push(ev),
        liveCtx,
      );
      resolveSlowFetch!(
        new Response(JSON.stringify(REAL_OVERPASS_CANTAT3_FIXTURE), { status: 200 }),
      );
      await vi.waitFor(() => {
        expect(receivedEvents.some((e) => e.type === 'snapshot')).toBe(true);
      });
      unsub();
      await nonBlocking.dispose?.();

      // 2. Transient 504 failure schedules automatic retry and pushes cables to EXISTING subscriber (I1)
      vi.useFakeTimers();
      let nowMs = Date.parse('2026-12-30T12:00:00.000Z');
      let attempt = 0;
      const retryFetch = vi.fn(async (_url: string | URL, init?: RequestInit) => {
        const headers = init?.headers as Record<string, string>;
        expect(headers['User-Agent']).toBe(APP_USER_AGENT);
        attempt += 1;
        if (attempt === 1) {
          return new Response('Gateway Timeout', { status: 504 });
        }
        return new Response(JSON.stringify(REAL_OVERPASS_CANTAT3_FIXTURE), {
          status: 200,
        });
      });

      const retrying = createOsmSubmarineCablesProvider({
        fetchFn: retryFetch as unknown as typeof fetch,
        cachePath,
        retryDelayMs: 500,
        now: () => nowMs,
      });
      const subEvents: ProviderStreamEvent<SubmarineCableMetadata>[] = [];
      const unsubRetry = await retrying.subscribe!((ev) => subEvents.push(ev), liveCtx);
      await retrying.initialize?.(liveCtx);
      await vi.advanceTimersByTimeAsync(10);
      expect((await retrying.healthCheck()).status).toBe('offline');
      expect(subEvents.some((e) => e.type === 'snapshot')).toBe(false);

      // Advance past retry delay: existing subscriber automatically receives snapshot + ok health
      nowMs += 600;
      await vi.advanceTimersByTimeAsync(600);
      expect(retryFetch).toHaveBeenCalledTimes(2);
      expect(subEvents.some((e) => e.type === 'snapshot')).toBe(true);
      expect((await retrying.healthCheck()).status).toBe('ok');
      expect(fs.existsSync(cachePath)).toBe(true);
      unsubRetry();
      await retrying.dispose?.();
      vi.useRealTimers();

      // 3. Expired disk cache (> 6h old) + Overpass outage -> serves expired cache as `degraded` (I1, D3)
      const failingFetch = vi.fn(
        async () => new Response('Unavailable', { status: 503 }),
      );
      const staleNow = nowMs + 8 * 60 * 60 * 1000;
      const degradedProvider = createOsmSubmarineCablesProvider({
        fetchFn: failingFetch as unknown as typeof fetch,
        cachePath,
        now: () => staleNow,
      });
      await degradedProvider.initialize?.(liveCtx);
      const snap = await degradedProvider.fetchSnapshot({}, liveCtx);
      expect(snap.features).toHaveLength(1);
      expect(snap.features[0]?.properties.label).toBe('CANTAT 3');
      expect((await degradedProvider.healthCheck()).status).toBe('degraded');
      await degradedProvider.dispose?.();
    } finally {
      vi.useRealTimers();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
