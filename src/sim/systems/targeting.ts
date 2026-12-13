/**
 * Who may shoot at whom, and which target a unit picks by itself (card 303),
 * written from research/02 section 4.1 and research/10 "What this means"
 * item 5.
 *
 * `canTarget` is the one place the targeting rules live:
 * - a unit never targets itself, a projectile, or anything dead or without
 *   hit points,
 * - allied actors (the same owner, or allied players, card 405) are never targets, except
 *   by force fire, and except for medics, which target only hurt friendly
 *   infantry,
 * - attack dogs target infantry only,
 * - a disguised spy is a target for dogs only (force fire excepted),
 * - card 902: a fully submerged submarine is no target for anyone outside
 *   its own side, force fire included (research/08 section 4.3), so it is
 *   absent from every scan; it shows again once it starts to surface,
 * - some weapon the unit carries must reach the target's layer
 *   (ground, air, naval, submerged) and hurt its armor (chooseWeapon),
 * - and a structure that needs power (`requiresPower`) targets nothing
 *   while its owner is in low power (card 402).
 *
 * Auto-acquire (Guard, Area Guard, Sticky and Hunt scans) also skips, for a
 * human player, structures that have no weapon: the original's units do
 * not open fire on harmless buildings by themselves.
 *
 * Defenses (card 407) follow the same rules through the same functions:
 * an armed structure has a weapon component, `chooseWeapon` reads its
 * def's weapons, so it never targets what it cannot hit (the AA gun and
 * SAM site only flying aircraft, everything else only the ground), and it
 * sits in the spatial buckets, so units find it and it finds units.
 *
 * Target choice: the original scores a candidate by its value (its Points,
 * counted twice as risk and reward) times 32000 over its distance in cells
 * plus one, and takes the highest score. So the nearest target wins unless
 * a farther one is worth more in proportion. Ties go to the lower id, so
 * the choice never depends on scan order.
 */
import { distance, idiv, LEPTON_SHIFT } from '../../core/fixed';
import { NO_ACTOR, type ActorId, type PlayerId } from '../../core/ids';
import { isSubmerged } from '../map/visibility';
import { zoneOf } from '../map/zones';
import { idsNear } from '../spatial';
import type { Actor, WorldState } from '../types';
import type { World } from '../world';
import { getActor } from '../world';
import { structurePowered } from './power';
import { isAllied } from './victory';
import { chooseWeapon, weaponSlots } from './weapons';

/** Allied players: the same player, or a pair in the card 405 alliance table (victory.ts). */
export function isAlly(state: WorldState, a: PlayerId, b: PlayerId): boolean {
  return isAllied(state, a, b);
}

/** True for an actor that can be shot at all: alive, with hit points and a position, not a projectile. */
function shootable(t: Actor | undefined): t is Actor {
  return t !== undefined && !t.dead && t.health !== undefined && t.pos !== undefined && t.projectile === undefined;
}

/**
 * The targeting rules for two actors (see the file header). `forced` is a
 * player's explicit attack order (force fire), which may target allies and
 * spies.
 */
export function canTargetActor(world: World, a: Actor, t: Actor, forced = false): boolean {
  if (a === t || a.dead || !a.pos || !a.weapon || !shootable(t)) return false;
  // Card 402: a powered defense in a low power house targets nothing.
  if (!structurePowered(world, a)) return false;
  const rules = world.rules;
  const def = rules.unitById[a.defId];
  const victim = rules.unitById[t.defId];
  const ally = isAlly(world.state, a.owner, t.owner);
  if (def?.infantry?.medic) {
    // Medics heal: only hurt friendly infantry.
    if (!ally || victim?.kind !== 'infantry' || t.health!.hp >= t.health!.max) return false;
  } else if (ally && !forced) return false;
  if (def?.infantry?.isCanine && victim?.kind !== 'infantry') return false;
  if (victim?.infantry?.disguise && !def?.infantry?.isCanine && !forced) return false;
  // Card 902: a submerged sub cannot be fired upon by its enemies at all.
  if (isSubmerged(t) && !ally) return false;
  return chooseWeapon(world, a, t, distance(t.pos!.x - a.pos.x, t.pos!.y - a.pos.y)) !== null;
}

