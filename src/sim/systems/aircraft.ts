/**
 * Aircraft (card 801), written from research/08 sections 1 and 2, its
 * section 7 items 1 to 7 and 11, and "What this means" items 1 to 3.
 *
 * Every aircraft carries an `air` component and runs `updateAircraft`
 * instead of the ground unit's mission, weapon and movement systems (tick.ts
 * routes it). Its mission component still says what it was told (Attack,
 * Hunt, Guard, Move, Unload, Sleep) and the targeting rules are the same
 * functions every unit uses (canTargetActor, chooseWeapon, fireWeapon). Air
 * units ignore terrain and occupancy: they fly straight over anything (the
 * map's `wing` zone covers the whole grid), hold no cell while flying, and
 * stay inside the map grid. A landed aircraft holds its pad (pads.ts) or,
 * on open ground, its cell (vehicleAt, `AirState.lz`).
 *
 * Height (`pos.height`) is what the rest of the sim reads: above 0 the
 * aircraft is in the air layer (only weapons that can hit air reach it, it
 * takes half damage, explosions on the ground miss it); at 0 it is an
 * ordinary ground target.
 *
 * Flight states: landed, takingOff (climbs `aircraftClimbLeptonsPerTick`
 * a tick to its flight level, `air.cruiseHeightLeptons`, 256), flying,
 * landing (descends at the same rate over its touchdown point). So a take
 * off or a landing is a short timer of 8 ticks.
 *
 * Two locomotors:
 *
 * Rotor (helicopters). Steers straight toward a point at its speed, turning
 * its body toward it as it goes, and stops on the point: it can hover. A
 * move order flies there and hovers (a transport lands there instead, on
 * the nearest open ground). Attacking, it flies until it is
 * `rotorStandoffLeptons` inside its weapon's range, then hovers, turns to
 * face the target and fires whenever the weapon is ready: it attacks only
 * while stationary. When the target dies or its ammo runs out it heads
 * home: to its pad, else to the next free pad (assigning it), else it
 * waits in line at the nearest pad and lands on open ground near it, else
 * it lands near the nearest friendly structure, a pad type counted four
 * times closer (the original's Good_LZ). A landing spot is the nearest
 * cell within `landingZoneScanCells` (16) that a tracked vehicle could
 * stand on with no unit in it.
 *
 * Fixed wing (jets). Never stops while off its airfield: every tick it turns
 * toward where it is going by at most its ROT and flies forward at full
 * speed, so it flies a pursuit curve. When the point lies inside its turning
 * circle and well off its nose it flies straight on until it can turn in,
 * so it loops round rather than circling forever. It has no plain move
 * order. Attacking, it fires whenever its nose is within `jetFireAlignFacing`
 * of the target and the target is in range: a homing weapon locks the
 * target, any other weapon aims straight ahead at its range less
 * `jetStrafeShortLeptons` (2 cells), the strafing run. A player's attack
 * order is one pass: once the pass is over it turns back to its airfield;
 * on Hunt it keeps making passes until the ammo is gone. With no target it
 * flies home and lands on its airfield; with no free airfield it waits in
 * line and circles over the nearest one, or circles where it is when there
 * is none. A jet that touches the ground anywhere but on its own airfield
 * is destroyed (its airfield died under it as it landed).
 *
 * Taking off: a landed aircraft takes off for an attack only with full
 * ammo while on its pad (the original's take-off rule), with any ammo
 * elsewhere; a helicopter also for a move, and to fly to a pad it has
 * been given. An aircraft whose pad stops serving it (destroyed, sold,
 * captured) while it is parked there takes off and looks for another.
 *
 * Auto-acquire: aircraft never pick targets by themselves on Guard; on Hunt
 * (the AI's mission) they scan the whole map, but only when they could take
 * off for it (so a hunter reloads fully before it goes again). A rotor
 * craft may still answer fire (card 303 retaliation; never a jet).
 *
 * Transport helicopter (research/08 section 2.7): infantry board it when it
 * is landed (the Enter mission walks them next to it, boardTick), up to
 * its def's `cargo.capacity`. It carries them in `cargo`, in boarding
 * order; a carried unit has no position (`carrier` names the transport) and
 * takes no part in play. Unload lands it (at the given cell, else where it
 * is) and lets one passenger out every `transportUnloadTicks` onto the
 * nearest free cell around it, first aboard first out. Passengers die with
 * the transport (death.ts).
 *
 * Out of scope here (later cards): the helicopter's map-edge entry when
 * its pad is busy (ours starts over the pad and waits in line), the
 * paradrop of cargo on an attack order, aircraft repair at the service
 * depot. Card 802's loaner aircraft (spy plane, cargo plane) carry a
 * `loaner` component and fly by src/sim/systems/loaners.ts instead.
 */
