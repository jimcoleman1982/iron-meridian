import { describe, expect, it } from 'vitest';
import { theaterTiles, tileSprites } from '../../assets/src/tiles';
import { blobDistance } from '../../assets/src/tiles/ground';
import { BLOB_MASKS, E, N, NE, NW, S, SE, SW, W, allTileIds, reduceBlob } from '../../src/render/tileset';
import { LAND, THEATERS, type GameMap } from '../../src/sim/map/types';
import { asciiMap, composeMap, devMap, maskSheetRows } from '../../tools/tiles';
import { loadPacked } from '../../tools/contact-sheet';

/** Families whose tiles cover the whole cell (no transparent pixel). */
const OPAQUE = /\.(grass|dirt|rough|road|beach|sand|water|shore|river|ford|rock|cliff)\.\d+$/;

describe('terrain tile generator', () => {
  it('makes exactly the tiles the autotiler names, for both theaters', () => {
    const ids = tileSprites().map((s) => s.id).sort();
    const expected = THEATERS.flatMap((t) => allTileIds(t)).sort();
    expect(ids).toEqual(expected);
  });

  it('is deterministic (no Math.random, no clock)', () => {
    const again = theaterTiles('snow');
    const cached = tileSprites().filter((s) => s.id.startsWith('terrain.snow.'));
    expect(again.length).toBe(cached.length);
    again.forEach((s, i) => {
      expect(s.id).toBe(cached[i]!.id);
      s.frames.forEach((f, j) => expect(Buffer.from(f.pixels).equals(Buffer.from(cached[i]!.frames[j]!.pixels))).toBe(true));
    });
  }, 60_000);

  it('uses material colors only, and ground tiles are opaque 24 x 24', () => {
    for (const s of tileSprites()) {
      for (const f of s.frames) {
        for (const p of f.pixels) {
          // 0 transparent, 1 shadow (tree shadows), never UI colors or the house remap band.
          if (p !== 0 && p !== 1) expect(p, s.id).toBeGreaterThanOrEqual(32);
        }
        if (OPAQUE.test(s.id)) {
          expect([f.w, f.h]).toEqual([24, 24]);
          expect(f.pixels.includes(0), `${s.id} has a hole`).toBe(false);
        }
      }
    }
  });
});

describe('blob distance field', () => {
  const bits = [N, NE, E, SE, S, SW, W, NW];
  const dirs: [number, number][] = [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]];

  it('agrees along every shared edge for every pair of neighbors in a 3 x 3 world', () => {
    // Build every 4 x 3 arrangement of two inside cells side by side (A at x 1, B at x 2)
    // and check that A's east edge and B's west edge carry the same distance.
    const maskAt = (grid: number[][], x: number, y: number): number => {
      let m = 0;
      dirs.forEach(([dx, dy], k) => {
        const row = grid[y + dy];
        if (row && row[x + dx]) m |= bits[k]!;
      });
      return reduceBlob(m);
    };
    for (let pattern = 0; pattern < 1024; pattern++) {
      // Cells of a 4 x 3 grid; A (1, 1) and B (2, 1) are always inside.
      const grid: number[][] = [[0, 0, 0, 0], [0, 1, 1, 0], [0, 0, 0, 0]];
      const free: [number, number][] = [[0, 0], [1, 0], [2, 0], [3, 0], [0, 1], [3, 1], [0, 2], [1, 2], [2, 2], [3, 2]];
      free.forEach(([x, y], k) => (grid[y]![x] = (pattern >> k) & 1));
      const a = maskAt(grid, 1, 1);
      const b = maskAt(grid, 2, 1);
      for (let y = 0.5; y < 24; y += 1) {
        const da = blobDistance(a, 24, y, 11);
        const db = blobDistance(b, 0, y, 11);
        expect(Math.abs(da - db), `pattern ${pattern} y ${y}`).toBeLessThan(1e-9);
      }
    }
    expect(BLOB_MASKS.length).toBe(47);
  });
});

describe('composites', () => {
  const { atlas, images } = loadPacked();

  /**
   * Mean color step across borders between two cells of the same land code
   * (where a seam would show), against the mean step across the middle
   * column of those cells. Edges against other land sit on cell borders by
   * design, so they are left out.
   */
  function seamRatio(image: { w: number; h: number; data: Uint8Array }, map: GameMap, code: number): number {
    const lum = (x: number, y: number): number => {
      const i = (y * image.w + x) * 4;
      return 0.3 * image.data[i]! + 0.59 * image.data[i + 1]! + 0.11 * image.data[i + 2]!;
    };
    let border = 0;
    let nb = 0;
    let inner = 0;
    let ni = 0;
    const is = (cx: number, cy: number): boolean => map.land[cy * map.w + cx] === code;
    for (let y = 0; y < image.h; y++) {
      for (let x = 1; x < image.w; x++) {
        const cx = Math.floor(x / 24);
        const cy = Math.floor(y / 24);
        const d = Math.abs(lum(x, y) - lum(x - 1, y));
        if (x % 24 === 0) {
          if (!is(cx, cy) || !is(cx - 1, cy)) continue;
          border += d;
          nb++;
        } else if (x % 24 === 1 || x % 24 === 23) {
          // Reference: the steps in the columns right beside the border, inside
          // the same kind of cell, so the border is judged against its neighbors
          // and not against the calm middle of the tile.
          if (!is(cx, cy)) continue;
          inner += d;
          ni++;
        }
      }
    }
    return border / nb / (inner / ni);
  }

  it('the dev map composes without a missing tile in both theaters', () => {
    for (const theater of THEATERS) {
      const { report } = composeMap(devMap(theater), atlas, images, 0);
      expect(report.missing).toEqual([]);
    }
  });

  it('shore, river and cliff mask sheets show no seam at cell borders', () => {
    for (const theater of THEATERS) {
      for (const [ch, code] of [['~', LAND.water], ['r', LAND.river], ['^', LAND.rock], ['b', LAND.beach]] as const) {
        const map = asciiMap(maskSheetRows(ch), theater);
        const { image, report } = composeMap(map, atlas, images, 1);
        expect(report.missing).toEqual([]);
        const ratio = seamRatio(image, map, code);
        console.log(theater, ch, ratio.toFixed(3));
        expect(ratio, `${theater} ${ch}`).toBeLessThan(1.25);
      }
    }
  }, 60_000);
});
