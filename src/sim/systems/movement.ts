/**
 * Ground and naval movement, cell to cell (research/02 section 5, research/04
 * section 6 "Cell-to-cell movement").
 *
 * An order sets the goal and asks the path queue for an A* path (served
 * within the per-tick budget). A mover stands on a cell center. To take a
 * step it checks the next cell with `canEnter`, turns its body toward it,
 * claims the cell in the occupancy layer, then drives center to center at
 * its speed times the terrain factor of the cell it is entering. On reaching
 * the new center it lets go of the old cell. Leftover distance carries into
 * the next step in the same tick.
 *
 * Turning: a unit at rest turns fully at its ROT before it drives, as the
 * original does. A unit already driving that meets a bend of at most
 * `turnWhileDrivingMaxFacing` (45 degrees) keeps going and finishes the turn
 * on the way, which stands in for the original's curved track tables.
 *
 * Blocked: by terrain or a building, re-path at once; by another unit, wait
 * `blockedWaitTicks`, then stop if within CloseEnough of the goal or re-path
 * treating that unit's cell as blocked.
 */
import { cellCenterLepton, facingDelta, facingFromDelta, idiv, isqrt, LEPTONS_PER_CELL, turnToward } from '../../core/fixed';
import { NO_ACTOR } from '../../core/ids';
import { INFANTRY_SPOTS } from '../map/cells';
import { LOCO_COUNT } from '../map/types';
import { isPassable, zoneOf } from '../map/zones';
import { findPath } from '../path/astar';
import { nearestReachableCell } from '../path/groupDest';
import { requestPath } from '../path/pathQueue';
import { INSTANT_TURN } from '../rules/load';
import type { World } from '../world';
import { getActor } from '../world';
import type { Actor, Mobile, Position, WorldState } from '../types';

/** Center-to-center distance of a diagonal step, floor(256 x sqrt 2). */
export const DIAGONAL_STEP = isqrt(2 * LEPTONS_PER_CELL * LEPTONS_PER_CELL);
/** Terrain factor scale: 256 means 100% speed (research/02 section 5.2). */
export const TERRAIN_ONE = 256;
/** Terrain factor used when a land type gives 0 (research/02 section 5.2). */
const TERRAIN_FALLBACK = 128;
const PERCENT = 100;

/**
 * What stands between a unit and the next cell (the original's MOVE_ result
 * codes, research/04 section 1):
 * - ok: free to enter,
 * - terrain: land, object, map edge or a cut corner; re-path now,
 * - building: a structure; re-path now,
 * - unit: another unit holds or claimed it; wait, then re-path,
 * - crush: only enemy infantry there and the mover is a crusher; it may enter.
 */
export type MoveResult = 'ok' | 'terrain' | 'unit' | 'building' | 'crush';

/**
 * Terrain factor for a locomotor entering a cell, 0..256 (256 = full speed).
 * Percent from the land type's speed table, times 256 over 100.
 */
export function terrainFactor(state: WorldState, loco: number, cell: number): number {
  const map = state.map;
  const percent = map.speed[(map.land[cell] ?? 0) * LOCO_COUNT + loco] ?? 0;
  const f = idiv(percent * TERRAIN_ONE, PERCENT);
  return f > 0 ? f : TERRAIN_FALLBACK;
}

/**
 * Speed this tick in 1/256 leptons: max speed times the terrain factor of
 * the cell being entered, with the vehicle slowdown at half health or less
 * (terrain minus a quarter, research/02 section 5.2).
 */
export function stepRate(world: World, a: Actor, m: Mobile): number {
  const def = world.rules.unitById[a.defId];
  if (!def) return 0;
  let terrain = terrainFactor(world.state, m.loco, m.nextCell);
  if (def.kind === 'vehicle' && a.health && a.health.hp * 2 <= a.health.max) terrain -= terrain >> 2;
  return def.maxSpeed * terrain;
}

/** Terrain, objects and buildings only: can the unit's locomotor stand in the cell at all? */
function staticOpen(state: WorldState, loco: number, cell: number): MoveResult {
  if (!isPassable(state.map, loco, cell)) return 'terrain';
  if (state.buildingAt[cell] !== NO_ACTOR) return 'building';
  return 'ok';
}

/**
 * Can actor `a`, standing on its cell, step into the adjacent cell `to`?
 * Checks terrain, the no-corner-cutting rule, buildings, vehicles and
 * infantry spots, in that order.
 */
