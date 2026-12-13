/**
 * Landmarks (card 1201, research/09 section 6.2 and "What this means" item
 * 3): the named places the command bar can point at, for one player. All
 * places are cells `{ x, y }`; compass words are map-relative (north is
 * the top of the map).
 *
 * - myBase: the cost-weighted centroid of the player's live structures,
 *   with a radius reaching the farthest one; with no structures, the
 *   centroid of its MCVs, then of its units, then its start.
 * - enemyBase: the centroid of the known enemy structures still standing
 *   (the last-known memory, src/sim/systems/structureMemory.ts), else of
 *   the known ones lost out of sight, else the farthest enemy start.
 * - ore and gems: every resource field (8-connected cells of one type),
 *   with its remaining value, compass direction and distance from my base,
 *   nearest first. The point is the field cell nearest its centroid.
 * - water: the navigable water cell nearest my base; shore: the land cell
 *   next to water nearest my base; bridges: every standing bridge's middle
 *   deck cell, nearest first.
 * - front: the midpoint between the two base estimates (card 1201 rules
 *   the midpoint; research/09 had 35 percent of the way), snapped to land.
 * - center, edges and corners: the playable area's center and its eight
 *   edge and corner regions, 15 percent inset, snapped to land.
 * - groups: each control group's centroid, when a UiContext is given.
 *
 * `computeLandmarks` is pure and deterministic: identical states give
 * identical landmarks. `LandmarkService` caches it per player and
 * recomputes every 15 ticks (once a game second); group centroids come
 * from the UI state, so they are worked out fresh on every call.
 */
import { idiv, isqrt } from '../core/fixed';
import type { PlayerId } from '../core/ids';
import type { CellXY, Dir } from '../shared/command-schema';
import { cellYield } from './map/analyze';
import { LAND, LOCO, RES } from './map/types';
import { zoneOf } from './map/zones';
import { actorCell, cellDistSq, cellXY, getControlGroup, getKnownEnemyStructures, nearestPathable, type UiContext } from './query';
import type { World } from './world';
import { getActor } from './world';

/** Ticks between recomputes (once a game second at 15 ticks per second). */
export const LANDMARK_REFRESH_TICKS = 15;
/** Edge and corner landmarks sit this many percent in from the playable edge. */
export const EDGE_INSET_PERCENT = 15;
/** Base radius never below this many cells. */
export const MIN_BASE_RADIUS = 4;

const PERCENT = 100;

/** My base: where and how far it reaches. */
export interface BaseLandmark extends CellXY {
  /** Cells from the centroid to the farthest structure, at least MIN_BASE_RADIUS. */
  radius: number;
  /** What it was worked out from. */
  source: 'structures' | 'mcv' | 'units' | 'start';
}

/** The enemy base estimate. */
export interface EnemyBaseLandmark extends CellXY {
  /** known: standing known structures; lastKnown: known structures lost out of sight; start: an enemy start position. */
  source: 'known' | 'lastKnown' | 'start';
}

/** One resource field. */
export interface ResourceField extends CellXY {
  type: 'ore' | 'gems';
  /** Cells in the field. */
  cells: number;
  /** Credits a harvester could still collect from it (analyze.ts cellYield). */
  value: number;
  /** Compass direction from my base, undefined when my base is unknown or the field is on it. */
  dir?: Dir;
  /** Squared distance from my base in cells (0 when my base is unknown). */
  distSq: number;
}

/** One standing bridge. */
export interface BridgeLandmark extends CellXY {
  id: string;
  dir?: Dir;
  distSq: number;
}

export interface Landmarks {
  /** Tick the landmarks were worked out on. */
  tick: number;
  player: PlayerId;
  myBase: BaseLandmark | null;
  enemyBase: EnemyBaseLandmark | null;
  /** Ore fields, nearest my base first. */
  ore: ResourceField[];
  /** Gem fields, nearest my base first. */
  gems: ResourceField[];
  water: CellXY | null;
  shore: CellXY | null;
  /** Standing bridges, nearest my base first. */
  bridges: BridgeLandmark[];
  front: CellXY | null;
  center: CellXY;
  /** Edge and corner regions by direction. */
  edges: Record<Dir, CellXY>;
  /** Control group centroids by digit, null for an empty group; empty without a UiContext. */
  groups: (CellXY | null)[];
}

// ---------------------------------------------------------------- compass

