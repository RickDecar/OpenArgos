import SunCalc from 'suncalc';

const EARTH_RADIUS_M = 6_371_008.8;
const RAD = Math.PI / 180;
/** Sun altitude at which its upper limb touches the horizon (refraction included). */
const HORIZON_DEG = -0.833;
/** Below this altitude the projected shadow is capped to keep geometry finite. */
export const MIN_SHADOW_ALTITUDE_DEG = 1;

export interface SolarPosition {
  /** Compass azimuth, degrees clockwise from true north. */
  azimuthDeg: number;
  /** Geometric altitude above the horizon, degrees. */
  altitudeDeg: number;
}

export interface SolarEvents {
  sunrise: Date | null;
  sunset: Date | null;
  solarNoon: Date;
  /** Set when the sun neither rises nor sets that day. */
  polar: 'midnight-sun' | 'polar-night' | null;
}

export interface Shadow {
  lengthMeters: number;
  bearingDeg: number;
  capped: boolean;
}

/** Sun position for a UTC instant at a WGS84 point. */
export function getSolarPosition(date: Date, lat: number, lon: number): SolarPosition {
  const { azimuth, altitude } = SunCalc.getPosition(date, lat, lon);
  // SunCalc measures azimuth from south, positive westwards.
  return {
    azimuthDeg: (azimuth / RAD + 180 + 360) % 360,
    altitudeDeg: altitude / RAD,
  };
}

/** Sunrise, sunset and solar noon for the local solar day of a `YYYY-MM-DD` date. */
export function getSolarEvents(isoDate: string, lat: number, lon: number): SolarEvents {
  const localNoon = new Date(Date.parse(`${isoDate}T12:00:00Z`) - (lon / 15) * 3_600_000);
  const times = SunCalc.getTimes(localNoon, lat, lon);
  const valid = (d: Date) => (Number.isNaN(d.getTime()) ? null : d);
  const sunrise = valid(times.sunrise);
  const sunset = valid(times.sunset);
  let polar: SolarEvents['polar'] = null;
  if (!sunrise || !sunset) {
    const noon = getSolarPosition(times.solarNoon, lat, lon);
    polar = noon.altitudeDeg > HORIZON_DEG ? 'midnight-sun' : 'polar-night';
  }
  return { sunrise, sunset, solarNoon: times.solarNoon, polar };
}

/** Flat-ground shadow of a vertical object, or `null` when the sun is not above the horizon. */
export function computeShadow(heightMeters: number, sun: SolarPosition): Shadow | null {
  if (!(heightMeters > 0) || sun.altitudeDeg <= 0) return null;
  const capped = sun.altitudeDeg < MIN_SHADOW_ALTITUDE_DEG;
  const altitude = Math.max(sun.altitudeDeg, MIN_SHADOW_ALTITUDE_DEG);
  return {
    lengthMeters: heightMeters / Math.tan(altitude * RAD),
    bearingDeg: (sun.azimuthDeg + 180) % 360,
    capped,
  };
}

/**
 * Great-circle destination from a point. Longitude stays continuous with the
 * origin (it may exceed ±180) so lines do not wrap around the globe.
 */
export function destinationPoint(
  lon: number,
  lat: number,
  bearingDeg: number,
  distanceMeters: number,
): [number, number] {
  const d = distanceMeters / EARTH_RADIUS_M;
  const b = bearingDeg * RAD;
  const lat1 = lat * RAD;
  const lat2 = Math.asin(
    Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(b),
  );
  const dLon = Math.atan2(
    Math.sin(b) * Math.sin(d) * Math.cos(lat1),
    Math.cos(d) - Math.sin(lat1) * Math.sin(lat2),
  );
  return [lon + dLon / RAD, lat2 / RAD];
}
