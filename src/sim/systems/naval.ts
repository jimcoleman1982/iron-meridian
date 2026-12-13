/**
 * Naval rules that are not plain movement or plain weapons (card 901),
 * written from research/08 sections 3, 4.1, 4.2, 4.4 and 4.5.
 *
 * What lives elsewhere, because it needed no naval code:
 * - Movement: a vessel's def has the float locomotor, so the ordinary
 *   cell-to-cell mover (movement.ts) drives it through the float zones
 *   (zones.ts), which only Water cells join (terrain.json: Water float
 *   100%, River, Beach and every land 0%, bridge decks included). Turn rate
 *   is the def's ROT, a ship turns while driving through shallow bends
 *   like a vehicle, holds one whole cell in vehicleAt (the cruiser too,
 *   research/08 section 3) and leaves no wake.
 * - Yards: canPlace (structures.ts) gives water-bound defs a float-only
 *   footprint and the long-range radius; production (production.ts) puts a
 *   finished vessel on the first exit cell a ship can float on and moves
 *   it one cell clear.
 * - Weapon legality: target layers (weapons.ts targetLayer). A submarine is
 *   `submerged` to a vessel and `naval` to everyone else, so ships need an
 *   anti-sub weapon to hit it even surfaced.
 *
 * Repair by adjacency (research/08 section 4.5, this file): a damaged
 * vessel standing on a cell next to a solid cell of a live, finished, own
 * or allied structure listed in its def's `naval.repairAt` (the naval yard
 * and the sub pen) is mended. There is no docking and no limit on how many
 * ships one yard mends. It reuses the depot's numbers and the `service`
 * component (card 405): every `depotRepairStepTicks` (14) ticks it gains
 * `unitRepairStepHp` (10) and its owner pays the depot's share formula
 * (repairCharge with `unitRepairCostPercent`, 20). At full HP the service
 * ends with `unitRepaired`, its `depot` naming the yard. When a step cannot
 * be paid the repair pauses (insufficientFunds, rate limited) and tries
 * again a step later, as the original's does. It stops as soon as the ship
 * moves, is ordered anywhere (setMission drops the service), or the yard
 * is gone, sold, captured or no longer next to it.
 *
 * The original checks for a yard when the ship finishes moving into a
 * cell; we check every tick a ship stands still, which also catches a
 * yard finished next to a parked ship. A ship on the Enter mission does
 * not repair until it arrives: the Enter mission (missions.ts) walks it
 * to a water cell beside the yard and leaves it guarding there.
 *
 * Submarine stealth (card 902, research/08 section 4.3 and edge case 9):
 * a submarine carries a `stealth` component from its first tick
 * (updateStealth, called before its mission). It is surfaced, diving,
 * submerged or surfacing; the two transitions take the def's
 * `cloakStages` (38) ticks, one stage a tick, and a surfacing sub turned
 * back mid-dive climbs from the stage it reached. Fully submerged it is a
 * per-player visibility state, not a drawing effect: no player outside
 * its side may target it, even by force fire (canTargetActor), so it is
 * absent from every scan; actorVisibleTo hides it from enemy drawing,
 * picking, the minimap and the command bar. It still holds its cell in
 * vehicleAt, so an enemy ship bumps into it like any parked unit and
 * learns nothing more.
 * - It surfaces when it wants to fire (weapons.ts asks surfacedToFire, and
 *   the shot waits until it is fully up), when it takes damage
 *   (missions.ts onDamaged), when an enemy scanner is in one of the eight
 *   cells around it (every vessel the data flags `isScanner`, which is all
 *   of them, every infantry, and every structure flagged `sensors`), and
 *   when a sonar pulse hits it (sonarPulse, the hook for card 1503, which
 *   also forbids a dive for the def's `sonarLockTicks`).
 * - Surfaced, it counts quiet ticks: ticks with none of those causes, no
 *   rearm left on its weapon, and no target (or force fire cell) in range.
 *   After the def's `stayUpTicks` (18, 1.2 s) quiet ticks it dives. A sub
 *   at red health dives only on a `redHealthCloakChancePercent` (4) roll
 *   each tick it could (the sim's random stream).
 * - Left out, for later cards: the original's 25% chance for a red sub to
 *   abort a dive, the torpedo's all-water line of fire, and the endgame
 *   rule that reveals the subs of a side with nothing else left.
 *
 * Landing transport (card 902, research/08 section 4.6): the transport
 * ship shares card 801's cargo component (`cargo` on the ship, `carrier`
 * on a passenger, passengers off the map with no position, and death.ts
 * killing every passenger with the ship). Own infantry and vehicles board
 * it, any mix up to its def's `cargo.capacity`, while it sits next to a
 * shore cell they can stand on (a land or beach cell in one of its eight
 * neighbors): the Enter mission (shipBoardTick) drives each unit to the
 * free shore cell beside the ship nearest it and takes it aboard once it
 * stands there and the ship is still. Unload (the unload command, or
 * deploy on a loaded ship) sails to the cell when one is given (the
 * pathfinder stops on the nearest water), then, standing still beside a
 * shore, lets the first passenger aboard out every
 * `transportUnloadTicks` onto a free shore cell around the ship and sends
 * it one cell farther inland to clear the way for the next. A ship with
 * no shore beside it, or none a passenger can stand on, gives up the
 * unload and guards; a hemmed-in one waits.
 */
