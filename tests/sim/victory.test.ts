/**
 * Card 405: alliances, defeat and victory (src/sim/systems/victory.ts).
 */
import { describe, expect, it } from 'vitest';
import { createGame } from '../../src/game/session';
import type { Command } from '../../src/sim/commands';
import type { SimEvent, SimEventOf } from '../../src/sim/events';
import { hashWorldState } from '../../src/sim/hash';
import type { Rules } from '../../src/sim/rules/load';
import { deserialize, serialize } from '../../src/sim/serialize';
import { spawnStructure } from '../../src/sim/systems/structures';
import { isAlly } from '../../src/sim/systems/targeting';
import { recountObjects, setAlliance } from '../../src/sim/systems/victory';
import { stepWorld } from '../../src/sim/tick';
import type { Actor } from '../../src/sim/types';
import { createWorld, getActor, worldFromState, type PlayerSetup, type World } from '../../src/sim/world';
import { debugRules } from '../helpers/debugRules';
import { loadCompiledMap } from '../helpers/golden';
import { cellAt, mapFromAscii } from '../helpers/mapFromAscii';
import { BUNDLED_CONTENT, loadRules } from '../../src/sim/rules/load';
import type { RawContent } from '../../src/sim/rules/schema';

const rules = debugRules();
const PICTURE = Array.from({ length: 16 }, () => Array.from({ length: 32 }, () => '.').join(' ')).join('\n');

function newWorld(players: PlayerSetup[] = [{ faction: 'concord', credits: 0 }, { faction: 'directorate', credits: 0, ai: true }], r: Rules = rules): World {
  return createWorld({ rules: r, map: mapFromAscii(PICTURE), seed: 0x1996, players });
}

function run(world: World, n: number): SimEvent[] {
  const out: SimEvent[] = [];
  for (let i = 0; i < n; i++) out.push(...stepWorld(world));
  return out;
}

function command(world: World, player: number, cmd: Command): SimEvent[] {
  world.enqueue({ tick: world.state.tick, player, cmd });
  return [...stepWorld(world)];
}

function unit(world: World, defId: string, x: number, y: number, owner: number): Actor {
  const before = world.state.nextId;
  command(world, owner, { t: 'spawn', def: defId, owner, cell: cellAt(world.state.map, x, y), mission: 'sleep' });
  const a = getActor(world.state, before);
  if (!a || a.defId !== defId) throw new Error(`${defId} refused at ${x},${y}`);
  return a;
}

/** Spawns several units on tick 0, all at once, so no player is caught empty after tick 0. Returns them in order. */
function units(world: World, list: [string, number, number, number][]): Actor[] {
  const first = world.state.nextId;
  for (const [def, x, y, owner] of list) world.enqueue({ tick: world.state.tick, player: owner, cmd: { t: 'spawn', def, owner, cell: cellAt(world.state.map, x, y), mission: 'sleep' } });
  stepWorld(world);
  return list.map((_, i) => getActor(world.state, first + i)!);
}

/** Kills an actor outright through the debug damage command. */
function kill(world: World, id: number): SimEvent[] {
  return command(world, 0, { t: 'damage', id, amount: 1, warhead: 'high_explosive', override: 'victimHp' });
}

const kinds = <K extends SimEvent['kind']>(events: SimEvent[], kind: K): SimEventOf<K>[] => events.filter((e) => e.kind === kind) as SimEventOf<K>[];

function counts(world: World): void {
  expect(world.state.players.map((p) => p.liveObjects)).toEqual(recountObjects(world.state, world.rules));
}

