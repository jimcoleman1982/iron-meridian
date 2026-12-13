/**
 * Strength metadata per unit and structure type (card 1101, research/05
 * "What this means" item 9): what each type threatens and how well it
 * fights each kind of target. Zone balancing, defense recruiting and
 * target scoring (cards 1102 and 1103) read it.
 *
 * Everything is derived from the content once per Rules and cached:
 * - A rating is the damage the type deals in 10 game seconds (150 ticks)
 *   to one target class, sustained: damage x burst (doubled for a two
 *   shooter, primary equal to secondary) over the rate of fire, times the
 *   warhead's versus percent for that armor. A unit with limited ammo
 *   (aircraft, the rocket launcher) adds its reload time per shot to the
 *   cycle. The best weapon that can hit the target layer counts.
 *   - antiInfantry: against armor `none` on the ground layer,
 *   - antiArmor: the mean of `light` and `heavy`, on the ground or the
 *     naval layer, whichever is higher (a torpedo counts against ships),
 *   - antiAir: the mean of `light` and `heavy` on the air layer (every
 *     aircraft is light or heavy).
 * - targets: the layers any of its weapons may fire at.
 * - threat: how dangerous the type is, for scoring and force sums. Armed:
 *   cost / 10 plus the best rating / 4. Unarmed: cost / 40 (a harvester or
 *   an MCV is a prize, not a danger).
 * Where the versus table cannot describe a type (a damage override such
 * as the dog bite, a saboteur with no weapon, a healer) the content row
 * carries an `ai` block, source ours, whose fields replace the derived
 * ones (src/sim/rules/schema.ts AiStrengthSchema).
 *
 * Integers only; content order; no state. Pure functions of the rules.
 */
import { idiv } from '../../core/fixed';
import type { ActorId } from '../../core/ids';
import type { Rules, StructureRules, UnitRules, WeaponRules } from '../rules/load';
import type { ArmorClass } from '../rules/schema';
import type { WorldState } from '../types';
import { getActor } from '../world';

export type TargetLayer = 'ground' | 'air' | 'naval' | 'submerged';

/** Ticks a rating covers: 10 game seconds at 15 ticks per second. */
export const RATING_TICKS = 150;
/** Armed threat: cost divided by this ... */
export const THREAT_COST_DIVISOR = 10;
/** ... plus the best rating divided by this. */
export const THREAT_RATING_DIVISOR = 4;
/** Unarmed threat: cost divided by this. */
export const UNARMED_THREAT_DIVISOR = 40;
const PERCENT = 100;

export interface Strength {
  defId: string;
  /** Damage per RATING_TICKS against infantry (armor none). */
  antiInfantry: number;
  /** Damage per RATING_TICKS against vehicles, ships and structures in light or heavy armor. */
  antiArmor: number;
  /** Damage per RATING_TICKS against flying aircraft. */
  antiAir: number;
  /** Layers it can attack, in TARGET_LAYERS order. Empty for an unarmed type. */
  targets: TargetLayer[];
  /** Danger score (see the file header). At least 1. */
  threat: number;
  /** True when some field came from the content's `ai` block. */
  override: boolean;
}

const LAYERS: readonly TargetLayer[] = ['ground', 'air', 'naval', 'submerged'];

/** The weapon targeting rule (weapons.ts canHitLayer), on the rules alone. */
function hitsLayer(rules: Rules, w: WeaponRules, layer: TargetLayer): boolean {
  if (w.targets) return w.targets.includes(layer);
  const p = rules.projectileById[w.projectile];
  if (layer === 'air') return w.antiAir || p?.antiAir === true;
  if (layer === 'submerged') return w.antiSub || p?.antiSub === true;
  return p?.antiGround ?? true;
}

interface Armed {
  weapons: WeaponRules[];
  /** Shots per volley multiplier: 2 for a two-shooter with equal slots, else 1. */
  twin: number;
  /** Ticks added to each shot's cycle for a limited-ammo unit, 0 otherwise. */
  reload: number;
}

