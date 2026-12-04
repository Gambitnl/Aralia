import {describe, expect, it} from 'vitest';
import {groundViewportDpr} from '../viewportResolution';

describe('ground viewport resolution candidate', () => {
  it('restores native CSS detail in the inspected small desktop viewport', () => {
    expect(groundViewportDpr(1275, 672, 2)).toBe(1);
    expect(groundViewportDpr(1920, 1080, 1)).toBe(1);
  });

  it('keeps the existing backing dimensions on large and high-DPI monitors', () => {
    for (const [width, height] of [[2560, 1440], [3840, 2160], [3440, 1440], [1920, 2560]]) {
      expect(groundViewportDpr(width, height, 2)).toBe(0.75);
    }
  });

  it('limits intermediate views by both dimensions without a resolution jump', () => {
    expect(groundViewportDpr(2400, 1200, 2)).toBeCloseTo(0.8);
    expect(groundViewportDpr(1600, 1200, 2)).toBeCloseTo(0.9);
    let previous = 1;
    for (let width = 1920; width <= 2560; width += 10) {
      const next = groundViewportDpr(width, width * 9 / 16, 2);
      expect(next).toBeLessThanOrEqual(previous);
      expect(previous - next).toBeLessThan(0.006);
      previous = next;
    }
  });

  it('respects fractional device ratios and never supersamples a CSS pixel', () => {
    expect(groundViewportDpr(1280, 720, 0.7)).toBe(0.7);
    expect(groundViewportDpr(1280, 720, 3)).toBe(1);
  });

  it('retains the established ceiling until a real canvas size is available', () => {
    for (const invalid of [0, -1, NaN, Infinity]) {
      expect(groundViewportDpr(invalid, 720, 2)).toBe(0.75);
      expect(groundViewportDpr(1280, invalid, 2)).toBe(0.75);
      expect(groundViewportDpr(1280, 720, invalid)).toBe(1);
    }
  });
});
