import { describe, expect, it } from 'vitest';
import { createCosmeticRng, createRng, rngChance, rngNext, rngRange } from '../../src/core/rng';

/** Independent reference of the documented LCG, written with BigInt. */
function referenceSequence(seed: number, count: number): number[] {
  let s = BigInt(seed);
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    s = (s * 0x41c64e6dn + 0x3039n) & 0xffffffffn;
    out.push(Number((s >> 10n) & 0x7fffn));
  }
  return out;
}

describe('sim RNG', () => {
  it('matches the snapshot sequence for seed 12345', () => {
    const r = createRng(12345);
    const seq = Array.from({ length: 12 }, () => rngNext(r));
    expect(seq).toEqual([30469, 16649, 6471, 27301, 1991, 11096, 18291, 22187, 13981, 31052, 27441, 1771]);
    expect(r.seed).toBe(2518396845);
  });

  it('matches a BigInt reference for many seeds and draws', () => {
    for (const seed of [0, 1, 7, 0x7fffffff, 0xffffffff, 3141592653]) {
      const r = createRng(seed);
      const got = Array.from({ length: 200 }, () => rngNext(r));
      expect(got).toEqual(referenceSequence(seed, 200));
    }
  });

  it('is plain data: a JSON copy continues the same sequence', () => {
    const a = createRng(99);
    for (let i = 0; i < 10; i++) rngNext(a);
    const b = JSON.parse(JSON.stringify(a)) as typeof a;
    for (let i = 0; i < 50; i++) expect(rngNext(b)).toBe(rngNext(a));
  });

  it('rngRange stays inside bounds and hits both ends', () => {
    const r = createRng(42);
    const seen = new Set<number>();
    for (let i = 0; i < 5000; i++) {
      const v = rngRange(r, -3, 3);
      expect(v).toBeGreaterThanOrEqual(-3);
      expect(v).toBeLessThanOrEqual(3);
      seen.add(v);
    }
    expect(seen.size).toBe(7);
    for (let i = 0; i < 1000; i++) {
      const v = rngRange(r, 0, 1_000_000);
      expect(Number.isInteger(v) && v >= 0 && v <= 1_000_000).toBe(true);
    }
    expect(() => rngRange(r, 5, 4)).toThrow(RangeError);
  });

  it('rngChance respects 0 and 100', () => {
    const r = createRng(5);
    for (let i = 0; i < 200; i++) {
      expect(rngChance(r, 0)).toBe(false);
      expect(rngChance(r, 100)).toBe(true);
    }
  });
});

describe('cosmetic RNG', () => {
  it('is deterministic per seed and independent of the sim RNG', () => {
    const sim = createRng(1);
    const before = rngNext(createRng(1));
    const a = createCosmeticRng(1);
    const b = createCosmeticRng(1);
    for (let i = 0; i < 20; i++) expect(a.nextU32()).toBe(b.nextU32());
    expect(rngNext(sim)).toBe(before);
    for (let i = 0; i < 100; i++) {
      const v = a.range(1, 6);
      expect(v >= 1 && v <= 6).toBe(true);
    }
  });
});
