import { describe, expect, it } from 'vitest';
import { CosmeticRng, surfaceAt } from '../../src/render/effectsLayer';
import { OVERLAY } from '../../src/sim/map/cells';
import { LAND } from '../../src/sim/map/types';

describe('effects layer helpers (card 607)', () => {
  it('a cosmetic RNG of its own: repeatable from its seed, in range', () => {
    const a = new CosmeticRng(7);
    const b = new CosmeticRng(7);
    for (let i = 0; i < 100; i++) {
      const x = a.next();
      expect(x).toBe(b.next());
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
      const r = a.range(3, 5);
      b.range(3, 5);
      expect(r).toBeGreaterThanOrEqual(3);
      expect(r).toBeLessThanOrEqual(5);
    }
  });

  it('tells water, armor and open ground apart for impacts', () => {
    const w = 3;
    const map = { w, h: 1, land: Uint8Array.from([LAND.clear, LAND.water, LAND.clear]) };
    const state = { map, vehicleAt: new Int32Array(3), buildingAt: new Int32Array(3), overlay: new Uint8Array(3) } as unknown as Parameters<typeof surfaceAt>[0];
    expect(surfaceAt(state, 0)).toBe('dirt');
    expect(surfaceAt(state, 1)).toBe('water');
    state.vehicleAt[0] = 4;
    expect(surfaceAt(state, 0)).toBe('armor');
    state.overlay[2] = OVERLAY.wall;
    expect(surfaceAt(state, 2)).toBe('armor');
    expect(surfaceAt(state, -1)).toBe('dirt');
  });
});
