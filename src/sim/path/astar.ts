/**
 * A* on the cell grid (research/04 section 6).
 *
 * - 8 directions in the fixed order N, NE, E, SE, S, SW, W, NW.
 * - Step cost 10 straight and 14 diagonal, times 100 over the terrain speed
 *   percent of the cell entered, in integers (a road cell costs 10, a clear
 *   cell for a track 12, rough for a wheel 25).
 * - Heuristic: octile distance in the same units. No land is faster than
 *   100%, so every step costs at least its base and the heuristic never
 *   overestimates.
 * - No corner cutting: a diagonal step needs both orthogonal cells open.
 * - Static obstacles only (terrain, objects, buildings, plus one optional
 *   `avoid` cell); standing units add a cost through `extraCost` instead of
 *   blocking, and moving units are ignored (movement handles them).
 * - Ties: the heap pops lower f, then lower h, then lower cell index, so
 *   the result is identical everywhere.
 * - A node limit caps the work; past it the search returns the path to the
 *   expanded cell nearest the goal (lowest h, then lowest g, then lowest
 *   index) and marks it partial.
 *
 * Search arrays are preallocated per grid size and reset by bumping a
 * stamp, so a search allocates nothing but the returned path.
 */
import { idiv } from '../../core/fixed';
import { LOCO_COUNT, type ZoneGrid } from '../map/types';
import { isPassable } from '../map/zones';
import { CellHeap } from './heap';

export const STRAIGHT_COST = 10;
export const DIAGONAL_COST = 14;
/** Speed percent assumed for a cell whose land gives 0 to this locomotor (a crusher on a wall). */
const FALLBACK_PERCENT = 50;

/** Neighbor offsets in search order: N, NE, E, SE, S, SW, W, NW. */
export const DIR_DX = [0, 1, 1, 1, 0, -1, -1, -1] as const;
export const DIR_DY = [-1, -1, 0, 1, 1, 1, 0, -1] as const;

export interface PathQuery {
  grid: ZoneGrid;
  /** Zone kind for passability (a LOCO code, or ZONE_CRUSHER). */
  kind: number;
  /** Locomotor for terrain speed (LOCO code). */
  loco: number;
  start: number;
  goal: number;
  /** Building per cell, 0 when none; buildings block. */
  buildingAt?: Int32Array;
  /** One more cell to treat as blocked (never the goal), -1 for none. */
  avoid?: number;
  /** Added cost for entering a cell (standing units). */
  extraCost?: (cell: number) => number;
  /** Cells expanded before giving up. */
  nodeLimit: number;
}

export interface PathResult {
  /** Cells to visit, the next one last; empty when already there or no step helps. */
  path: number[];
  /** True when the path ends at the goal. */
  reached: boolean;
  /** Cells expanded. */
  expanded: number;
}

/** Octile distance between two cells in cost units. */
export function octile(w: number, a: number, b: number): number {
  const ax = a % w;
  const bx = b % w;
  let dx = ax - bx;
  let dy = (a - ax) / w - (b - bx) / w;
  if (dx < 0) dx = -dx;
  if (dy < 0) dy = -dy;
  return dx > dy ? STRAIGHT_COST * dx + (DIAGONAL_COST - STRAIGHT_COST) * dy : STRAIGHT_COST * dy + (DIAGONAL_COST - STRAIGHT_COST) * dx;
}

/** Cost of stepping into `cell`: base (10 or 14) x 100 / terrain speed percent. */
export function stepCost(grid: ZoneGrid, loco: number, cell: number, diagonal: boolean): number {
  const percent = grid.speed[(grid.land[cell] ?? 0) * LOCO_COUNT + loco] || FALLBACK_PERCENT;
  const base = diagonal ? DIAGONAL_COST : STRAIGHT_COST;
  return idiv(base * 100, percent);
}

interface Scratch {
  n: number;
  g: Int32Array;
  f: Int32Array;
  h: Int32Array;
  parent: Int32Array;
  seen: Uint32Array;
  closed: Uint32Array;
  heap: CellHeap;
  stamp: number;
}

let scratch: Scratch | null = null;

function scratchFor(n: number): Scratch {
  if (scratch && scratch.n === n) return scratch;
  const f = new Int32Array(n);
  const h = new Int32Array(n);
  scratch = {
    n,
    g: new Int32Array(n),
    f,
    h,
    parent: new Int32Array(n),
    seen: new Uint32Array(n),
    closed: new Uint32Array(n),
    heap: new CellHeap(n, f, h),
    stamp: 0,
  };
  return scratch;
}

/** True when a cell is open to the search: passable for the kind and no building. */
function open(q: PathQuery, cell: number): boolean {
  if (!isPassable(q.grid, q.kind, cell)) return false;
  return !q.buildingAt || q.buildingAt[cell] === 0;
}

export function findPath(q: PathQuery): PathResult {
  const { grid, start, goal } = q;
  const w = grid.w;
  const n = w * grid.h;
  if (start === goal) return { path: [], reached: true, expanded: 0 };
  const s = scratchFor(n);
  s.stamp = (s.stamp + 1) >>> 0;
  if (s.stamp === 0) {
    s.seen.fill(0);
    s.closed.fill(0);
    s.stamp = 1;
  }
  const stamp = s.stamp;
  const { g, f, h, parent, seen, closed, heap } = s;
  heap.clear();
  const avoid = q.avoid ?? -1;

  seen[start] = stamp;
  g[start] = 0;
  h[start] = octile(w, start, goal);
  f[start] = h[start]!;
  parent[start] = -1;
  heap.push(start);
  let best = start;
  let expanded = 0;
  let reached = false;

  while (heap.size > 0) {
    const c = heap.pop();
    closed[c] = stamp;
    if (c === goal) {
      reached = true;
      best = c;
      break;
    }
    // Remember the expanded cell nearest the goal, for a partial result.
    const hc = h[c]!;
    const hb = h[best]!;
    if (hc < hb || (hc === hb && (g[c]! < g[best]! || (g[c] === g[best] && c < best)))) best = c;
    if (++expanded > q.nodeLimit) break;

    const cx = c % w;
    const cy = (c - cx) / w;
    for (let d = 0; d < 8; d++) {
      const nx = cx + DIR_DX[d]!;
      const ny = cy + DIR_DY[d]!;
      if (nx < 0 || ny < 0 || nx >= w || ny >= grid.h) continue;
      const nc = ny * w + nx;
      if (closed[nc] === stamp) continue;
      if ((nc === avoid && nc !== goal) || !open(q, nc)) continue;
      const diagonal = (d & 1) === 1;
      if (diagonal && (!open(q, cy * w + nx) || !open(q, ny * w + cx))) continue;
      let cost = g[c]! + stepCost(grid, q.loco, nc, diagonal);
      if (q.extraCost) cost += q.extraCost(nc);
      if (seen[nc] !== stamp) {
        seen[nc] = stamp;
        g[nc] = cost;
        h[nc] = octile(w, nc, goal);
        f[nc] = cost + h[nc]!;
        parent[nc] = c;
        heap.push(nc);
      } else if (cost < g[nc]!) {
        g[nc] = cost;
        f[nc] = cost + h[nc]!;
        parent[nc] = c;
        heap.decrease(nc);
      }
    }
  }

  const path: number[] = [];
  for (let c = best; c !== start && c >= 0; c = parent[c]!) path.push(c);
  return { path, reached, expanded };
}
