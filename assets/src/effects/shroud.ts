/**
 * Shroud edge cells (card 605, research/07 section 4). Ids:
 * - `shroud.solid`: an unmapped cell, all black;
 * - `shroud.clear`: a mapped cell with nothing unmapped around it (empty);
 * - `shroud.<mask>`: a mapped cell next to unmapped ones, one per blob
 *   mask in `BLOB_MASKS` (47, from src/render/tileset.ts).
 *
 * The mask is the 8-neighbor mask of MAPPED neighbors (bits N 1, NE 2,
 * E 4, SE 8, S 16, SW 32, W 64, NW 128) reduced with `reduceBlob`, so a
 * diagonal counts as mapped only when both cardinals beside it are. At
 * runtime: `shroud.${reduceBlob(mappedMask)}`, with mask 255 the same as
 * `shroud.clear`. This direction (mapped bits rather than shrouded bits)
 * keeps a lone shrouded diagonal as a rounded corner nub instead of
 * dropping it.
 *
 * The drawing: each unmapped neighbor casts a falloff (1 - d / 18)^1.5 of
 * its distance d; the sum is turned back into an effective distance, black
 * within 7 px, then a 2 px ordered-dither fringe (75% then 25%) toward the
 * revealed side. A straight edge is black 7 px deep; where two unmapped
 * cells meet the sum grows, so convex corners of the reveal are rounded.
 * The kernel reaches 18 px, and every cell within that of a pixel is one
 * of its 8 neighbors, so tiles agree along shared edges; the Bayer pattern
 * has period 4, which divides 24, so the dither is seamless too.
 * Black is palette index 1 drawn opaque.
 */
import type { SpriteSource } from '../../../tools/pack';
import { BLOB_MASKS, NEIGHBORS } from '../../../src/render/tileset';
import { BLACK, IndexedCanvas, bayer, toFrame } from '../../../tools/effects';

export const SHROUD_SHEET = 'shroud';
const CELL = 24;
/** Fully black up to this distance from an unmapped cell. */
export const SHROUD_SOLID = 7;
/** Width of the dithered fringe beyond the solid part. */
export const SHROUD_FRINGE = 2;
/** Kernel reach in pixels; under one cell, so only the 8 neighbors ever count. */
const SHROUD_REACH = 18;

/** Distance from pixel center (x, y) to the rectangle of the neighbor cell at offset (ox, oy). */
function distToNeighbor(x: number, y: number, ox: number, oy: number): number {
  const dx = ox < 0 ? x : ox > 0 ? CELL - x : 0;
  const dy = oy < 0 ? y : oy > 0 ? CELL - y : 0;
  return Math.sqrt(dx * dx + dy * dy);
}

/**
 * Effective distance into the revealed side at a point (x, y) of a cell, in
 * pixels, for a reduced mask of mapped neighbors: 0 at an unmapped edge,
 * 18 or more far from any. Black below `SHROUD_SOLID`, dithered over the
 * next `SHROUD_FRINGE` pixels.
 */
export function shroudDepth(mappedMask: number, x: number, y: number): number {
  // Smooth union of the unmapped neighbors: where two meet, their sum
  // pushes the dark further out, so revealed corners come out rounded.
  let sum = 0;
  NEIGHBORS.forEach(([ox, oy], bit) => {
    const open = (b: number): boolean => (mappedMask & (1 << b)) !== 0;
    // A diagonal counts only when both cardinals beside it are mapped
    // (the one case the blob reduction keeps exactly); otherwise the
    // cardinals already cover that corner and a neighbor tile, which
    // sees the diagonal as a cardinal, must agree on the shared edge.
    if (bit % 2 === 1 && !(open(bit - 1) && open((bit + 1) % 8))) return;
    if (!open(bit)) sum += Math.max(0, 1 - distToNeighbor(x, y, ox, oy) / SHROUD_REACH) ** 1.5;
  });
  return SHROUD_REACH * (1 - Math.min(1, sum) ** (1 / 1.5));
}

/** The edge cell for a reduced mask of mapped neighbors. */
export function shroudCell(mappedMask: number): IndexedCanvas {
  const c = new IndexedCanvas(CELL, CELL);
  for (let y = 0; y < CELL; y++) {
    for (let x = 0; x < CELL; x++) {
      const d = shroudDepth(mappedMask, x + 0.5, y + 0.5);
      if (d < SHROUD_SOLID) c.set(x, y, BLACK);
      else if (d < SHROUD_SOLID + 1 && bayer(x, y) < 0.75) c.set(x, y, BLACK);
      else if (d < SHROUD_SOLID + SHROUD_FRINGE && bayer(x, y) < 0.25) c.set(x, y, BLACK);
    }
  }
  return c;
}

let cache: SpriteSource[] | null = null;

export function shroudSprites(): SpriteSource[] {
  if (cache) return cache;
  const idle = { idle: { start: 0, length: 1, fps: 0 } };
  const one = (id: string, c: IndexedCanvas): SpriteSource => ({ id, sheet: SHROUD_SHEET, canvas: [CELL, CELL], pivot: [0, 0], anims: idle, frames: [toFrame(c)] });
  const solid = new IndexedCanvas(CELL, CELL).fill(() => BLACK);
  cache = [one('shroud.solid', solid), one('shroud.clear', new IndexedCanvas(CELL, CELL)), ...BLOB_MASKS.map((m) => one(`shroud.${m}`, shroudCell(m)))];
  return cache;
}
