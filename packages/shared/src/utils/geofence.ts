import type { LonLat } from './geodesy.js';

/** Shifts `lon` by whole turns so it lies within 180 degrees of `reference`. */
function nearLongitude(lon: number, reference: number): number {
  return lon - 360 * Math.round((lon - reference) / 360);
}

/** Ring with continuous longitudes: no edge spans more than 180 degrees. */
function unwrapRing(ring: readonly LonLat[]): Array<[number, number]> {
  let previous = ring[0]?.lon ?? 0;
  return ring.map(({ lon, lat }) => {
    previous = nearLongitude(lon, previous);
    return [previous, lat];
  });
}

/**
 * Even-odd point-in-polygon test in longitude/latitude space. Handles rings crossing
 * the antimeridian; rings that enclose a pole are not supported.
 */
export function pointInArea(point: LonLat, ring: readonly LonLat[]): boolean {
  if (ring.length < 3) return false;
  const vertices = unwrapRing(ring);
  const lons = vertices.map(([lon]) => lon);
  const x = nearLongitude(point.lon, (Math.min(...lons) + Math.max(...lons)) / 2);
  let inside = false;
  for (let i = 0, j = vertices.length - 1; i < vertices.length; j = i++) {
    const [xi, yi] = vertices[i]!;
    const [xj, yj] = vertices[j]!;
    if (
      yi > point.lat !== yj > point.lat &&
      x < ((xj - xi) * (point.lat - yi)) / (yj - yi) + xi
    ) {
      inside = !inside;
    }
  }
  return inside;
}

/** Vertex average of a ring, safe across the antimeridian. */
export function areaCenter(ring: readonly LonLat[]): LonLat {
  const vertices = unwrapRing(ring);
  const count = vertices.length || 1;
  const lon = vertices.reduce((sum, [x]) => sum + x, 0) / count;
  const lat = vertices.reduce((sum, [, y]) => sum + y, 0) / count;
  return { lon: lon - 360 * Math.round(lon / 360), lat };
}

/** Keeps the part of a ring on one side of a meridian (Sutherland-Hodgman). */
function clipRing(
  ring: Array<[number, number]>,
  meridian: number,
  keepWest: boolean,
): Array<[number, number]> {
  const isInside = ([x]: [number, number]) => (keepWest ? x <= meridian : x >= meridian);
  return ring.flatMap((current, i) => {
    const previous = ring[(i + ring.length - 1) % ring.length]!;
    const output: Array<[number, number]> = [];
    if (isInside(current) !== isInside(previous)) {
      const t = (meridian - previous[0]) / (current[0] - previous[0]);
      output.push([meridian, previous[1] + t * (current[1] - previous[1])]);
    }
    if (isInside(current)) output.push(current);
    return output;
  });
}

function signedArea(ring: Array<[number, number]>): number {
  return ring.reduce((sum, [x, y], i) => {
    const [nx, ny] = ring[(i + 1) % ring.length]!;
    return sum + x * ny - nx * y;
  }, 0);
}

/** Rings below this shoelace sum (in square degrees) are lines or points, not areas. */
const MIN_RING_AREA = 1e-9;

/**
 * RFC 7946 polygons for a ring: counter-clockwise, closed, and cut at the
 * antimeridian, so one ring may yield two polygons. A ring enclosing no area yields none.
 */
export function areaToPolygons(ring: readonly LonLat[]): Array<Array<[number, number]>> {
  const vertices = unwrapRing(ring);
  const lons = vertices.map(([lon]) => lon);
  let parts: Array<{ ring: Array<[number, number]>; shift: number }> = [
    { ring: vertices, shift: 0 },
  ];
  if (Math.max(...lons) > 180) {
    parts = [
      { ring: clipRing(vertices, 180, true), shift: 0 },
      { ring: clipRing(vertices, 180, false), shift: -360 },
    ];
  } else if (Math.min(...lons) < -180) {
    parts = [
      { ring: clipRing(vertices, -180, false), shift: 0 },
      { ring: clipRing(vertices, -180, true), shift: 360 },
    ];
  }
  return parts
    .filter(
      (part) => part.ring.length >= 3 && Math.abs(signedArea(part.ring)) > MIN_RING_AREA,
    )
    .map((part) => {
      const ordered = signedArea(part.ring) < 0 ? [...part.ring].reverse() : part.ring;
      const shifted = ordered.map(([x, y]) => [x + part.shift, y] as [number, number]);
      return [...shifted, shifted[0]!];
    });
}
