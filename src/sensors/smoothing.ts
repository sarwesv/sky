import { Quaternion } from 'three';

/**
 * Adaptive attitude smoothing. The fused sensor output is already gyro-stabilised,
 * but the magnetometer correction adds jitter. When the phone is held still,
 * smooth heavily. When it moves, follow quickly so the sky doesn't lag behind.
 */
export class AttitudeSmoother {
  readonly current = new Quaternion();
  private initialised = false;

  constructor(
    /** Time constant (s) when still. */
    private slowTau = 0.22,
    /** Time constant (s) during fast motion. */
    private fastTau = 0.035,
    /** Angular gap (rad) at which we switch fully to fast tracking. */
    private fastAngle = (4 * Math.PI) / 180,
  ) {}

  reset() {
    this.initialised = false;
  }

  update(target: Quaternion, dt: number): Quaternion {
    if (!this.initialised) {
      this.current.copy(target);
      this.initialised = true;
      return this.current;
    }
    const gap = this.current.angleTo(target);
    const t = Math.min(gap / this.fastAngle, 1);
    const tau = this.slowTau + (this.fastTau - this.slowTau) * t;
    const k = 1 - Math.exp(-Math.max(dt, 0) / tau);
    this.current.slerp(target, k);
    return this.current;
  }
}
