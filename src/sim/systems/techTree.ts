/**
 * The tech tree (card 403), written from research/01 sections 4.5 and 5 and
 * research/03 sections 3 and 9. It is data: every unit and structure def
 * names its factions, tech level, prerequisites (an AND list) and, for
 * units, the structures that build it (`builtAt`); a structure may also
 * satisfy other prerequisites (`alsoSatisfies`: the advanced power plant
 * counts as a power plant, either tech center counts as both in skirmish).
 *
 * A player can build a def when all of these hold (`buildCheck`):
 * 1. its tech level is not -1 and is at or below the player's tech level,
 * 2. the player's faction is one of the def's factions,
 * 3. every prerequisite is satisfied by a structure the player owns,
 * 4. the player owns a factory that makes it: a construction yard (any
 *    structure that produces the structure category) for a structure, one
 *    of the `builtAt` structures for a unit,
 * 5. the sim can place or deliver it: walls and mines are not offered
 *    until a card gives them a placement path (they are overlays), and the
 *    transport helicopter only with the transportHeliBuildable flag,
 * 6. card 801: a jet (`air.capByPadCount`) only while the player has
 *    fewer live jets than finished airfields (`padLimit`, research/08
 *    section 2.1); helicopters are not capped.
 *
 * Only finished structures count, for prerequisites and as factories: one
 * still in its build-up does not, a selling one does until it is gone, a
 * dead one never. Everything is read from the live actors each time, so
 * losing a prerequisite or a factory (destroyed, sold, captured) revokes
 * access on the next check; production.ts cancels what can no longer be
 * built and emits optionsLost.
 */
import { NO_ACTOR, type ActorId, type PlayerId } from '../../core/ids';
import type { Rules, StructureRules, UnitRules } from '../rules/load';
import { PRODUCTION_CATEGORIES } from '../rules/schema';
import { padLimited } from './pads';
import type { Actor, PlayerState, WorldState } from '../types';

export type ProductionCategory = (typeof PRODUCTION_CATEGORIES)[number];

/** Category index (the order of PlayerState.production and primaryFactory). */
export const CATEGORY = Object.freeze(Object.fromEntries(PRODUCTION_CATEGORIES.map((c, i) => [c, i]))) as {
  readonly [K in ProductionCategory]: number;
};

/** Structure states that count for the tech tree (STRUCTURE_STATE idle and selling; repeated to avoid an import cycle). */
const IDLE = 2;
const SELLING = 3;

/** The def id that the transportHeliBuildable flag gates (card 4). */
const TRANSPORT_HELI = 'transport_heli';

/** Why a def cannot be built, or ok. */
export type BuildReason = 'ok' | 'unknown' | 'unsupported' | 'techLevel' | 'faction' | 'prerequisite' | 'factory' | 'padLimit';

/** A def the production system handles: a unit, or a structure that is not a wall or a mine. */
export function productionDef(rules: Pick<Rules, 'unitById' | 'structureById'>, defId: string): UnitRules | StructureRules | undefined {
  if (typeof defId !== 'string') return undefined;
  return rules.unitById[defId] ?? rules.structureById[defId];
}

/** The production category of a def, or undefined for an unknown id. */
export function categoryOf(rules: Pick<Rules, 'unitById' | 'structureById'>, defId: string): ProductionCategory | undefined {
  const unit = rules.unitById[defId];
  if (unit) return unit.kind;
  return rules.structureById[defId] ? 'structure' : undefined;
}

/** A structure that counts for the tech tree: the owner's, alive and finished. */
function counts(a: Actor, player: PlayerId): boolean {
  const s = a.structure;
  return s !== undefined && a.owner === player && !a.dead && (s.state === IDLE || s.state === SELLING);
}

/**
 * What a player owns for the tech tree, gathered once per check: every
 * prerequisite id satisfied (each finished structure's own id plus its
 * alsoSatisfies), and the player's finished structures in id order.
 */
export interface Holdings {
  readonly satisfied: ReadonlySet<string>;
  readonly structures: readonly Actor[];
}