export function canEnter(world: World, a: Actor, to: number): MoveResult {
  const state = world.state;
  const map = state.map;
  const m = a.mobile;
  const from = a.pos?.cell ?? -1;
  if (!m || from < 0 || to < 0 || to >= map.w * map.h) return 'terrain';
  const here = staticOpen(state, m.loco, to);
  if (here !== 'ok') return here;
  const fx = from % map.w;
  const tx = to % map.w;
  const fy = (from - fx) / map.w;
  const ty = (to - tx) / map.w;
  if (fx !== tx && fy !== ty) {
    // No corner cutting: both orthogonal cells must be open (research/04 section 6).
    const a1 = staticOpen(state, m.loco, fy * map.w + tx);
    if (a1 !== 'ok') return a1;
    const a2 = staticOpen(state, m.loco, ty * map.w + fx);
    if (a2 !== 'ok') return a2;
  }
  const holder = state.vehicleAt[to] ?? NO_ACTOR;
  if (holder !== NO_ACTOR && holder !== a.id) return 'unit';
  const def = world.rules.unitById[a.defId];
  const base = to * INFANTRY_SPOTS;
  let infantry = 0;
  let friendly = 0;
  for (let s = 0; s < INFANTRY_SPOTS; s++) {
    const id = state.infantrySpots[base + s] ?? NO_ACTOR;
    if (id === NO_ACTOR || id === a.id) continue;
    infantry++;
    if (getActor(state, id)?.owner === a.owner) friendly++;
  }
  if (infantry === 0) return 'ok';
  if (def?.kind === 'infantry') return infantry < INFANTRY_SPOTS ? 'ok' : 'unit';
  return def?.crusher === true && friendly === 0 ? 'crush' : 'unit';
}

/** Gives a mover a new goal and asks for a path. The current step, if any, is finished first. */
export function orderMove(world: World, a: Actor, goal: number): void {
  const m = a.mobile;
  if (!m || !a.pos) return;
  m.dest = goal;
  m.path = [];
  m.partial = false;
  m.blockedTicks = 0;
  m.avoid = -1;
  requestPath(world.state, a);
}

/** Path cost added for a cell held by a unit that is standing still. */
function standingCost(state: WorldState, self: number, penalty: number, cell: number): number {
  const id = state.vehicleAt[cell] ?? NO_ACTOR;
  if (id === NO_ACTOR || id === self) return 0;
  const m = getActor(state, id)?.mobile;
  return m && (m.dest >= 0 || m.nextCell >= 0) ? 0 : penalty;
}

/**
 * Served from the path queue: picks the goal (the order's cell, or the
 * nearest reachable cell when that one is in another zone or under a
 * building) and runs A* from the cell the unit stands on or is entering.
 */
export function planPath(world: World, a: Actor): void {
  const m = a.mobile;
  const p = a.pos;
  if (!m || !p || m.dest < 0) return;
  const state = world.state;
  const map = state.map;
  const k = world.rules.constants;
  const start = m.nextCell >= 0 ? m.nextCell : p.cell;
  const kind = m.loco;
  const zone = zoneOf(map.zones, kind, start);
  const goal = nearestReachableCell({ grid: map, kind, zone, buildingAt: state.buildingAt, goal: m.dest, radius: k.retargetRadiusCells });
  if (goal < 0) {
    // Nothing reachable: stop now, or at the end of the current step.
    if (m.nextCell < 0) endOrder(world, a, m, p, true);
    m.path = [];
    m.partial = false;
    return;
  }
  m.dest = goal;
  const penalty = k.pathOccupiedCellPenalty;
  const result = findPath({
    grid: map,
    kind,
    loco: m.loco,
    start,
    goal,
    buildingAt: state.buildingAt,
    avoid: m.avoid,
    extraCost: penalty > 0 ? (cell) => standingCost(state, a.id, penalty, cell) : undefined,
    nodeLimit: k.pathSearchNodeLimit,
  });
  m.avoid = -1;
  m.path = result.path;
  m.partial = !result.reached;
  if (!result.reached && result.path.length === 0) {
    // No step gets closer (boxed in, or the only way is the unit it gave up on).
    m.partial = false;
    if (m.nextCell < 0) endOrder(world, a, m, p, true);
  }
}

function setCenter(p: Position, w: number, cell: number): void {
  const x = cell % w;
  p.cell = cell;
  p.x = cellCenterLepton(x);
  p.y = cellCenterLepton((cell - x) / w);
}

function endOrder(world: World, a: Actor, m: Mobile, p: Position, blocked: boolean): void {
  m.dest = -1;
  m.path = [];
  m.sub = 0;
  m.pathPending = false;
  m.partial = false;
  m.blockedTicks = 0;
  m.avoid = -1;
  world.events.push({ kind: 'moveArrived', tick: world.state.tick, id: a.id, cell: p.cell, blocked });
}

function turnRate(world: World, a: Actor): number {
  return world.rules.unitById[a.defId]?.turnRate ?? INSTANT_TURN;
}

