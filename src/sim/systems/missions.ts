/**
 * The mission state machine (card 303), written from research/02 sections
 * 4.1 (targeting and auto-acquire), 4.3 (retaliation), 4.4 (no stances,
 * missions instead) and 4.8 (fear and prone), and "What this means" item 6.
 *
 * Every unit carries a mission. Each mission's scan rate in ticks and its
 * retaliate and scatter flags are data (rules.json `missions`). A unit
 * scans only on ticks where (tick + id) is a multiple of its mission's
 * rate, so scans are spread over the ticks with a phase fixed by the id.
 *
 * - Guard (default after any order): holds its guard point and takes the
 *   best target within weapon range (or its def's guard range, the dog's
 *   7 cells). It may follow that target a little, but drops it once it is
 *   farther than its guard range (plus `guardLeashSlackLeptons`) from the
 *   guard point, and walks back when it has no target.
 * - Area Guard: the same around the guard point out to twice its longest
 *   weapon range, at most `areaGuardMaxLeptons` (10 cells).
 * - Hunt: takes the best target anywhere in its movement zone and chases it.
 * - Move: drives to its goal without scanning, then guards where it ends.
 * - Attack: chases its target until it is dead or lost (or fires on a cell
 *   until given another order), then guards: at its old guard point when
 *   it was pulled off one by retaliation, else where it stands.
 * - Sticky: never moves; fires at what comes within weapon range.
 * - Harvest (card 404): the harvester state machine in harvest.ts.
 * - Enter (card 405): walks next to a structure and acts on it once there
 *   (capture.ts says what: an engineer captures, damages or mends it, a
 *   damaged vehicle docks at a service depot and stays docked while
 *   repair.ts mends it). A unit that stops short asks again up to
 *   `enterRetryLimit` times, then guards; so does one whose target died or
 *   no longer offers anything. Card 801: infantry entering a transport
 *   helicopter walk next to it and board once it has landed (boardTick in
 *   aircraft.ts). Card 901: a damaged ship entering its yard parks on a
 *   water cell beside it and guards there, and naval.ts mends it by
 *   adjacency (no docking). Card 902: infantry and vehicles entering a
 *   transport ship drive to the shore beside it and board
 *   (shipBoardTick in naval.ts). Entering anything else (spies) is a
 *   stub for card 1001: walk to the target, then guard.
 * - Unload (card 902): a transport ship sails to the cell and lets its
 *   passengers out onto the shore (shipUnloadTick in naval.ts); a
 *   transport helicopter's unload is card 801's, in aircraft.ts. Sleep
 *   does nothing at all.
 *
 * Card 902: every submarine runs its dive state (updateStealth in
 * naval.ts) before its mission, and damage brings it up (onDamaged).
 *
 * Aircraft (card 801) do not run this per-tick logic: aircraft.ts flies
 * them and reads their mission itself. Retaliation below still applies to
 * helicopters (never to jets).
 *
 * Target choice (best target) is in targeting.ts.
 *
 * Defenses (card 407, research/03 section 5 and research/02 section 4.1):
 * an armed structure carries a mission too and runs `defenseTick` instead
 * of the unit logic. It knows three missions: Guard (the default; any
 * other mission ordered on it is read as Guard), Attack (a player's order
 * on a target or cell) and Sleep (does nothing). It acts only while
 * finished (idle). It never moves, so it keeps a target only while that
 * target stays inside its weapon range and passes the targeting rules
 * (an Attack order may force fire), and drops it otherwise; an Attack with
 * nothing left becomes Guard. A guarding defense with no target scans on
 * the Guard mission's scan ticks (rules.json `missions.guard.scanTicks`,
 * 45: the original runs its buildings' Guard mission at the same rate),
 * phased by id like a unit, for the best target within its longest
 * weapon range (scanNearby: highest value over distance, so the closest
 * unless a farther one is worth more in proportion). A powered defense in
 * a low power house drops its target and finds none (canTargetActor),
 * then picks one up again on its first scan after power returns.
 *
 * Damage reactions (`onDamaged`, called by applyDamage):
 * - infantry get scared (fear, then prone; see updateFear),
 * - retaliation: a unit whose mission allows it turns on a non-allied
 *   attacker that is not a dog and that its primary weapon can hurt. An AI
 *   unit does so even out of range and chases (it first keeps a bigger
 *   current target half the time); a human player's unit only with the
 *   `playerReturnFire` flag, and then only when the attacker is in range.
 *   A defense (card 407) answers by the same rule, but only an attacker
 *   inside its weapon range, since it cannot chase,
 * - scatter: a unit that does not answer, has nothing to do and whose
 *   mission allows it steps to a free neighboring cell (AI units, or human
 *   ones with `playerScatter`). So grenades and blasts scatter the AI's
 *   idle infantry.
 */
