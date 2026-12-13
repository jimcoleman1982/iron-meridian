import { describe, expect, it } from 'vitest';
import { playReplay as play, ReplayError, replayFileName, type Replay } from '../../src/game/replay';
import { createGame } from '../../src/game/session';
import { MemorySaveStore, QUICK_SLOT, quickLoad, quickSave } from '../../src/game/saveLoad';
import type { Command } from '../../src/sim/commands';
import { hashWorldState } from '../../src/sim/hash';
import { defaultRules } from '../../src/sim/rules/load';
import { compiledMapJson, GROUP_MOVE_FILE, loadCompiledMap, playReplay, readGolden } from '../helpers/golden';

const golden = readGolden(GROUP_MOVE_FILE);
const rules = defaultRules();
/** Dev map width, for cell numbers. */
const W = loadCompiledMap('dev-flat').w;

/** A copy of the golden with one command changed. */
function tampered(change: (r: Replay) => void): Replay {
  const r = JSON.parse(JSON.stringify(golden)) as Replay;
  change(r);
  return r;
}

describe('replay player', () => {
  it('plays the golden back with no divergence', () => {
    const result = playReplay(golden);
    expect(result.divergence).toBeNull();
    expect(result.hashes).toEqual(golden.hashes);
  });

  it('reports the first diverging checkpoint when a move order is tampered with', () => {
    const backIndex = golden.commands.map((c) => c.cmd.t).lastIndexOf('moveGroup');
    const back = golden.commands[backIndex]!;
    const r = tampered((x) => {
      const cmd = x.commands[backIndex]!.cmd as Extract<Command, { t: 'moveGroup' }>;
      cmd.cell += 1;
    });
    const result = playReplay(r);
    // The order applies on tick `back.tick`, so the state after it (tick back.tick + 1) is the first that can differ.
    const expectedTick = Math.ceil((back.tick + 1) / golden.hashEvery) * golden.hashEvery;
    expect(result.divergence).not.toBeNull();
    expect(result.divergence!.tick).toBe(expectedTick);
    expect(result.divergence!.lastGoodTick).toBe(expectedTick - golden.hashEvery);
    expect(result.divergence!.expected).toBe(golden.hashes[result.divergence!.index]);
    expect(result.hashes.slice(0, result.divergence!.index)).toEqual(golden.hashes.slice(0, result.divergence!.index));
  });

  it('reports the first checkpoint when the first order is moved one tick later', () => {
    const east = golden.commands.findIndex((c) => c.cmd.t === 'moveGroup');
    const result = playReplay(
      tampered((x) => {
        x.commands[east]!.tick += 1;
      }),
      { stopAtDivergence: true },
    );
    expect(result.divergence).toMatchObject({ index: 0, tick: golden.hashEvery, lastGoodTick: 0 });
    expect(result.hashes).toHaveLength(1);
  });

  it('refuses a replay recorded with other content or for another map', () => {
    expect(() => playReplay({ ...golden, rulesHash: golden.rulesHash + 1 })).toThrow(ReplayError);
    expect(() => play({ ...golden, map: 'elsewhere' }, compiledMapJson(golden.map), rules)).toThrow(/map "elsewhere"/);
  });
});

describe('replays recorded from a live game', () => {
  it('a session records its commands and hashes, and the export plays back identically', () => {
    const game = createGame(loadCompiledMap('dev-flat'), rules);
    // Card 401: player 0's MCV and 13-unit start force are ids 1 to 14.
    const ids = Array.from({ length: 14 }, (_, i) => i + 1);
    for (let t = 0; t < 400; t++) {
      if (t === 5) game.issue({ t: 'moveGroup', ids: ids.slice(1, 8), cell: 14 * W + 24 });
      if (t === 120) game.issue({ t: 'moveGroup', ids: ids.slice(8), cell: 8 * W + 12 });
      if (t === 130) game.issue({ t: 'deploy', id: 1 });
      if (t === 121) game.issue({ t: 'move', ids: [3], cell: 2 * W + 2 });
      game.step();
    }
    const replay = JSON.parse(JSON.stringify(game.exportReplay('test'))) as Replay;
    expect(replay).toMatchObject({ description: 'test', map: 'dev-flat', ticks: 400, hashEvery: 30, rulesHash: rules.hash });
    // Player 0's MCV and 13-unit start force (card 401), player 1's 12-unit enemy force (card 302), its 9-unit
    // outpost (card 303), the outpost's power plant and pillbox (card 401) and player 1's MCV (card 406).
    expect(replay.commands.filter((c) => c.cmd.t === 'spawn')).toHaveLength(38);
    expect(game.world.state.actors.filter((a) => a.structure).map((a) => a.defId)).toEqual(['power_plant', 'pillbox', 'construction_yard']);
    expect(replay.hashes).toHaveLength(13);
    expect(replayFileName(replay)).toBe('iron-meridian-replay-dev-flat-t400.json');
    const result = playReplay(replay);
    expect(result.divergence).toBeNull();
    expect(result.hashes).toEqual(replay.hashes);
  });

  it('quick save, play on, quick load: the world goes back and the exported replay still plays back from tick 0', async () => {
    const store = new MemorySaveStore();
    expect(await quickLoad(store, rules)).toBeNull();
    const game = createGame(loadCompiledMap('dev-flat'), rules);
    const ids = Array.from({ length: 30 }, (_, i) => i + 1);
    game.issue({ t: 'moveGroup', ids, cell: 14 * W + 24 });
    for (let t = 0; t < 200; t++) game.step();
    const slot = await quickSave(store, game, { x: 120, y: 48 }, 1_700_000_000_000);
    expect(slot).toMatchObject({ name: QUICK_SLOT, mapId: 'dev-flat', tick: 200, camera: { x: 120, y: 48 } });
    const savedPositions = game.world.state.actors.map((a) => [a.pos!.x, a.pos!.y]);
    const savedHash = hashWorldState(game.world.state);

    // Play on somewhere else.
    game.issue({ t: 'moveGroup', ids, cell: 3 * W + 3 });
    for (let t = 0; t < 150; t++) game.step();
    expect(game.world.state.actors.map((a) => [a.pos!.x, a.pos!.y])).not.toEqual(savedPositions);

    const loaded = (await quickLoad(store, rules))!;
    expect(loaded.camera).toEqual({ x: 120, y: 48 });
    game.replace(loaded.world, loaded.recorder);
    expect(game.world.state.tick).toBe(200);
    expect(game.world.state.actors.map((a) => [a.pos!.x, a.pos!.y])).toEqual(savedPositions);
    expect(hashWorldState(game.world.state)).toBe(savedHash);

    // Keep playing after the load; the replay covers tick 0 to now along the loaded timeline.
    game.issue({ t: 'moveGroup', ids, cell: 20 * W + 6 });
    for (let t = 0; t < 130; t++) game.step();
    const replay = game.exportReplay();
    expect(replay.ticks).toBe(330);
    expect(replay.hashes).toHaveLength(11);
    const result = playReplay(replay);
    expect(result.divergence).toBeNull();
    expect(hashWorldState(result.world.state)).toBe(hashWorldState(game.world.state));
  });
});