/** Unit steps of each direction (x right, y down). */
export const DIR_STEP: Readonly<Record<Dir, CellXY>> = {
  n: { x: 0, y: -1 },
  ne: { x: 1, y: -1 },
  e: { x: 1, y: 0 },
  se: { x: 1, y: 1 },
  s: { x: 0, y: 1 },
  sw: { x: -1, y: 1 },
  w: { x: -1, y: 0 },
  nw: { x: -1, y: -1 },
};

/**
 * Compass direction of the offset (dx, dy), in eight 45 degree sectors.
 * A sector edge sits at 22.5 degrees; 5/12 stands in for tan(22.5) (0.414),
 * close enough for words. Undefined for no offset.
 */
export function compassOf(dx: number, dy: number): Dir | undefined {
  if (dx === 0 && dy === 0) return undefined;
  const ax = dx < 0 ? -dx : dx;
  const ay = dy < 0 ? -dy : dy;
  if (ay * 12 <= ax * 5) return dx > 0 ? 'e' : 'w';
  if (ax * 12 <= ay * 5) return dy > 0 ? 's' : 'n';
  if (dy < 0) return dx > 0 ? 'ne' : 'nw';
  return dx > 0 ? 'se' : 'sw';
}

/**
 * How well the offset (dx, dy) points along `dir`: the cosine of the angle
 * between them times 1000, -1000 to 1000. 0 for no offset.
 */
export function bearingScore(dx: number, dy: number, dir: Dir): number {
  const len = isqrt(dx * dx + dy * dy);
  if (len === 0) return 0;
  const u = DIR_STEP[dir];
  const dot = dx * u.x + dy * u.y;
  // A diagonal step is sqrt(2) long: divide by 1.414 as 1000 / 1414.
  return u.x !== 0 && u.y !== 0 ? idiv(dot * 1000 * 1000, len * 1414) : idiv(dot * 1000, len);
}

// ---------------------------------------------------------------- pieces

function centroid(points: readonly { x: number; y: number; w: number }[]): CellXY | null {
  let sx = 0;
  let sy = 0;
  let sw = 0;
  for (const p of points) {
    sx += p.x * p.w;
    sy += p.y * p.w;
    sw += p.w;
  }
  return sw > 0 ? { x: idiv(sx, sw), y: idiv(sy, sw) } : null;
}

function myBaseOf(world: World, player: PlayerId): BaseLandmark | null {
  const { state, rules } = world;
  const structures: { x: number; y: number; w: number }[] = [];
  const mcvs: { x: number; y: number; w: number }[] = [];
  const units: { x: number; y: number; w: number }[] = [];
  for (const a of state.actors) {
    if (a.owner !== player || a.dead || !a.pos || a.projectile) continue;
    const c = cellXY(state, a.pos.cell);
    if (a.structure) {
      const cost = rules.structureById[a.defId]?.cost ?? 0;
      structures.push({ ...c, w: cost > 0 ? cost : 1 });
    } else if (a.mobile) {
      if (rules.unitById[a.defId]?.deploysTo) mcvs.push({ ...c, w: 1 });
      units.push({ ...c, w: 1 });
    }
  }
  const pick = structures.length > 0 ? structures : mcvs.length > 0 ? mcvs : units;
  const source: BaseLandmark['source'] = structures.length > 0 ? 'structures' : mcvs.length > 0 ? 'mcv' : 'units';
  const c = centroid(pick);
  if (c) {
    let far = 0;
    if (source === 'structures') for (const p of pick) far = Math.max(far, cellDistSq(p, c));
    const r = isqrt(far) + 1;
    return { ...c, radius: r > MIN_BASE_RADIUS ? r : MIN_BASE_RADIUS, source };
  }
  const start = state.map.starts[player];
  return start ? { x: start.x, y: start.y, radius: MIN_BASE_RADIUS, source: 'start' } : null;
}

function enemyBaseOf(world: World, player: PlayerId, mine: CellXY | null): EnemyBaseLandmark | null {
  const { state } = world;
  const known = getKnownEnemyStructures(world, player);
  for (const alive of [true, false]) {
    const pts = known.filter((k) => k.alive === alive).map((k) => ({ ...k.center, w: 1 }));
    const c = centroid(pts);
    if (c) return { ...c, source: alive ? 'known' : 'lastKnown' };
  }
  // No enemy structure seen yet: an enemy's start position. Starts are the players' slots in order
  // (a skirmish gives player p start p); take the farthest from my base among live enemies' starts,
  // else among every start but mine.
  const starts = state.map.starts;
  const allies = state.players[player]?.alliedWith ?? [];
  const from = mine ?? starts[player] ?? null;
  const farthest = (ok: (i: number) => boolean): CellXY | null => {
    let best = -1;
    let bestD = -1;
    for (let i = 0; i < starts.length; i++) {
      if (!ok(i)) continue;
      const d = from ? cellDistSq(starts[i]!, from) : 0;
      if (d > bestD) {
        best = i;
        bestD = d;
      }
    }
    return best < 0 ? null : { x: starts[best]!.x, y: starts[best]!.y };
  };
  const enemyStart = farthest((i) => i !== player && i < state.players.length && !allies.includes(i) && !state.players[i]!.defeated);
  const any = enemyStart ?? farthest((i) => i !== player);
  return any ? { ...any, source: 'start' } : null;
}

