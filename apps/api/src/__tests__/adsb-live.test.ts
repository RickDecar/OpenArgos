import { describe, expect, it, vi } from 'vitest';
import {
  AdsbAviationProvider,
  normalizeAdsbLolAircraft,
  normalizeOpenSkyVector,
} from '../providers/opensky/adsb.provider.js';
import { TrailRingBuffer } from '../providers/trail-buffer.js';

const silentLogger = { info: () => {}, warn: () => {}, error: () => {} };

describe('Live ADS-B provider (H2, H3, H5, H6, H7, H8, H9)', () => {
  it('preserves authentic source timestamps (seen_pos / time_position) and ground state (H9)', () => {
    const feedNowSec = 1_767_000_000;
    const airborne = normalizeAdsbLolAircraft(
      {
        hex: '4CA7E2',
        flight: 'RYR123 ',
        r: 'EI-ABC',
        t: 'B738',
        lat: 40.42,
        lon: -3.7,
        alt_baro: 35000,
        gs: 462.5,
        track: 185.2,
        squawk: '2411',
        baro_rate: 512,
        seen_pos: 15,
      },
      'adsb-aviation',
      'ADSB.lol',
      feedNowSec,
    );
    expect(airborne).not.toBeNull();
    expect(airborne?.properties.timestamp).toBe(
      new Date((feedNowSec - 15) * 1000).toISOString(),
    );
    expect(airborne?.properties.altitudeMeters).toBe(10668);

    const osky = normalizeOpenSkyVector([
      '3451c2',
      'OSKY01 ',
      'Spain',
      1_766_999_900,
      1_766_999_950,
      -3.6,
      40.45,
      10500,
      false,
      225,
      90,
      0,
    ]);
    expect(osky?.properties.timestamp).toBe(new Date(1_766_999_900 * 1000).toISOString());

    const grounded = normalizeAdsbLolAircraft({
      hex: '3451c2',
      lat: 40.47,
      lon: -3.56,
      alt_baro: 'ground',
      gs: 12,
    });
    expect(grounded?.properties.altitudeMeters).toBe(0);
    expect(grounded?.properties.metadata.onGround).toBe(true);
  });

  it('enforces per-source rate-limit throttle and coalesces concurrent requests (H2, H6)', async () => {
    const mockFetch = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 15));
      return new Response(
        JSON.stringify({
          now: 1_767_000_000,
          ac: [{ hex: 'a1b2c3', flight: 'LIVE01', lat: 46.0, lon: 7.0, alt_baro: 32000 }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const provider = new AdsbAviationProvider({
      source: 'adsblol',
      maxRequestsPerMin: 5,
      cacheTtlMs: 5000,
      fetchFn: mockFetch as unknown as typeof fetch,
    });
    const ctx = { demoMode: false, logger: silentLogger };

    // 1. Concurrent requests in the same quantized zone coalesce into 1 upstream call
    await Promise.all([
      provider.fetchSnapshot({ bbox: [-12, 34, 26, 58] }, ctx),
      provider.fetchSnapshot({ bbox: [-11.9, 34.1, 25.9, 57.9] }, ctx),
      provider.fetchSnapshot({ bbox: [-12, 34, 26, 58] }, ctx),
    ]);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect((await provider.healthCheck()).message).toContain('capped to 250 nm radius');

    // 2. 20 completely distinct bboxes cannot exceed maxRequestsPerMin (5)
    for (let i = 0; i < 20; i++) {
      await provider.fetchSnapshot({ bbox: [i * 3, 10, i * 3 + 2, 12] }, ctx);
    }
    expect(mockFetch.mock.calls.length).toBeLessThanOrEqual(5);
  });

  it('authenticates with OpenSky using OAuth2 client credentials and caches Bearer token (H3)', async () => {
    const authHeaders: string[] = [];
    let tokenCalls = 0;

    const mockFetch = vi.fn(
      async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/openid-connect/token')) {
          tokenCalls += 1;
          expect(init?.method).toBe('POST');
          expect(String(init?.body)).toContain('grant_type=client_credentials');
          expect(String(init?.body)).toContain('client_id=my-client');
          return new Response(
            JSON.stringify({ access_token: 'bearer-xyz', expires_in: 1800 }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        const headers = init?.headers as Record<string, string> | undefined;
        authHeaders.push(headers?.Authorization ?? '');
        return new Response(
          JSON.stringify({
            time: 1_767_000_000,
            states: [
              [
                '3451c2',
                'OSKY01',
                'Spain',
                1_767_000_000,
                1_767_000_000,
                -3.6,
                40.45,
                10500,
                false,
                225,
                90,
                0,
              ],
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      },
    );

    const provider = new AdsbAviationProvider({
      source: 'opensky',
      openskyClientId: 'my-client',
      openskyClientSecret: 'my-secret',
      cacheTtlMs: 5,
      fetchFn: mockFetch as unknown as typeof fetch,
    });
    const ctx = { demoMode: false, logger: silentLogger };

    await provider.fetchSnapshot({ bbox: [-5, 39, -2, 42] }, ctx);
    await new Promise((r) => setTimeout(r, 15));
    await provider.fetchSnapshot({ bbox: [-5, 39, -2, 42] }, ctx);

    expect(tokenCalls).toBe(1);
    expect(authHeaders).toEqual(['Bearer bearer-xyz', 'Bearer bearer-xyz']);
  });

  it('starts non-blocking and aborts hung fetches via AbortSignal.timeout (H5)', async () => {
    const hangingFetch = vi.fn(
      (_input: Parameters<typeof fetch>[0], init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(init.signal?.reason ?? new Error('Aborted'));
          });
        }),
    );

    const provider = new AdsbAviationProvider({
      source: 'adsblol',
      fetchTimeoutMs: 60,
      fetchFn: hangingFetch as unknown as typeof fetch,
    });
    const ctx = { demoMode: false, logger: silentLogger };

    const initStart = Date.now();
    await provider.initialize(ctx);
    expect(Date.now() - initStart).toBeLessThan(50);

    const snapStart = Date.now();
    const snap = await provider.fetchSnapshot({ bbox: [-4, 40, -3, 41] }, ctx);
    expect(Date.now() - snapStart).toBeLessThan(500);
    expect(snap.features).toHaveLength(0);
    expect((await provider.healthCheck()).status).toBe('offline');
  });

  it('keeps per-source backoff (H8) and per-zone stale cache with expiration (H7)', async () => {
    // Only the clock is faked: an 80 ms expiry would otherwise race a cold test run.
    vi.useFakeTimers({ toFake: ['Date'] });
    let failAll = false;
    const mockFetch = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url = String(input);
      if (failAll) return new Response('Down', { status: 503 });
      if (url.includes('adsb.lol')) {
        return new Response('Rate limited', {
          status: 429,
          headers: { 'Retry-After': '60' },
        });
      }
      // OpenSky serves Zone A (Madrid) or Zone B (Sydney) depending on lamin
      const isSydney = url.includes('lamin=-35');
      const state = isSydney
        ? [
            '7c1234',
            'QFA001',
            'Australia',
            1_767_000_000,
            1_767_000_000,
            151.2,
            -33.8,
            9000,
            false,
            220,
            180,
            0,
          ]
        : [
            '3451c2',
            'IBE001',
            'Spain',
            1_767_000_000,
            1_767_000_000,
            -3.7,
            40.4,
            10000,
            false,
            230,
            90,
            0,
          ];
      return new Response(JSON.stringify({ time: 1_767_000_000, states: [state] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const provider = new AdsbAviationProvider({
      source: 'auto',
      cacheTtlMs: 10,
      staleMaxAgeMs: 80,
      fetchFn: mockFetch as unknown as typeof fetch,
    });
    const ctx = { demoMode: false, logger: silentLogger };

    // 1. ADSB.lol returns 429 -> OpenSky succeeds for Madrid (Zone A)
    const madrid = await provider.fetchSnapshot({ bbox: [-5, 39, -2, 42] }, ctx);
    expect(madrid.features[0]?.properties.label).toBe('IBE001');

    // 2. Second query for Sydney (Zone B): ADSB.lol stays in backoff, OpenSky still works (H8)!
    const sydney = await provider.fetchSnapshot({ bbox: [150, -35, 152, -32] }, ctx);
    expect(sydney.features[0]?.properties.label).toBe('QFA001');
    const adsbCalls = mockFetch.mock.calls.filter(([u]) =>
      String(u).includes('adsb.lol'),
    );
    expect(adsbCalls).toHaveLength(1);

    // 3. Now upstream fails completely -> both Zone A and Zone B return their own tracks as 'stale' (H7)
    failAll = true;
    vi.setSystemTime(Date.now() + 20);
    const staleMadrid = await provider.fetchSnapshot({ bbox: [-5, 39, -2, 42] }, ctx);
    const staleSydney = await provider.fetchSnapshot({ bbox: [150, -35, 152, -32] }, ctx);
    expect(staleMadrid.features[0]?.properties.label).toBe('IBE001');
    expect(staleMadrid.features[0]?.properties.status).toBe('stale');
    expect(staleSydney.features[0]?.properties.label).toBe('QFA001');
    expect(staleSydney.features[0]?.properties.status).toBe('stale');

    // 4. After staleMaxAgeMs elapses, expired tracks are purged
    vi.setSystemTime(Date.now() + 90);
    const expiredSydney = await provider.fetchSnapshot(
      { bbox: [150, -35, 152, -32] },
      ctx,
    );
    expect(expiredSydney.features).toHaveLength(0);
    vi.useRealTimers();
  });

  it('bounds points and prunes stale tracks in TrailRingBuffer', () => {
    const buf = new TrailRingBuffer(3, 10, 100);
    const now = 1000;
    buf.record('a', { lon: 1, lat: 1, timestamp: new Date(now).toISOString() }, now);
    buf.record(
      'a',
      { lon: 1, lat: 1, timestamp: new Date(now + 10).toISOString() },
      now + 10,
    );
    expect(buf.get('a')).toHaveLength(1);

    buf.record(
      'a',
      { lon: 2, lat: 2, timestamp: new Date(now + 20).toISOString() },
      now + 20,
    );
    buf.record(
      'a',
      { lon: 3, lat: 3, timestamp: new Date(now + 30).toISOString() },
      now + 30,
    );
    buf.record(
      'a',
      { lon: 4, lat: 4, timestamp: new Date(now + 40).toISOString() },
      now + 40,
    );
    expect(buf.get('a')).toHaveLength(3);
    expect(buf.get('a')[0]?.lon).toBe(2);

    expect(buf.prune(now + 500)).toBe(1);
    expect(buf.size).toBe(0);
  });
});