import { cellCenterLepton, distance, facingFromDelta, LEPTONS_PER_CELL } from '../../core/fixed';
import { NO_ACTOR, type ActorId, type PlayerId } from '../../core/ids';
import { rngChance } from '../../core/rng';
import { INFANTRY_SPOTS, spotLeptonX, spotLeptonY } from '../map/cells';
import { STEALTH_STATE } from '../map/visibility';
import { isPassable, zoneOf } from '../map/zones';
import { MISSION } from '../rules/schema';
import { bucketAdd, bucketRemove } from '../spatial';
import type { Actor, Mission, StealthState } from '../types';
import type { World } from '../world';
import { getActor } from '../world';
import { isMoving, setMission } from './missions';
import { orderMove } from './movement';
import { availableFunds, fundsAlert, spendFunds } from './production';
import { repairCharge } from './repair';
import { spawnSpot } from './spawn';
import { nextToStructure } from './structures';
import { canTargetActor } from './targeting';
import { isAllied } from './victory';
import { chooseWeapon } from './weapons';

/** Structure state idle (STRUCTURE_STATE in structures.ts; repeated to keep the import list short). */
const IDLE = 2;

const STEP_X = [0, 1, 1, 1, 0, -1, -1, -1];
const STEP_Y = [-1, -1, 0, 1, 1, 1, 0, -1];

/** True for a unit whose def is a vessel. */
export function isVessel(world: World, a: Actor): boolean {
  return world.rules.unitById[a.defId]?.kind === 'vessel';
}

/** True for a vessel that can submerge (research/08 section 4.3; the stealth itself is card 902). */
export function isSubmarine(world: World, a: Actor): boolean {
  return (world.rules.unitById[a.defId]?.naval?.submerge ?? null) !== null;
}

/** Is `yard` a live, finished, own or allied structure that mends this vessel (its def's `naval.repairAt`)? */
export function repairsVessel(world: World, unit: Actor, yard: Actor | undefined): yard is Actor {
  if (!yard || yard.dead || yard.structure?.state !== IDLE) return false;
  const list = world.rules.unitById[unit.defId]?.naval?.repairAt ?? [];
  return list.includes(yard.defId) && isAllied(world.state, unit.owner, yard.owner);
}

/** Could this vessel be mended at that yard: a damaged vessel of the yard's side? (The Enter order's test, through depotCanService.) */
export function yardCanService(world: World, unit: Actor, yard: Actor | undefined): boolean {
  if (unit.dead || !unit.health || unit.health.hp >= unit.health.max || !isVessel(world, unit)) return false;
  return repairsVessel(world, unit, yard);
}

