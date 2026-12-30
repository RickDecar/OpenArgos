import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  classifyOrbit,
  createCelestrakSatellitesProvider,
  parseOmmPayload,
  toSatelliteFeature,
} from '../providers/satellites/celestrak.provider.js';

/** Recorded-style CelesTrak OMM record (ISS). */
const ISS = {
  OBJECT_NAME: 'ISS (ZARYA)',
  OBJECT_ID: '1998-067A',
  EPOCH: '2026-12-29T12:00:00.000000',
  MEAN_MOTION: 15.5,
  ECCENTRICITY: 0.0005,
  INCLINATION: 51.64,
  RA_OF_ASC_NODE: 120,
  ARG_OF_PERICENTER: 80,
  MEAN_ANOMALY: 40,
  EPHEMERIS_TYPE: 0,
  CLASSIFICATION_TYPE: 'U',
  NORAD_CAT_ID: 25544,
  ELEMENT_SET_NO: 999,
  REV_AT_EPOCH: 45000,
  BSTAR: 0.0002,
  MEAN_MOTION_DOT: 0.0001,
  MEAN_MOTION_DDOT: 0,
};
const NOW = Date.parse('2026-12-29T13:00:00.000Z');
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
const live = { demoMode: false, logger };
const ok = () => Promise.resolve(new Response(JSON.stringify([ISS])));

