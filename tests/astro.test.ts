import { describe, expect, it } from 'vitest';
import * as Astronomy from 'astronomy-engine';
import { altAzToEnu, applyMat3, eqjToEnu, enuToAltAz, radecToVec, refraction } from '../src/astro/sky';
import { computeBodies, riseSet } from '../src/astro/bodies';
import { bvToTemperature, starColor } from '../src/astro/color';

const DEG = Math.PI / 180;
const date = new Date('2026-11-28T22:00:00Z');
const london = { lat: 51.5, lon: -0.13 };
const sydney = { lat: -33.87, lon: 151.21 };

function altAzOf(raDeg: number, decDeg: number, d: Date, obs: { lat: number; lon: number }) {
  return enuToAltAz(applyMat3(eqjToEnu(d, obs), radecToVec(raDeg * DEG, decDeg * DEG)));
}

/** Angular separation in degrees between two alt/az positions. */
function sep(a: { alt: number; az: number }, b: { alt: number; az: number }) {
  const va = altAzToEnu(a.alt, a.az);
  const vb = altAzToEnu(b.alt, b.az);
  const dot = va[0] * vb[0] + va[1] * vb[1] + va[2] * vb[2];
  return Math.acos(Math.min(1, Math.max(-1, dot))) / DEG;
}

describe('eqjToEnu', () => {
  it('is a proper rotation (orthonormal, det +1)', () => {
    const m = eqjToEnu(date, london);
    const rows = [m.slice(0, 3), m.slice(3, 6), m.slice(6, 9)];
    for (let i = 0; i < 3; i++)
      for (let j = 0; j < 3; j++) {
        const d = rows[i][0] * rows[j][0] + rows[i][1] * rows[j][1] + rows[i][2] * rows[j][2];
        expect(d).toBeCloseTo(i === j ? 1 : 0, 9);
      }
    const det =
      m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]);
    expect(det).toBeCloseTo(1, 9);
  });

  it('puts Polaris at an altitude ≈ latitude, roughly due north', () => {
    for (const obs of [london, { lat: 20, lon: 80 }, { lat: 65, lon: -150 }]) {
      for (const h of [0, 6, 12, 18]) {
        const d = new Date(date.getTime() + h * 3600e3);
        const p = altAzOf(37.95, 89.264, d, obs); // Polaris, J2000
        expect(Math.abs(p.alt - obs.lat)).toBeLessThan(1.0);
        expect(Math.min(p.az, 360 - p.az)).toBeLessThan(2.5);
      }
    }
  });

  it('puts the north celestial pole below the horizon in the southern hemisphere', () => {
    expect(altAzOf(0, 90, date, sydney).alt).toBeCloseTo(-33.87, 0);
  });

  it('matches astronomy-engine Horizon() for planets to < 0.01°', () => {
    const obs = new Astronomy.Observer(london.lat, london.lon, 0);
    const m = eqjToEnu(date, london);
    for (const body of [Astronomy.Body.Mars, Astronomy.Body.Jupiter, Astronomy.Body.Moon]) {
      const j2000 = Astronomy.Equator(body, date, obs, false, true);
      const ofDate = Astronomy.Equator(body, date, obs, true, true);
      const ref = Astronomy.Horizon(date, obs, ofDate.ra, ofDate.dec);
      const v = j2000.vec;
      const ours = enuToAltAz(applyMat3(m, [v.x, v.y, v.z]));
      expect(sep(ours, { alt: ref.altitude, az: ref.azimuth })).toBeLessThan(0.01);
    }
  });

  it('sky turns westward over time (Sirius azimuth increases near transit)', () => {
    const a = altAzOf(101.287, -16.716, new Date('2026-01-15T23:30:00Z'), london);
    const b = altAzOf(101.287, -16.716, new Date('2026-01-16T00:30:00Z'), london);
    expect(b.az).toBeGreaterThan(a.az);
  });
});

