import { describe, expect, it, vi } from 'vitest';
import {
  aggregateAurora,
  createNoaaAuroraProvider,
} from '../providers/spaceweather/aurora.provider.js';

const NOW = Date.parse('2026-12-30T10:00:00.000Z');
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
const live = { demoMode: false, logger };

function payload(observed: string) {
  return new Response(
    JSON.stringify({
      'Observation Time': observed,
      'Forecast Time': observed,
      coordinates: [
        [350, 67, 40],
        [351, 67, 60],
        [10, -70, 25],
        [20, 60, 5],
      ],
    }),
  );
}

describe('NOAA aurora provider', () => {
  it('keeps the strongest sample per cell, wraps longitudes and skips bad rows', () => {
    const at = '2026-12-30T10:00:00.000Z';
    const features = aggregateAurora(
      [[350, 67, 40], [351, 67, 60], [20, 60, 5], [999, 0, 50], ['a', 1, 2], null],
      at,
      at,
      false,
    );
    expect(features).toHaveLength(1);
    expect(features[0]?.geometry).toMatchObject({ coordinates: [-9, 67] });
    expect(features[0]?.properties.metadata.probability).toBe(60);
  });

  it('serves labelled synthetic ovals in DEMO_MODE without network', async () => {
    const fetchFn = vi.fn();
    const provider = createNoaaAuroraProvider({ fetchFn, now: () => NOW });
    const { features } = await provider.fetchSnapshot({}, { demoMode: true, logger });
    expect(fetchFn).not.toHaveBeenCalled();
    expect(features.length).toBeGreaterThan(40);
    expect(features.every((f) => f.properties.label.startsWith('[DEMO] '))).toBe(true);
  });

  it('keeps recent data through an outage and clears it once it expires', async () => {
    let time = NOW;
    const fetchFn = vi.fn(() => Promise.resolve(payload('2026-12-30T09:55:00Z')));
    const provider = createNoaaAuroraProvider({ fetchFn, now: () => time });
    expect((await provider.fetchSnapshot({}, live)).features).toHaveLength(2);

    fetchFn.mockImplementation(() => Promise.reject(new Error('down')));
    time += 60 * 60 * 1000;
    expect((await provider.fetchSnapshot({}, live)).features).toHaveLength(2);
    expect((await provider.healthCheck()).status).toBe('degraded');

    time += 3 * 60 * 60 * 1000;
    expect((await provider.fetchSnapshot({}, live)).features).toHaveLength(0);
    expect((await provider.healthCheck()).status).toBe('offline');
  });

  it('never publishes an already expired observation', async () => {
    const provider = createNoaaAuroraProvider({
      fetchFn: () => Promise.resolve(payload('2026-12-29T00:00:00Z')),
      now: () => NOW,
    });
    expect((await provider.fetchSnapshot({}, live)).features).toHaveLength(0);
    expect((await provider.healthCheck()).status).toBe('offline');
  });
});
