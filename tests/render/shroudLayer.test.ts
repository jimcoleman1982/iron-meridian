import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { AtlasDoc } from '../../src/render/atlasData';
import { revealedMask, SHROUD_CLEAR, SHROUD_SOLID, shroudChoice, shroudEdgeMask, ShroudLayer, shroudSpriteId } from '../../src/render/shroudLayer';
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

describe('the sim layer as the source (card 501)', () => {
  it('reads one player bit of the revealed bytes', () => {
    // Player 0 (bit 1) sees the left column; player 1 (bit 2) the right one.
    const r = Uint8Array.from([1, 0, 2, 1, 0, 2, 1, 0, 2]);
    expect(shroudChoice(r, 3, 3, 0, 1, 1)).not.toBe(SHROUD_SOLID);
    expect(shroudChoice(r, 3, 3, 2, 1, 1)).toBe(SHROUD_SOLID);
    expect(shroudChoice(r, 3, 3, 2, 1, 2)).not.toBe(SHROUD_SOLID);
    expect(revealedMask(r, 3, 3, 1, 1, 2)).toBe(2 | 4 | 8);
  });

  it('recomputes only the changed cells and their neighbors', () => {
    const w = 10;
    const h = 10;
    const cells = new Uint8Array(w * h);
    const layer = new ShroudLayer(w, h, null, () => ({ cells, bit: 1 }));
    expect(layer.choiceAt(5, 5)).toBe(SHROUD_SOLID);
    // Reveal a 3 x 3 block without telling the layer: nothing changes yet.
    for (let y = 4; y <= 6; y++) for (let x = 4; x <= 6; x++) cells[y * w + x] = 1;
    expect(layer.choiceAt(5, 5)).toBe(SHROUD_SOLID);
    // Tell it about the center only: the center and its eight neighbors update, nothing farther out.
    layer.invalidateCells([5 * w + 5]);
    expect(layer.choiceAt(5, 5)).toBe(SHROUD_CLEAR);
    expect(layer.choiceAt(4, 4)).toBe(4 | 8 | 16);
    expect(layer.choiceAt(7, 5)).toBe(SHROUD_SOLID);
    // A full invalidate matches telling it about every changed cell.
    const partial = Array.from({ length: w * h }, (_, i) => layer.choiceAt(i % w, Math.floor(i / w)));
    layer.invalidate();
    const full = Array.from({ length: w * h }, (_, i) => layer.choiceAt(i % w, Math.floor(i / w)));
    expect(partial).toEqual(full);
    layer.destroy();
  });

  it('draws everything clear with no source', () => {
    const layer = new ShroudLayer(4, 4, null, null);
    expect(layer.choiceAt(1, 1)).toBe(SHROUD_CLEAR);
    layer.destroy();
  });
});