import { cellCenterLepton, clamp, distance, facingDelta, facingFromDelta, facingStep, iabs, idiv, leptonToCell, LEPTONS_PER_CELL, turnToward } from '../../core/fixed';
import { NO_ACTOR } from '../../core/ids';
import { INFANTRY_SPOTS, spotLeptonX, spotLeptonY } from '../map/cells';
import { isPassable } from '../map/zones';
import { nearestCell } from '../path/groupDest';
import type { UnitRules } from '../rules/load';
import { MISSION } from '../rules/schema';
import { bucketAdd, bucketMove, bucketRemove } from '../spatial';
import type { Actor, AirState, Mission } from '../types';
import type { World } from '../world';
import { getActor } from '../world';
import { killActor } from './death';
import { isMoving, isScanTick, setMission } from './missions';
import { orderMove } from './movement';
import { assignPad, joinQueue, leaveQueue, nearestPad, padServes, reloadOnPad } from './pads';
import { landingCellClear, spawnSpot } from './spawn';
import { nextToStructure } from './structures';
import { canAutoTarget, canTargetActor, scanMap } from './targeting';
import { chooseWeapon, clearTarget, fireWeapon } from './weapons';

/** Flight states (`AirState.state`). */
export const AIR_STATE = { landed: 0, takingOff: 1, flying: 2, landing: 3 } as const;

/**
 * What an aircraft does when it is not attacking (`AirState.task`): idle
 * (a helicopter hovers or stays down, a jet heads home), move (fly to the
 * point, helicopters only), home (to its pad to land, see the file header),
 * land (on open ground near the point) and unload (land near the point and
 * let the passengers out).
 */
export const AIR_TASK = { idle: 0, move: 1, home: 2, land: 3, unload: 4 } as const;

/** Structure state idle (STRUCTURE_STATE in structures.ts). */
const STRUCTURE_IDLE = 2;
/** A jet lands once it is this close to its airfield's center (it flies too fast to hit the point exactly). */
const JET_LANDING_SNAP = LEPTONS_PER_CELL >> 1;
/** Facing units off the nose beyond which a point inside the turning circle is passed rather than turned into. */
const JET_TURN_IN_LIMIT = 64;
/** Radius of a circle flown at 1 lepton per tick turning 1 facing unit per tick: 256 / 2 pi, rounded. */
const TURN_RADIUS_PER_SPEED = 41;
/** A jet waiting for an airfield circles once it is this close to it; farther out it flies toward it. */
const HOLDING_RADIUS = 3 * LEPTONS_PER_CELL;

/** A flight component for a new aircraft. */
export function newAirState(state: number, lz: number, x: number, y: number): AirState {
  return { state, task: AIR_TASK.idle, tx: x, ty: y, pad: NO_ACTOR, queue: NO_ACTOR, lz, timer: 0 };
}

/** True for a fixed-wing def. */
export function isFixedWing(def: UnitRules | undefined): boolean {
  return def?.locomotor === 'fixedwing';
}

function cruiseHeight(def: UnitRules): number {
  return def.air?.cruiseHeightLeptons ?? LEPTONS_PER_CELL;
}

/** The lepton center of a cell. */
function cellCenter(w: number, cell: number): { x: number; y: number } {
  const x = cell % w;
  return { x: cellCenterLepton(x), y: cellCenterLepton((cell - x) / w) };
}

/** Moves an aircraft to a lepton point inside the map grid, keeping its cell and bucket in step. Card 802's loaners use it too. */
export function setPoint(world: World, a: Actor, x: number, y: number): void {
  const state = world.state;
  const map = state.map;
  const pos = a.pos!;
  pos.x = clamp(x, 0, map.w * LEPTONS_PER_CELL - 1);
  pos.y = clamp(y, 0, map.h * LEPTONS_PER_CELL - 1);
  const cell = leptonToCell(pos.y) * map.w + leptonToCell(pos.x);
  if (cell !== pos.cell) {
    bucketMove(state, a.id, pos.cell, cell);
    pos.cell = cell;
  }
}