import { cellCenterLepton, distance, facingFromDelta, idiv } from '../../core/fixed';
import { NO_ACTOR, type ActorId } from '../../core/ids';
import { rngRange } from '../../core/rng';
import { LOCO } from '../map/types';
import { MISSION } from '../rules/schema';
import type { Actor, Mission } from '../types';
import type { World } from '../world';
import { getActor } from '../world';
import { boardTick } from './aircraft';
import { armorOf } from './damage';
import { engineerEnter, enterAction } from './capture';
import { updateHarvest } from './harvest';
import { canEnter, haltMove, orderMove } from './movement';
import { isTransportShip, isVessel, shipBoardTick, shipUnloadTick, stealthDamaged, updateNavalRepair, updateStealth } from './naval';
import { dockAtDepot, updateService } from './repair';
import { nextToStructure, STRUCTURE_STATE } from './structures';
import { canAutoTarget, canTargetActor, isAlly, longestRange, scanMap, scanNearby, targetValue } from './targeting';
import { canHitTarget, chooseWeapon, clearTarget, weaponSlots } from './weapons';

const PERCENT = 100;

/** A mission component for a new unit. */
export function newMission(kind: number, home: number): Mission {
  return { kind, target: NO_ACTOR, cell: -1, home, goal: -1, wait: 0 };
}

/** Switches a unit to a mission with no target. `home` is the guard point (-1 for none). Any order undocks a unit from a depot (card 405). */
export function setMission(a: Actor, kind: number, home = -1): void {
  if (a.service) delete a.service;
  const m = a.mission;
  if (!m) {
    a.mission = newMission(kind, home);
    return;
  }
  m.kind = kind;
  clearTarget(m);
  m.home = home;
}

/** An ordered attack on an actor, or force fire on a cell (target 0). */
export function assignAttack(a: Actor, target: ActorId, cell: number): void {
  setMission(a, MISSION.attack);
  a.mission!.target = target;
  a.mission!.cell = cell;
}

/** True while the unit has a move under way: driving, or a goal it has not reached. */
export function isMoving(a: Actor): boolean {
  const m = a.mobile;
  return m !== undefined && (m.dest >= 0 || m.nextCell >= 0 || m.pathPending);
}

/** The cell a unit stands on, or the one it is stepping into. */
function standCell(a: Actor): number {
  const m = a.mobile;
  return m && m.nextCell >= 0 ? m.nextCell : a.pos!.cell;
}

/** True on the ticks this unit's mission scans: every scanTicks, phased by id. */
export function isScanTick(world: World, a: Actor): boolean {
  const rate = world.rules.missions[a.mission!.kind]?.scanTicks ?? 1;
  return (world.state.tick + a.id) % rate === 0;
}

function distanceToCell(world: World, cell: number, x: number, y: number): number {
  const w = world.state.map.w;
  const cx = cell % w;
  return distance(cellCenterLepton(cx) - x, cellCenterLepton(idiv(cell - cx, w)) - y);
}

/** Guard scan radius: the def's guard range, else the longest weapon range. */
export function guardRadius(world: World, a: Actor): number {
  const g = world.rules.unitById[a.defId]?.guardRangeLeptons ?? -1;
  return g >= 0 ? g : longestRange(world, a);
}

/** Area Guard radius around the guard point: twice the longest weapon range, capped, never below the guard radius. */
export function areaGuardRadius(world: World, a: Actor): number {
  const cap = world.rules.constants.areaGuardMaxLeptons;
  const twice = longestRange(world, a) * 2;
  const r = twice < cap ? twice : cap;
  const g = guardRadius(world, a);
  return r > g ? r : g;
}

// ---- Infantry fear (research/02 section 4.8) ----

