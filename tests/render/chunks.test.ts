import { describe, expect, it } from 'vitest';
import { CHUNK_CELLS, CHUNK_PX, chunkCells, chunkGrid, chunkOfCell, visibleChunks } from '../../src/render/chunks';

describe('terrain chunk index math', () => {
  it('cuts maps into 16 x 16 cell chunks, rounding edges up', () => {
    expect(CHUNK_CELLS).toBe(16);
    expect(CHUNK_PX).toBe(384);
    expect(chunkGrid(32, 32)).toEqual({ cols: 2, rows: 2, count: 4 });
    expect(chunkGrid(128, 128)).toEqual({ cols: 8, rows: 8, count: 64 });
    expect(chunkGrid(40, 17)).toEqual({ cols: 3, rows: 2, count: 6 });
  });

  it('finds the chunk for a cell, row-major', () => {
    const g = chunkGrid(128, 128);
    expect(chunkOfCell(0, 0, g)).toBe(0);
    expect(chunkOfCell(15, 15, g)).toBe(0);
    expect(chunkOfCell(16, 0, g)).toBe(1);
    expect(chunkOfCell(0, 16, g)).toBe(8);
    expect(chunkOfCell(127, 127, g)).toBe(63);
  });

  it('every cell maps to exactly the chunk whose rect contains it', () => {
    const w = 40;
    const h = 17;
    const g = chunkGrid(w, h);
    const counts = new Array<number>(g.count).fill(0);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = chunkOfCell(x, y, g);
        const r = chunkCells(i, g, w, h);
        expect(x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h).toBe(true);
        counts[i]!++;
      }
    }
    for (let i = 0; i < g.count; i++) {
      const r = chunkCells(i, g, w, h);
      expect(counts[i]).toBe(r.w * r.h);
    }
    expect(chunkCells(2, g, w, h)).toEqual({ x: 32, y: 0, w: 8, h: 16 });
    expect(chunkCells(5, g, w, h)).toEqual({ x: 32, y: 16, w: 8, h: 1 });
  });

  it('lists the chunks a view touches, clamped to the grid', () => {
    const g = chunkGrid(128, 128);
    expect(visibleChunks(0, 0, 480, 400, g)).toEqual({ c0: 0, r0: 0, c1: 1, r1: 1 });
    expect(visibleChunks(384, 384, 384, 384, g)).toEqual({ c0: 1, r0: 1, c1: 1, r1: 1 });
    expect(visibleChunks(383, 0, 2, 1, g)).toEqual({ c0: 0, r0: 0, c1: 1, r1: 0 });
    expect(visibleChunks(-100, -100, 480, 400, g)).toEqual({ c0: 0, r0: 0, c1: 0, r1: 0 });
    expect(visibleChunks(3000, 3000, 480, 400, g)).toEqual({ c0: 7, r0: 7, c1: 7, r1: 7 });
  });
});
