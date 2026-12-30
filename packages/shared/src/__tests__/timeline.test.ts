import { describe, expect, it } from 'vitest';
import type { GeoEntityFeature, LayerDescriptor } from '../schemas/entity.js';
import {
  ClientHistoryBuffer,
  DEFAULT_MAX_INTERPOLATION_GAP_MS,
  TIMELINE_WINDOW_MS,
  computeTimelineCoverage,
  interpolateLongitude,
  interpolateTrackAt,
  projectFeatureAtTime,
  type HistorySample,
} from '../utils/timeline.js';

const BASE_MS = Date.parse('2026-12-30T12:00:00.000Z');

function makePointFeature(
  id: string,
  providerId: string,
  category: GeoEntityFeature['properties']['category'],
  lon: number,
  lat: number,
  timestampIso: string,
  trail?: GeoEntityFeature['properties']['trail'],
): GeoEntityFeature {
  return {
    type: 'Feature',
    id,
    geometry: { type: 'Point', coordinates: [lon, lat] },
    properties: {
      id,
      providerId,
      category,
      label: id,
      timestamp: timestampIso,
      trail,
      sourceAttribution: 'Test',
      metadata: {},
    },
  };
}

describe('timeline interpolation & antimeridian/gap safety (C4, m2)', () => {
  it('interpolates shortest arc across the antimeridian (±180°) in both directions', () => {
    expect(Math.abs(interpolateLongitude(179, -179, 0.5))).toBeCloseTo(180, 5);
    expect(Math.abs(interpolateLongitude(-179, 179, 0.5))).toBeCloseTo(180, 5);
    expect(interpolateLongitude(178, -178, 0.25)).toBeCloseTo(179, 5);
    expect(interpolateLongitude(178, -178, 0.75)).toBeCloseTo(-179, 5);

    const samples: HistorySample[] = [
      { timeMs: BASE_MS, lon: 179, lat: 10, altitudeMeters: 1000 },
      { timeMs: BASE_MS + 60_000, lon: -179, lat: 12, altitudeMeters: 2000 },
    ];
    const mid = interpolateTrackAt(samples, BASE_MS + 30_000);
    expect(mid).not.toBeNull();
    expect(Math.abs(mid!.lon)).toBeCloseTo(180, 4);
    expect(mid!.lat).toBeCloseTo(11, 5);
    expect(mid!.altitudeMeters).toBeCloseTo(1500, 5);
    expect(mid!.headingDeg).toBeGreaterThan(30);
    expect(mid!.headingDeg).toBeLessThan(60);
    expect(mid!.trail).toHaveLength(2);
  });

  it('never extrapolates before first or after last sample, never bridges gaps > maxGapMs, and trims trail to windowMs (m2)', () => {
    const samples: HistorySample[] = [
      { timeMs: BASE_MS, lon: 0, lat: 40 },
      { timeMs: BASE_MS + 5 * 60_000, lon: 1, lat: 40 },
      // 30-minute telemetry gap (> 15-min default maxGapMs)
      { timeMs: BASE_MS + 35 * 60_000, lon: 5, lat: 42 },
      { timeMs: BASE_MS + 40 * 60_000, lon: 6, lat: 42 },
    ];

    expect(interpolateTrackAt(samples, BASE_MS - 1)).toBeNull();
    expect(interpolateTrackAt(samples, BASE_MS + 40 * 60_000 + 1)).toBeNull();
    expect(
      interpolateTrackAt(
        samples,
        BASE_MS + 20 * 60_000,
        DEFAULT_MAX_INTERPOLATION_GAP_MS,
      ),
    ).toBeNull();

    const afterGap = interpolateTrackAt(samples, BASE_MS + 37 * 60_000);
    expect(afterGap).not.toBeNull();
    expect(afterGap!.lon).toBeCloseTo(5.4, 4);
    expect(afterGap!.trail).toHaveLength(2);
    expect(afterGap!.trail[0]!.lon).toBe(5);
    expect(afterGap!.trail[1]!.lon).toBeCloseTo(5.4, 5);

    // Trail is strictly trimmed to active windowMs (m2)
    const sixHourContinuous: HistorySample[] = Array.from({ length: 37 }, (_, i) => ({
      timeMs: BASE_MS + i * 10 * 60_000,
      lon: -10 + i * 0.5,
      lat: 40,
      gapBefore: false,
    }));
    const endMs = BASE_MS + 36 * 10 * 60_000;
    const oneHourView = interpolateTrackAt(
      sixHourContinuous,
      endMs,
      DEFAULT_MAX_INTERPOLATION_GAP_MS,
      TIMELINE_WINDOW_MS['1h'],
    );
    const sixHourView = interpolateTrackAt(
      sixHourContinuous,
      endMs,
      DEFAULT_MAX_INTERPOLATION_GAP_MS,
      TIMELINE_WINDOW_MS['6h'],
    );
    expect(oneHourView!.trail.length).toBeLessThanOrEqual(8);
    expect(Date.parse(oneHourView!.trail[0]!.timestamp)).toBeGreaterThanOrEqual(
      endMs - TIMELINE_WINDOW_MS['1h'],
    );
    expect(sixHourView!.trail.length).toBe(37);
  });

  it('projects moving tracks, windowed events, and static cameras honestly', () => {
    const eventFeat = makePointFeature(
      'eq-1',
      'usgs-earthquakes',
      'hazards',
      -3.5,
      37.2,
      new Date(BASE_MS - 2 * 60 * 60_000).toISOString(),
    );
    expect(
      projectFeatureAtTime(eventFeat, [], BASE_MS, TIMELINE_WINDOW_MS['1h']),
    ).toBeNull();
    expect(
      projectFeatureAtTime(eventFeat, [], BASE_MS, TIMELINE_WINDOW_MS['6h']),
    ).not.toBeNull();
    expect(
      projectFeatureAtTime(
        eventFeat,
        [],
        BASE_MS - 3 * 60 * 60_000,
        TIMELINE_WINDOW_MS['24h'],
      ),
    ).toBeNull();

    const camFeat = makePointFeature(
      'cam-1',
      'public-cameras',
      'cameras',
      -3.7,
      40.4,
      new Date(BASE_MS).toISOString(),
    );
    const camProjected = projectFeatureAtTime(
      camFeat,
      [],
      BASE_MS - 12 * 60 * 60_000,
      TIMELINE_WINDOW_MS['1h'],
    );
    expect(camProjected?.properties.timestamp).toBe(camFeat.properties.timestamp);
  });
});