/** Facing from the center of cell `from` toward the center of cell `to`. */
function facingToward(w: number, from: number, to: number): number {
  const dx = (to % w) - (from % w);
  return facingFromDelta(dx, idiv(to - from - dx, w));
}

/** Within CloseEnough of the goal (research/02 section 5.5). */
function closeEnough(world: World, p: Position, goal: number): boolean {
  const w = world.state.map.w;
  const dx = cellCenterLepton(goal % w) - p.x;
  const dy = cellCenterLepton(idiv(goal - (goal % w), w)) - p.y;
  const r = world.rules.constants.closeEnoughLeptons;
  return dx * dx + dy * dy <= r * r;
}

/**
 * At a cell center: ends the order at the goal, handles a blocked next cell,
 * turns, or claims the next cell. `atRest` is true when the unit starts the
 * tick standing here; false when it arrives while driving. Returns true when
 * a step was claimed and the actor may drive.
 */
function beginStep(world: World, a: Actor, m: Mobile, p: Position, atRest: boolean): boolean {
  const state = world.state;
  const k = world.rules.constants;
  const next = m.path[m.path.length - 1];
  if (next === undefined) {
    if (p.cell !== m.dest && m.partial) requestPath(state, a);
    else endOrder(world, a, m, p, p.cell !== m.dest);
    return false;
  }
  const result = canEnter(world, a, next);
  if (result === 'terrain' || result === 'building') {
    m.path = [];
    requestPath(state, a);
    return false;
  }
  if (result === 'unit') {
    if (++m.blockedTicks >= k.blockedWaitTicks) {
      m.blockedTicks = 0;
      if (closeEnough(world, p, m.dest)) {
        endOrder(world, a, m, p, true);
      } else {
        m.avoid = next;
        m.path = [];
        requestPath(state, a);
      }
    }
    return false;
  }
  // 'ok', or 'crush' (enemy infantry under a crusher; the kill itself comes with card 203).
  m.blockedTicks = 0;
  const w = state.map.w;
  const want = facingToward(w, p.cell, next);
  const facing = a.facing ?? want;
  const delta = facingDelta(facing, want);
  const limit = atRest ? 0 : k.turnWhileDrivingMaxFacing;
  if (delta > limit || delta < -limit) {
    if (!atRest) return false;
    // A tick spent turning is not spent driving.
    a.facing = turnToward(facing, want, turnRate(world, a));
    return false;
  }
  state.vehicleAt[next] = a.id;
  m.path.pop();
  m.nextCell = next;
  m.progress = 0;
  const dx = (next % w) - (p.cell % w);
  m.stepLength = dx !== 0 && next - p.cell !== dx ? DIAGONAL_STEP : LEPTONS_PER_CELL;
  return true;
}

/** Reached the center of nextCell: let go of the old cell. */
function finishStep(state: WorldState, a: Actor, m: Mobile, p: Position): void {
  if (state.vehicleAt[p.cell] === a.id) state.vehicleAt[p.cell] = NO_ACTOR;
  setCenter(p, state.map.w, m.nextCell);
  m.nextCell = -1;
  m.progress = 0;
}

/** Advances one actor by one tick. */
export function moveActor(world: World, a: Actor): void {
  const m = a.mobile;
  const p = a.pos;
  if (!m || !p || m.dest < 0) return;
  const state = world.state;
  const w = state.map.w;
  if (m.nextCell < 0) {
    if (m.pathPending) {
      // Waiting for the path queue: face the goal meanwhile so the delay does not show.
      if (m.dest !== p.cell) a.facing = turnToward(a.facing ?? 0, facingToward(w, p.cell, m.dest), turnRate(world, a));
      return;
    }
    if (!beginStep(world, a, m, p, true)) return;
  }

  const total = m.sub + stepRate(world, a, m);
  let travel = total >> 8;
  m.sub = total & 0xff;
  while (travel > 0) {
    const need = m.stepLength - m.progress;
    if (travel < need) {
      m.progress += travel;
      break;
    }
    travel -= need;
    finishStep(state, a, m, p);
    if (!beginStep(world, a, m, p, false)) return;
  }
  // Finish any turn left from a shallow bend while driving.
  const want = facingToward(w, p.cell, m.nextCell);
  if (a.facing !== want) a.facing = turnToward(a.facing ?? want, want, turnRate(world, a));
  // Place the actor along the step from its cell center toward nextCell's center.
  const fx = cellCenterLepton(p.cell % w);
  const fy = cellCenterLepton(idiv(p.cell - (p.cell % w), w));
  const tx = cellCenterLepton(m.nextCell % w);
  const ty = cellCenterLepton(idiv(m.nextCell - (m.nextCell % w), w));
  p.x = fx + idiv((tx - fx) * m.progress, m.stepLength);
  p.y = fy + idiv((ty - fy) * m.progress, m.stepLength);
}
