/**
 * Integer math kit for the deterministic simulation.
 *
 * Every number the sim stores is an integer. Division goes through idiv,
 * square roots through isqrt, angles through the generated tables. No float
 * trig, no Math.sqrt. Bitwise operators coerce to int32, so they are only
 * used where values are known to stay inside +/- 2^31.
 */
import { ATAN_OCTANT, ATAN_STEPS, COS256, SIN256, TRIG_SCALE } from './trigTables';

/** Sub-cell units ("leptons") per cell edge. */
export const LEPTONS_PER_CELL = 256;
/** log2(LEPTONS_PER_CELL), for shifts. */
export const LEPTON_SHIFT = 8;
/** Screen pixels per cell edge at 1x. */
export const CELL_PX = 24;
/** Facings per full turn. 0 = north, clockwise. */
export const FACING_COUNT = 256;
export const FACING_NORTH = 0;
export const FACING_EAST = 64;
export const FACING_SOUTH = 128;
export const FACING_WEST = 192;

export type Lepton = number;
export type Facing = number;

const MAX_SAFE = Number.MAX_SAFE_INTEGER;

/** Truncating integer division, like C. Throws on division by zero. Never returns -0. */
export function idiv(a: number, b: number): number {
  if (b === 0) throw new RangeError('idiv: division by zero');
  const q = Math.trunc(a / b);
  return q === 0 ? 0 : q;
}

/** Remainder with the sign of the dividend, like C. Throws on zero. */
export function imod(a: number, b: number): number {
  if (b === 0) throw new RangeError('imod: division by zero');
  return a - Math.trunc(a / b) * b;
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function iabs(v: number): number {
  return v < 0 ? -v : v;
}

/**
 * Floor of the square root of a non-negative integer, exact for any n up to
 * Number.MAX_SAFE_INTEGER. Newton iteration on integers, then a final
 * correction step so float rounding in the quotient can never leak through.
 */
export function isqrt(n: number): number {
  if (!Number.isInteger(n) || n < 0 || n > MAX_SAFE) {
    throw new RangeError(`isqrt: expected a non-negative safe integer, got ${n}`);
  }
  if (n < 2) return n;
  let x = n;
  let y = Math.floor((x + 1) / 2);
  while (y < x) {
    x = y;
    y = Math.floor((x + Math.floor(n / x)) / 2);
  }
  while (x * x > n) x--;
  while ((x + 1) * (x + 1) <= n) x++;
  return x;
}

// ---- Cells, leptons and pixels ----

export function cellToLepton(cell: number): Lepton {
  return cell * LEPTONS_PER_CELL;
}

/** Lepton coordinate of the center of a cell. */
export function cellCenterLepton(cell: number): Lepton {
  return cell * LEPTONS_PER_CELL + (LEPTONS_PER_CELL >> 1);
}

/** Cell that contains a lepton coordinate (floors, also for negatives). */
export function leptonToCell(l: Lepton): number {
  return Math.floor(l / LEPTONS_PER_CELL);
}

/** Offset of a lepton coordinate inside its cell, 0..255. */
export function leptonInCell(l: Lepton): number {
  return l - leptonToCell(l) * LEPTONS_PER_CELL;
}

/** Lepton coordinate to whole screen pixels at 1x (truncating). */
export function leptonToPx(l: Lepton): number {
  return idiv(l * CELL_PX, LEPTONS_PER_CELL);
}

/** Screen pixels at 1x to leptons (truncating). */
export function pxToLepton(px: number): Lepton {
  return idiv(px * LEPTONS_PER_CELL, CELL_PX);
}

/**
 * Converts a rules distance in cells (may be fractional in the data files,
 * such as 4.75) to integer leptons, truncating like the original loader.
 * Multiplying a double by 256 is exact, so this is deterministic.
 */
export function cellsToLeptons(cells: number): Lepton {
  return Math.trunc(cells * LEPTONS_PER_CELL);
}

/** Row-major cell index on a map of the given width. */
export function cellIndex(x: number, y: number, width: number): number {
  return y * width + x;
}

/** Squared distance in leptons. Stays exact for any map up to 128 cells. */
export function distSq(dx: Lepton, dy: Lepton): number {
  return dx * dx + dy * dy;
}

/** Straight-line distance in leptons, floored. */
export function distance(dx: Lepton, dy: Lepton): Lepton {
  return isqrt(dx * dx + dy * dy);
}

// ---- Facings ----

/** Wraps any integer into 0..255. */
export function normFacing(f: number): Facing {
  return f & 0xff;
}

/** Signed shortest turn from one facing to another, in -128..127. */
export function facingDelta(from: Facing, to: Facing): number {
  return ((to - from + 128) & 0xff) - 128;
}

/**
 * Turns `cur` toward `target` by at most `rate` facing units, the short way
 * round, wrapping through 255 and 0. Snaps to the target when it is within
 * one step. The step is capped at 127 so a turn never overshoots.
 */
export function turnToward(cur: Facing, target: Facing, rate: number): Facing {
  const step = rate > 127 ? 127 : rate < 0 ? 0 : rate;
  const d = facingDelta(cur, target);
  if (d <= step && d >= -step) return target & 0xff;
  return (cur + (d > 0 ? step : -step)) & 0xff;
}

/** Facing to one of 32 sprite frames (0 = north, clockwise). */
export function facingTo32(f: Facing): number {
  return ((f + 4) >> 3) & 31;
}

/** Facing to one of 8 sprite frames (0 = north, clockwise). */
export function facingTo8(f: Facing): number {
  return ((f + 16) >> 5) & 7;
}

/** sin(facing) scaled by TRIG_SCALE. */
export function sinF(f: Facing): number {
  return SIN256[f & 0xff] ?? 0;
}

/** cos(facing) scaled by TRIG_SCALE. */
export function cosF(f: Facing): number {
  return COS256[f & 0xff] ?? 0;
}

/**
 * Step of `length` leptons in direction `f`, screen axes (y grows down).
 * Each component truncates toward zero.
 */
export function facingStep(f: Facing, length: number): { dx: number; dy: number } {
  return {
    dx: idiv(sinF(f) * length, TRIG_SCALE),
    dy: -idiv(cosF(f) * length, TRIG_SCALE) || 0,
  };
}

/**
 * Integer atan2: the facing that points along (dx, dy) in screen axes
 * (y grows down). Returns 0 (north) for a zero vector.
 */
export function facingFromDelta(dx: number, dy: number): Facing {
  if (dx === 0 && dy === 0) return FACING_NORTH;
  const ax = dx < 0 ? -dx : dx;
  const ay = dy < 0 ? -dy : dy;
  // Angle away from the vertical axis, 0..64 facing units.
  let a: number;
  if (ax <= ay) a = ATAN_OCTANT[idiv(ax * ATAN_STEPS, ay)] ?? 0;
  else a = 64 - (ATAN_OCTANT[idiv(ay * ATAN_STEPS, ax)] ?? 0);
  if (dy <= 0) return dx >= 0 ? a & 0xff : (256 - a) & 0xff;
  return dx >= 0 ? 128 - a : 128 + a;
}
