/**
 * Spiral searches outward from a cell (research/04 section 6, "Zones first"
 * and "Group moves"). Card 202 uses it to retarget an unreachable goal to
 * the nearest cell the unit can reach; card 203 builds the per-unit group
 * destinations on the same spiral.
 *
 * Rings are square (Chebyshev distance r from the center). The winner is the
 * accepted cell with the smallest squared straight-line distance, ties to
 * the lower cell index. The scan stops once no further ring can beat the
 * best found, or at the radius bound. Integer only and deterministic.
 */
import type { MapBounds } from '../map/types';
import { zoneOf } from '../map/zones';
import type { ZoneSet } from '../map/types';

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
