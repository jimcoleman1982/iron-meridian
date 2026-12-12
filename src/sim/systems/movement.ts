/**
 * Ground and naval movement, cell to cell (research/02 section 5, research/04
 * section 6 "Cell-to-cell movement").
 *
 * A mover stands on a cell center. To take a step it checks the next cell,
 * turns its body toward it at its turn rate (a tick spent turning is not
 * spent driving), claims the cell in the occupancy layer, then drives
 * center to center at its speed times the terrain factor of the cell it is
 * entering. On reaching the new center it lets go of the old cell. Leftover
 * distance carries into the next step in the same tick when no turn is
 * needed, so a straight run is exactly as long as speed says.
 *
 * Until card 202 adds A*, the path is a straight line of cells (Bresenham)
 * and a blocked next cell ends the order.
 */
import { cellCenterLepton, facingFromDelta, idiv, isqrt, LEPTONS_PER_CELL, turnToward } from '../../core/fixed';
import { NO_ACTOR } from '../../core/ids';
import { LOCO_COUNT } from '../map/types';
import { isPassable } from '../map/zones';
import { INSTANT_TURN } from '../rules/load';
import type { World } from '../world';
import type { Actor, Mobile, Position, WorldState } from '../types';

/** Center-to-center distance of a diagonal step, floor(256 x sqrt 2). */
export const DIAGONAL_STEP = isqrt(2 * LEPTONS_PER_CELL * LEPTONS_PER_CELL);
/** Terrain factor scale: 256 means 100% speed (research/02 section 5.2). */
export const TERRAIN_ONE = 256;
/** Terrain factor used when a land type gives 0 (research/02 section 5.2). */
const TERRAIN_FALLBACK = 128;
const PERCENT = 100;

/** Why a step can or cannot be taken. Card 202 adds the moving-block, destroyable and crush results. */
export type MoveResult = 'ok' | 'terrain' | 'unit';

/** Cells on the straight line from (x0, y0) to (x1, y1), 8-connected, start excluded (Bresenham). */
export function straightLine(x0: number, y0: number, x1: number, y1: number): [number, number][] {
  const out: [number, number][] = [];
  const dx = x1 > x0 ? x1 - x0 : x0 - x1;
  const dy = -(y1 > y0 ? y1 - y0 : y0 - y1);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  let x = x0;
  let y = y0;
  while (x !== x1 || y !== y1) {
    const e2 = 2 * err;
    if (e2 >= dy) {
      err += dy;
      x += sx;
    }
    if (e2 <= dx) {
      err += dx;
      y += sy;
    }
    out.push([x, y]);
  }
  return out;
}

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

/** Can actor `a` step from cell `from` into the adjacent cell `to`? */
export function canEnter(state: WorldState, a: Actor, loco: number, from: number, to: number): MoveResult {
  const map = state.map;
  if (to < 0 || to >= map.w * map.h) return 'terrain';
  if (!isPassable(map, loco, to)) return 'terrain';
  const fx = from % map.w;
  const tx = to % map.w;
  const fy = (from - fx) / map.w;
  const ty = (to - tx) / map.w;
  if (fx !== tx && fy !== ty) {
    // No corner cutting: both orthogonal cells must be passable terrain (research/04 section 6).
    if (!isPassable(map, loco, fy * map.w + tx) || !isPassable(map, loco, ty * map.w + fx)) return 'terrain';
  }
  const holder = state.vehicleAt[to] ?? NO_ACTOR;
  if (holder !== NO_ACTOR && holder !== a.id) return 'unit';
  return 'ok';
}

/** Gives a mover a new goal; the straight-line path starts at the cell it is standing on or entering. */
export function orderMove(state: WorldState, a: Actor, goal: number): void {
  const m = a.mobile;
  const p = a.pos;
  if (!m || !p) return;
  const w = state.map.w;
  const from = m.nextCell >= 0 ? m.nextCell : p.cell;
  const fx = from % w;
  const gx = goal % w;
  const line = straightLine(fx, (from - fx) / w, gx, (goal - gx) / w);
  m.dest = goal;
  m.path = line.map(([x, y]) => y * w + x).reverse();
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
  world.events.push({ kind: 'moveArrived', tick: world.state.tick, id: a.id, cell: p.cell, blocked });
}

/**
 * At a cell center: ends the order at the goal or at a blocked cell, turns
 * toward the next cell, or claims it. Returns true when a step was claimed
 * and the actor may drive.
 */
function beginStep(world: World, a: Actor, m: Mobile, p: Position, mayTurn: boolean): boolean {
  const state = world.state;
  const next = m.path[m.path.length - 1];
  if (next === undefined) {
    endOrder(world, a, m, p, false);
    return false;
  }
  if (canEnter(state, a, m.loco, p.cell, next) !== 'ok') {
    endOrder(world, a, m, p, true);
    return false;
  }
  const w = state.map.w;
  const dx = (next % w) - (p.cell % w);
  const dy = idiv(next - p.cell - dx, w);
  const want = facingFromDelta(dx, dy);
  const facing = a.facing ?? want;
  if (facing !== want) {
    if (!mayTurn) return false;
    const def = world.rules.unitById[a.defId];
    a.facing = turnToward(facing, want, def ? def.turnRate : INSTANT_TURN);
    return false;
  }
  a.facing = want;
  state.vehicleAt[next] = a.id;
  m.path.pop();
  m.nextCell = next;
  m.progress = 0;
  m.stepLength = dx !== 0 && dy !== 0 ? DIAGONAL_STEP : LEPTONS_PER_CELL;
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
  if (m.nextCell < 0 && !beginStep(world, a, m, p, true)) return;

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
  // Place the actor along the step from its cell center toward nextCell's center.
  const w = state.map.w;
  const fx = cellCenterLepton(p.cell % w);
  const fy = cellCenterLepton(idiv(p.cell - (p.cell % w), w));
  const tx = cellCenterLepton(m.nextCell % w);
  const ty = cellCenterLepton(idiv(m.nextCell - (m.nextCell % w), w));
  p.x = fx + idiv((tx - fx) * m.progress, m.stepLength);
  p.y = fy + idiv((ty - fy) * m.progress, m.stepLength);
}