/** The nearest open ground to land on around a lepton point, -1 when none within landingZoneScanCells. */
export function findLandingCell(world: World, a: Actor, x: number, y: number): number {
  const map = world.state.map;
  const cx = clamp(leptonToCell(x), 0, map.w - 1);
  const cy = clamp(leptonToCell(y), 0, map.h - 1);
  return nearestCell(map, cy * map.w + cx, world.rules.constants.landingZoneScanCells, (c) => landingCellClear(world, c, a.id));
}

/**
 * Where a helicopter with no pad lands: next to the nearest own finished
 * structure, the def's pad type counted four times closer; its own
 * position when it owns none.
 */
function goodLandingPoint(world: World, a: Actor, def: UnitRules): { x: number; y: number } {
  const pos = a.pos!;
  const padType = def.air?.padType;
  let best: Actor | undefined;
  let bestD = 0;
  for (const s of world.state.actors) {
    if (!s.structure || s.dead || s.owner !== a.owner || !s.pos || s.structure.state !== STRUCTURE_IDLE) continue;
    let d = distance(s.pos.x - pos.x, s.pos.y - pos.y);
    if (s.defId === padType) d >>= 2;
    if (!best || d < bestD) {
      best = s;
      bestD = d;
    }
  }
  return best ? { x: best.pos!.x, y: best.pos!.y } : { x: pos.x, y: pos.y };
}

/** Lifts off: a landed aircraft lets go of its ground cell and starts climbing. */
function takeOff(world: World, a: Actor, air: AirState): void {
  air.state = AIR_STATE.takingOff;
  if (air.lz >= 0) {
    if (world.state.vehicleAt[air.lz] === a.id) world.state.vehicleAt[air.lz] = NO_ACTOR;
    air.lz = -1;
  }
}

/** Starts the descent over a point: a pad's center (lz -1) or a ground cell, which it claims now. */
function startLanding(world: World, a: Actor, air: AirState, x: number, y: number, lz: number): void {
  setPoint(world, a, x, y);
  air.state = AIR_STATE.landing;
  air.lz = lz;
  if (lz >= 0) world.state.vehicleAt[lz] = a.id;
}

/** Helicopter steering: turn toward the point and fly straight at it, stopping on it. True on arrival. */
function flyToward(world: World, a: Actor, def: UnitRules, x: number, y: number, speed: number): boolean {
  const pos = a.pos!;
  const dx = x - pos.x;
  const dy = y - pos.y;
  const d = distance(dx, dy);
  if (d > 0) a.facing = turnToward(a.facing ?? 0, facingFromDelta(dx, dy), def.turnRate);
  if (d <= speed) {
    setPoint(world, a, x, y);
    return true;
  }
  setPoint(world, a, pos.x + idiv(dx * speed, d), pos.y + idiv(dy * speed, d));
  return false;
}

/**
 * Jet steering: turn toward the point (or fly straight on when it lies inside the turning circle, off the nose), then fly forward.
 * Card 802's loaner aircraft fly in with it.
 */
export function jetSteer(world: World, a: Actor, def: UnitRules, x: number, y: number): void {
  const pos = a.pos!;
  const facing = a.facing ?? 0;
  const want = facingFromDelta(x - pos.x, y - pos.y);
  const d = distance(x - pos.x, y - pos.y);
  const radius = idiv(def.maxSpeed * TURN_RADIUS_PER_SPEED, def.turnRate > 0 ? def.turnRate : 1);
  if (!(d < radius * 2 && iabs(facingDelta(facing, want)) > JET_TURN_IN_LIMIT)) a.facing = turnToward(facing, want, def.turnRate);
  jetForward(world, a, def);
}

/** One tick of straight flight along the facing at full speed. */
export function jetForward(world: World, a: Actor, def: UnitRules): void {
  const s = facingStep(a.facing ?? 0, def.maxSpeed);
  setPoint(world, a, a.pos!.x + s.dx, a.pos!.y + s.dy);
}

/** Missions whose target is something to shoot. */
function shoots(kind: number): boolean {
  return kind === MISSION.attack || kind === MISSION.hunt || kind === MISSION.guard || kind === MISSION.areaGuard || kind === MISSION.sticky;
}

