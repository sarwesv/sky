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

  it('follows large motions faster than small jitter (relative)', () => {
    const run = (deg: number) => {
      const s = new AttitudeSmoother();
      s.update(new Quaternion(), 0.016);
      const t = yawQuaternion((deg * Math.PI) / 180);
      s.update(t, 0.016);
      return 1 - s.current.angleTo(t) / ((deg * Math.PI) / 180); // fraction closed in one frame
    };
    expect(run(20)).toBeGreaterThan(run(0.5) * 2);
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
