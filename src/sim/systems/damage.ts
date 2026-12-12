/**
 * The damage model (card 301): one `applyDamage` for every hit on one actor,
 * one `areaDamage` for every explosion, and `damageWall` for wall overlays.
 * Written from the rules described in research/02 section 3 and research/10
 * "What this means" items 4 and 7.
 *
 * applyDamage, in order:
 * 1. Override step. A weapon or caller can replace the whole model: the dog
 *    bite (victimHp), the commando charge (buildingHp) and the chrono kill
 *    deal exactly the target's remaining hit points, so the target dies
 *    whatever its armor; curtainZero deals nothing. Override damage is not
 *    clamped.
 * 2. House biases on the base amount, read from player state at the point
 *    of use: times the attacker's firepower percent, divided by the victim's
 *    armor percent (both 100 by default). Prone infantry then take
 *    `proneDamagePercent` (half) of it, whatever the warhead (card 303,
 *    research/02 sections 3.4 and 4.8).
 * 3. `modifyDamage`, the research/02 section 3.2 formula: times the
 *    warhead's percent against the target's armor class, then the stepped
 *    distance falloff, then the 1 minimum (near the impact) and the 1000
 *    maximum.
 * 4. A flying target (height above 0) takes `flyingDamagePercent` (half) of
 *    that, never less than the 1 minimum.
 * Negative amounts heal (the medic): they apply in full only at point blank
 * on armor class none, as the same formula says, and never above max HP.
 *
 * A target brought to 0 HP dies through `killActor` (death.ts, card 304):
 * it is marked dead, plays its death for a few ticks and is then removed
 * by `removeDeadActors`. A target that survives a hit reacts to it (fear,
 * retaliation, scatter: onDamaged in missions.ts, card 303).
 */
import { clamp, distance, idiv, leptonToCell, LEPTONS_PER_CELL } from '../../core/fixed';
import { NO_ACTOR, type ActorId } from '../../core/ids';
import { rngRange } from '../../core/rng';
import { INFANTRY_SPOTS, markCellChanged, OVERLAY } from '../map/cells';
import { RES } from '../map/types';
import type { RuleConstants, Rules } from '../rules/load';
import type { ArmorClass, DamageOverride as DamageOverrideId, WarheadDef } from '../rules/schema';
import type { Actor, WorldState } from '../types';
import { bucketRemove, inBuckets } from '../spatial';
import type { World } from '../world';
import { getActor } from '../world';
import { killActor } from './death';
import { onDamaged } from './missions';

/** The override ids by name, for callers: `DamageOverride.victimHp`. */
export const DamageOverride = {
  none: 'none',
  victimHp: 'victimHp',
  buildingHp: 'buildingHp',
  chronoKill: 'chronoKill',
  curtainZero: 'curtainZero',
} as const satisfies { readonly [K in DamageOverrideId]: K };
export type DamageOverride = DamageOverrideId;

/** How `areaDamage` scales damage with distance from the center. */
export type Falloff = 'linear' | 'stepped';

const PERCENT = 100;
/** Falloff step in leptons per point of warhead spread (half a pixel's leptons, research/02 section 3.2). */
const LEPTONS_PER_SPREAD = 5;
/** Falloff step for a warhead with spread 0 (a quarter pixel's leptons). */
const SPREAD_ZERO_STEP = 2;
/** The falloff divisor never goes above this. */
const MAX_FALLOFF_STEPS = 16;
/** The minimum damage holds only within this many falloff steps of the impact. */
const MIN_DAMAGE_STEPS = 4;
/** Healing applies only closer than this to the target. */
const HEAL_RANGE_LEPTONS = 8;

type DamageLimits = Pick<RuleConstants, 'damageMin' | 'damageMax'>;

/** Falloff step in leptons for a warhead spread. */
export function falloffStep(spread: number): number {
  return spread === 0 ? SPREAD_ZERO_STEP : spread * LEPTONS_PER_SPREAD;
}

/**
 * research/02 section 3.2: damage after armor and distance. Pure integer
 * math on rules units. `amount` already carries any house biases.
 */