/** The mission names a target actor or cell to shoot. */
function attacking(m: Mission): boolean {
  return shoots(m.kind) && (m.target !== NO_ACTOR || m.cell >= 0);
}

/**
 * May a landed aircraft take off to attack? On its pad only with full
 * ammo (it reloads first); anywhere else with any ammo left.
 */
function mayTakeOff(a: Actor, def: UnitRules, air: AirState): boolean {
  const w = a.weapon;
  if (!w || w.ammo === 0) return false;
  if (air.state !== AIR_STATE.landed || air.lz >= 0 || w.ammo < 0) return true;
  return w.ammo >= def.ammo;
}

/** The sortie is over: drop the target and head home (a hunter stays on Hunt and goes again once reloaded). */
function endSortie(a: Actor, m: Mission, air: AirState): void {
  clearTarget(m);
  if (m.kind !== MISSION.hunt) setMission(a, MISSION.guard);
  air.task = AIR_TASK.home;
  air.timer = 0;
}

/** Where a mission's target is, or null when it names nothing that exists. */
function aimOf(world: World, m: Mission): { target: Actor | undefined; x: number; y: number } | null {
  if (m.target !== NO_ACTOR) {
    const t = getActor(world.state, m.target);
    if (!t?.pos || t.dead) return null;
    return { target: t, x: t.pos.x, y: t.pos.y };
  }
  if (m.cell < 0) return null;
  return { target: undefined, ...cellCenter(world.state.map.w, m.cell) };
}

/** The pad an aircraft holds, when it still serves it. */
function ownPad(world: World, a: Actor, air: AirState): Actor | undefined {
  if (air.pad === NO_ACTOR) return undefined;
  const pad = getActor(world.state, air.pad);
  return padServes(world, pad, a) && pad.pad!.dock === a.id ? pad : undefined;
}

/** The pad whose line the aircraft already stands in (it keeps its place rather than switch to a nearer one). */
function queuedPad(world: World, a: Actor, air: AirState): Actor | undefined {
  if (air.queue === NO_ACTOR) return undefined;
  const q = getActor(world.state, air.queue);
  return padServes(world, q, a) ? q : undefined;
}

/** Drops a pad or queue place that no longer holds (the pad side tidies itself in pads.ts). */
function checkPads(world: World, a: Actor, air: AirState): void {
  if (air.pad !== NO_ACTOR && !ownPad(world, a, air)) air.pad = NO_ACTOR;
  if (air.queue !== NO_ACTOR) {
    const q = getActor(world.state, air.queue);
    if (air.pad !== NO_ACTOR || !padServes(world, q, a) || !q.pad!.queue.includes(a.id)) leaveQueue(world, a);
  }
}

/**
 * One tick of an aircraft (see the file header): pads, timers, the
 * mission's target, then the flight state.
 */
export function updateAircraft(world: World, a: Actor): void {
  const air = a.air;
  const pos = a.pos;
  const m = a.mission;
  const def = world.rules.unitById[a.defId];
  if (!air || !pos || !m || !def) return;
  checkPads(world, a, air);
  const w = a.weapon;
  if (w && w.rearm > 0) w.rearm--;
  if (m.target !== NO_ACTOR && shoots(m.kind)) {
    const t = getActor(world.state, m.target);
    const ok = t !== undefined && (m.kind === MISSION.attack ? canTargetActor(world, a, t, true) : canAutoTarget(world, a, t));
    if (!ok) clearTarget(m);
  }
  if (m.kind === MISSION.hunt && m.target === NO_ACTOR && m.cell < 0 && mayTakeOff(a, def, air) && isScanTick(world, a)) {
    const id = scanMap(world, a);
    if (id !== NO_ACTOR) m.target = id;
  }
  if (attacking(m)) {
    if (!w || w.ammo === 0) endSortie(a, m, air);
  } else if (m.kind === MISSION.attack) endSortie(a, m, air);
  switch (air.state) {
    case AIR_STATE.landed:
      landedTick(world, a, air, def, m);
      return;
    case AIR_STATE.takingOff:
      pos.height += world.rules.constants.aircraftClimbLeptonsPerTick;
      if (pos.height >= cruiseHeight(def)) {
        pos.height = cruiseHeight(def);
        air.state = AIR_STATE.flying;
      }
      return;
    case AIR_STATE.landing:
      landingTick(world, a, air, def);
      return;
    default:
      if (isFixedWing(def)) jetTick(world, a, air, def, m);
      else rotorTick(world, a, air, def, m);
  }
}