export function holdings(state: WorldState, rules: Rules, player: PlayerId): Holdings {
  const satisfied = new Set<string>();
  const structures: Actor[] = [];
  for (const a of state.actors) {
    if (!counts(a, player)) continue;
    structures.push(a);
    satisfied.add(a.defId);
    const def = rules.structureById[a.defId];
    if (def) for (const id of def.alsoSatisfies) satisfied.add(id);
  }
  return { satisfied, structures };
}

/** Does this structure make the def? A structure def needs a construction yard; a unit one of its builtAt structures. */
export function factoryMakes(rules: Rules, factoryDefId: string, defId: string): boolean {
  const unit = rules.unitById[defId];
  if (unit) return unit.builtAt.includes(factoryDefId);
  return rules.structureById[factoryDefId]?.produces === 'structure' && rules.structureById[defId] !== undefined;
}

/** The player's finished factories that make the def, in id order. */
export function factoriesFor(rules: Rules, h: Holdings, defId: string): Actor[] {
  return h.structures.filter((a) => factoryMakes(rules, a.defId, defId));
}

/**
 * Factories that divide a def's build time (research/01 section 2.2): every
 * finished factory of the def's category the player owns (all barracks and
 * kennels share the infantry count, helipads and airfields the aircraft
 * count, naval yards and sub pens the vessel count). At least 1.
 */
export function factoryCount(rules: Rules, h: Holdings, category: ProductionCategory): number {
  let n = 0;
  for (const a of h.structures) if (rules.structureById[a.defId]?.produces === category) n++;
  return n > 0 ? n : 1;
}

/** Why the player can or cannot build the def now (see the file header for the rules). */
export function buildCheck(state: WorldState, rules: Rules, player: PlayerState, defId: string, h: Holdings = holdings(state, rules, player.id)): BuildReason {
  const def = productionDef(rules, defId);
  if (!def) return 'unknown';
  const structure = rules.structureById[defId];
  if (structure && (structure.wall || structure.mine)) return 'unsupported';
  if (def.id === TRANSPORT_HELI && !rules.flags.transportHeliBuildable) return 'unsupported';
  if (def.techLevel < 0 || def.techLevel > player.techLevel) return 'techLevel';
  if (!def.factions.includes(player.faction)) return 'faction';
  for (const pre of def.prerequisites) if (!h.satisfied.has(pre)) return 'prerequisite';
  for (const a of h.structures) {
    if (!factoryMakes(rules, a.defId, defId)) continue;
    // Card 801: jets are capped by the airfield count (pads.ts).
    const unit = rules.unitById[defId];
    return unit && padLimited(state, rules, player.id, unit, h) ? 'padLimit' : 'ok';
  }
  return 'factory';
}

/** Can the player build the def now? */
export function canBuild(state: WorldState, rules: Rules, player: PlayerState, defId: string, h?: Holdings): boolean {
  return buildCheck(state, rules, player, defId, h) === 'ok';
}

/** Every def the player can build now, structures first then units, each in content order. */
export function buildableIds(state: WorldState, rules: Rules, player: PlayerState, h: Holdings = holdings(state, rules, player.id)): string[] {
  const out: string[] = [];
  for (const d of rules.structures) if (buildCheck(state, rules, player, d.id, h) === 'ok') out.push(d.id);
  for (const d of rules.units) if (buildCheck(state, rules, player, d.id, h) === 'ok') out.push(d.id);
  return out;
}

/** Internal tech level for a skirmish tech setting (0 to 10, clamped), from rules.json techLevelBySetting. */
export function techLevelForSetting(rules: Pick<Rules, 'flags'>, setting: number): number {
  const table = rules.flags.techLevelBySetting;
  const i = !Number.isInteger(setting) || setting < 0 ? 0 : setting >= table.length ? table.length - 1 : setting;
  return table[i]!;
}

/** The structure id as a factory of the player's for a category, or NO_ACTOR. */
export function isFactory(rules: Rules, a: Actor | undefined, player: PlayerId, category: ProductionCategory): ActorId {
  if (!a || !counts(a, player)) return NO_ACTOR;
  return rules.structureById[a.defId]?.produces === category ? a.id : NO_ACTOR;
}
