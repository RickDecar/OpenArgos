const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const EARTH_RADIUS_M = 6_371_000;

/**
 * Advances a WGS84 coordinate along a heading (degrees clockwise from North)
 * by a given distance in meters using spherical earth destination math.
 * Normalizes longitude to `[-180, 180]` across the antimeridian and clamps latitude to `[-85, 85]`.
 */
export function advancePosition(
  lon: number,
  lat: number,
  headingDeg: number,
  distanceMeters: number,
): [number, number] {
  const angularDist = distanceMeters / EARTH_RADIUS_M;
  const bearing = headingDeg * DEG_TO_RAD;
  const lat1 = lat * DEG_TO_RAD;
  const lon1 = lon * DEG_TO_RAD;

  const lat2 = Math.asin(
    Math.sin(lat1) * Math.cos(angularDist) +
      Math.cos(lat1) * Math.sin(angularDist) * Math.cos(bearing),
  );
  const lon2 =
    lon1 +
    Math.atan2(
      Math.sin(bearing) * Math.sin(angularDist) * Math.cos(lat1),
      Math.cos(angularDist) - Math.sin(lat1) * Math.sin(lat2),
    );

  const normalizedLon = ((lon2 * RAD_TO_DEG + 540) % 360) - 180;
  const clampedLat = Math.max(-85, Math.min(85, lat2 * RAD_TO_DEG));
  return [Number(normalizedLon.toFixed(5)), Number(clampedLat.toFixed(5))];
}
