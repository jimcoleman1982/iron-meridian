/**
 * 32-bit FNV-1a, fed one byte at a time. Used for world hashes (desync and
 * replay checks) and the rules hash. Integers are fed as four little-endian
 * bytes of their int32 value, so the same state always gives the same hash.
 */

export const FNV_OFFSET_BASIS = 0x811c9dc5;
export const FNV_PRIME = 0x01000193;

export type Fnv = number;

export function fnvInit(): Fnv {
  return FNV_OFFSET_BASIS;
}

export function fnvByte(h: Fnv, byte: number): Fnv {
  return Math.imul(h ^ (byte & 0xff), FNV_PRIME) >>> 0;
}

/**
 * Mixes an integer as its low 32 bits. Values outside int32 must be split by
 * the caller with fnvBigInt; this throws on non-integers so a stray float in
 * sim state is caught by the hash.
 */
export function fnvInt(h: Fnv, v: number): Fnv {
  if (!Number.isInteger(v)) throw new TypeError(`fnvInt: not an integer: ${v}`);
  const x = v | 0;
  h = fnvByte(h, x);
  h = fnvByte(h, x >>> 8);
  h = fnvByte(h, x >>> 16);
  return fnvByte(h, x >>> 24);
}

/** Mixes a safe integer that may exceed 32 bits (low word, then high word). */
export function fnvBigInt(h: Fnv, v: number): Fnv {
  if (!Number.isSafeInteger(v)) throw new TypeError(`fnvBigInt: not a safe integer: ${v}`);
  const lo = v % 0x100000000;
  const hi = (v - lo) / 0x100000000;
  return fnvInt(fnvInt(h, lo | 0), hi | 0);
}

export function fnvBool(h: Fnv, b: boolean): Fnv {
  return fnvByte(h, b ? 1 : 0);
}

/** Mixes a string: its length, then each UTF-16 code unit as low byte and high byte. */
export function fnvString(h: Fnv, s: string): Fnv {
  h = fnvInt(h, s.length);
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h = fnvByte(h, c);
    h = fnvByte(h, c >>> 8);
  }
  return h;
}

/** Hash of a byte string with no terminator, for checking against published vectors. */
export function fnv1a32(bytes: ArrayLike<number>): Fnv {
  let h = fnvInit();
  for (let i = 0; i < bytes.length; i++) h = fnvByte(h, bytes[i] ?? 0);
  return h;
}