function landedTick(world: World, a: Actor, air: AirState, def: UnitRules, m: Mission): void {
  const onPad = air.lz < 0;
  if (onPad) {
    const pad = ownPad(world, a, air);
    if (!pad) {
      // Its pad was destroyed, sold or captured under it: up, and find another (or land on the ground).
      takeOff(world, a, air);
      if (air.task !== AIR_TASK.unload) air.task = AIR_TASK.home;
      return;
    }
    reloadOnPad(world, a);
  }
  if (air.task === AIR_TASK.unload) {
    unloadTick(world, a, air, m);
    return;
  }
  if (attacking(m)) {
    if (mayTakeOff(a, def, air)) takeOff(world, a, air);
    return;
  }
  switch (air.task) {
    case AIR_TASK.move:
      if (isFixedWing(def)) air.task = AIR_TASK.idle;
      else takeOff(world, a, air);
      return;
    case AIR_TASK.home:
      if (onPad) {
        air.task = AIR_TASK.idle;
        return;
      }
      if (air.pad === NO_ACTOR) {
        const free = def.rearmAt.length > 0 ? nearestPad(world, a, a.pos!.x, a.pos!.y, true) : undefined;
        if (free) assignPad(world, a, free);
      }
      // Down on the ground: go when a pad has been given (pads.ts hands it over), else wait here.
      if (air.pad !== NO_ACTOR) takeOff(world, a, air);
      else air.task = AIR_TASK.idle;
      return;
    case AIR_TASK.land:
      air.task = AIR_TASK.idle;
      return;
    default:
      return;
  }
}

function landingTick(world: World, a: Actor, air: AirState, def: UnitRules): void {
  const pos = a.pos!;
  const jet = isFixedWing(def);
  if (air.lz < 0 && !jet && !ownPad(world, a, air)) {
    // The pad went while it came down: climb back up and look again.
    air.state = AIR_STATE.takingOff;
    air.task = AIR_TASK.home;
    return;
  }
  pos.height -= world.rules.constants.aircraftClimbLeptonsPerTick;
  if (pos.height > 0) return;
  pos.height = 0;
  air.state = AIR_STATE.landed;
  if (jet && (air.lz >= 0 || !ownPad(world, a, air))) {
    // A fixed-wing aircraft that touches the ground anywhere but its own airfield is destroyed.
    killActor(world, a, NO_ACTOR, null);
    return;
  }
  if (air.task === AIR_TASK.home || air.task === AIR_TASK.land) air.task = AIR_TASK.idle;
}

// ---- Helicopters ----

function rotorTick(world: World, a: Actor, air: AirState, def: UnitRules, m: Mission): void {
  if (attacking(m)) {
    rotorAttack(world, a, def, m);
    return;
  }
  switch (air.task) {
    case AIR_TASK.move:
      if (flyToward(world, a, def, air.tx, air.ty, def.maxSpeed)) {
        // A transport sets down where it was sent; a gunship hovers there.
        air.task = def.cargo ? AIR_TASK.land : AIR_TASK.idle;
        if (m.kind === MISSION.move) setMission(a, MISSION.guard);
      }
      return;
    case AIR_TASK.home:
      rotorHome(world, a, air, def);
      return;
    case AIR_TASK.land:
    case AIR_TASK.unload: {
      const lz = findLandingCell(world, a, air.tx, air.ty);
      if (lz < 0) {
        // Nowhere to set down near there: hover.
        if (air.task === AIR_TASK.land) air.task = AIR_TASK.idle;
        return;
      }
      const c = cellCenter(world.state.map.w, lz);
      if (flyToward(world, a, def, c.x, c.y, def.maxSpeed)) startLanding(world, a, air, c.x, c.y, lz);
      return;
    }
    default:
      // Idle: hover where it is.
      return;
  }
}

