/** Spherical-earth geodesy in WGS84 degrees (mean radius), accurate to ~0.5 %. */
export interface LonLat {
  lon: number;
  lat: number;
}

export const EARTH_RADIUS_METERS = 6_371_008.8;
export const METERS_PER_NAUTICAL_MILE = 1852;

const toRad = (deg: number) => (deg * Math.PI) / 180;
const toDeg = (rad: number) => (rad * 180) / Math.PI;

/** Central angle between two points, in radians (haversine). */
function centralAngle(a: LonLat, b: LonLat): number {
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Great-circle distance in meters. */
export function distanceMeters(a: LonLat, b: LonLat): number {
  return centralAngle(a, b) * EARTH_RADIUS_METERS;
}

/** Initial great-circle bearing from `a` to `b`, degrees clockwise from north in [0, 360). */
export function initialBearingDeg(a: LonLat, b: LonLat): number {
  const dLon = toRad(b.lon - a.lon);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

/**
 * Rewrites longitudes so consecutive vertices never jump more than 180 degrees,
 * which keeps lines crossing the antimeridian from wrapping around the whole map.
 */
export function unwrapLongitudes(points: readonly LonLat[]): Array<[number, number]> {
  let previous: number | null = null;
  return points.map(({ lon, lat }) => {
    let next = lon;
    if (previous !== null) {
      while (next - previous > 180) next -= 360;
      while (next - previous < -180) next += 360;
    }
    previous = next;
    return [next, lat];
  });
}

/**
 * Splits a WGS84 polyline into RFC 7946 §3.1.9 antimeridian-safe coordinate rings
 * so every segment stays within `[-180, 180]` and never jumps more than 180° longitude.
 */
export function splitAntimeridianLine(
  points: readonly LonLat[],
): Array<Array<[number, number]>> {
  if (points.length === 0) return [];
  const first = points[0]!;
  const lines: Array<Array<[number, number]>> = [];
  let current: Array<[number, number]> = [[first.lon, first.lat]];

  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const dLon = b.lon - a.lon;

    if (Math.abs(dLon) <= 180) {
      current.push([b.lon, b.lat]);
      continue;
    }

    // Crosses the ±180° antimeridian: split cleanly at the exact crossing latitude.
    const exitLon = a.lon >= 0 ? 180 : -180;
    const entryLon = -exitLon;
    const unwrappedB = b.lon + (a.lon >= 0 ? 360 : -360);
    const denom = unwrappedB - a.lon;
    const t = denom === 0 ? 0.5 : (exitLon - a.lon) / denom;
    const crossLat = Number((a.lat + t * (b.lat - a.lat)).toFixed(6));

    current.push([exitLon, crossLat]);
    lines.push(current);
    current = [
      [entryLon, crossLat],
      [b.lon, b.lat],
    ];
  }

  lines.push(current);
  return lines;
}

/** Samples the great-circle arc between two points, endpoints included. */
export function greatCirclePoints(a: LonLat, b: LonLat, segments = 64): LonLat[] {
  const delta = centralAngle(a, b);
  // Coincident or antipodal points have no single great circle to interpolate.
  if (delta < 1e-9 || Math.abs(Math.PI - delta) < 1e-6) return [a, b];
  const lat1 = toRad(a.lat);
  const lon1 = toRad(a.lon);
  const lat2 = toRad(b.lat);
  const lon2 = toRad(b.lon);
  return Array.from({ length: segments + 1 }, (_, i) => {
    const f = i / segments;
    const p = Math.sin((1 - f) * delta) / Math.sin(delta);
    const q = Math.sin(f * delta) / Math.sin(delta);
    const x = p * Math.cos(lat1) * Math.cos(lon1) + q * Math.cos(lat2) * Math.cos(lon2);
    const y = p * Math.cos(lat1) * Math.sin(lon1) + q * Math.cos(lat2) * Math.sin(lon2);
    const z = p * Math.sin(lat1) + q * Math.sin(lat2);
    return { lat: toDeg(Math.atan2(z, Math.hypot(x, y))), lon: toDeg(Math.atan2(y, x)) };
  });
}