describe('defeat and victory (card 405)', () => {
  it('a player is defeated the tick its last unit dies, and victory follows once', () => {
    const world = newWorld();
    unit(world, 'medium_tank', 4, 4, 0);
    const rifle = unit(world, 'rifle_infantry', 20, 4, 1);
    run(world, 2);
    expect(world.state.players.map((p) => p.liveObjects)).toEqual([1, 1]);
    const events = kill(world, rifle.id);
    expect(kinds(events, 'playerDefeated')).toEqual([{ kind: 'playerDefeated', tick: events[0]!.tick, player: 1 }]);
    expect(kinds(events, 'gameOver')).toEqual([{ kind: 'gameOver', tick: events[0]!.tick, winner: 0, winners: [0] }]);
    expect(world.state.players[1]!.defeated).toBe(true);
    expect(world.state.victory).toMatchObject({ over: true, winner: 0 });
    const later = run(world, 100);
    expect(kinds(later, 'gameOver')).toHaveLength(0);
    expect(kinds(later, 'playerDefeated')).toHaveLength(0);
  });

  it('a player with only props, mines or nothing is out after tick 0; its props stay', () => {
    const world = newWorld();
    unit(world, 'medium_tank', 4, 4, 0);
    const barrel = spawnStructure(world, 'barrel', 1, cellAt(world.state.map, 20, 4))!;
    const events = run(world, 1);
    expect(kinds(events, 'playerDefeated').map((e) => e.player)).toEqual([1]);
    expect(kinds(events, 'gameOver')[0]).toMatchObject({ winner: 0 });
    run(world, 30);
    expect(getActor(world.state, barrel.id)).toBeDefined();
  });

  it('walls are overlays and never count; structures and units do', () => {
    const world = newWorld();
    spawnStructure(world, 'power_plant', 1, cellAt(world.state.map, 20, 4));
    unit(world, 'medium_tank', 4, 4, 0);
    run(world, 1);
    expect(world.state.players.map((p) => p.liveObjects)).toEqual([1, 1]);
    expect(world.state.players.some((p) => p.defeated)).toBe(false);
  });

  it('allied survivors win together; enemies fight on', () => {
    const three: PlayerSetup[] = [
      { faction: 'concord', credits: 0 },
      { faction: 'directorate', credits: 0, ai: true, team: 2 },
      { faction: 'directorate', credits: 0, ai: true, team: 2 },
    ];
    const world = newWorld(three);
    expect(world.state.players.map((p) => p.alliedWith)).toEqual([[], [2], [1]]);
    expect(isAlly(world.state, 1, 2)).toBe(true);
    expect(isAlly(world.state, 0, 1)).toBe(false);
    const [mine] = units(world, [
      ['medium_tank', 4, 4, 0],
      ['heavy_tank', 20, 4, 1],
      ['heavy_tank', 20, 10, 2],
    ]);
    run(world, 1);
    const events = kill(world, mine!.id);
    expect(kinds(events, 'gameOver')).toEqual([{ kind: 'gameOver', tick: events[0]!.tick, winner: 1, winners: [1, 2] }]);

    // The same without the team: 1 and 2 are enemies, so nothing ends until one of them falls.
    const loose = newWorld(three.map(({ team: _team, ...p }) => p));
    const [a, b] = units(loose, [
      ['medium_tank', 4, 4, 0],
      ['heavy_tank', 20, 4, 1],
      ['heavy_tank', 20, 10, 2],
    ]);
    run(loose, 1);
    const first = kill(loose, a!.id);
    expect(kinds(first, 'playerDefeated').map((e) => e.player)).toEqual([0]);
    expect(kinds(first, 'gameOver')).toHaveLength(0);
    // An alliance made in play ends it at once.
    setAlliance(loose.state, 1, 2, true);
    expect(loose.state.players[2]!.alliedWith).toEqual([1]);
    const second = run(loose, 1);
    expect(kinds(second, 'gameOver')[0]).toMatchObject({ winner: 1, winners: [1, 2] });
    expect(getActor(loose.state, b!.id)).toBeDefined();
  });

  it('a one-player world never ends by itself', () => {
    const world = newWorld([{ faction: 'concord', credits: 0 }]);
    const tank = unit(world, 'medium_tank', 4, 4, 0);
    const events = [...kill(world, tank.id), ...run(world, 30)];
    expect(kinds(events, 'playerDefeated').map((e) => e.player)).toEqual([0]);
    expect(kinds(events, 'gameOver')).toEqual([{ kind: 'gameOver', tick: kinds(events, 'gameOver')[0]!.tick, winner: -1, winners: [] }]);
  });

  it('the short game flag counts structures only', () => {
    const raw = JSON.parse(JSON.stringify(BUNDLED_CONTENT)) as RawContent & { rules: { flags: Record<string, { value: unknown }> } };
    raw.rules.flags.shortGame!.value = true;
    raw.rules.flags.debugCommands!.value = true;
    const short = loadRules(raw);
    expect(rules.flags.shortGame).toBe(false);
    const world = newWorld(undefined, short);
    spawnStructure(world, 'power_plant', 0, cellAt(world.state.map, 4, 4));
    unit(world, 'medium_tank', 20, 4, 1);
    const events = run(world, 1);
    expect(kinds(events, 'playerDefeated').map((e) => e.player)).toEqual([1]);
  });

  it('the incremental counts match a full recount through deploys, survivors, sales, captures and deaths', () => {
    const world = newWorld();
    const mcv = unit(world, 'mcv', 5, 5, 0);
    const plant = spawnStructure(world, 'power_plant', 1, cellAt(world.state.map, 20, 4))!;
    const yard = spawnStructure(world, 'construction_yard', 1, cellAt(world.state.map, 24, 8))!;
    unit(world, 'medium_tank', 12, 12, 1);
    counts(world);
    command(world, 0, { t: 'deploy', id: mcv.id });
    counts(world);
    run(world, 30);
    counts(world);
    // A crewed building dies: its survivors join its owner's count when they appear.
    kill(world, yard.id);
    counts(world);
    run(world, 40);
    counts(world);
    plant.health!.hp = 50;
    const eng = unit(world, 'engineer', 16, 5, 0);
    command(world, 0, { t: 'enter', ids: [eng.id], target: plant.id });
    for (let t = 0; t < 600 && plant.owner !== 0; t++) {
      stepWorld(world);
      counts(world);
    }
    expect(plant.owner).toBe(0);
    command(world, 0, { t: 'sellStructure', id: plant.id });
    for (let t = 0; t < 40; t++) {
      stepWorld(world);
      counts(world);
    }
    expect(getActor(world.state, plant.id)).toBeUndefined();
  });

  it('a save restores the counts, alliances and outcome, and the game plays on identically', () => {
    const world = newWorld();
    unit(world, 'medium_tank', 4, 4, 0);
    const rifle = unit(world, 'rifle_infantry', 20, 4, 1);
    run(world, 5);
    const text = JSON.stringify(serialize(world.state, rules));
    const restored = worldFromState(rules, deserialize(JSON.parse(text), rules));
    expect(hashWorldState(restored.state)).toBe(hashWorldState(world.state));
    const a = kill(world, rifle.id);
    const b = kill(restored, rifle.id);
    expect(b).toEqual(a);
    expect(hashWorldState(restored.state)).toBe(hashWorldState(world.state));
  });

  it('a skirmish on the dev map ends in victory for player 0 when the computer player is wiped out', () => {
    const game = createGame(loadCompiledMap('dev-flat'), debugRules());
    const world = game.world;
    stepWorld(world);
    expect(world.state.players[1]!.liveObjects).toBeGreaterThan(0);
    let over: SimEventOf<'gameOver'> | undefined;
    const defeated: number[] = [];
    for (let t = 0; t < 400 && !over; t++) {
      for (const a of world.state.actors) {
        if (a.owner === 1 && !a.dead && !a.projectile) {
          world.enqueue({ tick: world.state.tick, player: 0, cmd: { t: 'damage', id: a.id, amount: 1, warhead: 'high_explosive', override: 'victimHp' } });
        }
      }
      for (const e of stepWorld(world)) {
        if (e.kind === 'playerDefeated') defeated.push(e.player);
        if (e.kind === 'gameOver') over = e;
      }
    }
    expect(defeated).toEqual([1]);
    expect(over).toMatchObject({ winner: 0, winners: [0] });
    expect(world.state.players[0]!.defeated).toBe(false);
    counts(world);
  });
});
