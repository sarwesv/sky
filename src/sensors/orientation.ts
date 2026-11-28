/**
 * Device attitude from the phone's fused motion sensors (gyroscope + accelerometer
 * + magnetometer), normalised to a single representation:
 *
 *   a quaternion rotating *screen* coordinates (x right, y up, z out of the screen
 *   toward the viewer) into the ENU world frame (x East, y North, z Up),
 *   referenced to *magnetic* north.
 *
 * The rear camera looks along screen −z, which is exactly a three.js camera's
 * viewing axis, so this quaternion can be applied to the camera directly.
 *
 * Sources, best first:
 *  1. AbsoluteOrientationSensor (Generic Sensor API; Chrome on Android). The OS
 *     fuses the gyroscope with the accelerometer and magnetometer and returns a
 *     quaternion.
 *  2. `deviceorientationabsolute` events (Chrome/Edge on Android without the API above).
 *  3. `deviceorientation` events. On iOS, `alpha` uses an arbitrary reference, so the
 *     heading comes from `webkitCompassHeading` and is applied as a slowly smoothed
 *     yaw correction. Fusion is CoreMotion's (gyro-driven, magnetometer-corrected).
 *     Elsewhere, `event.absolute` says whether alpha is north-referenced.
 */
import { Euler, Quaternion, Vector3 } from 'three';
import { CompassYawFilter } from './compass';

export interface AttitudeReading {
  quaternion: Quaternion;
  /** True when the heading is north-referenced (compass available). */
  absolute: boolean;
  /** iOS: compass not yet locked (hold the phone flatter for a moment). */
  calibrating?: boolean;
  source: 'sensor-api' | 'deviceorientationabsolute' | 'deviceorientation' | 'ios-compass';
}

const DEG = Math.PI / 180;
const Z_AXIS = new Vector3(0, 0, 1);

/** W3C DeviceOrientation (alpha, beta, gamma in degrees) → device-to-earth quaternion. */
export function eulerToQuaternion(alpha: number, beta: number, gamma: number, out = new Quaternion()): Quaternion {
  // The spec defines R = Rz(alpha) · Rx(beta) · Ry(gamma) (intrinsic Z-X'-Y'').
  // three.js order 'ZXY' composes exactly that matrix.
  return out.setFromEuler(new Euler(beta * DEG, gamma * DEG, alpha * DEG, 'ZXY'));
}

/** Compensate for the screen being rotated relative to the device's natural orientation. */
export function applyScreenAngle(q: Quaternion, screenAngleDeg: number): Quaternion {
  const s = new Quaternion().setFromAxisAngle(Z_AXIS, -screenAngleDeg * DEG);
  return q.multiply(s);
}

/** Rotation about the world Up axis (counter-clockwise seen from above). */
export function yawQuaternion(rad: number): Quaternion {
  return new Quaternion().setFromAxisAngle(Z_AXIS, rad);
}

export function screenAngle(): number {
  const a = screen.orientation?.angle ?? (window as unknown as { orientation?: number }).orientation ?? 0;
  return Number(a) || 0;
}

/**
 * iOS (and recent Chromium) gate motion events behind DeviceOrientationEvent.requestPermission(),
 * which must be called from a click handler. Returns false only on an explicit denial.
 */
export async function requestMotionPermission(): Promise<boolean> {
  const DOE = (window as unknown as { DeviceOrientationEvent?: { requestPermission?: () => Promise<string> } })
    .DeviceOrientationEvent;
  if (DOE && typeof DOE.requestPermission === 'function') {
    try {
      return (await DOE.requestPermission()) !== 'denied';
    } catch {
      // Throws when not called from a user gesture; let the caller see whether data arrives.
      return true;
    }
  }
  return true;
}

type Listener = (r: AttitudeReading) => void;

interface SensorLike {
  quaternion?: number[];
  start(): void;
  stop(): void;
  addEventListener(t: string, f: (e: Event) => void): void;
}

