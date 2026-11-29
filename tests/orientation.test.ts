import { describe, expect, it } from 'vitest';
import { Quaternion, Vector3 } from 'three';
import { applyScreenAngle, eulerToQuaternion, yawQuaternion } from '../src/sensors/orientation';
import { AttitudeSmoother } from '../src/sensors/smoothing';
import { magneticDeclination } from '../src/sensors/declination';

/** Where the rear camera points (screen −z) in ENU. */
const forward = (q: Quaternion) => new Vector3(0, 0, -1).applyQuaternion(q);
/** Which way the top of the screen points in ENU. */
const up = (q: Quaternion) => new Vector3(0, 1, 0).applyQuaternion(q);

function expectVec(v: Vector3, x: number, y: number, z: number) {
  expect(v.x).toBeCloseTo(x, 6);
  expect(v.y).toBeCloseTo(y, 6);
  expect(v.z).toBeCloseTo(z, 6);
}

describe('eulerToQuaternion (W3C DeviceOrientation)', () => {
  it('flat on a table, top toward north: camera looks down, top points north', () => {
    const q = eulerToQuaternion(0, 0, 0);
    expectVec(forward(q), 0, 0, -1);
    expectVec(up(q), 0, 1, 0);
  });

  it('held upright in portrait facing north: camera looks north, top points up', () => {
    const q = eulerToQuaternion(0, 90, 0);
    expectVec(forward(q), 0, 1, 0);
    expectVec(up(q), 0, 0, 1);
  });

  it('upright with alpha = 90: camera looks west (alpha is counter-clockwise)', () => {
    expectVec(forward(eulerToQuaternion(90, 90, 0)), -1, 0, 0);
  });

  it('upright facing north, tilted back 45° toward the sky', () => {
    const f = forward(eulerToQuaternion(0, 135, 0));
    expectVec(f, 0, Math.SQRT1_2, Math.SQRT1_2);
  });

});

describe('screen angle compensation', () => {
  it('rotating the screen 90° rotates the screen axes about the view axis', () => {
    const base = eulerToQuaternion(0, 90, 0); // upright, facing north
    const q = applyScreenAngle(base.clone(), 90);
    // Camera direction is unchanged by screen rotation...
    expectVec(forward(q), 0, 1, 0);
    // ...but with the device turned counter-clockwise (angle 90), screen-up is the
    // device's right edge, which points east when facing north.
    expectVec(up(q), 1, 0, 0);
  });
});

describe('yawQuaternion', () => {
  it('positive yaw rotates north toward west (counter-clockwise from above)', () => {
    expectVec(new Vector3(0, 1, 0).applyQuaternion(yawQuaternion(Math.PI / 2)), -1, 0, 0);
  });
});

describe('AttitudeSmoother', () => {
  it('converges to the target', () => {
    const s = new AttitudeSmoother();
    s.update(new Quaternion(), 0.016);
    const target = eulerToQuaternion(30, 80, 0);
    for (let i = 0; i < 200; i++) s.update(target, 0.016);
    expect(s.current.angleTo(target)).toBeLessThan(1e-3);
  });

  it('slow, steady turning produces steady motion: no lag build-up then sudden kick', () => {
    const s = new AttitudeSmoother();
    const dt = 1 / 60;
    const steps: number[] = [];
    let prev = new Quaternion();
    s.update(new Quaternion(), dt);
    for (let i = 1; i < 600; i++) {
      // 3°/s pan, like slowly sweeping across the sky
      const out = s.update(yawQuaternion((3 * Math.PI) / 180 * i * dt), dt).clone();
      if (i > 120) steps.push(out.angleTo(prev));
      prev = out;
    }
    const mean = steps.reduce((a, b) => a + b, 0) / steps.length;
    expect(Math.max(...steps)).toBeLessThan(mean * 1.15);
    expect(Math.min(...steps)).toBeGreaterThan(mean * 0.85);
  });

  it('keeps lag small while turning and suppresses jitter when still', () => {
    const dt = 1 / 60;
    // Turning at 30°/s: lag stays under ~1°.
    const a = new AttitudeSmoother();
    let target = new Quaternion();
    for (let i = 0; i < 180; i++) a.update((target = yawQuaternion((30 * Math.PI) / 180 * i * dt)), dt);
    expect(a.current.angleTo(target) / (Math.PI / 180)).toBeLessThan(1);
    // Holding still with ±0.3° sensor noise: output wobble is much smaller.
    const b = new AttitudeSmoother();
    let maxDev = 0;
    for (let i = 0; i < 600; i++) {
      const n = ((i * 7919) % 13) / 12 - 0.5; // deterministic noise in [-0.5, 0.5]
      b.update(yawQuaternion((0.6 * n * Math.PI) / 180), dt);
      if (i > 120) maxDev = Math.max(maxDev, b.current.angleTo(new Quaternion()) / (Math.PI / 180));
    }
    expect(maxDev).toBeLessThan(0.15);
  });
});

describe('magneticDeclination', () => {
  it('is offline-computable and plausible', () => {
    const d = new Date('2026-06-01T00:00:00Z');
    // Seattle ~ +15° E, London ~ +1° E, New York ~ -12.5° W (WMM2025).
    expect(magneticDeclination(47.6, -122.3, d)).toBeGreaterThan(13);
    expect(magneticDeclination(47.6, -122.3, d)).toBeLessThan(17);
    expect(Math.abs(magneticDeclination(51.5, -0.1, d))).toBeLessThan(3);
    expect(magneticDeclination(40.7, -74, d)).toBeLessThan(-10);
  });
});
