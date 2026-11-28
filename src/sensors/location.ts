import type { Observer } from '../astro/sky';
import { store } from '../storage';

export type LocationSource = 'gps' | 'manual' | 'saved' | 'estimate';

export interface Location extends Observer {
  source: LocationSource;
  /** Accuracy radius in metres, when known. */
  accuracy?: number;
  /** When the fix was taken (ms epoch). */
  time?: number;
}

const KEY = 'sky.location';

/**
 * A starting location that's available instantly, even offline with no GPS fix:
 * the last saved location, otherwise a rough guess from the time zone (longitude
 * ≈ UTC offset × 15°). The sky barely changes over tens of km, so even a guess is
 * usable until GPS answers.
 */
export function initialLocation(): Location {
  const saved = store.get<Location>(KEY);
  if (saved && Number.isFinite(saved.lat) && Number.isFinite(saved.lon)) {
    return { ...saved, source: saved.source === 'manual' ? 'manual' : 'saved' };
  }
  const lon = Math.max(-180, Math.min(180, -new Date().getTimezoneOffset() / 4));
  let lat = 40;
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    if (/^(Australia|Pacific\/Auckland|America\/(Argentina|Sao_Paulo|Santiago|Lima|Montevideo)|Africa\/Johannesburg)/.test(tz)) lat = -33;
  } catch {
    /* ignore */
  }
  return { lat, lon, source: 'estimate' };
}

export function saveLocation(loc: Location) {
  store.set(KEY, loc);
}

/**
 * Requests a GPS fix. GPS needs no cell signal, though the first fix can be slow
 * offline, so the timeout is generous. Resolves null on failure or denial.
 */
export function requestGps(timeoutMs = 60_000): Promise<Location | null> {
  return new Promise((resolve) => {
    if (!('geolocation' in navigator)) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      (p) =>
        resolve({
          lat: p.coords.latitude,
          lon: p.coords.longitude,
          height: p.coords.altitude ?? 0,
          accuracy: p.coords.accuracy,
          time: p.timestamp,
          source: 'gps',
        }),
      () => resolve(null),
      { enableHighAccuracy: false, maximumAge: 10 * 60_000, timeout: timeoutMs },
    );
  });
}

export function formatLatLon(lat: number, lon: number): string {
  const f = (v: number, p: string, n: string) => `${Math.abs(v).toFixed(2)}°${v >= 0 ? p : n}`;
  return `${f(lat, 'N', 'S')} ${f(lon, 'E', 'W')}`;
}
