/**
 * Core coordinate transforms.
 *
 * Frames used throughout the app:
 *  - EQJ: J2000 mean equator (the frame catalog RA/Dec are given in).
 *         x → RA 0h on the equator, y → RA 6h, z → north celestial pole.
 *  - ENU: the observer's local horizon frame. x → East, y → North, z → Up (zenith).
 *         This is also the W3C DeviceOrientation "Earth frame", so device attitudes
 *         and sky positions share one world frame with no extra conversion.
 */
import * as Astronomy from 'astronomy-engine';

export interface Observer {
  /** Latitude in degrees, north positive. */
  lat: number;
  /** Longitude in degrees, east positive. */
  lon: number;
  /** Height above sea level in metres. */
  height?: number;
}

export type Vec3 = [number, number, number];
/** Row-major 3×3 matrix. */
export type Mat3 = [number, number, number, number, number, number, number, number, number];

const DEG = Math.PI / 180;

export function toAstroObserver(o: Observer): Astronomy.Observer {
  return new Astronomy.Observer(o.lat, o.lon, o.height ?? 0);
}

/** Unit vector in EQJ for right ascension / declination given in radians. */
export function radecToVec(ra: number, dec: number): Vec3 {
  const c = Math.cos(dec);
  return [c * Math.cos(ra), c * Math.sin(ra), Math.sin(dec)];
}

/**
 * Rotation from EQJ to the observer's ENU frame at `date`.
 * Includes precession, nutation and Earth rotation (apparent sidereal time),
 * computed by astronomy-engine. Refraction and aberration are not included
 * (both well under the accuracy of a phone compass).
 */
export function eqjToEnu(date: Date, observer: Observer): Mat3 {
  const time = Astronomy.MakeTime(date);
  const rot = Astronomy.Rotation_EQJ_HOR(time, toAstroObserver(observer));
  // astronomy-engine's HOR frame is x=north, y=west, z=zenith. Rotate the basis
  // vectors rather than relying on its internal matrix index order.
  const cols = ([
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ] as Vec3[]).map(([x, y, z]) => {
    const h = Astronomy.RotateVector(rot, new Astronomy.Vector(x, y, z, time));
    return [-h.y, h.x, h.z] as Vec3; // → East, North, Up
  });
  return [
    cols[0][0], cols[1][0], cols[2][0],
    cols[0][1], cols[1][1], cols[2][1],
    cols[0][2], cols[1][2], cols[2][2],
  ];
}

export function applyMat3(m: Mat3, v: Vec3): Vec3 {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

/** Altitude and azimuth (degrees) of an ENU direction. Azimuth is clockwise from north, 0..360. */
export function enuToAltAz(v: Vec3): { alt: number; az: number } {
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  const alt = Math.asin(v[2] / len) / DEG;
  let az = Math.atan2(v[0], v[1]) / DEG;
  if (az < 0) az += 360;
  return { alt, az };
}

/** ENU unit vector for an altitude/azimuth in degrees. */
export function altAzToEnu(alt: number, az: number): Vec3 {
  const a = alt * DEG;
  const z = az * DEG;
  return [Math.cos(a) * Math.sin(z), Math.cos(a) * Math.cos(z), Math.sin(a)];
}

/**
 * Standard atmospheric refraction (Bennett), degrees to add to the true altitude.
 * Only matters near the horizon (~0.5° at 0°).
 */
export function refraction(altDeg: number): number {
  if (altDeg < -1.5) return 0;
  return 1.02 / Math.tan((altDeg + 10.3 / (altDeg + 5.11)) * DEG) / 60;
}

export function compassPoint(az: number): string {
  const pts = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  return pts[Math.round((((az % 360) + 360) % 360) / 22.5) % 16];
}
