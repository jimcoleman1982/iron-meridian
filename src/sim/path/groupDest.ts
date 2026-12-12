/**
 * Spiral searches outward from a cell (research/04 section 6, "Zones first"
 * and "Group moves"). Card 202 uses it to retarget an unreachable goal to
 * the nearest cell the unit can reach; card 203 builds the per-unit group
 * destinations on top (`spreadDestinations`): the nearest reachable cell
 * by this spiral is the seed, and the group spreads from the seed in order
 * of walking distance.
 *
 * Rings are square (Chebyshev distance r from the center). The winner is the
 * accepted cell with the smallest squared straight-line distance, ties to
 * the lower cell index. The scan stops once no further ring can beat the
 * best found, or at the radius bound. Integer only and deterministic.
 */
import type { MapBounds, ZoneGrid } from '../map/types';
import { isPassable, zoneOf } from '../map/zones';
import type { ZoneSet } from '../map/types';
import { DIAGONAL_COST, DIR_DX, DIR_DY, STRAIGHT_COST } from './astar';

export interface SpiralGrid {
  w: number;
  h: number;
}

/**
 * Nearest cell to `center` that `accept` approves, within `radius` rings;
 * -1 when none.
 */
export function nearestCell(grid: SpiralGrid, center: number, radius: number, accept: (cell: number) => boolean): number {
  const w = grid.w;
  const cx = center % w;
  const cy = (center - cx) / w;
  let best = -1;
  let bestD = 0;
  const consider = (x: number, y: number): void => {
    if (x < 0 || y < 0 || x >= w || y >= grid.h) return;
    const cell = y * w + x;
    if (!accept(cell)) return;
    const d = (x - cx) * (x - cx) + (y - cy) * (y - cy);
    if (best < 0 || d < bestD || (d === bestD && cell < best)) {
      best = cell;
      bestD = d;
    }
  };
  for (let r = 0; r <= radius; r++) {
    if (best >= 0 && r * r > bestD) break;
    if (r === 0) {
      consider(cx, cy);
      continue;
    }
    for (let x = cx - r; x <= cx + r; x++) {
      consider(x, cy - r);
      consider(x, cy + r);
    }
    for (let y = cy - r + 1; y <= cy + r - 1; y++) {
      consider(cx - r, y);
      consider(cx + r, y);
    }
  }
  return best;
}

export interface ReachQuery {
  grid: SpiralGrid & { bounds: MapBounds; zones: ZoneSet };
  /** Zone kind of the mover. */
  kind: number;
  /** The mover's zone id (from its own cell). */
  zone: number;
  /** Building per cell, 0 when none. */
  buildingAt?: Int32Array;
  goal: number;
  radius: number;
}

/** True when a cell is in the zone and free of buildings. */
export function reachable(q: ReachQuery, cell: number): boolean {
  return q.zone !== 0 && zoneOf(q.grid.zones, q.kind, cell) === q.zone && (!q.buildingAt || q.buildingAt[cell] === 0);
}

/**
 * The goal itself when reachable, else the nearest reachable cell by the
 * bounded spiral, else -1.
 */
export function nearestReachableCell(q: ReachQuery): number {
  if (reachable(q, q.goal)) return q.goal;
  return nearestCell(q.grid, q.goal, q.radius, (c) => reachable(q, c));
}

/**
 * Cells in order of walking distance from a seed cell: a Dijkstra flood
 * over the cells a zone kind may stand in (no buildings, no corner
 * cutting), step cost 10 straight and 14 diagonal regardless of terrain
 * speed, ties to the lower cell index. Lazy: it expands only as far as the
 * caller reads. Following walking distance rather than straight-line
 * distance keeps a group on the clicked side of a river or a cliff instead
 * of sending part of it the long way round to the far bank.
 */
export class FloodOrder {
  /** Cells in order, the seed first. */
  readonly cells: number[] = [];
  private readonly cost = new Map<number, number>();
  private readonly done = new Set<number>();
  /** Binary heap of cells ordered by (cost, cell). */
  private readonly heap: number[] = [];

  constructor(
    private readonly grid: ZoneGrid,
    private readonly kind: number,
    private readonly buildingAt: Int32Array | undefined,
    seed: number,
  ) {
    this.cost.set(seed, 0);
    this.heap.push(seed);
  }

  private open(cell: number): boolean {
    return isPassable(this.grid, this.kind, cell) && (!this.buildingAt || this.buildingAt[cell] === 0);
  }

  private less(a: number, b: number): boolean {
    const ca = this.cost.get(a)!;
    const cb = this.cost.get(b)!;
    return ca < cb || (ca === cb && a < b);
  }

