/**
 * Golden replays (card 203; card 204 builds the full replay harness). A
 * replay is a map, a seed, a rules hash and a command log; playing it back
 * headless must give the same world hash every `hashEvery` ticks as the
 * recorded run. The checked-in files live in tests/golden/ and are
 * regenerated on purpose with `npm run golden:update`.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { fnvInit, fnvString } from '../../src/core/hash';
import { forceSpawnCommands } from '../../src/game/session';
import type { CommandInput } from '../../src/sim/commands';
import { hashWorldState } from '../../src/sim/hash';
import { loadMap } from '../../src/sim/map/load';
import type { GameMap } from '../../src/sim/map/types';
import { BUNDLED_CONTENT, defaultRules } from '../../src/sim/rules/load';
import { stepWorld } from '../../src/sim/tick';
import { createWorld, type World } from '../../src/sim/world';
import { OUT_DIR } from '../../tools/compile-map';

export const GOLDEN_DIR = fileURLToPath(new URL('../golden/', import.meta.url));
export const GROUP_MOVE_FILE = `${GOLDEN_DIR}groupMove.replay.json`;

export interface Replay {
  /** What this replay exercises. */
  description: string;
  /** Map id, compiled from maps/<id>.map.txt. */
  map: string;
  seed: number;
  /** FNV-1a of the bundled content, so a rules change shows up as such. */
  rulesHash: number;
  /** Ticks to run. */
  ticks: number;
  hashEvery: number;
  commands: CommandInput[];
  /** World hash after every `hashEvery`-th tick. */
  hashes: number[];
}

/** Hash of the content bundle the sim runs on. */
export function rulesHash(): number {
  return fnvString(fnvInit(), JSON.stringify(BUNDLED_CONTENT));
}

export function loadCompiledMap(id: string): GameMap {
  return loadMap(JSON.parse(readFileSync(`${OUT_DIR}${id}.json`, 'utf8')), defaultRules().terrain);
}

/** A fresh world for a replay: one player per map start, factions alternating, as a skirmish sets up. */
export function replayWorld(mapId: string, seed: number): World {
  const rules = defaultRules();
  const map = loadCompiledMap(mapId);
  const factions = rules.factions.map((f) => f.id);
  const players = map.starts.map((_, i) => ({ faction: factions[i % factions.length]!, credits: rules.flags.defaultCredits }));
  return createWorld({ rules, map, seed, players });
}

/** Plays a replay headless and returns the hash list (and the world at the end). */
export function playReplay(replay: Pick<Replay, 'map' | 'seed' | 'ticks' | 'hashEvery' | 'commands'>): { hashes: number[]; world: World } {
  const world = replayWorld(replay.map, replay.seed);
  for (const c of replay.commands) world.enqueue(c);
  const hashes: number[] = [];
  for (let t = 1; t <= replay.ticks; t++) {
    stepWorld(world);
    if (t % replay.hashEvery === 0) hashes.push(hashWorldState(world.state));
  }
  return { hashes, world };
}

/** Runs a world until every listed unit reports moveArrived; returns the tick it happened on. */
function untilArrived(world: World, ids: readonly number[], limit: number): number {
  const done = new Set<number>();
  for (let t = 0; t < limit && done.size < ids.length; t++) {
    for (const e of stepWorld(world)) if (e.kind === 'moveArrived' && ids.includes(e.id)) done.add(e.id);
  }
  if (done.size < ids.length) throw new Error(`only ${done.size} of ${ids.length} units arrived`);
  return world.state.tick;
}

const MAP = 'dev-flat';
const SEED = 0x1996;
const HASH_EVERY = 30;
/** East of the river, past the bridge, and back to the start. */
const EAST = { x: 24, y: 14 };
const PAUSE_TICKS = 15;

/**
 * The card 203 golden: the 30-unit test force (10 medium tanks, 10 light
 * tanks, 10 riflemen) on the dev map, group-moved across the river to the
 * east, then back to the start once all have arrived.
 */
export function buildGroupMoveReplay(): Replay {
  const probe = replayWorld(MAP, SEED);
  const map = probe.state.map;
  const start = map.starts[0]!;
  const commands: CommandInput[] = forceSpawnCommands(probe, 0, start.cell).map((cmd) => ({ tick: 0, player: 0, cmd }));
  const ids = commands.map((_, i) => i + 1);
  const east: CommandInput = { tick: 1, player: 0, cmd: { t: 'moveGroup', ids, cell: EAST.y * map.w + EAST.x } };
  for (const c of [...commands, east]) probe.enqueue(c);
  const backTick = untilArrived(probe, ids, 5000) + PAUSE_TICKS;
  const back: CommandInput = { tick: backTick, player: 0, cmd: { t: 'moveGroup', ids, cell: start.cell } };
  probe.enqueue(back);
  const endTick = untilArrived(probe, ids, 5000);
  const ticks = Math.ceil((endTick + HASH_EVERY) / HASH_EVERY) * HASH_EVERY;
  const log = [...commands, east, back];
  const replay = { map: MAP, seed: SEED, ticks, hashEvery: HASH_EVERY, commands: log };
  return {
    description: '30 mixed units (10 medium tanks, 10 light tanks, 10 riflemen) group-moved across the dev map river and back',
    ...replay,
    rulesHash: rulesHash(),
    hashes: playReplay(replay).hashes,
  };
}