/** A helicopter heading home: its pad, a free pad, a place in line, or open ground near a friendly structure. */
function rotorHome(world: World, a: Actor, air: AirState, def: UnitRules): void {
  const pos = a.pos!;
  let pad = ownPad(world, a, air);
  if (!pad && def.rearmAt.length > 0) {
    pad = nearestPad(world, a, pos.x, pos.y, true);
    if (pad) assignPad(world, a, pad);
  }
  if (pad) {
    if (flyToward(world, a, def, pad.pos!.x, pad.pos!.y, def.maxSpeed)) startLanding(world, a, air, pad.pos!.x, pad.pos!.y, -1);
    return;
  }
  const line = def.rearmAt.length > 0 ? (queuedPad(world, a, air) ?? nearestPad(world, a, pos.x, pos.y, false)) : undefined;
  if (line) joinQueue(world, a, line);
  const near = line ? { x: line.pos!.x, y: line.pos!.y } : goodLandingPoint(world, a, def);
  const lz = findLandingCell(world, a, near.x, near.y);
  if (lz < 0) return;
  const c = cellCenter(world.state.map.w, lz);
  if (flyToward(world, a, def, c.x, c.y, def.maxSpeed)) startLanding(world, a, air, c.x, c.y, lz);
}

/** Helicopter attack: close to range, then hover, face the target and fire when ready. */
function rotorAttack(world: World, a: Actor, def: UnitRules, m: Mission): void {
  const pos = a.pos!;
  const aim = aimOf(world, m);
  if (!aim) {
    clearTarget(m);
    return;
  }
  const dist = distance(aim.x - pos.x, aim.y - pos.y);
  const wpn = chooseWeapon(world, a, aim.target, dist);
  if (!wpn) {
    clearTarget(m);
    return;
  }
  if (dist > wpn.rangeLeptons) {
    const stop = wpn.rangeLeptons > world.rules.constants.rotorStandoffLeptons ? wpn.rangeLeptons - world.rules.constants.rotorStandoffLeptons : 0;
    const step = dist - stop < def.maxSpeed ? dist - stop : def.maxSpeed;
    flyToward(world, a, def, aim.x, aim.y, step);
    return;
  }
  const want = facingFromDelta(aim.x - pos.x, aim.y - pos.y);
  a.facing = turnToward(a.facing ?? 0, want, def.turnRate);
  const w = a.weapon!;
  if (a.facing !== want || w.rearm > 0 || w.ammo === 0) return;
  fireWeapon(world, a, wpn, aim.target, aim.x, aim.y);
}

// ---- Jets ----

function jetTick(world: World, a: Actor, air: AirState, def: UnitRules, m: Mission): void {
  if (attacking(m)) {
    jetAttack(world, a, air, def, m);
    return;
  }
  air.timer = 0;
  const pos = a.pos!;
  let pad = ownPad(world, a, air);
  if (!pad) {
    pad = nearestPad(world, a, pos.x, pos.y, true);
    if (pad) assignPad(world, a, pad);
  }
  if (pad) {
    const px = pad.pos!.x;
    const py = pad.pos!.y;
    if (distance(px - pos.x, py - pos.y) <= JET_LANDING_SNAP) {
      startLanding(world, a, air, px, py, -1);
      return;
    }
    jetSteer(world, a, def, px, py);
    return;
  }
  // No free airfield: wait in line circling over the nearest one, or circle where it is.
  const line = queuedPad(world, a, air) ?? nearestPad(world, a, pos.x, pos.y, false);
  if (line) {
    joinQueue(world, a, line);
    if (distance(line.pos!.x - pos.x, line.pos!.y - pos.y) > HOLDING_RADIUS) {
      jetSteer(world, a, def, line.pos!.x, line.pos!.y);
      return;
    }
  }
  a.facing = ((a.facing ?? 0) + def.turnRate) & 0xff;
  jetForward(world, a, def);
}

