import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { AtlasDoc } from '../../src/render/atlasData';
import { autoReveal, hasIllegalShapes, revealedMask, SHROUD_CLEAR, SHROUD_SOLID, shroudChoice, shroudEdgeMask, shroudSpriteId } from '../../src/render/shroudLayer';
import { BLOB_MASKS } from '../../src/render/tileset';

const atlas = JSON.parse(readFileSync(fileURLToPath(new URL('../../public/assets/atlas.json', import.meta.url)), 'utf8')) as AtlasDoc;

/** A grid from rows of '#' (revealed) and '.' (shroud). */
function grid(rows: string[]): { r: Uint8Array; w: number; h: number } {
  const w = rows[0]!.length;
  const h = rows.length;
  const r = new Uint8Array(w * h);
  rows.forEach((row, y) => [...row].forEach((c, x) => (r[y * w + x] = c === '#' ? 1 : 0)));
  return { r, w, h };
}

function rows(d: Uint8Array, w: number, h: number): string[] {
  return Array.from({ length: h }, (_, y) => Array.from({ length: w }, (_, x) => (d[y * w + x] ? '#' : '.')).join(''));
}

/** Seeded discs of reveal, like a scattering of units with sight up to 10. */
function discs(seed: number, w: number, h: number, count: number): Uint8Array {
  let s = seed;
  const rnd = (): number => {
    s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
  const r = new Uint8Array(w * h);
  for (let k = 0; k < count; k++) {
    const cx = Math.floor(rnd() * w);
    const cy = Math.floor(rnd() * h);
    const rad = 1 + Math.floor(rnd() * 10);
    for (let y = -rad; y <= rad; y++) {
      for (let x = -rad; x <= rad; x++) {
        const X = cx + x;
        const Y = cy + y;
        if (x * x + y * y <= rad * rad && X >= 0 && Y >= 0 && X < w && Y < h) r[Y * w + X] = 1;
      }
    }
  }
  return r;
}

describe('shroud edge masks (card 607)', () => {
  it('masks revealed neighbors clockwise from north, off the grid counting as revealed', () => {
    const { r, w, h } = grid(['...', '.#.', '###']);
    // Neighbors of the center: S 16, SE 8, SW 32 revealed.
    expect(revealedMask(r, w, h, 1, 1)).toBe(8 | 16 | 32);
    // Bottom left corner: off-grid W, SW, S and NW are revealed; N (0,1) is shroud.
    expect(revealedMask(r, w, h, 0, 2)).toBe(2 | 4 | 8 | 16 | 32 | 64 | 128);
  });

  it('reduces diagonals that lack both cardinals, so every cell maps to one of the 47 sprites', () => {
    const { r, w, h } = grid(['#.', '..']);
    // From (1, 1): NW revealed but N and W are not, so it does not count.
    expect(revealedMask(r, w, h, 1, 1) & 128).toBe(128);
    expect(shroudEdgeMask(r, w, h, 1, 1) & 128).toBe(0);
    for (let m = 0; m < 256; m++) expect(BLOB_MASKS).toContain(shroudEdgeMask(Uint8Array.from([...Array(9)].map((_, i) => (i === 4 ? 1 : (m >> [7, 0, 1, 6, 0, 2, 5, 4, 3][i]!) & 1))), 3, 3, 1, 1));
  });

  it('chooses solid, clear or an edge, and names an atlas sprite for every choice', () => {
    const { r, w, h } = grid(['....', '.##.', '.##.', '....']);
    expect(shroudChoice(r, w, h, 0, 0)).toBe(SHROUD_SOLID);
    expect(shroudChoice(r, w, h, 1, 1)).toBe(4 | 8 | 16);
    const all = new Uint8Array(16).fill(1);
    expect(shroudChoice(all, 4, 4, 2, 2)).toBe(SHROUD_CLEAR);
    expect(shroudSpriteId(SHROUD_CLEAR)).toBeNull();
    expect(shroudSpriteId(SHROUD_SOLID)).toBe('shroud.solid');
    for (const m of BLOB_MASKS) {
      const id = shroudSpriteId(m);
      if (m === 255) expect(id).toBeNull();
      else expect(atlas.sprites[id!], id!).toBeDefined();
    }
    expect(atlas.sprites['shroud.solid']).toBeDefined();
    expect(atlas.sprites['shroud.clear']).toBeDefined();
  });
});

describe('auto-reveal (research/07: no illegal shapes)', () => {
  it('opens a one-cell sliver of shroud between revealed cells', () => {
    const { r, w, h } = grid(['#.#', '###']);
    expect(rows(autoReveal(r, w, h), w, h)).toEqual(['###', '###']);
  });

  it('opens the sides of a revealed cell pinched between shroud', () => {
    const { r, w, h } = grid(['.....', '..#..', '.###.', '#####']);
    // The top cell of the bump has shroud east and west: both open.
    expect(rows(autoReveal(r, w, h), w, h)).toEqual(['.....', '.###.', '.###.', '#####']);
  });

  it('never writes the source layer, and leaves a clean reveal alone', () => {
    const { r, w, h } = grid(['.....', '.###.', '.###.', '.....']);
    const copy = r.slice();
    expect(rows(autoReveal(r, w, h), w, h)).toEqual(rows(r, w, h));
    expect(r).toEqual(copy);
  });

  it('leaves no illegal shapes on random unions of sight discs, and adds little', () => {
    for (let seed = 1; seed <= 60; seed++) {
      const r = discs(seed, 48, 48, 1 + (seed % 9));
      const d = autoReveal(r, 48, 48);
      expect(hasIllegalShapes(d, 48, 48)).toBe(false);
      for (let i = 0; i < r.length; i++) if (r[i]) expect(d[i]).toBe(1);
      const added = d.reduce((a, b) => a + b, 0) - r.reduce((a, b) => a + b, 0);
      expect(added).toBeLessThanOrEqual(12 * (1 + (seed % 9)));
    }
  });
});