describe('ClientHistoryBuffer 24h continuity (B1), out-of-order SGP4 tracks (I2), and 10k scale (C1, D2, m1)', () => {
  it('keeps 100% continuous playback across 1h, 6h, and 24h @10s while preserving real observation gaps (B1, D1, D4)', () => {
    const buf = new ClientHistoryBuffer(100, 64, 24 * 60 * 60_000, 1_500);
    const key = ClientHistoryBuffer.key('adsb-aviation', 'cont-1');

    // Feed 24 continuous hours at 10-second intervals (8,640 samples)
    const totalSamples = 24 * 360;
    for (let i = 0; i <= totalSamples; i++) {
      const t = BASE_MS + i * 10_000;
      buf.recordSample(key, { timeMs: t, lon: -10 + i * 0.002, lat: 40 }, t);
    }

    const samples = buf.getSamples('adsb-aviation', 'cont-1');
    expect(samples.length).toBeLessThanOrEqual(64);
    expect(samples[0]!.timeMs).toBe(BASE_MS);
    expect(samples[samples.length - 1]!.timeMs).toBe(BASE_MS + totalSamples * 10_000);

    // Every single checkpoint across the full 24h span MUST interpolate cleanly (100% visible!)
    for (let h = 0; h <= 24; h++) {
      const target = BASE_MS + h * 60 * 60_000;
      const state = buf.interpolateAt(
        'adsb-aviation',
        'cont-1',
        target,
        TIMELINE_WINDOW_MS['24h'],
      );
      expect(state, `visible at hour ${h}`).not.toBeNull();
    }

    // Recent 15-minute window keeps denser sampling than older hours
    const endMs = BASE_MS + totalSamples * 10_000;
    const recentCount = samples.filter((s) => endMs - s.timeMs <= 15 * 60_000).length;
    expect(recentCount).toBeGreaterThanOrEqual(3);

    // Out-of-order insertion inside a downsampled continuous span must NOT create false gaps (m3)
    buf.recordSample(
      key,
      { timeMs: BASE_MS + 6 * 3_600_000 + 123_000, lon: -5, lat: 40 },
      endMs,
    );
    buf.recordSample(
      key,
      { timeMs: BASE_MS + 14 * 3_600_000 + 456_000, lon: 0, lat: 40 },
      endMs,
    );
    for (let h = 0; h <= 24; h++) {
      const target = BASE_MS + h * 60 * 60_000 + 30_000;
      if (target > endMs) continue;
      expect(
        buf.interpolateAt('adsb-aviation', 'cont-1', target, TIMELINE_WINDOW_MS['24h']),
        `continuous after out-of-order insert at hour ${h}`,
      ).not.toBeNull();
    }

    // A REAL 30-minute outage (e.g. background-tab throttle or feed drop) is STILL rejected!
    const gapBuf = new ClientHistoryBuffer(100, 64, 24 * 60 * 60_000, 1_500);
    const gapKey = ClientHistoryBuffer.key('adsb-aviation', 'gap-1');
    for (let m = 0; m < 60; m++) {
      const t = BASE_MS + m * 60_000;
      gapBuf.recordSample(gapKey, { timeMs: t, lon: -5 + m * 0.05, lat: 40 }, t);
    }
    // 30-minute silence from m=60 to m=90
    for (let m = 90; m < 150; m++) {
      const t = BASE_MS + m * 60_000;
      gapBuf.recordSample(gapKey, { timeMs: t, lon: -5 + m * 0.05, lat: 40 }, t);
    }
    expect(
      gapBuf.interpolateAt('adsb-aviation', 'gap-1', BASE_MS + 30 * 60_000),
    ).not.toBeNull();
    expect(
      gapBuf.interpolateAt('adsb-aviation', 'gap-1', BASE_MS + 75 * 60_000),
    ).toBeNull();
    expect(
      gapBuf.interpolateAt('adsb-aviation', 'gap-1', BASE_MS + 120 * 60_000),
    ).not.toBeNull();
  });

  it('merges earlier SGP4 selectedTrail points after a newer live fix has already been recorded (I2)', () => {
    const buf = new ClientHistoryBuffer();
    const liveMs = BASE_MS + 45 * 60_000;
    const sat = makePointFeature(
      'iss',
      'celestrak-satellites',
      'space',
      15,
      45,
      new Date(liveMs).toISOString(),
    );
    // Live fix recorded FIRST
    buf.recordFeature('celestrak-satellites', sat, liveMs);
    expect(buf.getSamples('celestrak-satellites', 'iss')).toHaveLength(1);

    // 45-min SGP4 track arrives LATER with earlier timestamps
    const sgp4Trail = Array.from({ length: 15 }, (_, i) => ({
      lon: -15 + i * 2,
      lat: 35 + i * 0.5,
      altitudeMeters: 420_000,
      timestamp: new Date(BASE_MS + i * 3 * 60_000).toISOString(),
    }));
    buf.recordTrail('celestrak-satellites', 'iss', sgp4Trail, liveMs, sat);

    const merged = buf.getSamples('celestrak-satellites', 'iss');
    expect(merged.length).toBeGreaterThanOrEqual(15);
    expect(merged[0]!.timeMs).toBe(BASE_MS);
    expect(merged[merged.length - 1]!.timeMs).toBe(liveMs);

    const midSat = buf.interpolateAt(
      'celestrak-satellites',
      'iss',
      BASE_MS + 20 * 60_000,
      TIMELINE_WINDOW_MS['1h'],
    );
    expect(midSat).not.toBeNull();
    expect(midSat!.altitudeMeters).toBeCloseTo(420_000, 0);
  });

  it('caps 10,000 entities within bounded typed-array memory and computes coverage fast without per-sample allocations (C1, D2, m1)', () => {
    const buffer = new ClientHistoryBuffer(10_000, 64, 24 * 60 * 60_000, 1_000);
    const heapBefore = process.memoryUsage().heapUsed;

    for (let i = 0; i < 10_050; i++) {
      const k = ClientHistoryBuffer.key('adsb-aviation', `ac-${i}`);
      buffer.recordSample(
        k,
        { timeMs: BASE_MS + i * 10, lon: -10 + (i % 20), lat: 40 },
        BASE_MS + 10_050 * 10,
      );
      buffer.recordSample(
        k,
        { timeMs: BASE_MS + i * 10 + 5_000, lon: -9.5 + (i % 20), lat: 40.1 },
        BASE_MS + 10_050 * 10 + 5_000,
      );
    }
    const heapDeltaMb = (process.memoryUsage().heapUsed - heapBefore) / (1024 * 1024);

    expect(buffer.size).toBe(10_000);
    // Typed-array budget: 10,000 * 64 * 33 bytes = ~20.14 MiB
    expect(buffer.estimatedBytes()).toBeLessThanOrEqual(22 * 1024 * 1024);
    // Real V8 heap delta stays bounded (typed arrays + Map entries, well under 64 MB)
    expect(heapDeltaMb).toBeLessThan(64);

    // Zero-allocation coverage over 10,000 tracked entities runs in a few milliseconds (m1)
    const layerDesc: LayerDescriptor = {
      id: 'adsb-aviation',
      name: 'ADS-B',
      description: 'desc',
      category: 'aviation',
      transport: 'stream',
      attribution: { name: 'Demo', url: 'https://example.org', license: 'MIT' },
      capabilities: {
        supportsBbox: true,
        supportsTrails: true,
        supportsDetailFetch: true,
        supportsDemoMode: true,
      },
      filters: [],
      styleHint: { color: '#38bdf8', icon: 'plane' },
      health: {
        status: 'demo',
        lastUpdated: new Date(BASE_MS).toISOString(),
        entityCount: 1,
      },
    };
    const t0 = performance.now();
    const coverage = computeTimelineCoverage(
      buffer,
      [layerDesc],
      { 'adsb-aviation': true },
      {},
    );
    const elapsedMs = performance.now() - t0;

    expect(coverage.trackEntityCount).toBe(10_000);
    expect(elapsedMs).toBeLessThan(50);

    // Static infrastructure layers (e.g. OSM submarine cables) must not pollute event coverage (m2)
    const infraLayer: LayerDescriptor = {
      ...layerDesc,
      id: 'osm-submarine-cables',
      name: 'Submarine Cables (OSM)',
      category: 'infrastructure',
      transport: 'poll',
      styleHint: { color: '#14b8a6', icon: 'cable' },
    };
    const infraCoverage = computeTimelineCoverage(
      new ClientHistoryBuffer(),
      [infraLayer],
      { 'osm-submarine-cables': true },
      {
        'osm-submarine-cables': {
          features: [
            {
              type: 'Feature',
              id: 'osm-cable-1',
              geometry: {
                type: 'LineString',
                coordinates: [
                  [-5, 36],
                  [5, 43],
                ],
              },
              properties: {
                id: 'osm-cable-1',
                providerId: 'osm-submarine-cables',
                category: 'infrastructure',
                label: 'Cable',
                timestamp: new Date(BASE_MS).toISOString(),
                sourceAttribution: '© OpenStreetMap contributors, ODbL',
                metadata: {},
              },
            },
          ],
        },
      },
    );
    expect(infraCoverage.eventEarliestMs).toBeNull();
    expect(infraCoverage.eventLatestMs).toBeNull();
  });
});
