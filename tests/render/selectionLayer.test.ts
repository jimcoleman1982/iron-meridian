import { describe, expect, it } from 'vitest';
import { bracketRects, digitPixels } from '../../src/render/selectionLayer';

describe('selection marks', () => {
  it('draws four corner brackets, each arm a fifth of the box side', () => {
    const rects = bracketRects(0, 0, 24, 24);
    expect(rects).toHaveLength(8);
    // 24 / 5 rounds to 5 px arms; every rect sits on the box edge.
    for (const [x, y, w, h] of rects) {
      expect(Math.max(w, h)).toBe(5);
      expect(Math.min(w, h)).toBe(1);
      expect(x === 0 || x + w === 24).toBe(true);
      expect(y === 0 || y + h === 24).toBe(true);
    }
  });

  it('has a 3 x 5 pixel digit for every control group', () => {
    for (let d = 0; d <= 9; d++) {
      const px = digitPixels(d);
      expect(px.length).toBeGreaterThan(4);
      for (const [x, y] of px) {
        expect(x).toBeGreaterThanOrEqual(0);
        expect(x).toBeLessThan(3);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(y).toBeLessThan(5);
      }
    }
    // A "1" is a center stroke with a foot.
    expect(digitPixels(1)).toEqual([[1, 0], [0, 1], [1, 1], [1, 2], [1, 3], [0, 4], [1, 4], [2, 4]]);
  });
});
