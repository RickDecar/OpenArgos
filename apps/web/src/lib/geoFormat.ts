/** Formats decimal WGS84 coordinates with N/S/E/W hemisphere indicators. */
export function formatCoordDecimal(lon: number, lat: number): string {
  const latDir = lat >= 0 ? 'N' : 'S';
  const lonDir = lon >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(4)}° ${latDir}, ${Math.abs(lon).toFixed(4)}° ${lonDir}`;
}

/** Converts a signed decimal degree angle to Degrees-Minutes-Seconds format. */
export function toDms(
  value: number,
  posHemisphere: string,
  negHemisphere: string,
): string {
  const hemi = value >= 0 ? posHemisphere : negHemisphere;
  const abs = Math.abs(value);
  const deg = Math.floor(abs);
  const minFloat = (abs - deg) * 60;
  const min = Math.floor(minFloat);
  const sec = ((minFloat - min) * 60).toFixed(1);
  return `${deg}°${String(min).padStart(2, '0')}'${sec.padStart(4, '0')}"${hemi}`;
}

/** Formats a WGS84 `(lon, lat)` coordinate pair in DMS notation. */
export function formatCoordDms(lon: number, lat: number): string {
  return `${toDms(lat, 'N', 'S')}  ${toDms(lon, 'E', 'W')}`;
}

/** Converts altitude in meters to feet (rounded). */
export function metersToFeet(meters: number): number {
  return Math.round(meters * 3.28084);
}

/** Converts speed in knots to kilometers per hour (rounded). */
export function knotsToKmh(knots: number): number {
  return Math.round(knots * 1.852);
}
