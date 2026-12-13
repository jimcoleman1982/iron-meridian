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
 * Defenses (card 407, research/03 section 5): an armed structure carries
 * the same weapon component, built from its def's `weapons` list (the first
 * is the primary, the second the secondary) and chosen per target the same
 * way. A structure never moves. It fires only while finished (idle), never
 * during build-up or a sale. A turreted defense (its def sets `turretRot`)
 * turns its turret toward the target at that rate (no ROT bonus: the
 * research gives the structure turret rates as they are) and fires only
 * once lined up; with no target the turret stays where it points. A fixed
 * defense (pillbox, camouflaged pillbox, flame tower, arc tower) has no
 * facing at all and fires in any direction. The arc tower is fixed on
 * purpose: the original's coil has no turret and zaps whatever is in range
 * from its tip.
 *
 * Charging weapons (card 407): a weapon with `charges` and `chargeTicks`
 * (the arc tower's) charges for that many ticks each time it is otherwise
 * ready to fire (target in range, lined up, rearmed), emits `arcCharging`
 * as the charge starts, and fires on the last tick of the charge. The
 * charge is kept on the weapon component (`charge`) and starts again from
 * 0 whenever the shooter is not ready on a tick: target lost or out of
 * range, still rearming, or unpowered (research/03 section 5: the coil
 * only charges while it has a legal target and full power).
 *
 * Power (card 402): an armed structure whose def has `requiresPower` does
 * nothing here while its owner is in low power (structurePowered): it
 * neither turns its turret, charges nor fires (research/03 section 5).
 * Its rearm timer still runs down, as the original's countdown timers do.
 * Unpowered defenses (pillboxes, flame tower, gun turret, SAM site) keep
 * firing.
 */
import { cellCenterLepton, distance, facingFromDelta, facingTo32, iabs, idiv, turnToward } from '../../core/fixed';
import { NO_ACTOR } from '../../core/ids';
import { isPassable } from '../map/zones';
import { BARREL_FACINGS, type StructureRules, type UnitRules, type WeaponRules } from '../rules/load';
import { MISSION } from '../rules/schema';
import type { Actor, Mission, Weapon } from '../types';
import type { World } from '../world';
import { getActor } from '../world';
import { armorOf } from './damage';
import { haltMove, isInfantry, orderMove } from './movement';
import { surfacedToFire } from './naval';
import { structurePowered } from './power';
import { detonate, isInstant, launchProjectile, scatterAim } from './projectiles';

/** Target layers, as in the weapon schema's `targets`. */
export type TargetLayer = 'ground' | 'air' | 'naval' | 'submerged';

/** Structure state idle (STRUCTURE_STATE in structures.ts; repeated to keep this module out of an import cycle). */
const STRUCTURE_IDLE = 2;

/**
 * The layer an actor sits in: air for a flying aircraft, naval for vessels,
 * else ground. Every structure is ground (card 407), so only weapons that
 * can hit the ground hurt a defense.
 *
 * Card 901 (research/08 section 4.4): a submarine (a vessel whose def has
 * `naval.submerge`) is naval to a shooter that is not a vessel, so tanks,
 * infantry, defenses and aircraft hit it while it is surfaced with their
 * ordinary weapons, but submerged to a vessel, so a ship needs a weapon
 * that targets `submerged` (depth charges, torpedoes) to hit it even when
 * it is surfaced. Without a shooter the sub counts as naval. Card 902:
 * a fully submerged sub is no target at all to its enemies (canTargetActor
 * in targeting.ts), whatever the layer says.
 */
export function targetLayer(world: World, a: Actor, shooter?: Actor): TargetLayer {
  if (a.structure) return 'ground';
  const def = world.rules.unitById[a.defId];
  if (def?.kind === 'aircraft' && (a.pos?.height ?? 0) > 0) return 'air';
  if (def?.kind === 'vessel') {
    if (def.naval?.submerge && shooter && world.rules.unitById[shooter.defId]?.kind === 'vessel') return 'submerged';
    return 'naval';
  }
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

/** Card 902: a naval yard or sub pen, a structure whose footprint must be water (research/08 section 4.1). */
export function isWaterStructure(world: World, a: Actor): boolean {
  return a.structure !== undefined && world.rules.structureById[a.defId]?.placement.terrain === 'water';
}

/**
 * Can this weapon fire at that target? The target's layer decides
 * (canHitLayer), and card 902 adds one case: a naval yard or sub pen is a
 * ground structure that a weapon able to hit ships may also hit, so
 * torpedoes sink yards (research/08 section 3.1, "ships, subs,
 * Shipyard/Sub Pen") while everything that hits the ground still does.
 */
export function canHitTarget(world: World, w: WeaponRules, target: Actor, shooter?: Actor): boolean {
  const layer = targetLayer(world, target, shooter);
  if (canHitLayer(world, w, layer)) return true;
  return layer === 'ground' && isWaterStructure(world, target) && canHitLayer(world, w, 'naval');
}

/**
 * The weapons an actor carries, primary then secondary: a unit's primary
 * and secondary, or the first two of a structure's `weapons` list (card
 * 407). Empty for anything else.
 */
export function weaponSlots(world: World, a: Actor): (WeaponRules | undefined)[] {
  const rules = world.rules;
  const byId = rules.weaponById;
  const unit = rules.unitById[a.defId];
  if (unit) return [unit.primary ? byId[unit.primary] : undefined, unit.secondary ? byId[unit.secondary] : undefined];
  const s = a.structure ? rules.structureById[a.defId] : undefined;
  if (!s || s.weapons.length === 0) return [];
  const p = s.weapons[0];
  const q = s.weapons[1];
  return [p ? byId[p] : undefined, q ? byId[q] : undefined];
}

/**
 * research/02 section 4.2: the weapon a unit or defense uses on a target
 * actor at a distance, or on a cell (target undefined: the first weapon
 * that can hit the ground). Null when nothing it carries can hurt the
 * target.
 */
export function chooseWeapon(world: World, shooter: Actor, target: Actor | undefined, distanceLeptons: number): WeaponRules | null {
  const slots = weaponSlots(world, shooter);
  if (slots.length === 0) return null;
  if (!target) {
    for (const w of slots) if (w && canHitLayer(world, w, 'ground')) return w;
    return null;
  }
  const armor = armorOf(world.rules, target);
  let best: WeaponRules | null = null;
  let bestScore = 0;
  for (const w of slots) {
    if (!w || !canHitTarget(world, w, target, shooter)) continue;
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

/** isTwoShooter for any armed actor: a unit, or a defense with two equal weapons (the AA gun) or a burst primary. */
export function actorIsTwoShooter(world: World, a: Actor): boolean {
  const [p, q] = weaponSlots(world, a);
  if (!p) return false;
  return p === q || p.burst > 1;
}

/** A new weapon component for a unit def, or undefined for an unarmed unit. */
export function newWeapon(def: UnitRules): Weapon | undefined {
  if (!def.primary && !def.secondary) return undefined;
  return { rearm: 0, barrel: 0, ammo: def.ammo, reload: 0, setup: 0, charge: 0 };
}

/** Card 407: a new weapon component for a structure def, or undefined for an unarmed structure. Defenses never run out of ammo. */
export function newDefenseWeapon(def: Pick<StructureRules, 'weapons'>): Weapon | undefined {
  if (def.weapons.length === 0) return undefined;
  return { rearm: 0, barrel: 0, ammo: -1, reload: 0, setup: 0, charge: 0 };
}

/** Card 407: a structure def with a turret (the structure turret flag is `turretRot`). */
export function isTurretedDefense(def: Pick<StructureRules, 'turretRot'>): boolean {
  return def.turretRot !== undefined;
}

/** Card 407: ticks a weapon charges before each shot, 0 for a weapon that fires at once. */
export function chargeTicksOf(w: Pick<WeaponRules, 'charges' | 'chargeTicks'>): number {
  return w.charges ? (w.chargeTicks ?? 0) : 0;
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
  const barrel = weapon.barrel;
  const from = muzzlePoint(world, shooter, barrel);
  const proj = world.rules.projectileById[w.projectile];
  const aim = isInaccurate(world, shooter, w, target)
    ? scatterAim(state.rng, world.rules.constants, from.x, from.y, aimX, aimY, proj?.arcing === true)
    : { x: aimX, y: aimY };
  if (actorIsTwoShooter(world, shooter)) {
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

/** Where a mission's target is: the actor (with its position) or the center of the cell. Null, with the target dropped, when the actor is gone. */
function aimOf(world: World, order: Mission): { target: Actor | undefined; x: number; y: number; cell: number } | null {
  if (order.target !== NO_ACTOR) {
    const target = getActor(world.state, order.target);
    if (!target?.pos || target.dead || target.projectile) {
      clearTarget(order);
      return null;
    }
    return { target, x: target.pos.x, y: target.pos.y, cell: target.pos.cell };
  }
  const w = world.state.map.w;
  const cell = order.cell;
  return { target: undefined, x: cellCenterLepton(cell % w), y: cellCenterLepton(idiv(cell - (cell % w), w)), cell };
}

/**
 * The last step of a shot that is ready to go: a charging weapon charges
 * first (see the file header; `charged` is the charge carried in from the
 * last tick, the component was reset to 0 at the start of this one), then
 * the shot fires.
 */
function fireWhenCharged(world: World, a: Actor, w: WeaponRules, target: Actor | undefined, tx: number, ty: number, charged: number): void {
  const need = chargeTicksOf(w);
  if (need > 0) {
    if (charged === 0) {
      world.events.push({ kind: 'arcCharging', tick: world.state.tick, id: a.id, owner: a.owner, weapon: w.id, target: target?.id ?? NO_ACTOR, ticks: need });
    }
    if (charged + 1 < need) {
      a.weapon!.charge = charged + 1;
      return;
    }
  }
  fireWeapon(world, a, w, target, tx, ty);
}

/**
 * Card 407: one tick of an armed structure. The mission system (missions.ts)
 * picks and drops its target; this turns the turret and fires. See the file
 * header for turrets, charging and power.
 */
function updateDefenseWeapon(world: World, a: Actor, weapon: Weapon): void {
  const pos = a.pos!;
  const def = world.rules.structureById[a.defId];
  const charged = weapon.charge ?? 0;
  weapon.charge = 0;
  if (weapon.rearm > 0) weapon.rearm--;
  if (!def || a.structure!.state !== STRUCTURE_IDLE) return;
  // Card 402: a powered defense in a low power house neither turns, charges nor fires.
  if (!structurePowered(world, a)) return;
  const order = a.mission;
  if (!order || order.kind === MISSION.sleep || (order.target === NO_ACTOR && order.cell < 0)) return;
  const aim = aimOf(world, order);
  if (!aim) return;
  const dist = distance(aim.x - pos.x, aim.y - pos.y);
  const w = chooseWeapon(world, a, aim.target, dist);
  if (!w) {
    clearTarget(order);
    return;
  }
  const want = facingFromDelta(aim.x - pos.x, aim.y - pos.y);
  if (a.turretFacing !== undefined) a.turretFacing = turnToward(a.turretFacing, want, def.turretRot ?? 0);
  // Out of range or inside a minimum range: it cannot move, so it waits (the mission drops a target that left its range).
  const minRange = world.rules.flags.weaponMinRange ? w.minRangeLeptons : 0;
  if (dist > w.rangeLeptons || dist < minRange) return;
  if (a.turretFacing !== undefined && a.turretFacing !== want) return;
  if (weapon.rearm > 0 || weapon.ammo === 0) return;
  fireWhenCharged(world, a, w, aim.target, aim.x, aim.y, charged);
}

/**
 * One tick of an armed actor, after its mission and before its movement. A
 * unit runs its timers, its turret, then its mission's target; an armed
 * structure (card 407) runs updateDefenseWeapon.
 */
export function updateWeapon(world: World, a: Actor): void {
  const weapon = a.weapon;
  const pos = a.pos;
  if (!weapon || !pos) return;
  if (a.structure) {
    updateDefenseWeapon(world, a, weapon);
    return;
  }
  const def = world.rules.unitById[a.defId];
  if (!def) return;
  const charged = weapon.charge ?? 0;
  weapon.charge = 0;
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
  const aim = aimOf(world, order);
  if (!aim) return;
  const target = aim.target;
  const tx = aim.x;
  const ty = aim.y;
  const cell = aim.cell;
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
  // Card 902: a submarine surfaces first; the shot waits until it is fully up (naval.ts).
  if (a.stealth && !surfacedToFire(world, a)) return;
  fireWhenCharged(world, a, w, target, tx, ty, charged);
}