/** Every resource field on the map: 8-connected cells of one type, scanned in cell order. */
function resourceFields(world: World, base: CellXY | null): { ore: ResourceField[]; gems: ResourceField[] } {
  const { state, rules } = world;
  const map = state.map;
  const n = map.w * map.h;
  const seen = new Uint8Array(n);
  const stack: number[] = [];
  const values = {
    oreValuePerBale: rules.constants.oreValuePerBale,
    gemValuePerBale: rules.constants.gemValuePerBale,
    gemBalesPerScoop: rules.constants.gemBalesPerScoop,
  };
  const ore: ResourceField[] = [];
  const gems: ResourceField[] = [];
  for (let start = 0; start < n; start++) {
    const type = map.resType[start]!;
    if (type === RES.none || seen[start]) continue;
    const cells: number[] = [];
    seen[start] = 1;
    stack.push(start);
    while (stack.length > 0) {
      const c = stack.pop()!;
      cells.push(c);
      const x = c % map.w;
      const y = (c - x) / map.w;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= map.w || ny >= map.h) continue;
          const nc = ny * map.w + nx;
          if (seen[nc] || map.resType[nc] !== type) continue;
          seen[nc] = 1;
          stack.push(nc);
        }
      }
    }
    cells.sort((a, b) => a - b);
    let value = 0;
    const pts = cells.map((c) => {
      value += cellYield(type, map.resStage[c]!, values);
      return { ...cellXY(state, c), w: 1 };
    });
    const mid = centroid(pts)!;
    // The field cell nearest the centroid, so the point is on the field (lowest cell on ties).
    let at = pts[0]!;
    for (const p of pts) if (cellDistSq(p, mid) < cellDistSq(at, mid)) at = p;
    const field: ResourceField = {
      type: type === RES.ore ? 'ore' : 'gems',
      x: at.x,
      y: at.y,
      cells: cells.length,
      value,
      distSq: base ? cellDistSq(at, base) : 0,
    };
    const dir = base ? compassOf(at.x - base.x, at.y - base.y) : undefined;
    if (dir) field.dir = dir;
    (type === RES.ore ? ore : gems).push(field);
  }
  const byDistance = (a: ResourceField, b: ResourceField): number => a.distSq - b.distSq || a.y - b.y || a.x - b.x;
  return { ore: ore.sort(byDistance), gems: gems.sort(byDistance) };
}

/** The cell nearest `from` (ascending squared distance, then cell order) that passes `ok`. */
function nearestCell(world: World, from: CellXY, ok: (cell: number) => boolean): CellXY | null {
  const map = world.state.map;
  let best = -1;
  let bestD = 0;
  for (let c = 0; c < map.w * map.h; c++) {
    if (!ok(c)) continue;
    const d = cellDistSq(cellXY(world.state, c), from);
    if (best < 0 || d < bestD) {
      best = c;
      bestD = d;
    }
  }
  return best < 0 ? null : cellXY(world.state, best);
}

function isNavigableWater(world: World, cell: number): boolean {
  return zoneOf(world.state.map.zones, LOCO.float, cell) !== 0;
}

/** Land a foot soldier can stand on with a navigable water cell beside it (4 sides). */
function isShore(world: World, cell: number): boolean {
  const map = world.state.map;
  if (zoneOf(map.zones, LOCO.foot, cell) === 0 || map.land[cell] === LAND.water) return false;
  const x = cell % map.w;
  if (x > 0 && isNavigableWater(world, cell - 1)) return true;
  if (x < map.w - 1 && isNavigableWater(world, cell + 1)) return true;
  if (cell >= map.w && isNavigableWater(world, cell - map.w)) return true;
  return cell + map.w < map.w * map.h && isNavigableWater(world, cell + map.w);
}

function snapLand(world: World, c: CellXY): CellXY {
  return nearestPathable(world, c, 'land') ?? c;
}