/** The lowest-id structure next to the vessel's cell that mends it, or undefined. */
export function adjacentRepairYard(world: World, a: Actor): Actor | undefined {
  const state = world.state;
  const map = state.map;
  const cell = a.pos?.cell ?? -1;
  if (cell < 0) return undefined;
  const x = cell % map.w;
  const y = (cell - x) / map.w;
  let best: Actor | undefined;
  for (let d = 0; d < 8; d++) {
    const nx = x + STEP_X[d]!;
    const ny = y + STEP_Y[d]!;
    if (nx < 0 || ny < 0 || nx >= map.w || ny >= map.h) continue;
    const id: ActorId = state.buildingAt[ny * map.w + nx] ?? NO_ACTOR;
    if (id === NO_ACTOR || (best !== undefined && id >= best.id)) continue;
    const yard = getActor(state, id);
    if (repairsVessel(world, a, yard) && nextToStructure(state, world.rules, cell, yard)) best = yard;
  }
  return best;
}

/** Standing on a cell center with no move under way. */
function standingStill(a: Actor): boolean {
  const m = a.mobile;
  return m !== undefined && m.nextCell < 0 && m.dest < 0 && !m.pathPending;
}

/**
 * One tick of a vessel's repair by adjacency (see the file header). Called
 * for every live vessel before its mission.
 */
export function updateNavalRepair(world: World, a: Actor): void {
  const h = a.health;
  if (!h || a.dead || a.pos === undefined) return;
  const yard =
    h.hp < h.max && standingStill(a) && a.mission?.kind !== MISSION.enter ? adjacentRepairYard(world, a) : undefined;
  if (!yard) {
    if (a.service) delete a.service;
    return;
  }
  if (!a.service || a.service.depot !== yard.id) a.service = { depot: yard.id, timer: 0 };
  const svc = a.service;
  const k = world.rules.constants;
  if (++svc.timer < k.depotRepairStepTicks) return;
  svc.timer = 0;
  const p = world.state.players[a.owner];
  const def = world.rules.unitById[a.defId];
  if (!p || !def) return;
  const after = h.hp + k.unitRepairStepHp < h.max ? h.hp + k.unitRepairStepHp : h.max;
  const charge = repairCharge(def.cost, k.unitRepairCostPercent, h.max, h.hp, after);
  if (availableFunds(p) < charge) {
    // Paused, not stopped: the next step tries again.
    fundsAlert(world, p);
    return;
  }
  spendFunds(p, charge);
  h.hp = after;
  if (h.hp >= h.max) {
    delete a.service;
    world.events.push({ kind: 'unitRepaired', tick: world.state.tick, id: a.id, owner: a.owner, depot: yard.id });
  }
}

// ---- Submarine stealth (card 902, see the file header) ----

/** A new stealth component: surfaced, nothing counted yet. */
export function newStealth(): StealthState {
  return { state: STEALTH_STATE.surfaced, stage: 0, timer: 0, sonar: 0 };
}

/** Does this actor find submerged enemy subs next to it: a scanner vessel, any infantry, a sensor structure? */
export function isScanner(world: World, s: Actor): boolean {
  if (s.dead || !s.pos) return false;
  const u = world.rules.unitById[s.defId];
  if (u) return u.kind === 'infantry' || (u.kind === 'vessel' && u.naval?.isScanner === true);
  return world.rules.structureById[s.defId]?.sensors === true;
}

/** True when a scanner of a side not allied with the sub stands in one of the eight cells around it. */
export function enemyScannerNear(world: World, sub: Actor): boolean {
  const state = world.state;
  const map = state.map;
  const cell = sub.pos!.cell;
  const x = cell % map.w;
  const y = (cell - x) / map.w;
  const finds = (id: ActorId | undefined): boolean => {
    if (id === undefined || id === NO_ACTOR || id === sub.id) return false;
    const s = getActor(state, id);
    return s !== undefined && !isAllied(state, sub.owner, s.owner) && isScanner(world, s);
  };
  for (let d = 0; d < 8; d++) {
    const nx = x + STEP_X[d]!;
    const ny = y + STEP_Y[d]!;
    if (nx < 0 || ny < 0 || nx >= map.w || ny >= map.h) continue;
    const c = ny * map.w + nx;
    if (finds(state.vehicleAt[c]) || finds(state.buildingAt[c])) return true;
    for (let k = 0; k < INFANTRY_SPOTS; k++) if (finds(state.infantrySpots[c * INFANTRY_SPOTS + k])) return true;
  }
  return false;
}

