import { describe, expect, it } from 'vitest';
import { Quaternion, Vector3 } from 'three';
import { CompassYawFilter } from '../src/sensors/compass';
import { eulerToQuaternion, yawQuaternion } from '../src/sensors/orientation';

const DEG = Math.PI / 180;
const wrapDeg = (a: number) => ((((a + 180) % 360) + 360) % 360) - 180;

/** Gyro frame is the true frame rotated by an unknown offset (what iOS gives us). */
const OFFSET = 73 * DEG;
function gyroAttitude(alpha: number, beta: number, gamma: number) {
  const trueQ = eulerToQuaternion(alpha, beta, gamma);
  return yawQuaternion(-OFFSET).multiply(trueQ);
}
/** iOS-style compass: azimuth of the top edge's horizontal projection in the true frame. */
function compassHeading(alpha: number, beta: number, gamma: number, noiseDeg = 0) {
  const top = new Vector3(0, 1, 0).applyQuaternion(eulerToQuaternion(alpha, beta, gamma));
  const az = Math.atan2(top.x, top.y) / DEG;
  return (az + noiseDeg + 720) % 360;
}
/** Deterministic pseudo-noise. */
let seed = 1;
const noise = (amp: number) => {
  seed = (seed * 16807) % 2147483647;
  return ((seed / 2147483647) * 2 - 1) * amp;
};

function run(f: CompassYawFilter, t0: number, seconds: number, pose: [number, number, number], h: (t: number) => number) {
  let t = t0;
  for (; t < t0 + seconds * 1000; t += 16) f.update(gyroAttitude(...pose), h(t), 5, t);
  return t;
}

describe('CompassYawFilter', () => {
  it('locks onto north from noisy readings while the phone is held flat-ish', () => {
    const f = new CompassYawFilter();
    const pose: [number, number, number] = [30, 40, 0]; // screen up, tilted 40°
    run(f, 1, 8, pose, () => compassHeading(...pose, noise(6)));
    expect(f.confident).toBe(true);
    expect(Math.abs(wrapDeg(f.yaw! / DEG - OFFSET / DEG))).toBeLessThan(1.5);
  });

  it('holds steady when tilted up at the sky, even though the compass flips 180°', () => {
    const f = new CompassYawFilter();
    const flat: [number, number, number] = [30, 30, 0];
    let t = run(f, 1, 6, flat, () => compassHeading(...flat, noise(4)));
    const locked = f.yaw!;
    // Look up at the sky: beta 130° (screen facing down toward you).
    const sky: [number, number, number] = [30, 130, 0];
    t = run(f, t, 15, sky, () => (compassHeading(...sky) + 180 + noise(20)) % 360);
    expect(Math.abs(wrapDeg((f.yaw! - locked) / DEG))).toBeLessThan(0.01);
    // Upright (beta ≈ 90): top edge points straight up, heading meaningless.
    const upright: [number, number, number] = [30, 88, 0];
    run(f, t, 10, upright, () => Math.random() * 360);
    expect(Math.abs(wrapDeg((f.yaw! - locked) / DEG))).toBeLessThan(0.01);
  });

  it('ignores brief large disagreements but accepts persistent ones', () => {
    const f = new CompassYawFilter();
    const pose: [number, number, number] = [0, 20, 0];
    let t = run(f, 1, 6, pose, () => compassHeading(...pose));
    const locked = f.yaw!;
    t = run(f, t, 1, pose, () => compassHeading(...pose, 40)); // 1 s glitch
    expect(Math.abs(wrapDeg((f.yaw! - locked) / DEG))).toBeLessThan(0.01);
    run(f, t, 30, pose, () => compassHeading(...pose, 40)); // persistent change
    expect(Math.abs(wrapDeg((f.yaw! - locked) / DEG + 40))).toBeLessThan(3);
  });

  it('starting while pointed at the sky still gives a sensible first estimate', () => {
    const f = new CompassYawFilter();
    const sky: [number, number, number] = [200, 135, 0];
    f.update(gyroAttitude(...sky), compassHeading(...sky), 5, 1);
    expect(Math.abs(wrapDeg(f.yaw! / DEG - OFFSET / DEG))).toBeLessThan(0.5);
    expect(f.confident).toBe(false);
  });

  it('moves slowly once locked (no frame-to-frame jitter from compass noise)', () => {
    const f = new CompassYawFilter();
    const pose: [number, number, number] = [10, 30, 0];
    let t = run(f, 1, 6, pose, () => compassHeading(...pose));
    let maxStep = 0;
    let prev = f.yaw!;
    for (let i = 0; i < 300; i++, t += 16) {
      f.update(gyroAttitude(...pose), compassHeading(...pose, noise(10)), 10, t);
      maxStep = Math.max(maxStep, Math.abs(wrapDeg((f.yaw! - prev) / DEG)));
      prev = f.yaw!;
    }
    expect(maxStep).toBeLessThan(0.05); // degrees per frame
  });

  it('corrected attitude points the camera at true azimuths', () => {
    const f = new CompassYawFilter();
    const pose: [number, number, number] = [0, 45, 0];
    run(f, 1, 6, pose, () => compassHeading(...pose));
    // Now aim the camera due east and 30° up (true alpha = -90 → west? alpha is CCW: east = 270).
    const q = yawQuaternion(f.yaw!).multiply(gyroAttitude(270, 120, 0));
    const fwd = new Vector3(0, 0, -1).applyQuaternion(q);
    expect(fwd.x).toBeCloseTo(Math.cos(30 * DEG), 2); // east
    expect(fwd.z).toBeCloseTo(Math.sin(30 * DEG), 2); // up
    void Quaternion;
  });
});
