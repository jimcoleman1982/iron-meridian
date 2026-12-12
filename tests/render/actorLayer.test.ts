import { describe, expect, it } from 'vitest';
import { ARROW_FRAMES, ARROW_SIZE, arrowFrame, PX_EMPTY, PX_NOSE } from '../../src/render/actorLayer';

/** Center of mass of the nose pixels, relative to the frame center. */
function noseDirection(frame: number): { x: number; y: number } {
  const px = arrowFrame(frame);
  let sx = 0;
  let sy = 0;
  let n = 0;
  for (let i = 0; i < px.length; i++) {
    if (px[i] !== PX_NOSE) continue;
    sx += (i % ARROW_SIZE) + 0.5 - ARROW_SIZE / 2;
    sy += Math.floor(i / ARROW_SIZE) + 0.5 - ARROW_SIZE / 2;
    n++;
  }
  return { x: sx / n, y: sy / n };
}

describe('placeholder unit arrow', () => {
  it('has 32 non-empty frames that point the way the facing says', () => {
    for (let f = 0; f < ARROW_FRAMES; f++) expect(arrowFrame(f).some((p) => p !== PX_EMPTY)).toBe(true);
    const north = noseDirection(0);
    expect(north.y).toBeLessThan(-2);
    expect(Math.abs(north.x)).toBeLessThan(1);
    const east = noseDirection(8);
    expect(east.x).toBeGreaterThan(2);
    const south = noseDirection(16);
    expect(south.y).toBeGreaterThan(2);
    const west = noseDirection(24);
    expect(west.x).toBeLessThan(-2);
  });
});
