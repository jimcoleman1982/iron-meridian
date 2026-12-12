/**
 * Connectivity zones per locomotor (research/07 section 2, "Zones").
 *
 * Each passable cell gets a zone id; two cells with the same nonzero id can
 * reach each other. The pathfinder checks zone ids first so impossible
 * orders fail fast. Rebuild after anything that changes passability: a
 * bridge falls or is repaired, a tree dies, a wall is built or destroyed.
 *
 * Connectivity is 4-neighbor. The pathfinder moves in 8 directions but must
 * never cut a corner between two blocked orthogonal cells; with that rule,
 * 8-direction reachability equals 4-neighbor reachability, so the two agree.
 *
 * Ground and naval movement stays inside the playable bounds. Aircraft
 * (wing) ignore terrain and bounds: every cell is wing zone 1.
 *
 * Besides one zone kind per locomotor there is the crusher kind
 * (ZONE_CRUSHER): track movement that may also cross crushable walls.
 *
 * Structures (card 401): a live world rebuilds its zones with its
 * structure layer attached (src/sim/map/cells.ts), so a cell held by a
 * structure belongs to no zone. Placing or removing a structure marks its
 * cells changed, which rebuilds the zones at the end of the tick.
 *
 * Deterministic: cells are scanned in ascending index order, so zone ids
 * depend only on the grid.
 */
import { LOCO, LOCO_COUNT, ZONE_CRUSHER, ZONE_KINDS, type BlockedGrid, type ZoneGrid, type ZoneSet } from './types';

/**
 * True when a zone kind (a LOCO code or ZONE_CRUSHER) may stand in a cell,
 * ignoring units. Structures block only when the grid carries the
 * structure layer (a live world's zones do, card 401; `state.map` alone
 * does not, so movement checks buildings itself).
 */
export function isPassable(grid: BlockedGrid, kind: number, cell: number): boolean {
  if (kind === LOCO.wing) return true;
  const x = cell % grid.w;
  const y = (cell - x) / grid.w;
  const b = grid.bounds;
  if (x < b.x || y < b.y || x >= b.x + b.w || y >= b.y + b.h) return false;
  if ((grid.buildingAt?.[cell] ?? 0) !== 0) return false;
  let loco = kind;
  if (kind === ZONE_CRUSHER) {
    if ((grid.crushable?.[cell] ?? 0) !== 0) return true;
    loco = LOCO.track;
  }
  if ((grid.objectAt[cell] ?? -1) >= 0) return false;
  return (grid.speed[(grid.land[cell] ?? 0) * LOCO_COUNT + loco] ?? 0) > 0;
}

/** Allocates an empty zone set for a grid. Call rebuild() to fill it. */
export function createZones(w: number, h: number): ZoneSet {
  const ids: Uint16Array[] = [];
  const counts: number[] = [];
  for (let l = 0; l < ZONE_KINDS; l++) {
    ids.push(new Uint16Array(w * h));
    counts.push(0);
  }
  return { w, h, ids, counts };
}

/** Builds a fresh zone set for a grid. */
export function buildZones(grid: ZoneGrid): ZoneSet {
  const zones = createZones(grid.w, grid.h);
  rebuild(zones, grid);
  return zones;
}

/** Every zone kind, in rebuild order. */
export const ALL_ZONE_KINDS: readonly number[] = Array.from({ length: ZONE_KINDS }, (_, i) => i);

/**
 * Recomputes zone ids in place. Pass `locomotors` (zone kinds: LOCO codes
 * or ZONE_CRUSHER) to rebuild only some; by default all are rebuilt.
 */
export function rebuild(zones: ZoneSet, grid: BlockedGrid, locomotors?: readonly number[]): void {
  if (zones.w !== grid.w || zones.h !== grid.h) throw new RangeError('rebuild: zone set and grid sizes differ');
  const list = locomotors ?? ALL_ZONE_KINDS;
  const n = grid.w * grid.h;
  const stack = new Int32Array(n);
  for (const loco of list) {
    const ids = zones.ids[loco];
    if (!ids) throw new RangeError(`rebuild: unknown locomotor ${loco}`);
    ids.fill(0);
    if (loco === LOCO.wing) {
      ids.fill(1);
      zones.counts[loco] = 1;
      continue;
    }
    let next = 0;
    for (let start = 0; start < n; start++) {
      if (ids[start] !== 0 || !isPassable(grid, loco, start)) continue;
      next++;
      if (next > 0xffff) throw new RangeError('rebuild: more than 65535 zones');
      ids[start] = next;
      let top = 0;
      stack[top++] = start;
      while (top > 0) {
        const c = stack[--top]!;
        const x = c % grid.w;
        if (x > 0) top = visit(grid, loco, ids, stack, top, c - 1, next);
        if (x < grid.w - 1) top = visit(grid, loco, ids, stack, top, c + 1, next);
        if (c >= grid.w) top = visit(grid, loco, ids, stack, top, c - grid.w, next);
        if (c + grid.w < n) top = visit(grid, loco, ids, stack, top, c + grid.w, next);
      }
    }
    zones.counts[loco] = next;
  }
}

function visit(grid: BlockedGrid, loco: number, ids: Uint16Array, stack: Int32Array, top: number, cell: number, zone: number): number {
  if (ids[cell] !== 0 || !isPassable(grid, loco, cell)) return top;
  ids[cell] = zone;
  stack[top] = cell;
  return top + 1;
}

/** Zone id of a cell for a zone kind; 0 when impassable. */
export function zoneOf(zones: ZoneSet, loco: number, cell: number): number {
  return zones.ids[loco]?.[cell] ?? 0;
}

/** True when both cells are passable and in the same zone. */
export function connected(zones: ZoneSet, loco: number, a: number, b: number): boolean {
  const za = zoneOf(zones, loco, a);
  return za !== 0 && za === zoneOf(zones, loco, b);
}