function armedOf(rules: Rules, def: UnitRules | StructureRules): Armed {
  const ids = 'primary' in def ? [def.primary, def.secondary] : [def.weapons[0], def.weapons[1]];
  const weapons: WeaponRules[] = [];
  for (const id of ids) {
    const w = id ? rules.weaponById[id] : undefined;
    if (w && w.damage > 0) weapons.push(w);
  }
  const twin = ids[0] !== undefined && ids[0] !== null && ids[0] === ids[1] ? 2 : 1;
  let reload = 0;
  if ('ammo' in def && def.ammo > 0) reload = def.reloadTicksPerAmmo ?? rules.constants.padReloadTicksPerAmmo ?? 0;
  return { weapons, twin, reload };
}

/** Best sustained damage per RATING_TICKS against one armor class on one layer. */
function rating(rules: Rules, armed: Armed, layer: TargetLayer, armor: readonly ArmorClass[]): number {
  let best = 0;
  for (const w of armed.weapons) {
    if (!hitsLayer(rules, w, layer)) continue;
    const versus = rules.warheadById[w.warhead]?.versus;
    if (!versus) continue;
    let pct = 0;
    for (const a of armor) pct += versus[a];
    pct = idiv(pct, armor.length);
    const cycle = w.rof + armed.reload;
    const dmg = idiv(w.damage * w.burst * armed.twin * RATING_TICKS * pct, cycle * PERCENT);
    if (dmg > best) best = dmg;
  }
  return best;
}

/** Strength of one def, derived and then overridden by its `ai` block. */
export function deriveStrength(rules: Rules, def: UnitRules | StructureRules): Strength {
  const armed = armedOf(rules, def);
  const antiInfantry = rating(rules, armed, 'ground', ['none']);
  const antiArmor = Math.max(rating(rules, armed, 'ground', ['light', 'heavy']), rating(rules, armed, 'naval', ['light', 'heavy']));
  const antiAir = rating(rules, armed, 'air', ['light', 'heavy']);
  const targets = LAYERS.filter((l) => armed.weapons.some((w) => hitsLayer(rules, w, l)));
  const o = def.ai;
  const s: Strength = {
    defId: def.id,
    antiInfantry: o?.antiInfantry ?? antiInfantry,
    antiArmor: o?.antiArmor ?? antiArmor,
    antiAir: o?.antiAir ?? antiAir,
    targets: o?.targets ? LAYERS.filter((l) => o.targets!.includes(l)) : targets,
    threat: 0,
    override: o !== undefined,
  };
  const best = Math.max(s.antiInfantry, s.antiArmor, s.antiAir);
  const derived = best > 0 ? idiv(def.cost, THREAT_COST_DIVISOR) + idiv(best, THREAT_RATING_DIVISOR) : idiv(def.cost, UNARMED_THREAT_DIVISOR);
  s.threat = Math.max(1, o?.threat ?? derived);
  return s;
}

/** Every type's strength, in content order, with lookups by id. */
export interface StrengthTable {
  units: readonly Strength[];
  structures: readonly Strength[];
  /** Lookup only; iterate the arrays. */
  byId: Readonly<Record<string, Strength>>;
}

const cache = new WeakMap<Rules, StrengthTable>();

/** The strength table for a rules bundle, built once and cached. */
export function strengthTable(rules: Rules): StrengthTable {
  let t = cache.get(rules);
  if (t) return t;
  const units = rules.units.map((d) => deriveStrength(rules, d));
  const structures = rules.structures.map((d) => deriveStrength(rules, d));
  const byId: Record<string, Strength> = Object.create(null) as Record<string, Strength>;
  for (const s of [...units, ...structures]) byId[s.defId] = s;
  t = { units, structures, byId };
  cache.set(rules, t);
  return t;
}

/** One type's strength, or undefined for an unknown id (projectiles). */
export function strengthOf(rules: Rules, defId: string): Strength | undefined {
  return strengthTable(rules).byId[defId];
}

/** Threat value of a type, 0 for an unknown id. */
export function threatOf(rules: Rules, defId: string): number {
  return strengthOf(rules, defId)?.threat ?? 0;
}

/**
 * Force value of a group: each live member's threat scaled by its health
 * (threat x hp / max). Unknown or dead ids count 0.
 */
export function forceValue(state: WorldState, rules: Rules, ids: readonly ActorId[]): number {
  let total = 0;
  for (const id of ids) {
    const a = getActor(state, id);
    if (!a || a.dead || !a.health || a.health.max <= 0) continue;
    total += idiv(threatOf(rules, a.defId) * a.health.hp, a.health.max);
  }
  return total;
}