/** A hit scares infantry: the first hit from an attacker to Scared (Panic for a fraidycat), later hits a little more. */
function frighten(world: World, v: Actor, fromAttacker: boolean): void {
  const f = v.infantry!;
  const k = world.rules.constants;
  if (fromAttacker && f.fear < k.fearScared) {
    f.fear = world.rules.unitById[v.defId]?.infantry?.fraidycat ? k.fearPanic : k.fearScared;
    return;
  }
  // More fear the more hurt it is: a quarter above yellow health, half above red, full at red.
  let more = k.fearAnxious;
  const h = v.health;
  if (h && h.hp * PERCENT > h.max * k.conditionRedPercent) more >>= 1;
  if (h && h.hp * PERCENT > h.max * k.conditionYellowPercent) more >>= 1;
  f.fear = f.fear + more < k.fearMax ? f.fear + more : k.fearMax;
}

/**
 * One tick of infantry morale: fear falls by 1; a prone soldier stands when
 * it drops below anxious, a standing one that is not moving lies down while
 * it is at or above anxious. Dogs never lie down.
 */
export function updateFear(world: World, a: Actor): void {
  const f = a.infantry;
  if (!f || f.fear <= 0) return;
  f.fear--;
  const anxious = world.rules.constants.fearAnxious;
  if (f.prone) {
    if (f.fear < anxious) f.prone = false;
  } else if (f.fear >= anxious && (a.pos?.height ?? 0) === 0 && !isMoving(a) && !world.rules.unitById[a.defId]?.infantry?.isCanine) {
    f.prone = true;
  }
}

/** An order from the player gets a prone soldier back on its feet (it may lie down again once it stops). */
export function standUp(a: Actor): void {
  if (a.infantry) a.infantry.prone = false;
}

// ---- Scatter ----

const STEP_X = [0, 1, 1, 1, 0, -1, -1, -1];
const STEP_Y = [-1, -1, 0, 1, 1, 1, 0, -1];

/**
 * Scatter: the unit steps into a free neighboring cell, starting from the
 * direction it leans (an infantry's spot away from the cell center, else
 * its facing) give or take two eighths at random, and trying the others
 * around the compass. It then guards where it lands. A unit mid-step, or
 * with no free neighbor, stays. Returns true when it moved.
 */
export function scatterUnit(world: World, a: Actor): boolean {
  const state = world.state;
  const map = state.map;
  const mob = a.mobile;
  const pos = a.pos;
  if (!mob || !pos || mob.nextCell >= 0 || pos.height > 0) return false;
  const w = map.w;
  const x = pos.cell % w;
  const y = idiv(pos.cell - x, w);
  const cx = cellCenterLepton(x);
  const cy = cellCenterLepton(y);
  const lean = pos.x !== cx || pos.y !== cy ? facingFromDelta(pos.x - cx, pos.y - cy) : (a.facing ?? 0);
  const start = (((lean + 16) >> 5) + rngRange(state.rng, -2, 2)) & 7;
  for (let i = 0; i < 8; i++) {
    const d = (start + i) & 7;
    const nx = x + STEP_X[d]!;
    const ny = y + STEP_Y[d]!;
    if (nx < 0 || ny < 0 || nx >= w || ny >= map.h) continue;
    const cell = ny * w + nx;
    if (canEnter(world, a, cell) !== 'ok') continue;
    setMission(a, MISSION.move);
    orderMove(world, a, cell);
    return true;
  }
  return false;
}

// ---- Retaliation (research/02 section 4.3) ----

/** May this unit turn on the one that hurt it? (The mission, the attacker and its weapon decide.) */
function mayRetaliate(world: World, v: Actor, source: Actor, ai: boolean): boolean {
  const rules = world.rules;
  const m = v.mission!;
  if (!rules.missions[m.kind]?.retaliate) return false;
  if (!ai && !rules.flags.playerReturnFire) return false;
  const def = rules.unitById[v.defId];
  if (!v.weapon || def?.locomotor === 'fixedwing') return false;
  // Card 407: a defense answers only while finished.
  if (!def && v.structure?.state !== STRUCTURE_STATE.idle) return false;
  if (isAlly(world.state, v.owner, source.owner)) return false;
  // Dogs must be fought through normal target scans.
  if (rules.unitById[source.defId]?.infantry?.isCanine) return false;
  const primary = weaponSlots(world, v)[0];
  if (!primary || primary.damage <= 0) return false;
  if ((rules.warheadById[primary.warhead]?.versus[armorOf(rules, source)] ?? 0) === 0) return false;
  if (!canHitTarget(world, primary, source, v)) return false;
  return canTargetActor(world, v, source);
}