export function modifyDamage(
  amount: number,
  warhead: Pick<WarheadDef, 'spread' | 'versus'>,
  armor: ArmorClass,
  distanceLeptons: number,
  limits: DamageLimits,
): number {
  if (amount === 0) return 0;
  if (amount < 0) return distanceLeptons < HEAL_RANGE_LEPTONS && armor === 'none' ? amount : 0;
  let damage = idiv(amount * warhead.versus[armor], PERCENT);
  if (damage !== 0) {
    const steps = clamp(idiv(distanceLeptons, falloffStep(warhead.spread)), 0, MAX_FALLOFF_STEPS);
    if (steps > 0) damage = idiv(damage, steps);
    if (steps < MIN_DAMAGE_STEPS && damage < limits.damageMin) damage = limits.damageMin;
  }
  return damage > limits.damageMax ? limits.damageMax : damage;
}

/** The armor class of an actor's def (unit or structure); none when unknown. */
export function armorOf(rules: Rules, a: Actor): ArmorClass {
  return rules.unitById[a.defId]?.armor ?? rules.structureById[a.defId]?.armor ?? 'none';
}

function firepowerPercent(state: WorldState, source: Actor | undefined): number {
  return source ? (state.players[source.owner]?.firepowerPercent ?? PERCENT) : PERCENT;
}

function armorPercent(state: WorldState, victim: Actor): number {
  const p = state.players[victim.owner]?.armorPercent ?? PERCENT;
  return p > 0 ? p : PERCENT;
}

/**
 * Damage one actor takes from one hit, before it is applied: override,
 * biases, modifyDamage, then the flying half. 0 for a missing, dead or
 * health-less target or an unknown warhead.
 */
export function damageFor(
  world: World,
  target: Actor,
  amount: number,
  warheadId: string,
  sourceId: ActorId | null,
  distanceLeptons: number,
  override: DamageOverride = 'none',
): number {
  const { state, rules } = world;
  const health = target.health;
  const warhead = rules.warheadById[warheadId];
  if (!health || target.dead || !warhead) return 0;
  switch (override) {
    case 'curtainZero':
      return 0;
    case 'victimHp':
    case 'buildingHp':
    case 'chronoKill':
      return health.hp;
    case 'none':
      break;
  }
  let base = amount;
  if (base > 0) {
    const source = sourceId === null ? undefined : getActor(state, sourceId);
    base = idiv(base * firepowerPercent(state, source), PERCENT);
    base = idiv(base * PERCENT, armorPercent(state, target));
    if (target.infantry?.prone) base = idiv(base * rules.constants.proneDamagePercent, PERCENT);
  }
  const k = rules.constants;
  const damage = modifyDamage(base, warhead, armorOf(rules, target), distanceLeptons < 0 ? 0 : distanceLeptons, k);
  if (damage <= 0 || (target.pos?.height ?? 0) <= 0) return damage;
  const half = idiv(damage * k.flyingDamagePercent, PERCENT);
  return half < k.damageMin ? k.damageMin : half;
}

/**
 * Deals one hit to one actor and emits `damaged` (and `destroyed` when it
 * dies). `distanceLeptons` is the distance from the impact point to the
 * target (0 for a direct hit). Returns the hit points removed, or a
 * negative number for hit points healed.
 */
export function applyDamage(
  world: World,
  targetId: ActorId,
  amount: number,
  warheadId: string,
  sourceId: ActorId | null,
  distanceLeptons: number,
  override: DamageOverride = 'none',
): number {
  const state = world.state;
  const target = getActor(state, targetId);
  if (!target?.health || target.dead) return 0;
  const health = target.health;
  const damage = damageFor(world, target, amount, warheadId, sourceId, distanceLeptons, override);
  if (damage < 0) {
    const room = health.max - health.hp;
    const healed = -damage < room ? -damage : room;
    health.hp += healed;
    return -healed;
  }
  if (damage === 0) return 0;
  const lost = damage < health.hp ? damage : health.hp;
  health.hp -= lost;
  const attacker = sourceId ?? NO_ACTOR;
  world.events.push({ kind: 'damaged', tick: state.tick, victim: target.id, attacker, amount: lost });
  // Death handling (card 304): destroyed, the loss event, survivors, death blasts, the dying period.
  if (health.hp <= 0) killActor(world, target, attacker, warheadId);
  else onDamaged(world, target, sourceId);
  return lost;
}

/**
 * Cells around the impact cell that an explosion looks at. A blast of up to
 * 1.5 cells (384 leptons, the explosion radius) checks the impact cell and
 * its 8 neighbors, as the original does; a wider blast (the nuke) looks as
 * many cells out as its radius needs.
 */