type SurfaceCause = 'fire' | 'damage' | 'scanner' | 'sonar';

/** Starts a diving or submerged sub up (a surfacing or surfaced one is left alone). */
function startSurfacing(world: World, a: Actor, st: StealthState, cause: SurfaceCause): void {
  if (st.state !== STEALTH_STATE.diving && st.state !== STEALTH_STATE.submerged) return;
  st.state = STEALTH_STATE.surfacing;
  world.events.push({ kind: 'surfacing', tick: world.state.tick, id: a.id, owner: a.owner, cause });
}

/** Something keeps a surfaced sub up: rearming, or a target (or force fire cell) inside the range of the weapon it would use. */
function busy(world: World, a: Actor): boolean {
  if ((a.weapon?.rearm ?? 0) > 0) return true;
  const m = a.mission;
  const pos = a.pos!;
  if (!m) return false;
  if (m.target !== NO_ACTOR) {
    const t = getActor(world.state, m.target);
    if (!t?.pos || !canTargetActor(world, a, t, m.kind === MISSION.attack)) return false;
    const d = distance(t.pos.x - pos.x, t.pos.y - pos.y);
    const w = chooseWeapon(world, a, t, d);
    return w !== null && d <= w.rangeLeptons;
  }
  if (m.cell >= 0) {
    const w = chooseWeapon(world, a, undefined, 0);
    const mw = world.state.map.w;
    const cx = m.cell % mw;
    const d = distance(cellCenterLepton(cx) - pos.x, cellCenterLepton((m.cell - cx) / mw) - pos.y);
    return w !== null && d <= w.rangeLeptons;
  }
  return false;
}

/**
 * One tick of a submarine's dive state (see the file header). Called for
 * every live vessel before its mission; does nothing for other vessels.
 */
export function updateStealth(world: World, a: Actor): void {
  const sub = world.rules.unitById[a.defId]?.naval?.submerge;
  if (!sub || a.dead || !a.pos) return;
  const st = (a.stealth ??= newStealth());
  if (st.sonar > 0) st.sonar--;
  const scanned = enemyScannerNear(world, a);
  if (st.sonar > 0) startSurfacing(world, a, st, 'sonar');
  else if (scanned) startSurfacing(world, a, st, 'scanner');
  switch (st.state) {
    case STEALTH_STATE.diving:
      if (++st.stage >= sub.cloakStages) {
        st.stage = sub.cloakStages;
        st.state = STEALTH_STATE.submerged;
        world.events.push({ kind: 'submerged', tick: world.state.tick, id: a.id, owner: a.owner });
      }
      return;
    case STEALTH_STATE.surfacing:
      if (--st.stage <= 0) {
        st.stage = 0;
        st.state = STEALTH_STATE.surfaced;
        st.timer = 0;
      }
      return;
    case STEALTH_STATE.surfaced: {
      if (scanned || st.sonar > 0 || busy(world, a)) {
        st.timer = 0;
        return;
      }
      if (st.timer < sub.stayUpTicks) st.timer++;
      if (st.timer < sub.stayUpTicks) return;
      const h = a.health;
      const red = h !== undefined && h.hp * 100 <= h.max * world.rules.constants.conditionRedPercent;
      if (red && !rngChance(world.state.rng, sub.redHealthCloakChancePercent)) return;
      st.state = STEALTH_STATE.diving;
      st.timer = 0;
      return;
    }
    default:
      return;
  }
}

/**
 * Asked by the weapon system right before a submarine fires: true when it
 * is fully surfaced; otherwise it starts up (or keeps climbing) and the
 * shot waits.
 */
export function surfacedToFire(world: World, a: Actor): boolean {
  const st = a.stealth;
  if (!st || st.state === STEALTH_STATE.surfaced) return true;
  startSurfacing(world, a, st, 'fire');
  return false;
}