/** The playable area's edge and corner regions, EDGE_INSET_PERCENT in from each side, snapped to land. */
function edgesOf(world: World): { center: CellXY; edges: Record<Dir, CellXY> } {
  const b = world.state.map.bounds;
  const x0 = b.x + idiv(b.w * EDGE_INSET_PERCENT, PERCENT);
  const x1 = b.x + b.w - 1 - idiv(b.w * EDGE_INSET_PERCENT, PERCENT);
  const y0 = b.y + idiv(b.h * EDGE_INSET_PERCENT, PERCENT);
  const y1 = b.y + b.h - 1 - idiv(b.h * EDGE_INSET_PERCENT, PERCENT);
  const mx = b.x + (b.w >> 1);
  const my = b.y + (b.h >> 1);
  const at = (x: number, y: number): CellXY => snapLand(world, { x, y });
  return {
    center: at(mx, my),
    edges: {
      n: at(mx, y0),
      ne: at(x1, y0),
      e: at(x1, my),
      se: at(x1, y1),
      s: at(mx, y1),
      sw: at(x0, y1),
      w: at(x0, my),
      nw: at(x0, y0),
    },
  };
}

function bridgesOf(world: World, base: CellXY | null): BridgeLandmark[] {
  const { state } = world;
  const out: BridgeLandmark[] = [];
  for (const br of state.map.bridges) {
    if (br.hp <= 0 || br.cells.length === 0) continue;
    const c = cellXY(state, br.cells[br.cells.length >> 1]!);
    const lm: BridgeLandmark = { id: br.id, ...c, distSq: base ? cellDistSq(c, base) : 0 };
    const dir = base ? compassOf(c.x - base.x, c.y - base.y) : undefined;
    if (dir) lm.dir = dir;
    out.push(lm);
  }
  return out.sort((a, b) => a.distSq - b.distSq || a.y - b.y || a.x - b.x);
}

/** Centroid cell of each control group (by digit), null when a group has no live member. */
export function groupCentroids(world: World, player: PlayerId, ui?: UiContext): (CellXY | null)[] {
  const groups = ui?.groups ?? [];
  return groups.map((_, n) => {
    const pts: { x: number; y: number; w: number }[] = [];
    for (const id of getControlGroup(world, player, n, ui)) {
      const a = getActor(world.state, id);
      const c = a ? actorCell(world.state, a) : undefined;
      if (c) pts.push({ ...c, w: 1 });
    }
    return centroid(pts);
  });
}

/** Every landmark for the player, worked out now (see the file header). Pure and deterministic. */
export function computeLandmarks(world: World, player: PlayerId, ui?: UiContext): Landmarks {
  const myBase = myBaseOf(world, player);
  const enemyBase = enemyBaseOf(world, player, myBase);
  const { ore, gems } = resourceFields(world, myBase);
  const { center, edges } = edgesOf(world);
  const from = myBase ?? center;
  const front = myBase && enemyBase ? snapLand(world, { x: (myBase.x + enemyBase.x) >> 1, y: (myBase.y + enemyBase.y) >> 1 }) : null;
  return {
    tick: world.state.tick,
    player,
    myBase,
    enemyBase,
    ore,
    gems,
    water: nearestCell(world, from, (c) => isNavigableWater(world, c)),
    shore: nearestCell(world, from, (c) => isShore(world, c)),
    bridges: bridgesOf(world, myBase),
    front,
    center,
    edges,
    groups: ui ? groupCentroids(world, player, ui) : [],
  };
}

/**
 * Landmarks cached per player, recomputed when LANDMARK_REFRESH_TICKS
 * ticks have passed since the last computation (or the world changed, or
 * time went backwards after a load). Group centroids are refreshed on
 * every call from the UiContext given. Keep one per session; the cache is
 * not sim state.
 */
export class LandmarkService {
  private readonly cache: (Landmarks | undefined)[] = [];
  private world: World | undefined;

  get(world: World, player: PlayerId, ui?: UiContext): Landmarks {
    if (world !== this.world) {
      this.cache.length = 0;
      this.world = world;
    }
    const tick = world.state.tick;
    let lm = this.cache[player];
    if (!lm || tick < lm.tick || tick - lm.tick >= LANDMARK_REFRESH_TICKS) {
      lm = computeLandmarks(world, player);
      this.cache[player] = lm;
    }
    return ui ? { ...lm, groups: groupCentroids(world, player, ui) } : lm;
  }

  /** Forgets everything (a new game or a load). */
  clear(): void {
    this.cache.length = 0;
    this.world = undefined;
  }
}
