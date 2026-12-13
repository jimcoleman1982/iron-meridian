/**
 * What one AI player knows (card 1101, research/05 section 3.10 and "What
 * this means" item 3). Every AI module reads the world through a SimView
 * and nothing else, so the difficulty decides what it can know:
 *
 * - filtered (Easy and Normal): own and allied actors always; enemy units
 *   only where the player can see them now (actorVisibleTo, so the
 *   permanent reveal of the original, or the fog when the fogRehides flag
 *   is on); enemy structures from the player's last-known memory
 *   (src/sim/systems/structureMemory.ts), with their live health only
 *   while they are in sight. A structure destroyed out of sight stays
 *   remembered, as it would for a human.
 * - omniscient (Hard, the original AI): every live enemy actor.
 *
 * The difficulties that are omniscient come from rules.json
 * (`aiOmniscientAt`, card 4). Terrain, resources and start positions are
 * static map knowledge at every difficulty (research/05 section 3.10), so
 * the map analysis (mapAnalysis.ts) is shared.
 *
 * A view reads the current state on every call (no snapshot to go stale)
 * and changes nothing. Lists come back in ascending id order. Places are
 * cells; distances are in cells, compared squared.
 */
import { idiv } from '../../core/fixed';
import type { ActorId, PlayerId } from '../../core/ids';
import { actorVisibleTo } from '../map/visibility';
import type { GameMap } from '../map/types';
import { defHasTag } from '../query';
import type { Rules } from '../rules/load';
import type { DIFFICULTIES } from '../rules/schema';
import { availableFunds } from '../systems/production';
import { rememberedStructures } from '../systems/structureMemory';
import { isAllied } from '../systems/victory';
import type { Actor, WorldState } from '../types';
import type { World } from '../world';
import { getActor } from '../world';
import { baseOf, basesOf, getMapAnalysis, type BaseEstimate, type MapAnalysis } from './mapAnalysis';
import { strengthOf, threatOf } from './strength';

export type Difficulty = (typeof DIFFICULTIES)[number];
export type ViewMode = 'filtered' | 'omniscient';

/** One actor as a view reports it. */
export interface SeenActor {
  id: ActorId;
  defId: string;
  owner: PlayerId;
  /** The cell it stands in (a structure: its center cell; a remembered one: where it was). */
  x: number;
  y: number;
  /** Hit points now, or as last seen for a remembered structure out of sight (its full HP: the memory keeps none). */
  hp: number;
  max: number;
  /** Structures only: footprint top-left cell. */
  origin?: number;
  /** False for a remembered structure the player cannot see now (it may be gone). */
  seen: boolean;
}

/** Enemy power near a point (threatNear). */
export interface Threat {
  /** Sum of the threat values (strength.ts) of the enemy actors in range, scaled by their health. */
  value: number;
  /** How many enemy actors counted. */
  count: number;
  /** Their ids, ascending. */
  ids: ActorId[];
}

/** The player's own base, from its own actors (never hidden). */
export interface OwnBase {
  /** Live structures by def id, ids ascending. A lookup: iterate `structureIds` for a fixed order. */
  structures: Record<string, ActorId[]>;
  /** Every live structure, ids ascending. */
  structureIds: ActorId[];
  /** Number of live structures (all kinds). */
  structureCount: number;
  /** Own harvesters (units with a harvester component), ids ascending. */
  harvesters: ActorId[];
  powerOutput: number;
  powerDrain: number;
  /** Output minus drain; negative in low power. */
  powerMargin: number;
  /** Credits plus stored ore (what production can spend). */
  funds: number;
  credits: number;
  ore: number;
  oreCapacity: number;
  /** Cost-weighted base center and radius (mapAnalysis.ts baseOf). */
  center: BaseEstimate;
}

export interface SimView {
  readonly player: PlayerId;
  readonly difficulty: Difficulty;
  readonly mode: ViewMode;
  readonly rules: Rules;
  /** Static map knowledge (terrain, resources, starts); the live layers on it are not for AI reading. */
  readonly map: GameMap;
  /** Tick of the state the view reads now. */
  tick(): number;
  /** Shared, static map analysis. */
  analysis(): MapAnalysis;
  /** Is this player an enemy (not self, not allied)? */
  isEnemy(owner: PlayerId): boolean;
  /** Own units (mobile, on the map, not carried) matching the tag or def id, or all; ids ascending. */
  units(tag?: string): SeenActor[];
  /** Enemy units the view may know about, matching the tag, or all. */
  enemyUnits(tag?: string): SeenActor[];
  /** Enemy structures the view may know about, matching the tag or def id, or all. */
  enemyStructures(kind?: string): SeenActor[];
  /** Enemy units and armed structures within `radius` cells of (x, y) that the view may know about. */
  threatNear(x: number, y: number, radius: number): Threat;
  /** The player's own base state. */
  ownBase(): OwnBase;
  /** Base estimates of enemy players: omniscient only (a filtered view gets an empty list). */
  enemyBases(): BaseEstimate[];
}

/** The view mode a difficulty gets (rules.json aiOmniscientAt). */
export function viewModeFor(rules: Rules, difficulty: Difficulty): ViewMode {
  return rules.flags.aiOmniscientAt.includes(difficulty) ? 'omniscient' : 'filtered';
}

function liveUnit(a: Actor): boolean {
  return !a.dead && a.mobile !== undefined && a.pos !== undefined && !a.projectile && !a.structure && a.carrier === undefined;
}