function areaSpan(radiusLeptons: number): number {
  const cells = idiv(radiusLeptons + LEPTONS_PER_CELL - 1, LEPTONS_PER_CELL) - 1;
  return cells < 1 ? 1 : cells;
}

/**
 * An explosion at a lepton point (research/02 section 3.3, research/10
 * item 7). Every actor holding or claiming a cell in the impact cell and
 * its neighbors is a candidate, visited once each in ascending id order.
 * Each one on the ground and closer than `radiusLeptons` to the center
 * takes damage through applyDamage: friendly fire is on, only the source
 * itself is spared. A structure covering the impact cell counts as
 * distance 0.
 *
 * Falloff:
 * - linear (default, for death blasts, mines, the nuke): damage times
 *   (radius - distance) / radius, then applied as a direct hit,
 * - stepped (a weapon impact, card 302): full damage handed to applyDamage
 *   with the distance, so the warhead's stepped falloff applies.
 *
 * A wall in the impact cell is hit too (damageWall). Flying actors are not
 * touched; a weapon that hits an aircraft calls applyDamage directly.
 * Returns the total hit points removed.
 */
export function areaDamage(
  world: World,
  center: { readonly x: number; readonly y: number },
  radiusLeptons: number,
  damage: number,
  warheadId: string,
  sourceId: ActorId | null,
  falloff: Falloff = 'linear',
): number {
  const state = world.state;
  const map = state.map;
  if (radiusLeptons <= 0 || !world.rules.warheadById[warheadId]) return 0;
  const cx = leptonToCell(center.x);
  const cy = leptonToCell(center.y);
  const inMap = cx >= 0 && cy >= 0 && cx < map.w && cy < map.h;
  const impactCell = inMap ? cy * map.w + cx : -1;
  const span = areaSpan(radiusLeptons);
  const ids: number[] = [];
  for (let y = cy - span; y <= cy + span; y++) {
    if (y < 0 || y >= map.h) continue;
    for (let x = cx - span; x <= cx + span; x++) {
      if (x < 0 || x >= map.w) continue;
      const c = y * map.w + x;
      ids.push(state.vehicleAt[c]!, state.buildingAt[c]!);
      for (let s = 0; s < INFANTRY_SPOTS; s++) ids.push(state.infantrySpots[c * INFANTRY_SPOTS + s]!);
    }
  }
  ids.sort((a, b) => a - b);
  let total = 0;
  let prev = NO_ACTOR;
  for (const id of ids) {
    if (id === prev || id === NO_ACTOR) continue;
    prev = id;
    if (id === sourceId) continue;
    const a = getActor(state, id);
    if (!a?.pos || !a.health || a.dead || a.pos.height > 0) continue;
    const d = impactCell >= 0 && state.buildingAt[impactCell] === id ? 0 : distance(a.pos.x - center.x, a.pos.y - center.y);
    if (d >= radiusLeptons) continue;
    const dealt =
      falloff === 'linear'
        ? applyDamage(world, id, idiv(damage * (radiusLeptons - d), radiusLeptons), warheadId, sourceId, 0)
        : applyDamage(world, id, damage, warheadId, sourceId, d);
    if (dealt > 0) total += dealt;
  }
  if (impactCell >= 0 && state.overlay[impactCell] === OVERLAY.wall) {
    const wx = cx * LEPTONS_PER_CELL + (LEPTONS_PER_CELL >> 1);
    const wy = cy * LEPTONS_PER_CELL + (LEPTONS_PER_CELL >> 1);
    const d = distance(wx - center.x, wy - center.y);
    if (falloff === 'linear') {
      if (d < radiusLeptons) damageWall(world, impactCell, idiv(damage * (radiusLeptons - d), radiusLeptons), warheadId, sourceId, 0);
    } else damageWall(world, impactCell, damage, warheadId, sourceId, d);
  }
  return total;
}

/**
 * A hit on a wall overlay (research/03 section 1a). Only warheads that
 * damage walls (or, for a wooden wall, wood) touch it. The damage runs
 * through the same formula against the wall's armor class, with the
 * attacker's firepower bias. A hit at or above the wall's points per level
 * knocks off one damage level; a smaller hit does so with chance
 * damage / points (sim RNG). When the levels reach the wall's damage
 * levels the wall is gone and the cell is marked changed. Returns true
 * when a level was knocked off.
 */