/** A submarine took damage (missions.ts onDamaged): it surfaces, and a surfaced one starts its quiet count again. */
export function stealthDamaged(world: World, a: Actor): void {
  const st = a.stealth;
  if (!st) return;
  st.timer = 0;
  startSurfacing(world, a, st, 'damage');
}

/**
 * Card 1503's hook: a sonar pulse by `player` brings every live submarine
 * of a side not allied with it up, and keeps each from diving again for
 * its def's `sonarLockTicks`.
 */
export function sonarPulse(world: World, player: PlayerId): void {
  const state = world.state;
  for (const a of state.actors) {
    if (a.dead || !a.pos || isAllied(state, player, a.owner)) continue;
    const sub = world.rules.unitById[a.defId]?.naval?.submerge;
    if (!sub) continue;
    const st = (a.stealth ??= newStealth());
    st.sonar = sub.sonarLockTicks;
    st.timer = 0;
    startSurfacing(world, a, st, 'sonar');
  }
}

// ---- Landing transport (card 902, see the file header) ----

/** True for a transport ship: a vessel with a cargo hold. */
export function isTransportShip(world: World, t: Actor): boolean {
  const def = world.rules.unitById[t.defId];
  return def?.kind === 'vessel' && def.cargo !== undefined && t.cargo !== undefined;
}

/** Chebyshev distance in cells is 1: the two cells touch. */
function touching(w: number, a: number, b: number): boolean {
  const ax = a % w;
  const bx = b % w;
  const dx = ax - bx;
  const dy = (a - ax) / w - (b - bx) / w;
  return a !== b && dx >= -1 && dx <= 1 && dy >= -1 && dy <= 1;
}

/** The cells around the ship (clockwise from north) a unit with that locomotor can stand on and no building fills. */
function shoreCells(world: World, ship: Actor, loco: number): number[] {
  const state = world.state;
  const map = state.map;
  const cell = ship.pos!.cell;
  const x = cell % map.w;
  const y = (cell - x) / map.w;
  const out: number[] = [];
  for (let d = 0; d < 8; d++) {
    const nx = x + STEP_X[d]!;
    const ny = y + STEP_Y[d]!;
    if (nx < 0 || ny < 0 || nx >= map.w || ny >= map.h) continue;
    const c = ny * map.w + nx;
    if (isPassable(map, loco, c) && state.buildingAt[c] === NO_ACTOR) out.push(c);
  }
  return out;
}

/** True when the ship has a shore cell beside it for that locomotor. */
export function shipBesideShore(world: World, ship: Actor, loco: number): boolean {
  return ship.pos !== undefined && shoreCells(world, ship, loco).length > 0;
}

/**
 * Can this unit board that transport ship now? Its own infantry or vehicle
 * (whatever the def's cargo accepts), not carried, a live ship with room,
 * and a shore cell beside the ship the unit can stand on. (The cursor's
 * question too: research/08 section 4.6, "no enter" otherwise.)
 */
export function canBoardShip(world: World, u: Actor, t: Actor | undefined): boolean {
  if (!t || t === u || t.dead || !t.pos || u.dead || !u.pos || !u.mobile || u.carrier !== undefined || u.owner !== t.owner) return false;
  if (!isTransportShip(world, t)) return false;
  const udef = world.rules.unitById[u.defId];
  const cargo = world.rules.unitById[t.defId]!.cargo!;
  if (!udef || (udef.kind !== 'infantry' && udef.kind !== 'vehicle') || !cargo.accepts.includes(udef.kind)) return false;
  return t.cargo!.length < cargo.capacity && shipBesideShore(world, t, u.mobile.loco);
}

/** A cell another unit holds or claims (ignoring `self`): a vehicle, or infantry of another side (or a full cell). */
function cellTaken(world: World, cell: number, self: Actor): boolean {
  const state = world.state;
  const v = state.vehicleAt[cell] ?? NO_ACTOR;
  if (v !== NO_ACTOR && v !== self.id) return true;
  const infantry = world.rules.unitById[self.defId]?.kind === 'infantry';
  let n = 0;
  for (let k = 0; k < INFANTRY_SPOTS; k++) {
    const id = state.infantrySpots[cell * INFANTRY_SPOTS + k] ?? NO_ACTOR;
    if (id === NO_ACTOR || id === self.id) continue;
    if (!infantry || getActor(state, id)?.owner !== self.owner) return true;
    n++;
  }
  return n >= INFANTRY_SPOTS;
}