/** A strafing pass: pursue the target, fire while lined up and in range; a player's attack ends after one pass. */
function jetAttack(world: World, a: Actor, air: AirState, def: UnitRules, m: Mission): void {
  const aim = aimOf(world, m);
  if (!aim) {
    clearTarget(m);
    return;
  }
  const pos = a.pos!;
  const wpn = chooseWeapon(world, a, aim.target, distance(aim.x - pos.x, aim.y - pos.y));
  if (!wpn) {
    clearTarget(m);
    return;
  }
  jetSteer(world, a, def, aim.x, aim.y);
  const k = world.rules.constants;
  const dist = distance(aim.x - pos.x, aim.y - pos.y);
  const off = facingDelta(a.facing ?? 0, facingFromDelta(aim.x - pos.x, aim.y - pos.y));
  if (iabs(off) <= k.jetFireAlignFacing && dist <= wpn.rangeLeptons) {
    const w = a.weapon!;
    if (w.rearm > 0 || w.ammo === 0) return;
    const homing = (world.rules.projectileById[wpn.projectile]?.homingRot ?? 0) > 0;
    if (homing || !aim.target) fireWeapon(world, a, wpn, aim.target, aim.x, aim.y);
    else {
      const ahead = wpn.rangeLeptons > k.jetStrafeShortLeptons ? wpn.rangeLeptons - k.jetStrafeShortLeptons : 0;
      const s = facingStep(a.facing ?? 0, ahead);
      fireWeapon(world, a, wpn, undefined, pos.x + s.dx, pos.y + s.dy);
    }
    air.timer++;
    return;
  }
  if (air.timer > 0) {
    // The pass is over. A player's attack order is one pass; a hunter loops round for another.
    air.timer = 0;
    if (m.kind === MISSION.attack) endSortie(a, m, air);
  }
}

// ---- Transport ----

/** Can this unit board that transport now? Own infantry, a live transport that takes infantry and has room. */
export function canBoard(world: World, u: Actor, t: Actor | undefined): boolean {
  if (!t || t === u || t.dead || !t.pos || !t.cargo || u.dead || !u.pos || u.carrier !== undefined || u.owner !== t.owner) return false;
  const rules = world.rules;
  const udef = rules.unitById[u.defId];
  const cargo = rules.unitById[t.defId]?.cargo;
  if (!udef || !cargo || udef.kind !== 'infantry' || !cargo.accepts.includes('infantry')) return false;
  return t.cargo.length < cargo.capacity;
}

/** Is the unit close enough to step aboard: next to the transport's cell, or next to the pad it sits on. */
function besideTransport(world: World, u: Actor, t: Actor): boolean {
  const state = world.state;
  const w = state.map.w;
  const uc = u.pos!.cell;
  const tc = t.pos!.cell;
  if (iabs((uc % w) - (tc % w)) <= 1 && iabs(idiv(uc, w) - idiv(tc, w)) <= 1) return true;
  const pad = t.air && t.air.lz < 0 && t.air.pad !== NO_ACTOR ? getActor(state, t.air.pad) : undefined;
  return pad !== undefined && nextToStructure(state, world.rules, uc, pad);
}

/**
 * One tick of an infantry's Enter mission against a transport (called by
 * missions.ts): walk next to it, wait there until it has landed, then step
 * aboard. Gives up (guard) when it can no longer board or after
 * `enterRetryLimit` walks that end short.
 */
export function boardTick(world: World, u: Actor, m: Mission, t: Actor): void {
  const here = (): number => (u.mobile && u.mobile.nextCell >= 0 ? u.mobile.nextCell : u.pos!.cell);
  if (!canBoard(world, u, t)) {
    setMission(u, MISSION.guard, here());
    return;
  }
  if (isMoving(u)) return;
  if (besideTransport(world, u, t)) {
    if (t.air?.state === AIR_STATE.landed) board(world, u, t);
    return;
  }
  const goal = t.pos!.cell;
  if (m.goal === goal) {
    if (m.wait >= world.rules.constants.enterRetryLimit) {
      setMission(u, MISSION.guard, here());
      return;
    }
    m.wait++;
  }
  orderMove(world, u, goal);
  m.goal = goal;
}

/** Takes a unit off the map into a transport's cargo. */
function board(world: World, u: Actor, t: Actor): void {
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
  delete u.pos;
  u.carrier = t.id;
  t.cargo!.push(u.id);
  setMission(u, MISSION.sleep);
  world.events.push({ kind: 'boarded', tick: state.tick, id: u.id, transport: t.id, owner: u.owner });
}

/** A free cell for a passenger to step out onto, nearest the transport's cell; -1 when none within two cells. */
function exitCell(world: World, t: Actor, p: Actor): number {
  const state = world.state;
  const def = world.rules.unitById[p.defId];
  if (!def) return -1;
  return nearestCell(state.map, t.pos!.cell, 2, (c) => {
    if (!isPassable(state.map, def.loco, c) || state.buildingAt[c] !== NO_ACTOR || state.vehicleAt[c] !== NO_ACTOR) return false;
    return def.kind === 'infantry' ? spawnSpot(world, c, p.owner) >= 0 : true;
  });
}

