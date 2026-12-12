/**
 * Golden replays (card 203, in the card 204 replay format). A replay is a
 * map, a seed, a rules hash and a command log; playing it back headless
 * must give the same world hash every `hashEvery` ticks as the recorded
 * run. The format and the player are src/game/replay.ts; this file adds
 * the disk access and the scenarios. The checked-in files live in
 * tests/golden/ and are regenerated on purpose with `npm run golden:update`.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { playReplay as play, newSkirmishWorld, type Replay, type ReplayResult } from '../../src/game/replay';
import { forceSpawnCommands } from '../../src/game/session';
import type { CommandInput } from '../../src/sim/commands';
import { loadMap } from '../../src/sim/map/load';
import type { GameMap } from '../../src/sim/map/types';
import { defaultRules } from '../../src/sim/rules/load';
import { stepWorld } from '../../src/sim/tick';
import type { World } from '../../src/sim/world';
import { OUT_DIR } from '../../tools/compile-map';

export type { Replay };

export const GOLDEN_DIR = fileURLToPath(new URL('../golden/', import.meta.url));
export const GROUP_MOVE_FILE = `${GOLDEN_DIR}groupMove.replay.json`;

/** Hash of the content bundle the sim runs on (Rules.hash). */
export function rulesHash(): number {
  return defaultRules().hash;
}

/** A compiled map's JSON, as the browser would fetch it. */
export function compiledMapJson(id: string): unknown {
  return JSON.parse(readFileSync(`${OUT_DIR}${id}.json`, 'utf8'));
}

export function loadCompiledMap(id: string): GameMap {
  return loadMap(compiledMapJson(id), defaultRules().terrain);
}

/** A fresh world for a replay: one player per map start, factions alternating, as a skirmish sets up. */
export function replayWorld(mapId: string, seed: number): World {
  return newSkirmishWorld(loadCompiledMap(mapId), defaultRules(), seed);
}

/** Plays a replay headless with the bundled rules and its compiled map. */
export function playReplay(replay: Replay, options: { stopAtDivergence?: boolean } = {}): ReplayResult {
  return play(replay, compiledMapJson(replay.map), defaultRules(), options);
}

/** Loads a checked-in golden replay. */
export function readGolden(file: string): Replay {
  return JSON.parse(readFileSync(file, 'utf8')) as Replay;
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
  const replay: Replay = {
    description: '30 mixed units (10 medium tanks, 10 light tanks, 10 riflemen) group-moved across the dev map river and back',
    map: MAP,
    seed: SEED,
    rulesHash: rulesHash(),
    ticks,
    hashEvery: HASH_EVERY,
    commands: log,
    hashes: [],
  };
  return { ...replay, hashes: playReplay(replay).hashes };
}
