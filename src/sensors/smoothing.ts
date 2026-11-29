import { Quaternion } from 'three';

/**
 * Attitude smoothing as a "1€ filter" on rotations (Casiez et al., 2012).
 *
 * The amount of smoothing depends on how fast the phone is *turning* (a smoothed
 * angular speed), not on how far the view lags behind. Holding still gives heavy
 * smoothing and no jitter. Turning gives light smoothing and little lag. Because the
 * speed estimate changes gradually, there is no threshold the view can suddenly snap
 * past. An earlier lag-based version did that during slow movements: the lag built up,
 * crossed the threshold, and the view jumped forward.
 */
export class AttitudeSmoother {
  readonly current = new Quaternion();
  private prevTarget = new Quaternion();
  private initialised = false;
  /** Smoothed angular speed of the input (rad/s). */
  private speed = 0;

  constructor(
    /** Cutoff frequency (Hz) when still: lower = steadier. */
    private minCutoff = 0.9,
    /** How quickly the cutoff rises with angular speed (Hz per rad/s). */
    private beta = 9,
    /** Cutoff (Hz) for smoothing the speed estimate itself. */
    private speedCutoff = 1.2,
  ) {}

  reset() {
    this.initialised = false;
    this.speed = 0;
  }

  private static alpha(cutoffHz: number, dt: number) {
    const tau = 1 / (2 * Math.PI * cutoffHz);
    return 1 / (1 + tau / dt);
  }

  update(target: Quaternion, dt: number): Quaternion {
    if (!this.initialised || !(dt > 0)) {
      if (!this.initialised) {
        this.current.copy(target);
        this.prevTarget.copy(target);
        this.initialised = true;
      }
      return this.current;
    }
    dt = Math.min(dt, 0.1);
    const rawSpeed = this.prevTarget.angleTo(target) / dt;
    this.prevTarget.copy(target);
    this.speed += (rawSpeed - this.speed) * AttitudeSmoother.alpha(this.speedCutoff, dt);
    const cutoff = this.minCutoff + this.beta * this.speed;
    this.current.slerp(target, AttitudeSmoother.alpha(cutoff, dt));
    return this.current;
  }
}
