/**
 * Random numbers.
 *
 * Sim RNG: a 32-bit linear congruential generator with the multiplier and
 * increment documented for the 1996 engine (research/12 section 2.4). Each
 * draw advances the 32-bit state and returns 15 bits taken from bit 10
 * upward, which skips the weak low bits of an LCG. The state is a plain
 * object field so it saves, loads and hashes with the rest of the world.
 *
 * Cosmetic RNG: a separate mulberry32 stream for render and audio effects
 * (debris, smoke jitter, voice line choice). It never touches sim state, so
 * playing an effect can never change the outcome of a game.
 */

/** LCG multiplier, the documented 1996 constant. */
export const LCG_MULTIPLIER = 0x41c64e6d;
/** LCG increment, the documented 1996 constant. */
export const LCG_INCREMENT = 0x3039;
/** Largest value returned by rngNext. */
export const RNG_MAX = 0x7fff;

/** Sim RNG state. `seed` is an unsigned 32-bit integer stored as a number. */
export interface RngState {
  seed: number;
}

export function createRng(seed: number): RngState {
  return { seed: seed >>> 0 };
}

/** Advances the state and returns an integer in 0..32767. */
export function rngNext(r: RngState): number {
  // Math.imul keeps the low 32 bits of the product exactly; the add stays
  // below 2^53 and >>> 0 wraps it back to 32 bits.
  r.seed = (Math.imul(r.seed, LCG_MULTIPLIER) + LCG_INCREMENT) >>> 0;
  return (r.seed >>> 10) & RNG_MAX;
}

/**
 * Integer in lo..hi inclusive. Spans up to 32768 use one draw scaled by a
 * multiply and shift (no modulo bias toward low values); larger spans, up to
 * 2^30, combine two draws.
 */
export function rngRange(r: RngState, lo: number, hi: number): number {
  if (hi < lo) throw new RangeError(`rngRange: hi ${hi} < lo ${lo}`);
  const span = hi - lo + 1;
  if (span <= RNG_MAX + 1) return lo + ((rngNext(r) * span) >>> 15);
  if (span > 0x40000000) throw new RangeError(`rngRange: span ${span} exceeds 2^30`);
  const v = rngNext(r) * 32768 + rngNext(r); // 30 random bits
  return lo + (v % span);
}

/** True with probability percent/100, for integer percent 0..100. */
export function rngChance(r: RngState, percent: number): boolean {
  return rngRange(r, 0, 99) < percent;
}

/** Cosmetic RNG. Never store one of these in sim state. */
export interface CosmeticRng {
  /** Unsigned 32-bit integer. */
  nextU32(): number;
  /** Integer in lo..hi inclusive. */
  range(lo: number, hi: number): number;
}

/** Mulberry32 stream for effects. Seed it from anything, a clock is fine. */
export function createCosmeticRng(seed: number): CosmeticRng {
  let s = seed >>> 0;
  const nextU32 = (): number => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  };
  return {
    nextU32,
    range(lo: number, hi: number): number {
      if (hi < lo) throw new RangeError(`range: hi ${hi} < lo ${lo}`);
      return lo + (nextU32() % (hi - lo + 1));
    },
  };
}
