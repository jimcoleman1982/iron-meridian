import { describe, expect, it } from 'vitest';
import { sortKey, TICK_MS, toPx } from '../../src/render/actorLayer';

describe('actor layer helpers (card 607)', () => {
  it('sorts by y first, then id, then an actor part (body under turret)', () => {
    expect(sortKey(100, 5)).toBeLessThan(sortKey(101, 1));
    expect(sortKey(100, 1)).toBeLessThan(sortKey(100, 2));
    expect(sortKey(100, 2, 0)).toBeLessThan(sortKey(100, 2, 1));
    expect(sortKey(100, 2, 1)).toBeLessThan(sortKey(100, 3, 0));
    // Fractional draw positions round, so a unit between two pixels does not flicker against its neighbor.
    expect(sortKey(100.4, 7)).toBe(sortKey(100, 7));
    // Large ids and the bottom of a 128-cell map still sort exactly.
    expect(sortKey(3071, 1048575, 1)).toBeLessThan(sortKey(3072, 0, 0));
  });

  it('converts leptons to pixels (24 px per 256 leptons) and ticks to ms', () => {
    expect(toPx(256)).toBe(24);
    expect(toPx(128)).toBe(12);
    expect(TICK_MS * 15).toBeCloseTo(1000);
  });
});
