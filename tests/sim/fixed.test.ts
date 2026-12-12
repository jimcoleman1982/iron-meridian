import { describe, expect, it } from 'vitest';
import {
  cellCenterLepton,
  cellsToLeptons,
  cellToLepton,
  facingDelta,
  facingFromDelta,
  facingStep,
  facingTo32,
  facingTo8,
  idiv,
  imod,
  isqrt,
  leptonInCell,
  leptonToCell,
  leptonToPx,
  turnToward,
} from '../../src/core/fixed';

describe('idiv and imod', () => {
  it('truncate toward zero like C', () => {
    expect(idiv(7, 2)).toBe(3);
    expect(idiv(-7, 2)).toBe(-3);
    expect(idiv(7, -2)).toBe(-3);
    expect(imod(-7, 2)).toBe(-1);
    expect(Object.is(idiv(-1, 2), 0)).toBe(true);
    expect(() => idiv(1, 0)).toThrow(RangeError);
  });
});

describe('isqrt', () => {
  it('matches floor(sqrt(n)) for 0..20000', () => {
    for (let n = 0; n <= 20000; n++) expect(isqrt(n)).toBe(Math.floor(Math.sqrt(n)));
  });

  it('is exact at perfect squares and their neighbours, including large values', () => {
    for (const r of [1, 2, 255, 256, 32768, 46340, 46341, 65535, 94906265]) {
      expect(isqrt(r * r)).toBe(r);
      expect(isqrt(r * r - 1)).toBe(r - 1);
      expect(isqrt(r * r + 1)).toBe(r);
    }
    expect(isqrt(Number.MAX_SAFE_INTEGER)).toBe(94906265);
  });

  it('covers the largest squared distance on a 128 cell map', () => {
    const side = 128 * 256;
    expect(isqrt(2 * side * side)).toBe(46340);
  });

  it('rejects negatives and non-integers', () => {
    expect(() => isqrt(-1)).toThrow(RangeError);
    expect(() => isqrt(2.5)).toThrow(RangeError);
  });
});

describe('cells and leptons', () => {
  it('uses 256 leptons and 24 px per cell', () => {
    expect(cellToLepton(3)).toBe(768);
    expect(cellCenterLepton(3)).toBe(896);
    expect(leptonToCell(767)).toBe(2);
    expect(leptonToCell(-1)).toBe(-1);
    expect(leptonInCell(770)).toBe(2);
    expect(leptonToPx(256)).toBe(24);
    expect(leptonToPx(128)).toBe(12);
  });

  it('converts fractional rule ranges by truncation', () => {
    expect(cellsToLeptons(4.75)).toBe(1216);
    expect(cellsToLeptons(1.83)).toBe(468);
    expect(cellsToLeptons(1.5)).toBe(384);
  });
});

describe('turnToward', () => {
  it('wraps from 255 to 0', () => {
    expect(turnToward(255, 0, 5)).toBe(0);
    expect(turnToward(255, 10, 5)).toBe(4);
    expect(turnToward(250, 5, 8)).toBe(2);
    expect(turnToward(2, 5, 8)).toBe(5);
  });

  it('wraps from 0 to 255 going the other way', () => {
    expect(turnToward(0, 250, 3)).toBe(253);
    expect(turnToward(3, 254, 10)).toBe(254);
  });

  it('takes the short way and snaps within one step', () => {
    expect(turnToward(10, 20, 5)).toBe(15);
    expect(turnToward(10, 13, 5)).toBe(13);
    expect(turnToward(64, 0, 5)).toBe(59);
    expect(turnToward(64, 64, 5)).toBe(64);
  });

  it('caps a step at 127 so it never overshoots', () => {
    expect(turnToward(0, 128, 255)).toBe(129);
    expect(turnToward(0, 100, 200)).toBe(100);
  });

  it('a rate 5 unit makes a full circle in 52 ticks', () => {
    let f = 0;
    let ticks = 0;
    // Chase a target always half a turn ahead until 256 units are covered.
    let turned = 0;
    while (turned < 256) {
      const next = turnToward(f, (f + 100) & 0xff, 5);
      turned += facingDelta(f, next);
      f = next;
      ticks++;
    }
    expect(ticks).toBe(52);
  });
});

describe('facing helpers', () => {
  it('facingDelta is signed and wraps', () => {
    expect(facingDelta(250, 5)).toBe(11);
    expect(facingDelta(5, 250)).toBe(-11);
    expect(facingDelta(0, 128)).toBe(-128);
  });

  it('maps facings to 32 and 8 sprite frames', () => {
    expect(facingTo32(0)).toBe(0);
    expect(facingTo32(252)).toBe(0);
    expect(facingTo32(64)).toBe(8);
    expect(facingTo8(0)).toBe(0);
    expect(facingTo8(240)).toBe(0);
    expect(facingTo8(64)).toBe(2);
    expect(facingTo8(128)).toBe(4);
  });

  it('facingFromDelta gives compass points with 0 = north, clockwise', () => {
    expect(facingFromDelta(0, -10)).toBe(0);
    expect(facingFromDelta(10, -10)).toBe(32);
    expect(facingFromDelta(10, 0)).toBe(64);
    expect(facingFromDelta(10, 10)).toBe(96);
    expect(facingFromDelta(0, 10)).toBe(128);
    expect(facingFromDelta(-10, 10)).toBe(160);
    expect(facingFromDelta(-10, 0)).toBe(192);
    expect(facingFromDelta(-10, -10)).toBe(224);
    expect(facingFromDelta(0, 0)).toBe(0);
  });

  it('facingFromDelta stays within one facing of float atan2', () => {
    for (let dx = -40; dx <= 40; dx += 3) {
      for (let dy = -40; dy <= 40; dy += 3) {
        if (dx === 0 && dy === 0) continue;
        const exact = ((Math.atan2(dx, -dy) * 256) / (2 * Math.PI) + 256) % 256;
        const got = facingFromDelta(dx, dy);
        const err = Math.abs(((got - exact + 384) % 256) - 128);
        expect(err).toBeLessThanOrEqual(1.01);
      }
    }
  });

  it('facingStep points along the facing on screen axes', () => {
    expect(facingStep(0, 256)).toEqual({ dx: 0, dy: -256 });
    expect(Object.is(facingStep(64, 256).dy, 0)).toBe(true);
    expect(facingStep(128, 256)).toEqual({ dx: 0, dy: 256 });
  });
});