describe('alt/az helpers', () => {
  it('round-trips', () => {
    for (const [alt, az] of [[0, 0], [45, 90], [-30, 200], [89, 359]]) {
      const r = enuToAltAz(altAzToEnu(alt, az));
      expect(r.alt).toBeCloseTo(alt, 9);
      expect(r.az).toBeCloseTo(az, 9);
    }
  });
  it('refraction is ~0.5° at the horizon and tiny overhead', () => {
    expect(refraction(0)).toBeGreaterThan(0.45);
    expect(refraction(0)).toBeLessThan(0.6);
    expect(refraction(80)).toBeLessThan(0.01);
  });
});

describe('bodies', () => {
  const bodies = computeBodies(date, london);
  it('returns unit direction vectors and sane magnitudes', () => {
    for (const b of bodies) {
      expect(Math.hypot(...b.dir)).toBeCloseTo(1, 9);
      expect(b.mag).toBeLessThan(7);
    }
    const sun = bodies.find((b) => b.id === 'Sun')!;
    const moon = bodies.find((b) => b.id === 'Moon')!;
    expect(sun.radiusDeg).toBeGreaterThan(0.26);
    expect(sun.radiusDeg).toBeLessThan(0.28);
    expect(moon.radiusDeg).toBeGreaterThan(0.24);
    expect(moon.radiusDeg).toBeLessThan(0.29);
  });

  it('Sun is below the horizon in London at 22:00 UTC', () => {
    const sun = bodies.find((b) => b.id === 'Sun')!;
    expect(enuToAltAz(applyMat3(eqjToEnu(date, london), sun.dir)).alt).toBeLessThan(-18);
  });

  it('finds sunrise in London the next morning', () => {
    const rs = riseSet(date, london, { body: 'Sun' }, -40);
    expect(rs.rise).not.toBeNull();
    expect(rs.rise!.getUTCHours()).toBeGreaterThanOrEqual(7);
    expect(rs.rise!.getUTCHours()).toBeLessThanOrEqual(8);
  });

  it('reports circumpolar stars as always up', () => {
    const rs = riseSet(date, london, { raHours: 2.53, decDeg: 89.26 }, 51);
    expect(rs.always).toBe('up');
  });
});

describe('star colour', () => {
  it('maps B−V to plausible temperatures', () => {
    expect(bvToTemperature(0.65)).toBeGreaterThan(5500); // Sun-like
    expect(bvToTemperature(0.65)).toBeLessThan(6000);
    expect(bvToTemperature(-0.3)).toBeGreaterThan(15000);
  });
  it('makes red giants redder than blue stars', () => {
    const betelgeuse = starColor(1.85);
    const rigel = starColor(-0.03);
    expect(betelgeuse[0] - betelgeuse[2]).toBeGreaterThan(rigel[0] - rigel[2]);
  });
});

import { artPixelToVec, solveArtTransform } from '../src/render/art';

describe('constellation artwork placement', () => {
  const anchors = [
    { x: 26, y: 75, v: radecToVec(206.885 * DEG, 49.313 * DEG) }, // Alkaid
    { x: 452, y: 272, v: radecToVec(127.566 * DEG, 60.718 * DEG) }, // Muscida (o UMa)
    { x: 258, y: 394, v: radecToVec(154.274 * DEG, 42.914 * DEG) }, // μ UMa
  ];
  const t = solveArtTransform(anchors)!;
  it('maps each anchor pixel exactly onto its star', () => {
    for (const a of anchors) {
      const v = artPixelToVec(t, a.x, a.y);
      for (let c = 0; c < 3; c++) expect(v[c]).toBeCloseTo(a.v[c], 9);
    }
  });
  it('places the image centre between the anchors, on the unit sphere', () => {
    const v = artPixelToVec(t, 256, 256);
    expect(Math.hypot(...v)).toBeCloseTo(1, 9);
    const dec = Math.asin(v[2]) / DEG;
    expect(dec).toBeGreaterThan(40);
    expect(dec).toBeLessThan(65);
  });
  it('rejects collinear anchors', () => {
    expect(solveArtTransform([{ x: 0, y: 0, v: [1, 0, 0] }, { x: 1, y: 1, v: [0, 1, 0] }, { x: 2, y: 2, v: [0, 0, 1] }])).toBeNull();
  });
});
