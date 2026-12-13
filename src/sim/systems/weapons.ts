/**
 * Weapons, turrets and the attack order (card 302), written from research/02
 * sections 2.1, 2.2, 4.2 and 4.7 and "What this means" items 5 and 7.
 *
 * Every armed unit carries a `weapon` component: the rearm timer, the next
 * barrel, ammo and reload, and the setup wait of units that must stop to
 * fire. The weapons themselves come from the def (primary, secondary).
 *
 * Weapon choice (section 4.2): each weapon that can fire at the target's
 * layer scores warhead-versus-armor x 1000, doubled when the target is in
 * its range; the higher score wins and a tie goes to the primary.
 *
 * Two-shooters (section 2.1): a unit whose primary equals its secondary, or
 * whose primary has burst above 1, fires from alternate barrels; the first
 * shot of a pair rearms in `twoShooterRearmTicks` (3), the second in the
 * weapon's rate of fire. The muzzle point per barrel and facing comes from
 * Rules.barrels (data read from the turret art), or the unit's center.
 *
 * Turret and body as two facings (section 4.7): a turreted unit turns its
 * turret toward the target at ROT + 1 per tick while the body follows its
 * path, and may fire on the move. A unit without a turret must stand still
 * and finish turning its body before it fires. A unit that may not fire on
 * the move (`noMovingFire`) waits rate of fire / 4 ticks after it halts.
 * Firing while driving makes the shot inaccurate.
 *
 * Firing follows the unit's mission (card 303, src/sim/systems/missions.ts):
 * the mission names a target actor or a cell; this system closes in through
 * the pathfinder until the target is in range (except on Sticky, which
 * never moves), stops, faces, and fires whenever the weapon is ready. It
 * drops the target when it is gone or no weapon can hurt it; the mission
 * system decides what comes next. With the `weaponMinRange` flag on, a
 * weapon refuses to fire inside its minimum range and the unit backs off
 * one cell at a time.
 *
 * Power (card 402): an armed structure whose def has `requiresPower` does
 * nothing here while its owner is in low power (structurePowered).
 */
import { cellCenterLepton, distance, facingFromDelta, facingTo32, iabs, idiv, turnToward } from '../../core/fixed';
import { NO_ACTOR } from '../../core/ids';
import { isPassable } from '../map/zones';
import { BARREL_FACINGS, type UnitRules, type WeaponRules } from '../rules/load';
import { MISSION } from '../rules/schema';
import type { Actor, Mission, Weapon } from '../types';
import type { World } from '../world';
import { getActor } from '../world';
import { armorOf } from './damage';
import { haltMove, isInfantry, orderMove } from './movement';
import { structurePowered } from './power';
import { detonate, isInstant, launchProjectile, scatterAim } from './projectiles';

/** Target layers, as in the weapon schema's `targets`. */
export type TargetLayer = 'ground' | 'air' | 'naval' | 'submerged';

/** The layer an actor sits in: air for a flying aircraft, naval for vessels, else ground. */
export function targetLayer(world: World, a: Actor): TargetLayer {
  const def = world.rules.unitById[a.defId];
  if (def?.kind === 'aircraft' && (a.pos?.height ?? 0) > 0) return 'air';
  if (def?.kind === 'vessel') return 'naval';
  return 'ground';
}

/** Can this weapon fire at that layer at all? */
export function canHitLayer(world: World, w: WeaponRules, layer: TargetLayer): boolean {
  if (w.targets) return w.targets.includes(layer);
  const p = world.rules.projectileById[w.projectile];
  if (layer === 'air') return w.antiAir || p?.antiAir === true;
  if (layer === 'submerged') return w.antiSub || p?.antiSub === true;
  return p?.antiGround ?? true;
}

function weaponsOf(world: World, def: UnitRules): (WeaponRules | undefined)[] {
  const byId = world.rules.weaponById;
  return [def.primary ? byId[def.primary] : undefined, def.secondary ? byId[def.secondary] : undefined];
}

/**
 * research/02 section 4.2: the weapon a unit uses on a target actor at a
 * distance, or on a cell (target undefined: the first weapon that can hit
 * the ground). Null when nothing it carries can hurt the target.
 */
export function chooseWeapon(world: World, shooter: Actor, target: Actor | undefined, distanceLeptons: number): WeaponRules | null {
  const def = world.rules.unitById[shooter.defId];
  if (!def) return null;
  const slots = weaponsOf(world, def);
  if (!target) {
    for (const w of slots) if (w && canHitLayer(world, w, 'ground')) return w;
    return null;
  }
  const layer = targetLayer(world, target);
  const armor = armorOf(world.rules, target);
  let best: WeaponRules | null = null;
  let bestScore = 0;
  for (const w of slots) {
    if (!w || !canHitLayer(world, w, layer)) continue;
    let score = (world.rules.warheadById[w.warhead]?.versus[armor] ?? 0) * 1000;
    if (distanceLeptons <= w.rangeLeptons) score *= 2;
    if (score > bestScore) {
      best = w;
      bestScore = score;
    }
  }
  return best;
}

