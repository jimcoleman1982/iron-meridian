/**
 * Spatial buckets for range scans (card 303, research/04 section 7). The
 * map is cut into blocks of 8 x 8 cells; each block lists the ids of the
 * units and structures whose `pos.cell` lies in it, in ascending id order.
 * A range scan visits only the blocks its circle overlaps instead of every
 * actor. Card 407: a structure is listed once, by its center cell (set by
 * createStructure), so units find defenses and defenses find units through
 * the same scan.
 *
 * The lists are kept up to date where a unit's cell changes: spawn
 * (orders.ts), structure placement (structures.ts), the end of a movement
 * step (movement.ts) and removal of the dead (damage.ts). Projectiles are
 * never listed. The lists follow
 * from the actors' positions alone, so they are not saved or hashed:
 * `rebuildBuckets` makes them again after a load, and a test checks the
 * live lists always equal a fresh rebuild.
 */
import { clamp, LEPTON_SHIFT } from '../core/fixed';
import type { Actor, WorldState } from './types';

/** Cells per bucket side. */
export const BUCKET_CELLS = 8;
const BUCKET_SHIFT = 3;

/** Buckets across a map of width `w`. */
export function bucketColumns(w: number): number {
  return (w + BUCKET_CELLS - 1) >> BUCKET_SHIFT;
}

/** Empty bucket lists for a map. */
export function createBuckets(w: number, h: number): number[][] {
  const n = bucketColumns(w) * ((h + BUCKET_CELLS - 1) >> BUCKET_SHIFT);
  return Array.from({ length: n }, () => []);
}

/** Bucket index of a cell. */
export function bucketOfCell(state: WorldState, cell: number): number {
  const w = state.map.w;
  const x = cell % w;
  const y = (cell - x) / w;
  return (y >> BUCKET_SHIFT) * bucketColumns(w) + (x >> BUCKET_SHIFT);
}

/** True for actors the buckets list: units and structures with a position (not projectiles). */
export function inBuckets(a: Actor): boolean {
  return a.pos !== undefined && a.projectile === undefined;
}

/** Adds an id to the bucket of a cell, keeping it sorted. */
export function bucketAdd(state: WorldState, id: number, cell: number): void {
  const list = state.buckets[bucketOfCell(state, cell)];
  if (!list) return;
  let i = list.length;
  while (i > 0 && list[i - 1]! > id) i--;
  if (list[i - 1] === id) return;
  list.splice(i, 0, id);
}

/** Removes an id from the bucket of a cell. */
export function bucketRemove(state: WorldState, id: number, cell: number): void {
  const list = state.buckets[bucketOfCell(state, cell)];
  if (!list) return;
  const i = list.indexOf(id);
  if (i >= 0) list.splice(i, 1);
}

/** A unit's cell changed from `from` to `to`: moves its id when that crosses a bucket edge. */
export function bucketMove(state: WorldState, id: number, from: number, to: number): void {
  if (bucketOfCell(state, from) === bucketOfCell(state, to)) return;
  bucketRemove(state, id, from);
  bucketAdd(state, id, to);
}

/** Fills the buckets from the actor list (a new or loaded world). */
export function rebuildBuckets(state: WorldState): void {
  state.buckets = createBuckets(state.map.w, state.map.h);
  // The actor list is in ascending id order, so pushing keeps every bucket sorted.
  for (const a of state.actors) if (inBuckets(a)) state.buckets[bucketOfCell(state, a.pos!.cell)]?.push(a.id);
}

/**
 * Ids of the units in every bucket that overlaps the square of `radius`
 * leptons around a lepton point, widened by one cell (a moving unit's
 * `pos.cell` can trail its position by up to a cell). Bucket by bucket,
 * row-major; callers that pick one result must break ties by id
 * themselves. Includes actors that died this tick.
 */
export function idsNear(state: WorldState, x: number, y: number, radius: number): number[] {
  const map = state.map;
  const cols = bucketColumns(map.w);
  const rows = (map.h + BUCKET_CELLS - 1) >> BUCKET_SHIFT;
  const cx0 = ((x - radius) >> LEPTON_SHIFT) - 1;
  const cy0 = ((y - radius) >> LEPTON_SHIFT) - 1;
  const cx1 = ((x + radius) >> LEPTON_SHIFT) + 1;
  const cy1 = ((y + radius) >> LEPTON_SHIFT) + 1;
  const bx0 = clamp(cx0 >> BUCKET_SHIFT, 0, cols - 1);
  const by0 = clamp(cy0 >> BUCKET_SHIFT, 0, rows - 1);
  const bx1 = clamp(cx1 >> BUCKET_SHIFT, 0, cols - 1);
  const by1 = clamp(cy1 >> BUCKET_SHIFT, 0, rows - 1);
  const out: number[] = [];
  for (let by = by0; by <= by1; by++) {
    for (let bx = bx0; bx <= bx1; bx++) {
      const list = state.buckets[by * cols + bx];
      if (list) for (const id of list) out.push(id);
    }
  }
  return out;
}
