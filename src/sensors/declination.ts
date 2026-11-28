import * as geomagnetism from 'geomagnetism';

/**
 * Magnetic declination in degrees (east positive) from the bundled World Magnetic
 * Model, so it works offline. Phone compasses point to magnetic north; adding the
 * declination gives true north.
 */
export function magneticDeclination(lat: number, lon: number, date = new Date()): number {
  try {
    return geomagnetism.model(date, { allowOutOfBoundsModel: true }).point([lat, lon]).decl;
  } catch {
    return 0;
  }
}