/** The shore cell beside the ship a unit should head for: free ones first, then the nearest to it, then clockwise from north. -1 when none in its zone. */
function boardingCell(world: World, ship: Actor, u: Actor): number {
  const map = world.state.map;
  const m = u.mobile!;
  const from = m.nextCell >= 0 ? m.nextCell : u.pos!.cell;
  const zone = zoneOf(map.zones, m.loco, from);
  const ux = from % map.w;
  const uy = (from - ux) / map.w;
  let best = -1;
  let bestScore = 0;
  for (const c of shoreCells(world, ship, m.loco)) {
    if (zoneOf(map.zones, m.loco, c) !== zone) continue;
    const cx = c % map.w;
    const cy = (c - cx) / map.w;
    const score = (cellTaken(world, c, u) ? 1 << 20 : 0) + (cx - ux) * (cx - ux) + (cy - uy) * (cy - uy);
    if (best < 0 || score < bestScore) {
      best = c;
      bestScore = score;
    }
  }
  return best;
}

/** Takes a unit off the map into a transport's cargo (the same steps as card 801's boarding). */
function takeAboard(world: World, u: Actor, t: Actor): void {
  const state = world.state;
  const pos = u.pos!;
  if (pos.spot !== undefined) {
    const i = pos.cell * INFANTRY_SPOTS + pos.spot;
    if (state.infantrySpots[i] === u.id) state.infantrySpots[i] = NO_ACTOR;
  } else if (state.vehicleAt[pos.cell] === u.id) state.vehicleAt[pos.cell] = NO_ACTOR;
  bucketRemove(state, u.id, pos.cell);
  const q = state.pathQueue;
  let kept = 0;
  for (const r of q) if (r.id !== u.id) q[kept++] = r;
  q.length = kept;
  const mob = u.mobile;
  if (mob) {
    mob.dest = -1;
    mob.path = [];
    mob.pathPending = false;
    mob.partial = false;
    mob.blockedTicks = 0;
    mob.repaths = 0;
    mob.avoid = -1;
    mob.sub = 0;
  }
  if (u.infantry) {
    u.infantry.fear = 0;
    u.infantry.prone = false;
  }
  if (u.service) delete u.service;
  delete u.pos;
  u.carrier = t.id;
  t.cargo!.push(u.id);
  setMission(u, MISSION.sleep);
  world.events.push({ kind: 'boarded', tick: state.tick, id: u.id, transport: t.id, owner: u.owner });
}

/**
 * One tick of a unit's Enter mission against a transport ship (called by
 * missions.ts): drive to the shore cell beside it, then step aboard once
 * the ship is still. Gives up (guard) when it can no longer board, or
 * after `enterRetryLimit` drives that end more than a cell from the ship.
 * A unit that stops a cell or two away is waiting for the cell to clear
 * and asks again without counting.
 */
export function shipBoardTick(world: World, u: Actor, m: Mission, t: Actor): void {
  const here = (): number => (u.mobile && u.mobile.nextCell >= 0 ? u.mobile.nextCell : u.pos!.cell);
  if (!canBoardShip(world, u, t)) {
    setMission(u, MISSION.guard, here());
    return;
  }
  if (isMoving(u)) return;
  const w = world.state.map.w;
  if (touching(w, u.pos!.cell, t.pos!.cell)) {
    if (!isMoving(t)) takeAboard(world, u, t);
    return;
  }
  const goal = boardingCell(world, t, u);
  if (goal < 0) {
    setMission(u, MISSION.guard, here());
    return;
  }
  if (m.goal >= 0) {
    const near = distance(u.pos!.x - t.pos!.x, u.pos!.y - t.pos!.y) <= 3 * LEPTONS_PER_CELL;
    if (!near) {
      if (m.wait >= world.rules.constants.enterRetryLimit) {
        setMission(u, MISSION.guard, here());
        return;
      }
      m.wait++;
    }
  }
  orderMove(world, u, goal);
  m.goal = goal;
}