/** `canTargetActor` by id: false when either actor does not exist. */
export function canTarget(world: World, attackerId: ActorId, victimId: ActorId, forced = false): boolean {
  const a = getActor(world.state, attackerId);
  const t = getActor(world.state, victimId);
  return a !== undefined && t !== undefined && canTargetActor(world, a, t, forced);
}

/** canTarget plus the auto-acquire rule: a human player's units leave unarmed structures alone. */
export function canAutoTarget(world: World, a: Actor, t: Actor): boolean {
  if (!canTargetActor(world, a, t)) return false;
  const structure = world.rules.structureById[t.defId];
  if (structure && structure.weapons.length === 0 && !world.state.players[a.owner]?.ai) return false;
  return true;
}

/** A target's value: its points as both risk and reward (at least 1 each). */
export function targetValue(world: World, t: Actor): number {
  const points = world.rules.unitById[t.defId]?.points ?? world.rules.structureById[t.defId]?.points ?? 1;
  return (points > 0 ? points : 1) * 2;
}

/** Auto-acquire score of a target at a distance: value x scale / (cells + 1). */
export function threatScore(world: World, t: Actor, distanceLeptons: number): number {
  const cells = distanceLeptons >> LEPTON_SHIFT;
  return idiv(targetValue(world, t) * world.rules.constants.threatDistanceScale, cells + 1);
}

/** The longest range of a unit's or defense's weapons, in leptons (0 when unarmed). */
export function longestRange(world: World, a: Actor): number {
  let best = 0;
  for (const w of weaponSlots(world, a)) if (w && w.rangeLeptons > best) best = w.rangeLeptons;
  return best;
}

/**
 * The best target within `radius` leptons of a point (the unit itself for
 * a Guard or Sticky scan, its guard point for Area Guard), through the
 * spatial buckets. With `inWeaponRange` a candidate must also be within
 * the range of the weapon the unit would use on it; the unit's own guard
 * range, when its def sets one, replaces that. Scores use the distance
 * from the unit. Returns 0 when there is none.
 */
export function scanNearby(world: World, a: Actor, cx: number, cy: number, radius: number, inWeaponRange: boolean): ActorId {
  const state = world.state;
  const pos = a.pos!;
  const guardRange = world.rules.unitById[a.defId]?.guardRangeLeptons ?? -1;
  let best = NO_ACTOR;
  let bestScore = -1;
  for (const id of idsNear(state, cx, cy, radius)) {
    if (id === a.id) continue;
    const t = getActor(state, id);
    if (!t?.pos || t.dead) continue;
    if (distance(t.pos.x - cx, t.pos.y - cy) > radius || !canAutoTarget(world, a, t)) continue;
    const d = distance(t.pos.x - pos.x, t.pos.y - pos.y);
    if (inWeaponRange && guardRange < 0) {
      const w = chooseWeapon(world, a, t, d);
      if (!w || d > w.rangeLeptons) continue;
    }
    const score = threatScore(world, t, d);
    if (score > bestScore || (score === bestScore && id < best)) {
      best = id;
      bestScore = score;
    }
  }
  return best;
}

/**
 * The best target anywhere on the map (a Hunt scan): every actor in id
 * order, and for a ground unit only those standing in a cell of its own
 * movement zone, so it only hunts what it can reach. Returns 0 when there
 * is none.
 */
export function scanMap(world: World, a: Actor): ActorId {
  const state = world.state;
  const pos = a.pos!;
  const m = a.mobile;
  const kind = world.rules.unitById[a.defId]?.kind;
  const zoned = m !== undefined && (kind === 'infantry' || kind === 'vehicle');
  const zones = state.map.zones;
  const home = zoned ? zoneOf(zones, m.loco, m.nextCell >= 0 ? m.nextCell : pos.cell) : 0;
  let best = NO_ACTOR;
  let bestScore = -1;
  for (const t of state.actors) {
    if (t === a || !t.pos || t.dead || t.projectile) continue;
    if (zoned && zoneOf(zones, m.loco, t.pos.cell) !== home) continue;
    if (!canAutoTarget(world, a, t)) continue;
    const score = threatScore(world, t, distance(t.pos.x - pos.x, t.pos.y - pos.y));
    if (score > bestScore) {
      best = t.id;
      bestScore = score;
    }
  }
  return best;
}