export function damageWall(
  world: World,
  cell: number,
  amount: number,
  warheadId: string,
  sourceId: ActorId | null,
  distanceLeptons: number,
): boolean {
  const { state, rules } = world;
  if (state.overlay[cell] !== OVERLAY.wall) return false;
  const def = rules.structures[state.overlayType[cell]!];
  const wall = def?.wall;
  const warhead = rules.warheadById[warheadId];
  if (!def || !wall || !warhead || amount <= 0) return false;
  if (!warhead.damagesWalls && !(wall.wooden && warhead.damagesWood)) return false;
  const source = sourceId === null ? undefined : getActor(state, sourceId);
  const base = idiv(amount * firepowerPercent(state, source), PERCENT);
  const damage = modifyDamage(base, warhead, def.armor, distanceLeptons < 0 ? 0 : distanceLeptons, rules.constants);
  if (damage <= 0) return false;
  if (damage < wall.pointsPerLevel && rngRange(state.rng, 0, wall.pointsPerLevel - 1) >= damage) return false;
  const level = state.overlayLevel[cell]! + 1;
  if (level < wall.damageLevels) {
    state.overlayLevel[cell] = level;
    return true;
  }
  // Destroyed: the cell shows whatever resource lay under the wall, and its land changes back.
  const res = state.map.resType[cell];
  state.overlay[cell] = res === RES.ore ? OVERLAY.ore : res === RES.gems ? OVERLAY.gems : OVERLAY.none;
  state.overlayType[cell] = 0;
  state.overlayLevel[cell] = 0;
  const x = cell % state.map.w;
  markCellChanged(state, rules, x, (cell - x) / state.map.w);
  return true;
}

/**
 * Clears every occupancy entry an actor holds or has claimed: a dead one at
 * removal, or an MCV that deploys (card 401). A structure's cells are marked
 * changed so the zones open them again at the end of the tick.
 */
export function releaseOccupancy(world: World, a: Actor): void {
  const state = world.state;
  const id = a.id;
  const p = a.pos;
  const m = a.mobile;
  if (p) {
    if (p.spot !== undefined) {
      const i = p.cell * INFANTRY_SPOTS + p.spot;
      if (state.infantrySpots[i] === id) state.infantrySpots[i] = NO_ACTOR;
    } else if (state.vehicleAt[p.cell] === id) state.vehicleAt[p.cell] = NO_ACTOR;
  }
  if (m && m.nextCell >= 0) {
    if (m.nextSpot >= 0) {
      const i = m.nextCell * INFANTRY_SPOTS + m.nextSpot;
      if (state.infantrySpots[i] === id) state.infantrySpots[i] = NO_ACTOR;
    } else if (state.vehicleAt[m.nextCell] === id) state.vehicleAt[m.nextCell] = NO_ACTOR;
  }
  if (!world.rules.unitById[a.defId]) {
    // A structure (card 401) covers its footprint in buildingAt.
    const b = state.buildingAt;
    const w = state.map.w;
    for (let c = 0; c < b.length; c++) {
      if (b[c] !== id) continue;
      b[c] = NO_ACTOR;
      const x = c % w;
      markCellChanged(state, world.rules, x, (c - x) / w);
    }
  }
}

/** True for a dead actor whose time is up: a projectile, or a unit or structure at the end of its dying period. */
export function isGone(a: Actor): boolean {
  return a.dead === true && (a.dying === undefined || a.dying.age >= a.dying.ticks);
}

/**
 * End of tick (called by updateDeaths in death.ts): takes every dead
 * actor whose time is up (isGone) out of the occupancy layers, the
 * buckets, the path queue and the actor list, keeping the list in id
 * order. A dying actor keeps its cell until then.
 */
export function removeDeadActors(world: World): void {
  const state = world.state;
  const list = state.actors;
  let kept = 0;
  for (let i = 0; i < list.length; i++) {
    const a = list[i]!;
    if (isGone(a)) {
      // Projectiles hold no cells and are not in the buckets.
      if (!a.projectile) releaseOccupancy(world, a);
      if (inBuckets(a)) bucketRemove(state, a.id, a.pos!.cell);
      continue;
    }
    list[kept++] = a;
  }
  if (kept === list.length) return;
  list.length = kept;
  const q = state.pathQueue;
  let qk = 0;
  for (let i = 0; i < q.length; i++) {
    const r = q[i]!;
    if (getActor(state, r.id)) q[qk++] = r;
  }
  q.length = qk;
}