/** research/02 section 2.1: primary equals secondary, or a primary burst above 1. */
export function isTwoShooter(world: World, def: UnitRules): boolean {
  if (!def.primary) return false;
  return def.primary === def.secondary || (world.rules.weaponById[def.primary]?.burst ?? 1) > 1;
}

/** A new weapon component for a unit def, or undefined for an unarmed unit. */
export function newWeapon(def: UnitRules): Weapon | undefined {
  if (!def.primary && !def.secondary) return undefined;
  return { rearm: 0, barrel: 0, ammo: def.ammo, reload: 0, setup: 0 };
}

/** The facing the guns point along: the turret's, else the body's. */
export function gunFacing(a: Actor): number {
  return a.turretFacing ?? a.facing ?? 0;
}

/** Muzzle point in leptons for a barrel at the unit's current gun facing (its center when it has no barrel data). */
export function muzzlePoint(world: World, a: Actor, barrel: number): { x: number; y: number } {
  const pos = a.pos!;
  const table = world.rules.barrels[a.defId];
  if (!table) return { x: pos.x, y: pos.y };
  const i = (barrel & 1) * BARREL_FACINGS + facingTo32(gunFacing(a));
  return { x: pos.x + (table.dx[i] ?? 0), y: pos.y + (table.dy[i] ?? 0) };
}

/** True while a unit is driving: mid-step between cells or still under a move order. */
export function isDriving(a: Actor): boolean {
  const m = a.mobile;
  return m !== undefined && (m.nextCell >= 0 || m.dest >= 0);
}

/**
 * research/02 section 2.2: a shot is inaccurate when its projectile is,
 * when the shooter is mid-step, or when its warhead (armor piercing) or a
 * fueled projectile is aimed at infantry or a ground cell.
 */
export function isInaccurate(world: World, shooter: Actor, w: WeaponRules, target: Actor | undefined): boolean {
  const rules = world.rules;
  const proj = rules.projectileById[w.projectile];
  if (proj?.inaccurate) return true;
  if ((shooter.mobile?.nextCell ?? -1) >= 0) return true;
  const soft = !target || isInfantry(world, target);
  return soft && (rules.warheadById[w.warhead]?.inaccurateVsSoft === true || proj?.ranged === true);
}

/**
 * Fires one shot from the unit's current barrel at a target actor or a
 * point: scatter, rearm, ammo, the `fired` event, then either the instant
 * hit or a new projectile. Does not check range, facing or readiness.
 */
export function fireWeapon(world: World, shooter: Actor, w: WeaponRules, target: Actor | undefined, aimX: number, aimY: number): void {
  const state = world.state;
  const weapon = shooter.weapon!;
  const def = world.rules.unitById[shooter.defId];
  const barrel = weapon.barrel;
  const from = muzzlePoint(world, shooter, barrel);
  const proj = world.rules.projectileById[w.projectile];
  const aim = isInaccurate(world, shooter, w, target)
    ? scatterAim(state.rng, world.rules.constants, from.x, from.y, aimX, aimY, proj?.arcing === true)
    : { x: aimX, y: aimY };
  if (def && isTwoShooter(world, def)) {
    weapon.rearm = barrel === 0 ? world.rules.constants.twoShooterRearmTicks : w.rof;
    weapon.barrel = barrel ^ 1;
  } else weapon.rearm = w.rof;
  if (weapon.ammo > 0) weapon.ammo--;
  const targetId = target?.id ?? NO_ACTOR;
  const instant = isInstant(world, w);
  const projectile = instant ? NO_ACTOR : launchProjectile(world, shooter, w, target, from, aim);
  world.events.push({ kind: 'fired', tick: state.tick, id: shooter.id, weapon: w.id, x: from.x, y: from.y, barrel, target: targetId, projectile });
  if (instant) detonate(world, w, shooter.id, targetId, aim.x, aim.y);
}

/** Drops a mission's target actor or cell (the mission itself stays). */
export function clearTarget(m: Mission): void {
  m.target = NO_ACTOR;
  m.cell = -1;
  m.goal = -1;
  m.wait = 0;
}

const STEP_X = [0, 1, 1, 1, 0, -1, -1, -1];
const STEP_Y = [-1, -1, 0, 1, 1, 1, 0, -1];

/** Inside the minimum range: back off one cell straight away from the target, or give up. */
function backOff(world: World, a: Actor, tx: number, ty: number): void {
  const state = world.state;
  const map = state.map;
  const m = a.mobile;
  const pos = a.pos!;
  if (!m) {
    if (a.mission) clearTarget(a.mission);
    return;
  }
  const dir = ((facingFromDelta(pos.x - tx, pos.y - ty) + 16) >> 5) & 7;
  const x = (pos.cell % map.w) + STEP_X[dir]!;
  const y = idiv(pos.cell - (pos.cell % map.w), map.w) + STEP_Y[dir]!;
  const cell = y * map.w + x;
  if (x < 0 || y < 0 || x >= map.w || y >= map.h || !isPassable(map, m.loco, cell) || state.vehicleAt[cell] !== NO_ACTOR || state.buildingAt[cell] !== NO_ACTOR) {
    if (a.mission) clearTarget(a.mission);
    return;
  }
  orderMove(world, a, cell);
}

