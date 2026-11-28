import { describe, expect, it } from 'vitest';
import { screenVerticalFov } from '../src/camera/passthrough';

describe('screenVerticalFov (object-fit: cover)', () => {
  it('portrait phone with a portrait 9:16 feed: screen height spans the long side, cropped slightly', () => {
    // 390×844 screen (aspect 0.462) is taller than 9:16 (0.5625), so the sides are cropped
    // and the full video height is visible → vertical FOV = long-side FOV.
    expect(screenVerticalFov(64, 1080, 1920, 390, 844)).toBeCloseTo(64, 5);
  });

  it('landscape screen with a landscape feed: width is the long side', () => {
    // 844×390 is wider than 16:9, so the top/bottom are cropped.
    const v = screenVerticalFov(64, 1920, 1080, 844, 390);
    const expected = (2 * Math.atan(Math.tan((32 * Math.PI) / 180) * (390 / 844)) * 180) / Math.PI;
    expect(v).toBeCloseTo(expected, 5);
  });

  it('screen wider than the feed crops the height', () => {
    // Portrait feed on a square screen: width fills, height is cropped.
    const v = screenVerticalFov(64, 1080, 1920, 500, 500);
    expect(v).toBeLessThan(64);
  });
});