  private push(cell: number): void {
    const h = this.heap;
    h.push(cell);
    let i = h.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (!this.less(h[i]!, h[parent]!)) break;
      [h[i], h[parent]] = [h[parent]!, h[i]!];
      i = parent;
    }
  }

  private pop(): number {
    const h = this.heap;
    const top = h[0]!;
    const last = h.pop()!;
    if (h.length > 0) {
      h[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < h.length && this.less(h[l]!, h[m]!)) m = l;
        if (r < h.length && this.less(h[r]!, h[m]!)) m = r;
        if (m === i) break;
        [h[i], h[m]] = [h[m]!, h[i]!];
        i = m;
      }
    }
    return top;
  }

  /** Appends the next cell in order to `cells`. False when the flood is exhausted. */
  next(): boolean {
    const w = this.grid.w;
    while (this.heap.length > 0) {
      const c = this.pop();
      if (this.done.has(c)) continue;
      this.done.add(c);
      this.cells.push(c);
      const base = this.cost.get(c)!;
      const cx = c % w;
      const cy = (c - cx) / w;
      for (let d = 0; d < 8; d++) {
        const nx = cx + DIR_DX[d]!;
        const ny = cy + DIR_DY[d]!;
        if (nx < 0 || ny < 0 || nx >= w || ny >= this.grid.h) continue;
        const nc = ny * w + nx;
        if (this.done.has(nc) || !this.open(nc)) continue;
        const diagonal = (d & 1) === 1;
        if (diagonal && (!this.open(cy * w + nx) || !this.open(ny * w + cx))) continue;
        const cost = base + (diagonal ? DIAGONAL_COST : STRAIGHT_COST);
        const known = this.cost.get(nc);
        if (known !== undefined && known <= cost) continue;
        this.cost.set(nc, cost);
        this.push(nc);
      }
      return true;
    }
    return false;
  }
}

/** One unit of a group move, in the group's id order. */
export interface DestUnit {
  /** Infantry share cells (up to five, on spots); vehicles take a whole cell. */
  infantry: boolean;
  /** Zone kind (LOCO code) the unit moves by. */
  kind: number;
  /** The unit's zone id, from the cell it stands on. */
  zone: number;
}

/** What a cell can take before the group moves in (the group's own members not counted). */
export interface CellRoom {
  /** A vehicle may have this cell as its goal. */
  vehicle: boolean;
  /** Free infantry spots, 0..5. */
  infantry: number;
}

export interface SpreadQuery {
  grid: ZoneGrid & { zones: ZoneSet };
  buildingAt?: Int32Array;
  /** The clicked cell. */
  goal: number;
  /** Spiral radius for retargeting a goal a unit cannot reach. */
  radius: number;
  /** In ascending id order. */
  units: readonly DestUnit[];
  room: (cell: number) => CellRoom;
}

/**
 * Per-unit goal cells for a group move (research/04 section 6, "Group
 * moves"). Units are taken in the given (id) order. Each unit's seed is the
 * clicked cell, or the nearest cell it can reach by the spiral when the
 * click is in another zone or under a building. From the seed the unit
 * takes the first cell in walking-distance order that is still free: a
 * vehicle needs a cell no other group member was given and no outside unit
 * holds; infantry fill a cell's free spots, up to five per cell, never in a
 * cell given to a vehicle. No two vehicles get the same cell. -1 for a
 * unit that can reach nothing or finds no free cell in its whole zone (it
 * keeps its current order).
 */
export function spreadDestinations(q: SpreadQuery): number[] {
  const floods = new Map<number, FloodOrder>();
  const n = q.grid.w * q.grid.h;
  const vehicleTaken = new Set<number>();
  const infantryTaken = new Map<number, number>();
  const rooms = new Map<number, CellRoom>();
  const roomOf = (cell: number): CellRoom => {
    let r = rooms.get(cell);
    if (!r) {
      r = q.room(cell);
      rooms.set(cell, r);
    }
    return r;
  };
  const out: number[] = [];
  for (const u of q.units) {
    const seed = nearestReachableCell({ grid: q.grid, kind: u.kind, zone: u.zone, buildingAt: q.buildingAt, goal: q.goal, radius: q.radius });
    if (seed < 0) {
      out.push(-1);
      continue;
    }
    const key = u.kind * n + seed;
    let flood = floods.get(key);
    if (!flood) {
      flood = new FloodOrder(q.grid, u.kind, q.buildingAt, seed);
      floods.set(key, flood);
    }
    let dest = -1;
    for (let i = 0; dest < 0; i++) {
      if (i >= flood.cells.length && !flood.next()) break;
      const cell = flood.cells[i]!;
      if (vehicleTaken.has(cell)) continue;
      const room = roomOf(cell);
      const inf = infantryTaken.get(cell) ?? 0;
      if (u.infantry ? inf < room.infantry : inf === 0 && room.vehicle) dest = cell;
    }
    if (dest < 0) {
      out.push(-1);
      continue;
    }
    if (u.infantry) infantryTaken.set(dest, (infantryTaken.get(dest) ?? 0) + 1);
    else vehicleTaken.add(dest);
    out.push(dest);
  }
  return out;
}