describe('CelesTrak satellites provider', () => {
  it('propagates an element set to a plausible LEO position with a track', () => {
    const [record] = parseOmmPayload([ISS]);
    const feature = toSatelliteFeature(record!, NOW, false)!;
    expect(feature.properties.metadata).toMatchObject({
      noradId: '25544',
      orbit: 'LEO',
      simulated: false,
    });
    expect(feature.properties.metadata.altitudeKm).toBeGreaterThan(350);
    expect(feature.properties.metadata.altitudeKm).toBeLessThan(450);
    expect(feature.properties.metadata.speedKmS).toBeCloseTo(7.66, 1);
    expect(feature.properties.trail).toBeUndefined();
    const [, lat] = (feature.geometry as { coordinates: number[] }).coordinates;
    expect(Math.abs(lat!)).toBeLessThanOrEqual(52);
  });

  it('serves the track per entity, not in the periodic snapshot', async () => {
    const provider = createCelestrakSatellitesProvider({
      fetchFn: vi.fn(ok),
      now: () => NOW,
    });
    const { features } = await provider.fetchSnapshot({}, live);
    expect(features.every((f) => f.properties.trail === undefined)).toBe(true);

    const detail = await provider.fetchEntityDetail!('sat-25544', live);
    expect(detail?.properties.trail).toHaveLength(16);
    expect(detail?.properties.trail?.at(-1)?.timestamp).toBe(
      detail?.properties.timestamp,
    );
    expect(await provider.fetchEntityDetail!('sat-1', live)).toBeNull();
  });

  it('rejects malformed records and non-array payloads', () => {
    expect(parseOmmPayload({ error: 'nope' })).toEqual([]);
    expect(
      parseOmmPayload([
        null,
        { ...ISS, MEAN_MOTION: 'abc' },
        { ...ISS, ECCENTRICITY: 2 },
        { ...ISS, OBJECT_NAME: '' },
      ]),
    ).toEqual([]);
  });

  it('classifies orbits by altitude', () => {
    expect([400, 20_200, 35_786, 39_000].map(classifyOrbit)).toEqual([
      'LEO',
      'MEO',
      'GEO',
      'HEO',
    ]);
  });

  it('serves labelled synthetic satellites in DEMO_MODE without network', async () => {
    const fetchFn = vi.fn();
    const provider = createCelestrakSatellitesProvider({ fetchFn, now: () => NOW });
    const { features } = await provider.fetchSnapshot({}, { demoMode: true, logger });
    expect(fetchFn).not.toHaveBeenCalled();
    expect(features).toHaveLength(10);
    for (const f of features) {
      expect(f.properties.label.startsWith('[DEMO] ')).toBe(true);
      expect(f.properties.sourceAttribution).toContain('DEMO');
      expect(f.properties.sourceAttribution).not.toContain('CelesTrak');
      expect(f.properties.metadata.simulated).toBe(true);
    }
    const orbits = new Set(features.map((f) => f.properties.metadata['orbit']));
    expect([...orbits].sort()).toEqual(['GEO', 'LEO', 'MEO']);
    const geo = await provider.fetchSnapshot(
      { filters: { orbit: 'GEO' } },
      { demoMode: true, logger },
    );
    expect(geo.features).toHaveLength(2);
    // The select must offer a neutral choice, or the UI looks pre-filtered.
    expect(provider.filters.find((f) => f.id === 'orbit')?.options?.[0]?.value).toBe(
      'all',
    );
  });

  it('downloads elements once per two hours but moves satellites every poll', async () => {
    let time = NOW;
    const fetchFn = vi.fn(ok);
    const provider = createCelestrakSatellitesProvider({ fetchFn, now: () => time });
    const first = await provider.fetchSnapshot({}, live);
    time += 60_000;
    const second = await provider.fetchSnapshot({}, live);
    expect(fetchFn).toHaveBeenCalledTimes(4); // one per CelesTrak group
    expect(second.features[0]?.geometry).not.toEqual(first.features[0]?.geometry);
    time += 2 * 60 * 60 * 1000;
    await provider.fetchSnapshot({}, live);
    expect(fetchFn).toHaveBeenCalledTimes(8);
  });

  it.each([
    ['HTTP 500', () => Promise.resolve(new Response('x', { status: 500 }))],
    ['timeout', () => Promise.reject(new DOMException('timed out', 'TimeoutError'))],
    ['bad JSON', () => Promise.resolve(new Response('<html>'))],
  ])('goes offline on %s without hammering CelesTrak', async (_name, impl) => {
    let time = NOW;
    const fetchFn = vi.fn(impl);
    const provider = createCelestrakSatellitesProvider({ fetchFn, now: () => time });
    expect((await provider.fetchSnapshot({}, live)).features).toEqual([]);
    expect((await provider.healthCheck()).status).toBe('offline');
    time += 5 * 60_000;
    await provider.fetchSnapshot({}, live);
    expect(fetchFn).toHaveBeenCalledTimes(4);
  });

  it('keeps the previous elements when a later download fails, then clears the layer past 48h (r1)', async () => {
    let time = NOW;
    const fetchFn = vi.fn(ok);
    const provider = createCelestrakSatellitesProvider({ fetchFn, now: () => time });

    expect((await provider.fetchSnapshot({}, live)).features).toHaveLength(1);
    expect((await provider.healthCheck()).status).toBe('ok');

    // Within 48h outage -> still propagates cached elements with degraded status
    fetchFn.mockImplementation(() => Promise.reject(new Error('down')));
    time += 3 * 60 * 60 * 1000;
    expect((await provider.fetchSnapshot({}, live)).features).toHaveLength(1);
    expect((await provider.healthCheck()).status).toBe('degraded');

    // Past 48h outage -> clears cached snapshot & detail (no frozen satellites) and reports offline
    time += 46 * 60 * 60 * 1000;
    expect((await provider.fetchSnapshot({}, live)).features).toHaveLength(0);
    expect((await provider.healthCheck()).status).toBe('offline');
    expect(await provider.fetchEntityDetail!('sat-25544', live)).toBeNull();

    // Once CelesTrak recovers -> resumes normal live operation
    fetchFn.mockImplementation(ok);
    time += 60 * 60 * 1000;
    expect((await provider.fetchSnapshot({}, live)).features).toHaveLength(1);
    expect((await provider.healthCheck()).status).toBe('ok');
  });

  it('tracks freshness per record so one permanently broken group never drops freshly downloaded groups (m1)', async () => {
    let time = NOW;
    const partialFetch = vi.fn((input: Parameters<typeof fetch>[0]) => {
      const url = String(input);
      if (url.includes('GROUP=geo')) {
        return Promise.resolve(new Response('', { status: 404 }));
      }
      return ok();
    });
    const provider = createCelestrakSatellitesProvider({
      fetchFn: partialFetch,
      now: () => time,
    });

    // Simulate 100 hours of operation with GROUP=geo permanently 404
    for (let step = 0; step < 5; step += 1) {
      time = NOW + step * 25 * 60 * 60 * 1000;
      const snap = await provider.fetchSnapshot({}, live);
      expect(snap.features).toHaveLength(1);
      const health = await provider.healthCheck();
      expect(health.status).toBe('degraded');
      expect(health.message).toContain('1/4 groups failed');
      expect(health.message).not.toContain('48h old');
    }
  });

  it('persists and reuses GP elements from optional disk cache within TTL, ignores corrupt cache, and skips disk in DEMO_MODE', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openargos-celestrak-'));
    const cachePath = path.join(tmpDir, 'gp-cache.json');
    try {
      // 1. DEMO_MODE must never read or write cachePath
      const demoProvider = createCelestrakSatellitesProvider({
        cachePath,
        now: () => NOW,
      });
      await demoProvider.fetchSnapshot({}, { demoMode: true, logger });
      expect(fs.existsSync(cachePath)).toBe(false);

      // 2. Live fetch writes cache to disk
      const fetchFirst = vi.fn(ok);
      const firstProvider = createCelestrakSatellitesProvider({
        fetchFn: fetchFirst,
        cachePath,
        now: () => NOW,
      });
      const firstSnap = await firstProvider.fetchSnapshot({}, live);
      expect(firstSnap.features).toHaveLength(1);
      expect(fetchFirst).toHaveBeenCalledTimes(4);
      expect(fs.existsSync(cachePath)).toBe(true);

      // 3. New provider instance within 2h TTL reuses disk cache with zero network requests
      const fetchSecond = vi.fn(ok);
      const secondProvider = createCelestrakSatellitesProvider({
        fetchFn: fetchSecond,
        cachePath,
        now: () => NOW + 30 * 60 * 1000,
      });
      const cachedSnap = await secondProvider.fetchSnapshot({}, live);
      expect(cachedSnap.features).toHaveLength(1);
      expect(fetchSecond).not.toHaveBeenCalled();

      // 4. Corrupt cache file is ignored gracefully and falls back to live download
      fs.writeFileSync(cachePath, '{not valid json', 'utf8');
      const fetchThird = vi.fn(ok);
      const thirdProvider = createCelestrakSatellitesProvider({
        fetchFn: fetchThird,
        cachePath,
        now: () => NOW + 60 * 60 * 1000,
      });
      const recoveredSnap = await thirdProvider.fetchSnapshot({}, live);
      expect(recoveredSnap.features).toHaveLength(1);
      expect(fetchThird).toHaveBeenCalledTimes(4);

      // 5. Cache older than 48h (e.g. 200 days) is discarded and NEVER served as live when CelesTrak fails
      fs.writeFileSync(
        cachePath,
        JSON.stringify({
          fetchedAt: NOW - 200 * 24 * 60 * 60 * 1000,
          records: [ISS],
        }),
        'utf8',
      );
      const failingFetch = vi.fn(() =>
        Promise.resolve(new Response('', { status: 503 })),
      );
      const expiredCacheProvider = createCelestrakSatellitesProvider({
        fetchFn: failingFetch,
        cachePath,
        now: () => NOW,
      });
      const expiredSnap = await expiredCacheProvider.fetchSnapshot({}, live);
      expect(expiredSnap.features).toHaveLength(0);
      expect((await expiredCacheProvider.healthCheck()).status).toBe('offline');

      // 6. Cache >2h TTL but <=48h (5h old) + CelesTrak 503 serves cached satellite with honest 'degraded' health & age
      fs.writeFileSync(
        cachePath,
        JSON.stringify({
          fetchedAt: NOW - 5 * 60 * 60 * 1000,
          records: [ISS],
        }),
        'utf8',
      );
      const degradedProvider = createCelestrakSatellitesProvider({
        fetchFn: failingFetch,
        cachePath,
        now: () => NOW,
      });
      const degradedSnap = await degradedProvider.fetchSnapshot({}, live);
      expect(degradedSnap.features).toHaveLength(1);
      const degradedHealth = await degradedProvider.healthCheck();
      expect(degradedHealth.status).toBe('degraded');
      expect(degradedHealth.message).toContain('5h old');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
