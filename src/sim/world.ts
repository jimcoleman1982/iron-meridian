/**
 * The world: plain-data state plus the static rules, and `enqueue`, the only
 * way in from outside (scaffold section 3 rule 7). `stepWorld` in tick.ts
 * advances it one tick.
 */
import { createRng } from '../core/rng';
import type { ActorId, PlayerId } from '../core/ids';
import { NO_ACTOR } from '../core/ids';
import { createCellLayers, initCellLayers } from './map/cells';
import { createBuckets } from './spatial';
import { createVisibilityLayers } from './map/visibility';
import { newOreScan } from './systems/ore';
import { emptyPrimaries, emptyProduction } from './systems/production';
import { techLevelForSetting } from './systems/techTree';
import { alliancesFromTeams, newVictory } from './systems/victory';
import type { GameMap } from './map/types';
import type { Rules } from './rules/load';
import { compareScheduled, type CommandInput, type ScheduledCommand } from './commands';
import type { SimEvent } from './events';
import type { Actor, PlayerState, WorldState } from './types';

export interface World {
  readonly rules: Rules;
  readonly state: WorldState;
  /**
   * Events produced by the last tick. Output only: `stepWorld` clears it at
   * the start of each tick, and nothing in the sim reads it.
   */
  readonly events: SimEvent[];
  /**
   * Queues a command for its tick. Returns false (and queues nothing) when
   * the tick has already run. Commands for the same tick apply in order of
   * player, then the order they were enqueued.
   */
  enqueue(input: CommandInput): boolean;
}

export interface PlayerSetup {
  faction: string;
  /** Starting credits; skirmish setup passes rules.flags.defaultCredits (src/game/replay.ts). */
  credits: number;
  /** Skirmish tech setting 0 to 10 (card 403); default rules.flags.defaultTechSetting. */
  techSetting?: number;
  /** Computer-controlled (card 303); default false, a human player. */
  ai?: boolean;
  /** Card 405: players with the same team number start allied; no team (the default) means everyone else is an enemy. */
  team?: number;
}

export interface WorldSetup {
  rules: Rules;
  map: GameMap;
  seed: number;
  /** Player ids are the indices of this list. */
  players: readonly PlayerSetup[];
}

export function createWorldState(setup: WorldSetup): WorldState {
  const { map } = setup;
  const alliances = alliancesFromTeams(setup.players.map((p) => p.team));
  const players: PlayerState[] = setup.players.map((p, id) => ({
    id,
    faction: p.faction,
    credits: p.credits,
    // Card 404: no storage until a refinery or silo stands; updateStorage fills it in at the end of each tick.
    ore: 0,
    oreCapacity: 0,
    silosAlertTick: -1,
    firepowerPercent: 100,
    armorPercent: 100,
    ai: p.ai === true,
    // Card 402: no structures yet, so nothing drains; the power system fills these in at the end of each tick.
    powerOutput: 0,
    powerDrain: 0,
    powerFraction: 100,
    lowPower: false,
    radarOnline: false,
    supportPowerPaused: false,
    padReloadPercent: 100,
    powerAlert: false,
    powerSteadyTicks: 0,
    // Card 403: production starts empty; options fill in on the first tick.
    techLevel: techLevelForSetting(setup.rules, p.techSetting ?? setup.rules.flags.defaultTechSetting),
    countryBuildPercent: 100,
    difficultyBuildPercent: 100,
    production: emptyProduction(),
    primaryFactory: emptyPrimaries(),
    options: [],
    fundsAlertTick: -1,
    // Card 405: the alliance table, and nothing owned yet (the victory phase counts new objects).
    alliedWith: alliances[id] ?? [],
    liveObjects: 0,
    defeated: false,
    // Card 1201: no enemy structure seen yet.
    knownStructures: [],
  }));
  const state: WorldState = {
    version: 1,
    tick: 0,
    rng: createRng(setup.seed),
    map,
    ...createCellLayers(map.w * map.h),
    zonesDirty: false,
    pathQueue: [],
    oreScan: newOreScan(map, setup.rules),
    victory: newVictory(),
    buckets: createBuckets(map.w, map.h),
    // Card 501: nothing revealed yet; the vision pass at the end of each tick fills it in.
    ...createVisibilityLayers(map.w * map.h, players.length),
    players,
    actors: [],
    nextId: 1,
    nextSeq: 0,
    pending: [],
  };
  initCellLayers(state, setup.rules);
  return state;
}

/** Wraps an existing state (a new game or, later, a loaded save) as a World. */
export function worldFromState(rules: Rules, state: WorldState): World {
  const events: SimEvent[] = [];
  return {
    rules,
    state,
    events,
    enqueue(input: CommandInput): boolean {
      if (!Number.isInteger(input.tick) || input.tick < state.tick) return false;
      const scheduled: ScheduledCommand = { tick: input.tick, player: input.player, cmd: input.cmd, seq: state.nextSeq++ };
      // Insert after every command that sorts before or equal to it.
      let i = state.pending.length;
      while (i > 0 && compareScheduled(state.pending[i - 1]!, scheduled) > 0) i--;
      state.pending.splice(i, 0, scheduled);
      return true;
    },
  };
}

export function createWorld(setup: WorldSetup): World {
  return worldFromState(setup.rules, createWorldState(setup));
}

// ---- Read-only queries (also used by input code) ----

/** Actor by id, or undefined. Binary search over the id-ordered list. */
export function getActor(state: WorldState, id: ActorId): Actor | undefined {
  const list = state.actors;
  let lo = 0;
  let hi = list.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const a = list[mid]!;
    if (a.id === id) return a;
    if (a.id < id) lo = mid + 1;
    else hi = mid - 1;
  }
  return undefined;
}

/** The vehicle holding or claiming a cell, or undefined. */
export function vehicleAtCell(state: WorldState, cell: number): Actor | undefined {
  if (cell < 0 || cell >= state.vehicleAt.length) return undefined;
  const id = state.vehicleAt[cell] ?? NO_ACTOR;
  return id === NO_ACTOR ? undefined : getActor(state, id);
}

export function getPlayer(state: WorldState, id: PlayerId): PlayerState | undefined {
  return state.players[id];
}

/** Adds an actor with the next id. Ids only grow, so appending keeps the list in id order. */
export function addActor(state: WorldState, fields: Omit<Actor, 'id'>): Actor {
  const actor: Actor = { id: state.nextId++, ...fields };
  state.actors.push(actor);
  return actor;
}