/** Out of range: drive toward the target, re-pathing when it moves more than a cell from the last goal. */
function closeIn(world: World, a: Actor, order: Mission, cell: number): void {
  const m = a.mobile;
  if (!m) return;
  if (order.wait > 0) order.wait--;
  const w = world.state.map.w;
  const idle = m.dest < 0 && !m.pathPending;
  const goalDrift =
    order.goal < 0 ||
    iabs((order.goal % w) - (cell % w)) > 1 ||
    iabs(idiv(order.goal - (order.goal % w), w) - idiv(cell - (cell % w), w)) > 1;
  if ((idle && order.wait === 0) || (!idle && goalDrift)) {
    orderMove(world, a, cell);
    order.goal = cell;
    order.wait = world.rules.constants.attackRetryTicks;
  }
}

/** One tick of an armed unit: timers, the turret, then its mission's target. Runs after its mission and before its movement. */
export function updateWeapon(world: World, a: Actor): void {
  const weapon = a.weapon;
  const pos = a.pos;
  const def = world.rules.unitById[a.defId];
  if (!weapon || !pos || !def) return;
  // Card 402: a powered defense holds fire while its owner is in low power.
  if (!structurePowered(world, a)) return;
  const k = world.rules.constants;
  const driving = isDriving(a);
  if (weapon.rearm > 0) weapon.rearm--;
  if (def.ammo > 0 && weapon.ammo < def.ammo && def.reloadTicksPerAmmo !== undefined && def.kind !== 'aircraft' && !driving) {
    // Ground units with finite ammo reload in place, only while standing (research/10 section 2.4).
    if (++weapon.reload >= def.reloadTicksPerAmmo) {
      weapon.ammo++;
      weapon.reload = 0;
    }
  }
  if (def.noMovingFire) {
    const rof = def.primary ? (world.rules.weaponById[def.primary]?.rof ?? 0) : 0;
    if (driving) weapon.setup = idiv(rof, k.noMovingFireSetupDivisor);
    else if (weapon.setup > 0) weapon.setup--;
  }
  const turretRate = def.turnRate + k.turretRotBonus;
  const order = a.mission;
  // Card 405: an Enter mission's target is a building to walk into, never something to shoot.
  if (!order || order.kind === MISSION.enter || (order.target === NO_ACTOR && order.cell < 0)) {
    // No target: the turret swings back to the body facing.
    if (a.turretFacing !== undefined) a.turretFacing = turnToward(a.turretFacing, a.facing ?? 0, turretRate);
    return;
  }
  let target: Actor | undefined;
  let tx: number;
  let ty: number;
  let cell: number;
  if (order.target !== NO_ACTOR) {
    target = getActor(world.state, order.target);
    if (!target?.pos || target.dead || target.projectile) {
      clearTarget(order);
      return;
    }
    tx = target.pos.x;
    ty = target.pos.y;
    cell = target.pos.cell;
  } else {
    const w = world.state.map.w;
    cell = order.cell;
    tx = cellCenterLepton(cell % w);
    ty = cellCenterLepton(idiv(cell - (cell % w), w));
  }
  const dist = distance(tx - pos.x, ty - pos.y);
  const w = chooseWeapon(world, a, target, dist);
  if (!w) {
    clearTarget(order);
    return;
  }
  const want = facingFromDelta(tx - pos.x, ty - pos.y);
  if (a.turretFacing !== undefined) a.turretFacing = turnToward(a.turretFacing, want, turretRate);
  if (dist > w.rangeLeptons) {
    // Sticky units never move; the mission drops a target that stays out of range.
    if (order.kind !== MISSION.sticky) closeIn(world, a, order, cell);
    return;
  }
  const minRange = world.rules.flags.weaponMinRange ? w.minRangeLeptons : 0;
  if (dist < minRange) {
    // Too close: stop closing in (goal set), then back off a cell at a time (goal -1, so not halted).
    if (order.goal >= 0) haltMove(a);
    order.goal = -1;
    if (!isDriving(a)) backOff(world, a, tx, ty);
    return;
  }
  order.goal = -1;
  haltMove(a);
  const stopped = !isDriving(a);
  if (a.turretFacing === undefined) {
    // No turret: stand still and finish turning the body first.
    if (!stopped) return;
    a.facing = turnToward(a.facing ?? want, want, def.turnRate);
    if (a.facing !== want) return;
  } else if (a.turretFacing !== want) return;
  if (def.noMovingFire && (!stopped || weapon.setup > 0)) return;
  if (weapon.rearm > 0 || weapon.ammo === 0) return;
  fireWeapon(world, a, w, target, tx, ty);
}