function seen(state: WorldState, a: Actor): SeenActor {
  const w = state.map.w;
  const cell = a.pos?.cell ?? a.structure?.origin ?? 0;
  const x = cell % w;
  const out: SeenActor = {
    id: a.id,
    defId: a.defId,
    owner: a.owner,
    x,
    y: (cell - x) / w,
    hp: a.health?.hp ?? 0,
    max: a.health?.max ?? 0,
    seen: true,
  };
  if (a.structure) out.origin = a.structure.origin;
  return out;
}

/** A view of the world for one player at one difficulty. */
export function createSimView(world: World, player: PlayerId, difficulty: Difficulty): SimView {
  const rules = world.rules;
  const mode = viewModeFor(rules, difficulty);
  const fog = rules.flags.fogRehides === true;
  const state = (): WorldState => world.state;
  const isEnemy = (owner: PlayerId): boolean => !isAllied(state(), player, owner);
  const unitDef = (id: string) => rules.unitById[id];
  const structDef = (id: string) => rules.structureById[id];

  const enemyUnits = (tag?: string): SeenActor[] => {
    const s = state();
    const out: SeenActor[] = [];
    for (const a of s.actors) {
      if (!liveUnit(a) || !isEnemy(a.owner)) continue;
      if (tag !== undefined && !defHasTag(unitDef(a.defId), tag)) continue;
      if (mode === 'filtered' && !actorVisibleTo(s, player, a, fog)) continue;
      out.push(seen(s, a));
    }
    return out;
  };

  const enemyStructures = (kind?: string): SeenActor[] => {
    const s = state();
    const out: SeenActor[] = [];
    if (mode === 'omniscient') {
      for (const a of s.actors) {
        if (a.dead || !a.structure || !isEnemy(a.owner)) continue;
        if (kind !== undefined && !defHasTag(structDef(a.defId), kind)) continue;
        out.push(seen(s, a));
      }
      return out;
    }
    const w = s.map.w;
    for (const m of rememberedStructures(s.players[player])) {
      const def = rules.structures[m.typeIndex];
      if (!def || !isEnemy(m.owner)) continue;
      if (kind !== undefined && !defHasTag(def, kind)) continue;
      const a = getActor(s, m.id);
      const alive = a !== undefined && !a.dead && a.structure !== undefined;
      if (alive && actorVisibleTo(s, player, a, fog)) {
        out.push(seen(s, a));
        continue;
      }
      // Out of sight (or gone where the player cannot see): the last-known entry.
      const ox = m.origin % w;
      const oy = (m.origin - ox) / w;
      out.push({
        id: m.id,
        defId: def.id,
        owner: m.owner,
        x: ox + (def.footprint.w >> 1),
        y: oy + (def.footprint.h >> 1),
        hp: def.hp,
        max: def.hp,
        origin: m.origin,
        seen: false,
      });
    }
    return out;
  };

  const threatNear = (x: number, y: number, radius: number): Threat => {
    const r2 = radius * radius;
    const ids: ActorId[] = [];
    let value = 0;
    const consider = (list: readonly SeenActor[], armedOnly: boolean): void => {
      for (const t of list) {
        if ((t.x - x) * (t.x - x) + (t.y - y) * (t.y - y) > r2) continue;
        if (armedOnly && (strengthOf(rules, t.defId)?.targets.length ?? 0) === 0) continue;
        const threat = threatOf(rules, t.defId);
        value += t.max > 0 ? idiv(threat * t.hp, t.max) : threat;
        ids.push(t.id);
      }
    };
    consider(enemyUnits(), false);
    consider(enemyStructures(), true);
    ids.sort((a, b) => a - b);
    return { value, count: ids.length, ids };
  };

  const ownBase = (): OwnBase => {
    const s = state();
    const p = s.players[player];
    const structures = Object.create(null) as Record<string, ActorId[]>;
    const structureIds: ActorId[] = [];
    const harvesters: ActorId[] = [];
    let structureCount = 0;
    for (const a of s.actors) {
      if (a.owner !== player || a.dead) continue;
      if (a.structure) {
        (structures[a.defId] ??= []).push(a.id);
        structureIds.push(a.id);
        structureCount++;
      } else if (a.harvester && liveUnit(a)) harvesters.push(a.id);
    }
    const output = p?.powerOutput ?? 0;
    const drain = p?.powerDrain ?? 0;
    return {
      structures,
      structureIds,
      structureCount,
      harvesters,
      powerOutput: output,
      powerDrain: drain,
      powerMargin: output - drain,
      funds: p ? availableFunds(p) : 0,
      credits: p?.credits ?? 0,
      ore: p?.ore ?? 0,
      oreCapacity: p?.oreCapacity ?? 0,
      center: baseOf(world, player),
    };
  };

  return {
    player,
    difficulty,
    mode,
    rules,
    get map(): GameMap {
      return state().map;
    },
    tick: () => state().tick,
    analysis: () => getMapAnalysis(world),
    isEnemy,
    units: (tag?: string) => {
      const s = state();
      const out: SeenActor[] = [];
      for (const a of s.actors) {
        if (a.owner !== player || !liveUnit(a)) continue;
        if (tag !== undefined && !defHasTag(unitDef(a.defId), tag)) continue;
        out.push(seen(s, a));
      }
      return out;
    },
    enemyUnits,
    enemyStructures,
    threatNear,
    ownBase,
    enemyBases: () => (mode === 'omniscient' ? basesOf(world).filter((b) => isEnemy(b.player) && !state().players[b.player]?.defeated) : []),
  };
}
