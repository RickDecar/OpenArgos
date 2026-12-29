import { describe, expect, it } from 'vitest';
import { advancePosition } from '../providers/geo-utils.js';

describe('geo-utils advancePosition', () => {
  it('wraps longitude cleanly across the antimeridian moving east and west', () => {
    const [eastLon] = advancePosition(179.9, 0, 90, 50_000);
    expect(eastLon).toBeLessThan(-179);
    expect(eastLon).toBeGreaterThan(-180);

    const [westLon] = advancePosition(-179.9, 0, 270, 50_000);
    expect(westLon).toBeGreaterThan(179);
    expect(westLon).toBeLessThan(180);
  });

  it('clamps latitude to [-85, 85] near the poles', () => {
    const [, northLat] = advancePosition(0, 84.95, 0, 100_000);
    expect(northLat).toBeLessThanOrEqual(85);

    const [, southLat] = advancePosition(0, -84.95, 180, 100_000);
    expect(southLat).toBeGreaterThanOrEqual(-85);
  });

  it('advances accurately north along a meridian (~1 deg per 111.195 km)', () => {
    const [lon, lat] = advancePosition(0, 0, 0, 111_195);
    expect(lon).toBeCloseTo(0, 3);
    expect(lat).toBeCloseTo(1, 2);
  });
});
