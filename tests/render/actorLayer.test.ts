import { describe, expect, it } from 'vitest';
import { ARROW_FRAMES, ARROW_SIZE, arrowFrame, flashFrame, FLASH_FRAME_MS, PX_EMPTY, PX_NOSE, turretPoints } from '../../src/render/actorLayer';
import { defaultRules } from '../../src/sim/rules/load';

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

describe('turret and muzzle flash placeholders (card 302)', () => {
  const rules = defaultRules();

  it('draws the turret at body plus mount offset, its barrel ending at the atlas barrel tip', () => {
    // Light tank: mount (0, -3), tip 12 px north of the mount at facing 0.
    expect(turretPoints(rules, 'light_tank', 100, 100, 0)).toEqual({ mx: 100, my: 97, tx: 100, ty: 85 });
    const east = turretPoints(rules, 'light_tank', 100, 100, 64);
    expect(east.tx).toBeGreaterThan(east.mx);
    // No barrel data: a default barrel from the body center.
    const plain = turretPoints(rules, 'artillery', 50, 50, 64);
    expect(plain.mx).toBe(50);
    expect(Math.round(plain.tx)).toBe(58);
  });

  it('a muzzle flash runs 3 frames and ends', () => {
    expect(flashFrame(0)).toBe(0);
    expect(flashFrame(FLASH_FRAME_MS)).toBe(1);
    expect(flashFrame(FLASH_FRAME_MS * 2 + 1)).toBe(2);
    expect(flashFrame(FLASH_FRAME_MS * 3)).toBe(-1);
  });
});