/** Puts a passenger back on the map on a cell, guarding there. */
function disembark(world: World, t: Actor, p: Actor, cell: number): void {
  const state = world.state;
  const w = state.map.w;
  const infantry = world.rules.unitById[p.defId]?.kind === 'infantry';
  const spot = infantry ? spawnSpot(world, cell, p.owner) : 0;
  p.pos = { x: spotLeptonX(w, cell, spot), y: spotLeptonY(w, cell, spot), cell, ...(infantry ? { spot } : {}), height: 0 };
  if (infantry) state.infantrySpots[cell * INFANTRY_SPOTS + spot] = p.id;
  else state.vehicleAt[cell] = p.id;
  bucketAdd(state, p.id, cell);
  delete p.carrier;
  const c = cellCenter(w, cell);
  p.facing = facingFromDelta(c.x - t.pos!.x, c.y - t.pos!.y);
  setMission(p, MISSION.guard, cell);
  world.events.push({ kind: 'unloaded', tick: state.tick, id: p.id, transport: t.id, owner: p.owner, cell });
}

/** One tick of a landed transport unloading: the first passenger aboard steps out every transportUnloadTicks. */
function unloadTick(world: World, t: Actor, air: AirState, m: Mission): void {
  const cargo = t.cargo;
  if (!cargo || cargo.length === 0) {
    air.task = AIR_TASK.idle;
    air.timer = 0;
    if (m.kind === MISSION.unload) setMission(t, MISSION.guard);
    return;
  }
  if (++air.timer < world.rules.constants.transportUnloadTicks) return;
  const p = getActor(world.state, cargo[0]!);
  if (!p || p.dead) {
    cargo.shift();
    air.timer = 0;
    return;
  }
  const cell = exitCell(world, t, p);
  if (cell < 0) {
    // Hemmed in: try again next tick.
    air.timer--;
    return;
  }
  cargo.shift();
  air.timer = 0;
  disembark(world, t, p, cell);
}

// ---- Orders (called by orders.ts) ----

/** Move (card 801): a helicopter flies to the cell's center and hovers (a transport lands there); jets have no move order. */
export function aircraftMove(world: World, a: Actor, cell: number): void {
  const air = a.air;
  const def = world.rules.unitById[a.defId];
  if (!air || !def || isFixedWing(def)) return;
  const c = cellCenter(world.state.map.w, cell);
  setMission(a, MISSION.move);
  air.task = AIR_TASK.move;
  air.tx = c.x;
  air.ty = c.y;
}

/** Stop (card 801): a helicopter hovers where it is (or stays down); a jet heads home. */
export function aircraftStop(world: World, a: Actor): void {
  const air = a.air;
  if (!air) return;
  setMission(a, MISSION.guard);
  air.task = isFixedWing(world.rules.unitById[a.defId]) ? AIR_TASK.home : AIR_TASK.idle;
  air.timer = 0;
}

/** Unload (card 801): a transport with passengers lands at the cell (default where it is) and lets them out. */
export function aircraftUnload(world: World, a: Actor, cell?: number): boolean {
  const air = a.air;
  if (!air || !a.cargo || a.cargo.length === 0 || !a.pos) return false;
  const c = cell === undefined ? { x: a.pos.x, y: a.pos.y } : cellCenter(world.state.map.w, cell);
  setMission(a, MISSION.unload);
  air.task = AIR_TASK.unload;
  air.tx = c.x;
  air.ty = c.y;
  air.timer = 0;
  return true;
}

/**
 * Enter on a pad (card 801): an aircraft sent to an own pad that reloads it
 * takes that pad when it is its own or free, and heads home to it. False
 * (nothing done) for anything else.
 */
export function aircraftEnterPad(world: World, a: Actor, pad: Actor): boolean {
  const air = a.air;
  if (!air || !pad.pad || !padServes(world, pad, a)) return false;
  if (pad.pad.dock !== a.id) {
    if (pad.pad.dock !== NO_ACTOR) return false;
    assignPad(world, a, pad);
  }
  setMission(a, MISSION.guard);
  air.task = AIR_TASK.home;
  air.timer = 0;
  return true;
}
