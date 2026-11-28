/** Star colour from the B−V colour index. */

/** Ballesteros (2012) B−V → effective temperature (K). */
export function bvToTemperature(bv: number): number {
  const b = Math.min(Math.max(bv, -0.4), 2.0);
  return 4600 * (1 / (0.92 * b + 1.7) + 1 / (0.92 * b + 0.62));
}

/** Blackbody temperature → sRGB 0..1 (Tanner Helland's fit). */
export function temperatureToRgb(kelvin: number): [number, number, number] {
  const t = kelvin / 100;
  let r: number, g: number, b: number;
  if (t <= 66) {
    r = 255;
    g = 99.4708025861 * Math.log(t) - 161.1195681661;
    b = t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  } else {
    r = 329.698727446 * Math.pow(t - 60, -0.1332047592);
    g = 288.1221695283 * Math.pow(t - 60, -0.0755148492);
    b = 255;
  }
  const c = (x: number) => Math.min(Math.max(x, 0), 255) / 255;
  return [c(r), c(g), c(b)];
}

/**
 * Display colour for a star. Real star colours are subtle to the eye, so the
 * blackbody colour is blended toward white.
 */
export function starColor(bv: number, saturation = 0.55): [number, number, number] {
  const [r, g, b] = temperatureToRgb(bvToTemperature(bv));
  const mix = (x: number) => 1 - saturation + saturation * x;
  return [mix(r), mix(g), mix(b)];
}