function retaliate(world: World, v: Actor, source: Actor, ai: boolean): void {
  const state = world.state;
  const m = v.mission!;
  if (m.target === source.id) return;
  if (m.target !== NO_ACTOR && ai && rngRange(state.rng, 0, PERCENT - 1) < world.rules.constants.retaliateKeepTargetPercent) {
    // Half the time, an AI unit keeps a current target that is worth more.
    const current = getActor(state, m.target);
    if (current && targetValue(world, current) > targetValue(world, source)) return;
  }
  const pos = v.pos!;
  const d = distance(source.pos!.x - pos.x, source.pos!.y - pos.y);
  const w = chooseWeapon(world, v, source, d);
  const inRange = w !== null && d <= w.rangeLeptons;
  // A human player's unit answers only from where it is; a defense (card 407) can never chase.
  if (!inRange && (!ai || !v.mobile)) return;
  if (m.kind === MISSION.sticky || m.kind === MISSION.attack || inRange) {
    // Answer from here: Sticky never moves, an attacker just changes target.
    m.target = source.id;
    m.cell = -1;
    m.goal = -1;
    m.wait = 0;
    return;
  }
  // An AI unit drives to the attacker; it returns to its guard point afterwards.
  const home = m.home;
  assignAttack(v, source.id, -1);
  m.home = home;
}

/**
 * A unit took damage (from applyDamage, after the hit, the unit still
 * alive). `sourceId` is the actor that dealt it, null or 0 for none.
 */
export function onDamaged(world: World, v: Actor, sourceId: ActorId | null): void {
  const state = world.state;
  const src = sourceId === null || sourceId === NO_ACTOR ? undefined : getActor(state, sourceId);
  const source = src && !src.dead && src.pos && !src.projectile ? src : undefined;
  // Card 902: damage brings a submarine up (naval.ts).
  if (v.stealth) stealthDamaged(world, v);
  // Card 404: a harvester never flees by itself; the AI hears about it.
  if (v.harvester) world.events.push({ kind: 'harvesterAttacked', tick: state.tick, id: v.id, owner: v.owner, attacker: source?.id ?? NO_ACTOR });
  if (v.infantry) frighten(world, v, source !== undefined);
  const m = v.mission;
  if (!m || !v.pos) return;
  const rules = world.rules;
  const ai = state.players[v.owner]?.ai === true;
  if (source && mayRetaliate(world, v, source, ai)) {
    retaliate(world, v, source, ai);
    return;
  }
  const kind = rules.unitById[v.defId]?.kind;
  const idle = m.target === NO_ACTOR && m.cell < 0 && !isMoving(v);
  if (idle && rules.missions[m.kind]?.scatter && (kind === 'infantry' || kind === 'vehicle') && (ai || rules.flags.playerScatter)) {
    scatterUnit(world, v);
  }
}

// ---- The per-tick mission logic ----

/** Missions whose target is something to shoot, checked against canTarget every tick. */
function shoots(kind: number): boolean {
  return kind === MISSION.guard || kind === MISSION.areaGuard || kind === MISSION.hunt || kind === MISSION.attack || kind === MISSION.sticky;
}

/** Walks a guarding unit back to its guard point; one that cannot get all the way adopts where it stopped. */
function returnHome(world: World, a: Actor, m: Mission): void {
  if (!a.mobile || m.home < 0 || a.pos!.cell === m.home || isMoving(a)) return;
  if (m.goal === m.home) {
    m.home = a.pos!.cell;
    m.goal = -1;
    return;
  }
  orderMove(world, a, m.home);
  m.goal = m.home;
}