/** A free shore cell beside the ship for this passenger, clockwise from north; -1 when none. */
function exitShore(world: World, t: Actor, p: Actor): number {
  const def = world.rules.unitById[p.defId];
  const loco = p.mobile?.loco;
  if (!def || loco === undefined) return -1;
  for (const c of shoreCells(world, t, loco)) {
    if (world.state.vehicleAt[c] !== NO_ACTOR) continue;
    if (def.kind === 'infantry' ? spawnSpot(world, c, p.owner) < 0 : cellTaken(world, c, p)) continue;
    return c;
  }
  return -1;
}

/** Puts a passenger on a shore cell and sends it one cell farther inland (away from the ship), or guarding there when it cannot go. */
function landPassenger(world: World, t: Actor, p: Actor, cell: number): void {
  const state = world.state;
  const map = state.map;
  const w = map.w;
  const infantry = world.rules.unitById[p.defId]?.kind === 'infantry';
  const spot = infantry ? spawnSpot(world, cell, p.owner) : 0;
  p.pos = { x: spotLeptonX(w, cell, spot), y: spotLeptonY(w, cell, spot), cell, ...(infantry ? { spot } : {}), height: 0 };
  if (infantry) state.infantrySpots[cell * INFANTRY_SPOTS + spot] = p.id;
  else state.vehicleAt[cell] = p.id;
  bucketAdd(state, p.id, cell);
  delete p.carrier;
  const sx = t.pos!.cell % w;
  const sy = (t.pos!.cell - sx) / w;
  const cx = cell % w;
  const cy = (cell - cx) / w;
  p.facing = facingFromDelta(cx - sx, cy - sy);
  world.events.push({ kind: 'unloaded', tick: state.tick, id: p.id, transport: t.id, owner: p.owner, cell });
  const ix = cx + (cx - sx);
  const iy = cy + (cy - sy);
  const inland = iy * w + ix;
  const loco = p.mobile?.loco;
  if (loco !== undefined && ix >= 0 && iy >= 0 && ix < w && iy < map.h && isPassable(map, loco, inland) && state.buildingAt[inland] === NO_ACTOR) {
    setMission(p, MISSION.move);
    orderMove(world, p, inland);
    return;
  }
  setMission(p, MISSION.guard, cell);
}

/**
 * The unload order on a transport ship (card 902): false (nothing done)
 * when it is not one or carries nobody. With a cell it sails there first.
 */
export function shipUnload(world: World, t: Actor, cell?: number): boolean {
  if (!isTransportShip(world, t) || t.cargo!.length === 0 || !t.pos) return false;
  setMission(t, MISSION.unload);
  const m = t.mission!;
  m.cell = cell ?? -1;
  if (cell !== undefined && cell !== t.pos.cell) orderMove(world, t, cell);
  return true;
}

/**
 * One tick of a transport ship's Unload mission (called by missions.ts):
 * wait out the voyage, then let one passenger out every
 * `transportUnloadTicks` onto the shore (`wait` counts the ticks), and
 * guard when the hold is empty or there is no shore to land on.
 */
export function shipUnloadTick(world: World, t: Actor, m: Mission): void {
  const cargo = t.cargo ?? [];
  const here = (): number => (t.mobile && t.mobile.nextCell >= 0 ? t.mobile.nextCell : t.pos!.cell);
  if (cargo.length === 0) {
    setMission(t, MISSION.guard, here());
    return;
  }
  if (isMoving(t)) return;
  const p = getActor(world.state, cargo[0]!);
  if (!p || p.dead) {
    cargo.shift();
    return;
  }
  if (!p.mobile || !shipBesideShore(world, t, p.mobile.loco)) {
    setMission(t, MISSION.guard, here());
    return;
  }
  if (m.wait < world.rules.constants.transportUnloadTicks) m.wait++;
  if (m.wait < world.rules.constants.transportUnloadTicks) return;
  const cell = exitShore(world, t, p);
  // Hemmed in: try again next tick.
  if (cell < 0) return;
  cargo.shift();
  m.wait = 0;
  landPassenger(world, t, p, cell);
}
