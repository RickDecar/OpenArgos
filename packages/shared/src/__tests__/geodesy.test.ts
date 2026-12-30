import { describe, expect, it } from 'vitest';
import {
  distanceMeters,
  greatCirclePoints,
  initialBearingDeg,
  splitAntimeridianLine,
  unwrapLongitudes,
} from '../utils/geodesy.js';
import { parseCoordinates } from '../utils/coordinates.js';

const LONDON = { lat: 51.5074, lon: -0.1278 };
const PARIS = { lat: 48.8566, lon: 2.3522 };

describe('geodesy', () => {
  it('matches known distances and bearings', () => {
    expect(distanceMeters(LONDON, PARIS) / 1000).toBeCloseTo(343.6, 0);
    expect(distanceMeters({ lat: 0, lon: 0 }, { lat: 0, lon: 1 }) / 1000).toBeCloseTo(
      111.2,
      1,
    );
    expect(initialBearingDeg(LONDON, PARIS)).toBeCloseTo(148.1, 0);
    expect(initialBearingDeg({ lat: 0, lon: 0 }, { lat: 0, lon: -1 })).toBe(270);
  });

  it('takes the short way across the antimeridian and over the pole', () => {
    const a = { lat: 0, lon: 179 };
    const b = { lat: 0, lon: -179 };
    expect(distanceMeters(a, b) / 1000).toBeCloseTo(222.4, 0);
    const line = unwrapLongitudes(greatCirclePoints(a, b, 8));
    expect(line[0]?.[0]).toBeCloseTo(179);
    expect(line.at(-1)?.[0]).toBeCloseTo(181);
    expect(distanceMeters({ lat: 89, lon: 0 }, { lat: 89, lon: 180 }) / 1000).toBeCloseTo(
      222.4,
      0,
    );
  });

  it('does not produce NaN for coincident or antipodal points', () => {
    expect(greatCirclePoints(LONDON, LONDON)).toHaveLength(2);
    expect(greatCirclePoints({ lat: 0, lon: 0 }, { lat: 0, lon: 180 })).toHaveLength(2);
  });

  it('splits antimeridian-crossing great-circle arcs into RFC 7946 MultiLineString segments', () => {
    const tokyo = { lat: 35.68, lon: 139.69 };
    const sf = { lat: 37.77, lon: -122.42 };
    const parts = splitAntimeridianLine(greatCirclePoints(tokyo, sf, 32));
    expect(parts).toHaveLength(2);
    expect(parts[0]?.at(-1)?.[0]).toBe(180);
    expect(parts[1]?.[0]?.[0]).toBe(-180);
    expect(parts[0]?.at(-1)?.[1]).toBe(parts[1]?.[0]?.[1]);
    for (const part of parts) {
      for (let i = 1; i < part.length; i += 1) {
        expect(Math.abs(part[i]![0] - part[i - 1]![0])).toBeLessThanOrEqual(180);
      }
    }
    expect(splitAntimeridianLine(greatCirclePoints(LONDON, PARIS, 16))).toHaveLength(1);
  });
});

describe('parseCoordinates', () => {
  it.each([
    ['40.4168, -3.7038', 40.4168, -3.7038],
    ['40.4168 -3.7038', 40.4168, -3.7038],
    ['33.45 S, 70.66 W', -33.45, -70.66],
    ['40° 25\' 0" N, 3° 42\' 36" W', 40.416667, -3.71],
    ['51°30′N 0°7′E', 51.5, 0.116667],
  ])('reads %s', (input, lat, lon) => {
    const result = parseCoordinates(input);
    expect(result?.ok).toBe(true);
    if (result?.ok) {
      expect(result.lat).toBeCloseTo(lat, 4);
      expect(result.lon).toBeCloseTo(lon, 4);
    }
  });

  it('rejects out-of-range values and ambiguous signs', () => {
    for (const input of ['91, 0', '0, 181', '-10 S, 5 E', "10°70'N 5°E"]) {
      expect(parseCoordinates(input)).toEqual({ ok: false, reason: 'range' });
    }
  });

  it('leaves place names to the geocoder', () => {
    for (const input of ['Madrid', 'Route 66', '1600 Pennsylvania Ave', '', '12']) {
      expect(parseCoordinates(input)).toBeNull();
    }
  });
});