/** Guard, Area Guard and Sticky: keep or drop the target, scan for one, walk home. */
function guardTick(world: World, a: Actor, m: Mission): void {
  const pos = a.pos!;
  const sticky = m.kind === MISSION.sticky;
  const area = m.kind === MISSION.areaGuard;
  if (m.home < 0) m.home = standCell(a);
  const homeDistance = (x: number, y: number): number => distanceToCell(world, m.home, x, y);
  if (m.target !== NO_ACTOR) {
    const t = getActor(world.state, m.target)!;
    const d = distance(t.pos!.x - pos.x, t.pos!.y - pos.y);
    let drop: boolean;
    if (sticky) {
      const w = chooseWeapon(world, a, t, d);
      drop = !w || d > w.rangeLeptons;
    } else {
      const leash = area ? areaGuardRadius(world, a) : guardRadius(world, a) + world.rules.constants.guardLeashSlackLeptons;
      drop = homeDistance(t.pos!.x, t.pos!.y) > leash;
    }
    if (drop) {
      clearTarget(m);
      haltMove(a);
    }
  }
  if (m.target === NO_ACTOR && a.weapon && isScanTick(world, a)) {
    let id: ActorId;
    if (area) {
      const hx = cellCenterLepton(m.home % world.state.map.w);
      const hy = cellCenterLepton(idiv(m.home - (m.home % world.state.map.w), world.state.map.w));
      id = scanNearby(world, a, hx, hy, areaGuardRadius(world, a), false);
    } else id = scanNearby(world, a, pos.x, pos.y, sticky ? longestRange(world, a) : guardRadius(world, a), true);
    if (id !== NO_ACTOR) {
      clearTarget(m);
      m.target = id;
    }
  }
  if (m.target === NO_ACTOR && !sticky) returnHome(world, a, m);
}

/** Ends an attack: guard at the old guard point (walking back), or where the unit stands. */
function endAttack(a: Actor, m: Mission): void {
  const home = m.home;
  haltMove(a);
  setMission(a, MISSION.guard, home >= 0 ? home : standCell(a));
}

/**
 * Enter (card 405 for structures, see the file header). `goal` is the cell
 * last asked for, `wait` the retries spent.
 */
function enterTick(world: World, a: Actor, m: Mission): void {
  if (a.service) {
    // Docked at a depot: repair.ts mends it and lets it go.
    updateService(world, a);
    return;
  }
  const t = m.target === NO_ACTOR ? undefined : getActor(world.state, m.target);
  if (!t?.pos || t.dead || !a.mobile) {
    setMission(a, MISSION.guard, standCell(a));
    return;
  }
  if (t.structure) {
    enterStructureTick(world, a, m, t);
    return;
  }
  // Card 902: board a transport ship from the shore beside it (naval.ts).
  if (isTransportShip(world, t)) {
    shipBoardTick(world, a, m, t);
    return;
  }
  // Card 801: board a transport (walk next to it, wait for it to land, step aboard).
  if (t.cargo) {
    boardTick(world, a, m, t);
    return;
  }
  // Stub until card 1001: walk to the target, then guard.
  if (isMoving(a)) return;
  if (m.goal === t.pos.cell || a.pos!.cell === t.pos.cell) {
    setMission(a, MISSION.guard, standCell(a));
    return;
  }
  orderMove(world, a, t.pos.cell);
  m.goal = t.pos.cell;
}

/** Enter against a structure: walk next to it, then capture, damage, mend or dock. */
function enterStructureTick(world: World, a: Actor, m: Mission, t: Actor): void {
  const action = enterAction(world, a, t);
  if (action === 'none') {
    haltMove(a);
    setMission(a, MISSION.guard, standCell(a));
    return;
  }
  if (isMoving(a)) return;
  const state = world.state;
  if (nextToStructure(state, world.rules, a.pos!.cell, t)) {
    if (action === 'depot') {
      // Card 901: a ship parks beside its yard and guards there; naval.ts mends it by adjacency.
      if (isVessel(world, a)) {
        setMission(a, MISSION.guard, standCell(a));
        return;
      }
      // One unit per depot: wait beside it while another is docked.
      dockAtDepot(world, a, t);
      return;
    }
    engineerEnter(world, a, t);
    return;
  }
  if (m.goal >= 0) {
    if (m.wait >= world.rules.constants.enterRetryLimit) {
      setMission(a, MISSION.guard, standCell(a));
      return;
    }
    m.wait++;
  }
  // The structure's own cell is solid; the path planner takes the nearest reachable cell instead.
  orderMove(world, a, t.pos!.cell);
  m.goal = t.pos!.cell;
}

