/**
 * iOS heading correction.
 *
 * On iOS, `deviceorientation` gives a smooth, gyro-driven attitude whose yaw has an
 * arbitrary reference, plus a separate magnetometer heading (`webkitCompassHeading`).
 * We keep the gyro attitude for all motion and only use the compass to slowly estimate
 * one number: the yaw offset between the gyro frame and north.
 *
 * The compass heading is the direction the *top edge* of the phone points, projected onto
 * the horizon. That is only well defined, and unambiguous, when the screen faces upward and
 * the top edge is not pointing steeply up or down. Once the phone tilts back past vertical
 * to look at the sky, the projection flips by 180° and gets noisy. Feeding those readings
 * in made the view slide away from what you were looking at. So:
 *
 *  - in a reliable pose, the offset follows the compass slowly (seconds, not frames),
 *    ignoring brief large disagreements (magnetic interference, glitches);
 *  - otherwise the offset is frozen and the gyro alone holds the view steady.
 */
import { Quaternion, Vector3 } from 'three';

const DEG = Math.PI / 180;

function wrap(a: number): number {
  return Math.atan2(Math.sin(a), Math.cos(a));
}

export interface CompassFilterOptions {
  /** Time constant (s) for following the compass once locked. */
  tau?: number;
  /** Time constant (s) while first locking on. */
  lockTau?: number;
  /** Seconds of reliable readings before the lock counts as established. */
  lockSeconds?: number;
  /** Disagreements larger than this (rad) are ignored unless they persist. */
  outlier?: number;
  /** How long (s) an outlier must persist before it is accepted (e.g. after moving the phone away from metal). */
  outlierPersist?: number;
  /** Readings with reported accuracy worse than this (degrees) are ignored. */
  maxAccuracyDeg?: number;
}

export class CompassYawFilter {
  /** Current yaw offset (rad): rotate the gyro attitude about Up by this to reference north. */
  yaw: number | null = null;
  /** True once enough readings in a reliable pose have been seen. */
  confident = false;

  private lastT = 0;
  private lockedFor = 0;
  private outlierSince: number | null = null;
  private o: Required<CompassFilterOptions>;
  private v = new Vector3();
  private n = new Vector3();

  constructor(opts: CompassFilterOptions = {}) {
    this.o = {
      tau: 5,
      lockTau: 0.6,
      lockSeconds: 2,
      outlier: 25 * DEG,
      outlierPersist: 2.5,
      maxAccuracyDeg: 35,
      ...opts,
    };
  }

  reset() {
    this.yaw = null;
    this.confident = false;
    this.lastT = 0;
    this.lockedFor = 0;
    this.outlierSince = null;
  }

  /**
   * @param device   gyro attitude of the *device* (not screen-adjusted), device → gyro world frame
   * @param heading  webkitCompassHeading in degrees (clockwise from magnetic north)
   * @param accuracy webkitCompassAccuracy in degrees, if known (negative = invalid)
   * @param tMs      timestamp in ms
   */
  update(device: Quaternion, heading: number | null | undefined, accuracy: number | null | undefined, tMs: number): number | null {
    const dt = this.lastT ? Math.min(Math.max((tMs - this.lastT) / 1000, 0), 0.5) : 0;
    this.lastT = tMs;
    if (heading == null || Number.isNaN(heading)) return this.yaw;
    if (accuracy != null && (accuracy < 0 || accuracy > this.o.maxAccuracyDeg)) return this.yaw;

    const top = this.v.set(0, 1, 0).applyQuaternion(device);
    const normal = this.n.set(0, 0, 1).applyQuaternion(device);
    const horiz = Math.hypot(top.x, top.y);
    // Reliable pose: screen facing up-ish and the top edge well away from vertical.
    const reliable = normal.z > 0.1 && horiz > 0.5;
    // The yaw offset that makes the top edge's azimuth equal the compass heading.
    // Azimuth = atan2(E, N); a positive yaw about Up decreases azimuth.
    const target = wrap(Math.atan2(top.x, top.y) - heading * DEG);

    if (this.yaw == null) {
      // First estimate in any pose where the top edge has a horizontal direction, so
      // the sky is roughly right immediately; refined once a reliable pose is seen.
      if (horiz > 0.25) this.yaw = target;
      return this.yaw;
    }
    if (!reliable) return this.yaw;

    const diff = wrap(target - this.yaw);
    if (this.confident && Math.abs(diff) > this.o.outlier) {
      this.outlierSince ??= tMs;
      if ((tMs - this.outlierSince) / 1000 < this.o.outlierPersist) return this.yaw;
    } else this.outlierSince = null;

    const tau = this.confident ? this.o.tau : this.o.lockTau;
    this.yaw = wrap(this.yaw + diff * (1 - Math.exp(-dt / tau)));
    this.lockedFor += dt;
    if (!this.confident && this.lockedFor >= this.o.lockSeconds) this.confident = true;
    return this.yaw;
  }
}
