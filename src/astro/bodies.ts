/** Solar-system bodies via astronomy-engine. Positions are topocentric, in EQJ. */
import * as Astronomy from 'astronomy-engine';
import { type Observer, type Vec3, toAstroObserver } from './sky';

export type BodyId = 'Sun' | 'Moon' | 'Mercury' | 'Venus' | 'Mars' | 'Jupiter' | 'Saturn';

export const BODY_IDS: BodyId[] = ['Sun', 'Moon', 'Mercury', 'Venus', 'Mars', 'Jupiter', 'Saturn'];

/** Display colours (sRGB 0..1), roughly matching naked-eye appearance. */
export const BODY_COLORS: Record<BodyId, Vec3> = {
  Sun: [1.0, 0.92, 0.7],
  Moon: [0.95, 0.94, 0.9],
  Mercury: [0.85, 0.8, 0.72],
  Venus: [1.0, 0.97, 0.88],
  Mars: [1.0, 0.55, 0.35],
  Jupiter: [1.0, 0.9, 0.75],
  Saturn: [0.98, 0.86, 0.6],
};

const SUN_RADIUS_KM = 696_000;
const MOON_RADIUS_KM = 1_737.4;
const AU_KM = 149_597_870.7;

export interface BodyState {
  id: BodyId;
  /** Unit direction in EQJ (topocentric, aberration-corrected). */
  dir: Vec3;
  /** Distance from the observer in AU. */
  dist: number;
  /** Visual magnitude. */
  mag: number;
  /** Apparent angular radius in degrees. */
  radiusDeg: number;
  /** Illuminated fraction 0..1 (Moon and planets). */
  phase: number;
}

export function computeBodies(date: Date, observer: Observer): BodyState[] {
  const obs = toAstroObserver(observer);
  return BODY_IDS.map((id) => {
    const body = Astronomy.Body[id];
    const eq = Astronomy.Equator(body, date, obs, false, true);
    const len = Math.hypot(eq.vec.x, eq.vec.y, eq.vec.z);
    const ill = Astronomy.Illumination(body, date);
    const radiusKm = id === 'Sun' ? SUN_RADIUS_KM : id === 'Moon' ? MOON_RADIUS_KM : 0;
    return {
      id,
      dir: [eq.vec.x / len, eq.vec.y / len, eq.vec.z / len] as Vec3,
      dist: eq.dist,
      mag: ill.mag,
      radiusDeg: radiusKm ? (Math.atan(radiusKm / (eq.dist * AU_KM)) * 180) / Math.PI : 0,
      phase: ill.phase_fraction,
    };
  });
}

export interface RiseSet {
  rise: Date | null;
  set: Date | null;
  /** Set when the object never crosses the horizon within the search window. */
  always?: 'up' | 'down';
}

/** Next rise and set within 24h of `date`. Works for bodies and for any fixed RA/Dec (stars). */
export function riseSet(
  date: Date,
  observer: Observer,
  target: { body: BodyId } | { raHours: number; decDeg: number },
  currentAltDeg: number,
): RiseSet {
  const obs = toAstroObserver(observer);
  let body: Astronomy.Body;
  if ('body' in target) {
    body = Astronomy.Body[target.body];
  } else {
    body = Astronomy.Body.Star1;
    Astronomy.DefineStar(body, target.raHours, target.decDeg, 1000);
  }
  const rise = Astronomy.SearchRiseSet(body, obs, +1, date, 1.05);
  const set = Astronomy.SearchRiseSet(body, obs, -1, date, 1.05);
  const out: RiseSet = { rise: rise?.date ?? null, set: set?.date ?? null };
  if (!rise && !set) out.always = currentAltDeg > 0 ? 'up' : 'down';
  return out;
}

/** Human-readable Moon phase name from the Sun–Moon ecliptic longitude difference. */
export function moonPhaseName(date: Date): string {
  const a = Astronomy.MoonPhase(date);
  const names = [
    'New Moon',
    'Waxing Crescent',
    'First Quarter',
    'Waxing Gibbous',
    'Full Moon',
    'Waning Gibbous',
    'Last Quarter',
    'Waning Crescent',
  ];
  return names[Math.round(a / 45) % 8];
}