/** Is the target inside the range of the weapon the shooter would use on it? */
function inWeaponRange(world: World, a: Actor, t: Actor): boolean {
  const d = distance(t.pos!.x - a.pos!.x, t.pos!.y - a.pos!.y);
  const w = chooseWeapon(world, a, t, d);
  return w !== null && d <= w.rangeLeptons;
}

/** Card 407: one tick of an armed structure's mission (see the file header). */
function defenseTick(world: World, a: Actor, m: Mission): void {
  const pos = a.pos!;
  if (a.structure!.state !== STRUCTURE_STATE.idle || m.kind === MISSION.sleep) {
    clearTarget(m);
    return;
  }
  if (m.kind !== MISSION.attack && m.kind !== MISSION.guard) {
    m.kind = MISSION.guard;
    m.home = pos.cell;
  }
  if (m.target !== NO_ACTOR) {
    const t = getActor(world.state, m.target);
    const ok = t !== undefined && (m.kind === MISSION.attack ? canTargetActor(world, a, t, true) : canAutoTarget(world, a, t)) && inWeaponRange(world, a, t);
    if (!ok) clearTarget(m);
  } else if (m.cell >= 0) {
    // Force fire on a cell: kept while a weapon that can hit the ground reaches it.
    const w = chooseWeapon(world, a, undefined, 0);
    if (!w || distanceToCell(world, m.cell, pos.x, pos.y) > w.rangeLeptons) clearTarget(m);
  }
  if (m.kind === MISSION.attack && m.target === NO_ACTOR && m.cell < 0) {
    m.kind = MISSION.guard;
    m.home = pos.cell;
  }
  if (m.kind === MISSION.guard && m.target === NO_ACTOR && a.weapon && isScanTick(world, a)) {
    const id = scanNearby(world, a, pos.x, pos.y, longestRange(world, a), true);
    if (id !== NO_ACTOR) m.target = id;
  }
}

/**
 * One tick of a unit's mission, before its weapon and its movement: infantry
 * fear, then dropping a target it may no longer shoot, then the mission's
 * own logic. An armed structure runs defenseTick instead (card 407).
 */
export function updateMission(world: World, a: Actor): void {
  if (a.infantry) updateFear(world, a);
  const m = a.mission;
  const pos = a.pos;
  if (!m || !pos) return;
  if (a.structure) {
    defenseTick(world, a, m);
    return;
  }
  // Card 901: a ship standing beside its yard is mended (naval.ts).
  if (a.mobile?.loco === LOCO.float) {
    updateNavalRepair(world, a);
    // Card 902: a submarine's dive state (naval.ts).
    updateStealth(world, a);
  }
  if (m.target !== NO_ACTOR && shoots(m.kind)) {
    const t = getActor(world.state, m.target);
    // An ordered attack may be force fire (an ally, a spy); anything picked by the unit must pass the auto-acquire rules.
    const ok = t !== undefined && (m.kind === MISSION.attack ? canTargetActor(world, a, t, true) : canAutoTarget(world, a, t));
    if (!ok) {
      clearTarget(m);
      if (m.kind !== MISSION.attack) haltMove(a);
    }
  }
  switch (m.kind) {
    case MISSION.move:
      if (!isMoving(a)) setMission(a, MISSION.guard, pos.cell);
      return;
    case MISSION.attack:
      if (m.target === NO_ACTOR && m.cell < 0) endAttack(a, m);
      return;
    case MISSION.guard:
    case MISSION.areaGuard:
    case MISSION.sticky:
      guardTick(world, a, m);
      return;
    case MISSION.hunt:
      if (m.target === NO_ACTOR && a.weapon && isScanTick(world, a)) {
        const id = scanMap(world, a);
        if (id !== NO_ACTOR) m.target = id;
      }
      return;
    case MISSION.enter:
      enterTick(world, a, m);
      return;
    case MISSION.unload:
      // Card 902: a transport ship unloads onto the shore; nothing else unloads here.
      if (isTransportShip(world, a)) shipUnloadTick(world, a, m);
      else setMission(a, MISSION.guard, standCell(a));
      return;
    case MISSION.harvest:
      updateHarvest(world, a);
      return;
    default:
      // Sleep does nothing.
      return;
  }
}
