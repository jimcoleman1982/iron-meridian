import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as v from 'valibot';
import { describe, expect, it } from 'vitest';
import { ARROW_ID } from '../../assets/src/test/arrow';
import { AtlasSchema, checkAtlas, facingIndex, hexToRgb, remapRgba, resolveFrameIndex, type SpriteDef } from '../../src/render/atlasData';
import { allSprites, loadPalette, packSprites } from '../../tools/pack';

const ATLAS_FILE = fileURLToPath(new URL('../../public/assets/atlas.json', import.meta.url));

describe('atlas.json', () => {
  it('the committed atlas validates against the schema and its cross checks', () => {
    const doc = v.parse(AtlasSchema, JSON.parse(readFileSync(ATLAS_FILE, 'utf8')));
    expect(checkAtlas(doc)).toEqual([]);
    expect(doc.sprites[ARROW_ID]?.shadow).toBe(`${ARROW_ID}.shadow`);
  });

  it('the committed atlas matches a fresh pack (run npm run atlas after art changes)', () => {
    const fresh = packSprites(allSprites(), loadPalette()).atlas;
    expect(JSON.parse(readFileSync(ATLAS_FILE, 'utf8'))).toEqual(fresh);
  }, 120_000);

  it('rejects malformed documents', () => {
    const doc = JSON.parse(readFileSync(ATLAS_FILE, 'utf8'));
    expect(v.safeParse(AtlasSchema, { ...doc, version: 2 }).success).toBe(false);
    expect(v.safeParse(AtlasSchema, { ...doc, sprites: { 'Bad Id': doc.sprites[ARROW_ID] } }).success).toBe(false);
    expect(v.safeParse(AtlasSchema, { ...doc, sheets: [{ ...doc.sheets[0], w: 4096 }] }).success).toBe(false);
    expect(v.safeParse(AtlasSchema, { ...doc, sprites: { [ARROW_ID]: { ...doc.sprites[ARROW_ID], extra: 1 } } }).success).toBe(false);
  });
});

describe('frame resolution', () => {
  const frames = Array.from({ length: 40 }, () => ({ x: 0, y: 0, w: 1, h: 1, ox: 0, oy: 0 }));
  const sp: SpriteDef = {
    sheet: 's',
    canvas: [4, 4],
    pivot: [0, 0],
    facings: 8,
    anims: {
      stand: { start: 0, length: 1, perFacing: true, fps: 0 },
      walk: { start: 8, length: 3, perFacing: true, fps: 10, loop: true },
      die: { start: 32, length: 4, fps: 10, loop: false },
      build: { frames: [32, 33, 34], fps: 12, loop: false },
      sell: { ref: 'build', reverse: true },
      body: { frames: [0], fps: 0, perFacing: true },
    },
    frames,
  };

  it('follows the start + facing * length + step rule', () => {
    expect(resolveFrameIndex(sp, 'stand', 5, 0)).toBe(5);
    expect(resolveFrameIndex(sp, 'walk', 2, 1)).toBe(8 + 2 * 3 + 1);
    expect(resolveFrameIndex(sp, 'walk', 2, 4)).toBe(8 + 2 * 3 + 1); // loops
    expect(resolveFrameIndex(sp, 'die', 6, 9)).toBe(35); // holds, not per facing
  });

  it('handles list anims, refs and reverse', () => {
    expect(resolveFrameIndex(sp, 'build', 0, 1)).toBe(33);
    expect(resolveFrameIndex(sp, 'sell', 0, 0)).toBe(34);
    expect(resolveFrameIndex(sp, 'sell', 0, 2)).toBe(32);
    expect(resolveFrameIndex(sp, 'body', 7, 0)).toBe(7);
    expect(resolveFrameIndex(sp, 'nope', 0, 0)).toBe(-1);
  });

  it('quantizes 0..255 facings to the nearest drawn facing, north 0, clockwise', () => {
    expect(facingIndex(0, 32)).toBe(0);
    expect(facingIndex(3, 32)).toBe(0);
    expect(facingIndex(4, 32)).toBe(1);
    expect(facingIndex(64, 32)).toBe(8);
    expect(facingIndex(252, 32)).toBe(0);
    expect(facingIndex(96, 8)).toBe(3);
    expect(facingIndex(17, 1)).toBe(0);
  });
});

describe('house color swap', () => {
  it('replaces key colors by exact match on opaque pixels only', () => {
    const palette = loadPalette();
    const keys = palette.colors.slice(16, 32).map(hexToRgb);
    const ramp = palette.remapRamps.oxblood!.map(hexToRgb);
    const k5 = keys[5]!;
    const data = new Uint8Array([
      (k5 >> 16) & 255, (k5 >> 8) & 255, k5 & 255, 255, // key 5, opaque
      (k5 >> 16) & 255, (k5 >> 8) & 255, k5 & 255, 0, // key 5, transparent: untouched
      ((k5 >> 16) & 255) + 4, (k5 >> 8) & 255, k5 & 255, 255, // near miss: untouched
    ]);
    expect(remapRgba(data, keys, ramp)).toBe(1);
    const r5 = ramp[5]!;
    expect([...data.slice(0, 3)]).toEqual([(r5 >> 16) & 255, (r5 >> 8) & 255, r5 & 255]);
    expect(data[4]).toBe((k5 >> 16) & 255);
    expect(data[8]).toBe(((k5 >> 16) & 255) + 4);
  });
});
