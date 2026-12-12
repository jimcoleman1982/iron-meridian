/**
 * Replays (research/04 section 3 "Why this gives replays", card 204). A
 * replay is a map id, a seed, the rules hash, the command log and the world
 * hash every `hashEvery` ticks. Playing it back builds a new world from the
 * map and seed exactly as a skirmish does, feeds every command in at its
 * tick, runs headless as fast as it can and compares the hashes; the first
 * checkpoint that differs is reported.
 *
 * The same format is used for the golden replays in tests/golden/ and for
 * the replay a live session exports (F6) so a bug can be sent and played
 * back. Players are not stored: like a skirmish, a replay has one player
 * per map start with factions alternating and the default credits
 * (`skirmishPlayers`). When the skirmish setup screen (card 1302) adds
 * choices, they go into the replay.
 *
 * Checkpoints: `hashes[i]` is the world hash once `(i + 1) * hashEvery`
 * ticks have run (state.tick equals that number).
 */
import type { CommandInput } from '../sim/commands';
import { hashWorldState } from '../sim/hash';
import { loadMap } from '../sim/map/load';
import type { GameMap } from '../sim/map/types';
import type { Rules } from '../sim/rules/load';
import { stepWorld } from '../sim/tick';
import type { WorldState } from '../sim/types';
import { createWorld, type PlayerSetup, type World } from '../sim/world';

export const REPLAY_HASH_EVERY = 30;

export interface Replay {
  /** What the replay shows or exercises (goldens and bug reports). */
  description?: string;
  /** Map id (maps/<id>.map.txt, served as assets/maps/<id>.json). */
  map: string;
  seed: number;
  /** Rules.hash of the content it was recorded with. */
  rulesHash: number;
  /** Ticks to run. */
  ticks: number;
  hashEvery: number;
  /** Every command, in the order it was enqueued. */
  commands: CommandInput[];
  /** World hash after every `hashEvery`-th tick, up to `ticks`. */
  hashes: number[];
}

export class ReplayError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReplayError';
  }
}

/** The skirmish player list for a map: one per start, factions alternating, default credits, every player after the first an AI. */
export function skirmishPlayers(map: GameMap, rules: Rules): PlayerSetup[] {
  const factions = rules.factions.map((f) => f.id);
  // Player 0 is the local human; every other start is a computer player (card 303).
  const players = map.starts.map((_, i) => ({ faction: factions[i % factions.length] ?? 'concord', credits: rules.flags.defaultCredits, ai: i > 0 }));
  if (players.length === 0) players.push({ faction: factions[0] ?? 'concord', credits: rules.flags.defaultCredits, ai: false });
  return players;
}

/** A new skirmish world on a loaded map (the map object becomes the world's; load a fresh one per world). */
export function newSkirmishWorld(map: GameMap, rules: Rules, seed: number): World {
  return createWorld({ rules, map, seed, players: skirmishPlayers(map, rules) });
}

/**
 * Records a replay while a game runs: every command enqueued, and the world
 * hash at each checkpoint. A recorder resumed from a saved replay carries
 * on from the save's tick, so a loaded game still exports a replay that
 * plays back from tick 0.
 */
export class ReplayRecorder {
  private readonly commands: CommandInput[];
  private readonly hashes: number[];
  private tick: number;

  constructor(
    readonly map: string,
    readonly seed: number,
    readonly rulesHash: number,
    readonly hashEvery = REPLAY_HASH_EVERY,
    from?: Pick<Replay, 'commands' | 'hashes' | 'ticks'>,
  ) {
    this.commands = from ? from.commands.map((c) => JSON.parse(JSON.stringify(c)) as CommandInput) : [];
    this.hashes = from ? [...from.hashes] : [];
    this.tick = from?.ticks ?? 0;
  }

  /** Continues a recorded replay (from a save). */
  static resume(replay: Replay): ReplayRecorder {
    return new ReplayRecorder(replay.map, replay.seed, replay.rulesHash, replay.hashEvery, replay);
  }

  /** Call for every command the world accepted. */
  record(input: CommandInput): void {
    this.commands.push(JSON.parse(JSON.stringify(input)) as CommandInput);
  }

  /** Call after every tick. */
  afterTick(state: WorldState): void {
    this.tick = state.tick;
    if (state.tick > 0 && state.tick % this.hashEvery === 0) this.hashes[state.tick / this.hashEvery - 1] = hashWorldState(state);
  }

  /** The replay so far: ticks up to the last tick run, commands given so far (some may wait for later ticks). */
  snapshot(description?: string): Replay {
    const count = Math.floor(this.tick / this.hashEvery);
    return {
      ...(description ? { description } : {}),
      map: this.map,
      seed: this.seed,
      rulesHash: this.rulesHash,
      ticks: this.tick,
      hashEvery: this.hashEvery,
      commands: this.commands.map((c) => JSON.parse(JSON.stringify(c)) as CommandInput),
      hashes: this.hashes.slice(0, count),
    };
  }
}

export interface Divergence {
  /** Index into `hashes` of the first checkpoint that differs. */
  index: number;
  /** The tick of that checkpoint: the state first differs on or before it, after the previous checkpoint. */
  tick: number;
  /** The last checkpoint tick that still matched (0 when none). */
  lastGoodTick: number;
  expected: number;
  actual: number;
}

export interface ReplayResult {
  /** Hash at every checkpoint that was run. */
  hashes: number[];
  /** The first checkpoint whose hash differs from the replay's, or null when all match. */
  divergence: Divergence | null;
  /** The world at the end. */
  world: World;
}

export interface PlayOptions {
  /** Stop at the first differing checkpoint (default false: run every tick). */
  stopAtDivergence?: boolean;
}

/**
 * Plays a replay back headless at full speed. `mapJson` is the map file
 * the replay names (loaded fresh here). Throws ReplayError when the rules
 * hash or the map id does not match.
 */
export function playReplay(replay: Replay, mapJson: unknown, rules: Rules, options: PlayOptions = {}): ReplayResult {
  if (replay.rulesHash !== rules.hash) {
    throw new ReplayError(`This replay was recorded with different game content (rules hash ${replay.rulesHash}, this build has ${rules.hash}).`);
  }
  const map = loadMap(mapJson, rules.terrain);
  if (map.id !== replay.map) throw new ReplayError(`This replay is for map "${replay.map}", not "${map.id}".`);
  if (!Number.isInteger(replay.hashEvery) || replay.hashEvery <= 0) throw new ReplayError('The replay has no valid hash interval.');
  const world = newSkirmishWorld(map, rules, replay.seed);
  for (const c of replay.commands) world.enqueue(c);
  const hashes: number[] = [];
  let divergence: Divergence | null = null;
  for (let t = 1; t <= replay.ticks; t++) {
    stepWorld(world);
    if (t % replay.hashEvery !== 0) continue;
    const h = hashWorldState(world.state);
    const i = hashes.length;
    hashes.push(h);
    const expected = replay.hashes[i];
    if (divergence === null && expected !== undefined && expected !== h) {
      divergence = { index: i, tick: t, lastGoodTick: i * replay.hashEvery, expected, actual: h };
      if (options.stopAtDivergence) break;
    }
  }
  return { hashes, divergence, world };
}

/** File name for an exported replay. */
export function replayFileName(replay: Replay): string {
  return `iron-meridian-replay-${replay.map}-t${replay.ticks}.json`;
}
