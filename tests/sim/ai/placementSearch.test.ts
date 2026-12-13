/**
 * Card 1101: the AI's placement search. It returns a legal top-left cell
 * (card 401 canPlace and card 501's reveal rule) near the seed, follows the
 * bias, stays under its check cap and is deterministic.
 */
import { describe, expect, it } from 'vitest';
import { findPlacement, PLACEMENT_MAX_CHECKS } from '../../../src/sim/ai';
import { allRevealed } from '../../../src/sim/map/visibility';
import { canPlace } from '../../../src/sim/systems/structures';
import type { World } from '../../../src/sim/world';
import { BASE, buildFixture } from '../query.fixture';

const f = buildFixture();
const w = f.world.state.map.w;
const cell = (x: number, y: number): number => y * w + x;
/** The yard's center: the seed the AI uses for its base. */
const SEED = cell(BASE.yard[0] + 1, BASE.yard[1] + 1);

function legal(world: World, defId: string, origin: number): boolean {
  const r = canPlace(world.state, world.rules, defId, origin, 0);
  return r.ok && allRevealed(world.state, 0, r.cells.map((c) => c.cell));
}

describe('findPlacement', () => {
  it('returns a legal cell near the seed', () => {
    const p = findPlacement(f.world, 0, 'power_plant', SEED, 10)!;
    expect(p).not.toBeNull();
    expect(p.defId).toBe('power_plant');
    expect(legal(f.world, 'power_plant', p.origin)).toBe(true);
    expect(Math.abs(p.x + 1 - (BASE.yard[0] + 1))).toBeLessThanOrEqual(10);
    expect(Math.abs(p.y + 1 - (BASE.yard[1] + 1))).toBeLessThanOrEqual(10);
    expect(p.checks).toBeLessThanOrEqual(PLACEMENT_MAX_CHECKS);
  });

  it('a defense biased toward the enemy lands on the enemy side of the base', () => {
    // The enemy start is south-east (26,25) of the yard.
    const toward = findPlacement(f.world, 0, 'gun_turret', SEED, 10, { kind: 'toward', x: 26, y: 25 })!;
    const compact = findPlacement(f.world, 0, 'gun_turret', SEED, 10)!;
    const away = findPlacement(f.world, 0, 'gun_turret', SEED, 10, { kind: 'toward', x: 0, y: 0 })!;
    expect(legal(f.world, 'gun_turret', toward.origin)).toBe(true);
    const sx = BASE.yard[0] + 1;
    const sy = BASE.yard[1] + 1;
    const along = (p: { x: number; y: number }): number => (p.x - sx) * (26 - sx) + (p.y - sy) * (25 - sy);
    expect(along(toward)).toBeGreaterThan(0);
    expect(along(toward)).toBeGreaterThanOrEqual(along(compact));
    expect(along(away)).toBeLessThan(along(toward));
  });

  it('a refinery biased toward ore lands nearer the ore than a compact search', () => {
    const state = f.world.state;
    const nearestOre = (p: { x: number; y: number }): number => {
      let best = Number.MAX_SAFE_INTEGER;
      for (let c = 0; c < state.map.w * state.map.h; c++) {
        if (state.map.resType[c] === 0) continue;
        const x = c % w;
        const y = (c - x) / w;
        best = Math.min(best, (x - p.x - 1) ** 2 + (y - p.y - 1) ** 2);
      }
      return best;
    };
    const ore = findPlacement(f.world, 0, 'refinery', SEED, 10, { kind: 'ore' })!;
    const compact = findPlacement(f.world, 0, 'refinery', SEED, 10)!;
    expect(legal(f.world, 'refinery', ore.origin)).toBe(true);
    expect(nearestOre(ore)).toBeLessThanOrEqual(nearestOre(compact));
  });

  it('refuses unknown defs, walls and bad seeds, and respects the check cap', () => {
    expect(findPlacement(f.world, 0, 'no_such_thing', SEED, 10)).toBeNull();
    expect(findPlacement(f.world, 0, 'sandbag', SEED, 10)).toBeNull();
    expect(findPlacement(f.world, 0, 'power_plant', -1, 10)).toBeNull();
    // The seed is the yard itself: nothing fits at radius 0.
    expect(findPlacement(f.world, 0, 'power_plant', SEED, 0)).toBeNull();
    const capped = findPlacement(f.world, 0, 'power_plant', SEED, 10, { kind: 'compact' }, { maxChecks: 3 });
    if (capped) expect(capped.checks).toBeLessThanOrEqual(3);
    // Far from the base the adjacency rule fails everywhere.
    expect(findPlacement(f.world, 0, 'power_plant', cell(28, 28), 2)).toBeNull();
  });

  it('is deterministic and reads the world without changing it', () => {
    const g = buildFixture();
    const bias = { kind: 'toward', x: 26, y: 25 } as const;
    expect(findPlacement(g.world, 0, 'pillbox', SEED, 8, bias)).toEqual(findPlacement(f.world, 0, 'pillbox', SEED, 8, bias));
    expect(findPlacement(f.world, 0, 'pillbox', SEED, 8, bias)).toEqual(findPlacement(f.world, 0, 'pillbox', SEED, 8, bias));
  });
});
