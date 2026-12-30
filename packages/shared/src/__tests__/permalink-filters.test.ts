import { describe, expect, it } from 'vitest';
import {
  parsePermalink,
  serializePermalink,
  type PermalinkState,
} from '../schemas/permalink.js';

const BASE: PermalinkState = {
  mode: 'globe',
  lon: 0,
  lat: 0,
  zoom: 3,
  pitch: 0,
  bearing: 0,
  projection: 'globe',
  buildings: true,
  disabledLayers: [],
};

describe('permalink layer filters', () => {
  it('round-trips strings, numbers and booleans', () => {
    const layerFilters = {
      'adsb-aviation': { search: 'IB 32.1&x=#', minAltitude: 3000 },
      'usgs-earthquakes': { tsunamiOnly: true, minMagnitude: 4.5 },
    };
    const query = serializePermalink({ ...BASE, layerFilters });
    expect(parsePermalink(query).layerFilters).toEqual(layerFilters);
  });

  it('never throws on oversized or invalid user filter state', () => {
    const layerFilters = {
      'celestrak-satellites': { search: 'x'.repeat(80), minAltitudeKm: Number.NaN },
      'Not A Layer': { search: 'a' },
    };
    const query = serializePermalink({ ...BASE, layerFilters });
    expect(parsePermalink(query).layerFilters).toEqual({
      'celestrak-satellites': { search: 'x'.repeat(64) },
    });
  });

  it('omits values that do not filter anything', () => {
    const query = serializePermalink({
      ...BASE,
      layerFilters: { 'ais-maritime': { search: '', vesselClass: 'all', on: false } },
    });
    expect(query).not.toContain('f=');
  });

  it('ignores malformed entries without losing valid parameters', () => {
    const parsed = parsePermalink(
      '?lat=10&f=junk&f=BAD.x.s1&f=ais-maritime.__proto__.s1&f=ais-maritime.a.q1' +
        `&f=ais-maritime.b.nabc&f=ais-maritime.c.byes&f=ais-maritime.d.s${'x'.repeat(65)}` +
        '&f=ais-maritime.minSpeed.n5',
    );
    expect(parsed.lat).toBe(10);
    expect(parsed.layerFilters).toEqual({ 'ais-maritime': { minSpeed: 5 } });
  });

  it('caps the number of entries', () => {
    const query = Array.from({ length: 80 }, (_, i) => `f=ais-maritime.k${i}.n1`);
    const parsed = parsePermalink(`?${query.join('&')}`);
    expect(Object.keys(parsed.layerFilters?.['ais-maritime'] ?? {})).toHaveLength(24);
  });
});