export class OrientationSource {
  private listener: Listener | null = null;
  private stopFns: (() => void)[] = [];
  /** iOS: slowly-estimated yaw offset from the gyro frame to north. */
  private compass = new CompassYawFilter();
  source: AttitudeReading['source'] | null = null;

  onReading(f: Listener) {
    this.listener = f;
  }

  /** Starts the best available source. Resolves once one has been attached (not when data arrives). */
  async start(): Promise<void> {
    this.stop();
    if (await this.tryGenericSensor()) return;
    this.attachEvents();
  }

  stop() {
    this.stopFns.forEach((f) => f());
    this.stopFns = [];
    this.compass.reset();
    this.source = null;
  }

  private emit(r: AttitudeReading) {
    this.source = r.source;
    this.listener?.(r);
  }

  private async tryGenericSensor(): Promise<boolean> {
    const Ctor = (window as unknown as { AbsoluteOrientationSensor?: new (o: object) => SensorLike })
      .AbsoluteOrientationSensor;
    if (!Ctor) return false;
    try {
      if (navigator.permissions) {
        const names = ['accelerometer', 'gyroscope', 'magnetometer'] as unknown as PermissionName[];
        const results = await Promise.all(names.map((n) => navigator.permissions.query({ name: n }).catch(() => null)));
        if (results.some((r) => r?.state === 'denied')) return false;
      }
      // referenceFrame 'screen' makes the browser handle screen rotation for us.
      const sensor = new Ctor({ frequency: 60, referenceFrame: 'screen' });
      const q = new Quaternion();
      let ok = true;
      sensor.addEventListener('reading', () => {
        const v = sensor.quaternion;
        if (!v) return;
        q.set(v[0], v[1], v[2], v[3]);
        this.emit({ quaternion: q, absolute: true, source: 'sensor-api' });
      });
      sensor.addEventListener('error', () => {
        // Fall back to events if the sensor fails (e.g. not supported on this device).
        if (!ok) return;
        ok = false;
        sensor.stop();
        this.attachEvents();
      });
      sensor.start();
      this.stopFns.push(() => {
        ok = false;
        sensor.stop();
      });
      return true;
    } catch {
      return false;
    }
  }

  private attachEvents() {
    const q = new Quaternion();
    let sawAbsoluteEvent = false;

    const onAbsolute = (e: DeviceOrientationEvent) => {
      if (e.alpha == null || e.beta == null || e.gamma == null) return;
      sawAbsoluteEvent = true;
      eulerToQuaternion(e.alpha, e.beta, e.gamma, q);
      applyScreenAngle(q, screenAngle());
      this.emit({ quaternion: q, absolute: true, source: 'deviceorientationabsolute' });
    };

    const onRelative = (e: DeviceOrientationEvent) => {
      if (sawAbsoluteEvent) return;
      if (e.alpha == null || e.beta == null || e.gamma == null) return;
      eulerToQuaternion(e.alpha, e.beta, e.gamma, q);

      const ev = e as DeviceOrientationEvent & { webkitCompassHeading?: number; webkitCompassAccuracy?: number };
      // iOS: the gyro attitude (q) drives all motion; the compass only slowly sets north.
      const yaw = this.compass.update(q, ev.webkitCompassHeading, ev.webkitCompassAccuracy, performance.now());
      applyScreenAngle(q, screenAngle());
      if (yaw != null) {
        q.premultiply(yawQuaternion(yaw));
        this.emit({ quaternion: q, absolute: true, source: 'ios-compass', calibrating: !this.compass.confident });
        return;
      }
      this.emit({ quaternion: q, absolute: !!e.absolute, source: 'deviceorientation' });
    };

    window.addEventListener('deviceorientationabsolute', onAbsolute as EventListener);
    window.addEventListener('deviceorientation', onRelative);
    this.stopFns.push(() => {
      window.removeEventListener('deviceorientationabsolute', onAbsolute as EventListener);
      window.removeEventListener('deviceorientation', onRelative);
    });
  }
}
