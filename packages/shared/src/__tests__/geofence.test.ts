import { describe, expect, it } from 'vitest';
import { annotationSchema } from '../schemas/annotation.js';
import { areaToPolygons, pointInArea } from '../utils/geofence.js';

const square = [
  { lon: 0, lat: 0 },
  { lon: 0, lat: 10 },
  { lon: 10, lat: 10 },
  { lon: 10, lat: 0 },
];
const dateline = [
  { lon: 170, lat: -10 },
  { lon: -170, lat: -10 },
  { lon: -170, lat: 10 },
  { lon: 170, lat: 10 },
];

describe('areas of interest', () => {
  it('tells inside from outside', () => {
    expect(pointInArea({ lon: 5, lat: 5 }, square)).toBe(true);
    expect(pointInArea({ lon: 15, lat: 5 }, square)).toBe(false);
    expect(pointInArea({ lon: 5, lat: 5 }, square.slice(0, 2))).toBe(false);
  });

  it('handles rings crossing the antimeridian', () => {
    expect(pointInArea({ lon: 175, lat: 0 }, dateline)).toBe(true);
    expect(pointInArea({ lon: -175, lat: 0 }, dateline)).toBe(true);
    expect(pointInArea({ lon: 0, lat: 0 }, dateline)).toBe(false);
  });

  it('exports counter-clockwise closed rings', () => {
    const [ring, ...rest] = areaToPolygons(square);
    expect(rest).toHaveLength(0);
    expect(ring).toEqual([
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 0],
      [10, 0],
    ]);
  });

  it('cuts a ring at the antimeridian, keeping longitudes in range', () => {
    const parts = areaToPolygons(dateline);
    expect(parts).toHaveLength(2);
    for (const ring of parts) {
      const lons = ring.map(([lon]) => lon);
      expect(Math.max(...lons) - Math.min(...lons)).toBe(10);
      expect(lons.every((lon) => lon >= -180 && lon <= 180)).toBe(true);
    }
  });

  it('rejects malformed stored annotations', () => {
    const base = { id: 'a', createdAt: '2026-12-30T00:00:00.000Z' };
    const area = { ...base, kind: 'area', name: 'x', ring: square };
    expect(annotationSchema.safeParse(area).success).toBe(true);
    expect(
      annotationSchema.safeParse({ ...area, ring: square.slice(0, 2) }).success,
    ).toBe(false);
    expect(
      annotationSchema.safeParse({
        ...base,
        kind: 'note',
        point: { lon: 999, lat: 0 },
        text: 'x',
      }).success,
    ).toBe(false);
  });
});
