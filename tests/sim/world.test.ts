import { describe, expect, it } from 'vitest';
import { cellCenterLepton, FACING_EAST, FACING_NORTH } from '../../src/core/fixed';
import type { Command } from '../../src/sim/commands';
import { SimEventBus, type SimEvent } from '../../src/sim/events';
import { hashWorldState } from '../../src/sim/hash';
import type { GameMap } from '../../src/sim/map/types';
import { defaultRules } from '../../src/sim/rules/load';
import { DIAGONAL_STEP, straightLine } from '../../src/sim/systems/movement';
import { runTicks, stepWorld } from '../../src/sim/tick';
import { createWorld, getActor, type World } from '../../src/sim/world';
import { cellAt, mapFromAscii } from '../helpers/mapFromAscii';

const rules = defaultRules();
const TANK = rules.unitById.medium_tank!;

const OPEN = `
  . . . . . . . . . . . . . . . .
  . . . . . . . . . . . . . . . .
  . . . . . . . . . . . . . . . .
  . . . . . . . . . . . . . . . .`;

function newWorld(map: GameMap, seed = 1): World {
  return createWorld({
    rules,
    map,
    seed,
    players: [
      { faction: 'concord', credits: 10000 },
      { faction: 'directorate', credits: 10000 },
    ],
  });
}

function spawn(world: World, x: number, y: number, facing = FACING_EAST, owner = 0, tick = world.state.tick): void {
  world.enqueue({ tick, player: owner, cmd: { t: 'spawn', def: 'medium_tank', owner, cell: cellAt(world.state.map, x, y), facing } });
}

function move(world: World, ids: number[], x: number, y: number, player = 0, tick = world.state.tick): void {
  world.enqueue({ tick, player, cmd: { t: 'move', ids, cell: cellAt(world.state.map, x, y) } });
}

/** Steps until a moveArrived event for `id`; returns the ticks run and the event. */
function runUntilArrived(world: World, id: number, limit = 2000): { ticks: number; event: SimEvent & { kind: 'moveArrived' } } {
  for (let t = 1; t <= limit; t++) {
    for (const e of stepWorld(world)) if (e.kind === 'moveArrived' && e.id === id) return { ticks: t, event: e };
  }
  throw new Error(`actor ${id} did not arrive in ${limit} ticks`);
}

/** Expected driving ticks for a straight run, from the unit speed and the land's speed percent (research/02 section 5.2). */
function driveTicks(cells: number, percent: number): number {
  const terrain = Math.trunc((percent * 256) / 100);
  const perTick = TANK.maxSpeed * terrain; // 1/256 leptons
  return Math.ceil((cells * 256 * 256) / perTick);
}

describe('world, commands and the tick', () => {
  it('spawns through a command and emits spawned', () => {
    const world = newWorld(mapFromAscii(OPEN));
    spawn(world, 2, 1);
    const events = stepWorld(world);
    expect(events).toEqual([{ kind: 'spawned', tick: 0, id: 1, defId: 'medium_tank', owner: 0, cell: cellAt(world.state.map, 2, 1) }]);
    const a = getActor(world.state, 1)!;
    expect(a.pos).toEqual({ x: cellCenterLepton(2), y: cellCenterLepton(1), cell: cellAt(world.state.map, 2, 1) });
    expect(a.health).toEqual({ hp: TANK.hp, max: TANK.hp });
    expect(world.state.vehicleAt[a.pos!.cell]).toBe(1);
    expect(world.state.tick).toBe(1);
  });

  it('refuses commands for ticks that already ran', () => {
    const world = newWorld(mapFromAscii(OPEN));
    runTicks(world, 3);
    expect(world.enqueue({ tick: 2, player: 0, cmd: { t: 'move', ids: [1], cell: 0 } })).toBe(false);
    expect(world.enqueue({ tick: 3, player: 0, cmd: { t: 'move', ids: [1], cell: 0 } })).toBe(true);
  });

  it('a unit ordered 10 cells away on clear ground arrives in the tick count its speed gives', () => {
    const world = newWorld(mapFromAscii(OPEN));
    spawn(world, 2, 1, FACING_EAST);
    stepWorld(world);
    move(world, [1], 12, 1);
    const { ticks, event } = runUntilArrived(world, 1);
    expect(driveTicks(10, 80)).toBe(161); // 20 leptons per tick x 80% clear for a track, 2560 leptons
    expect(ticks).toBe(driveTicks(10, 80));
    expect(event.blocked).toBe(false);
    const a = getActor(world.state, 1)!;
    expect(a.pos).toEqual({ x: cellCenterLepton(12), y: cellCenterLepton(1), cell: cellAt(world.state.map, 12, 1) });
    expect(a.mobile!.dest).toBe(-1);
    // The old cell is free, the new one held.
    expect(world.state.vehicleAt[cellAt(world.state.map, 2, 1)]).toBe(0);
    expect(world.state.vehicleAt[cellAt(world.state.map, 12, 1)]).toBe(1);
  });

  it('turns at its ROT before driving, and road is faster than clear', () => {
    const map = mapFromAscii(`
      . . . . . . . . . . . . . . . .
      = = = = = = = = = = = = = = = =
      . . . . . . . . . . . . . . . .`);
    const world = newWorld(map);
    spawn(world, 2, 1, FACING_NORTH);
    stepWorld(world);
    move(world, [1], 12, 1);
    const { ticks } = runUntilArrived(world, 1);
    const turnTicks = Math.ceil(64 / TANK.turnRate); // north to east, 64 facing units
    expect(turnTicks).toBe(13);
    expect(driveTicks(10, 100)).toBe(128);
    expect(ticks).toBe(turnTicks + driveTicks(10, 100));
    expect(getActor(world.state, 1)!.facing).toBe(FACING_EAST);
  });

  it('moves diagonally along a straight line of cells', () => {
    expect(straightLine(0, 0, 3, 3)).toEqual([[1, 1], [2, 2], [3, 3]]);
    expect(straightLine(0, 0, 4, 1)).toHaveLength(4);
    const world = newWorld(mapFromAscii(OPEN));
    spawn(world, 0, 0, 96); // facing south-east
    stepWorld(world);
    move(world, [1], 3, 3);
    const { ticks } = runUntilArrived(world, 1);
    expect(ticks).toBe(Math.ceil((3 * DIAGONAL_STEP * 256) / (TANK.maxSpeed * 204)));
    expect(getActor(world.state, 1)!.pos!.cell).toBe(cellAt(world.state.map, 3, 3));
  });

  it('a blocked cell stops it in front of the block', () => {
    const map = mapFromAscii(`
      . . . . . . . . . . . . . . . .
      . . . . . . ^ . . . . . . . . .
      . . . . . . . . . . . . . . . .`);
    const world = newWorld(map);
    spawn(world, 1, 1);
    stepWorld(world);
    move(world, [1], 11, 1);
    const { ticks, event } = runUntilArrived(world, 1);
    expect(event.blocked).toBe(true);
    expect(event.cell).toBe(cellAt(map, 5, 1));
    expect(ticks).toBe(driveTicks(4, 80));
    expect(getActor(world.state, 1)!.mobile!.dest).toBe(-1);
  });

  it('a cell held by another unit stops it too, and units never share a cell', () => {
    const world = newWorld(mapFromAscii(OPEN));
    spawn(world, 1, 1);
    spawn(world, 6, 1);
    stepWorld(world);
    move(world, [1], 11, 1);
    const { event } = runUntilArrived(world, 1);
    expect(event).toMatchObject({ blocked: true, cell: cellAt(world.state.map, 5, 1) });
    expect(world.state.vehicleAt[cellAt(world.state.map, 6, 1)]).toBe(2);
  });

  it('drops orders for units the player does not own', () => {
    const world = newWorld(mapFromAscii(OPEN));
    spawn(world, 1, 1);
    stepWorld(world);
    move(world, [1], 8, 1, 1);
    runTicks(world, 30);
    expect(getActor(world.state, 1)!.pos!.cell).toBe(cellAt(world.state.map, 1, 1));
  });

  it('does not spawn onto blocked terrain or an occupied cell', () => {
    const map = mapFromAscii(`
      . ^ . .
      . . . .`);
    const world = newWorld(map);
    spawn(world, 1, 0);
    spawn(world, 2, 0);
    spawn(world, 2, 0);
    stepWorld(world);
    expect(world.state.actors.map((a) => a.id)).toEqual([1]);
  });

  it('publishes events on the bus', () => {
    const world = newWorld(mapFromAscii(OPEN));
    const bus = new SimEventBus();
    const seen: string[] = [];
    bus.on('spawned', (e) => seen.push(`spawned ${e.id}`));
    bus.on('moveArrived', (e) => seen.push(`arrived ${e.id} ${e.blocked}`));
    spawn(world, 1, 1);
    move(world, [1], 2, 1, 0, 1);
    for (let i = 0; i < 40; i++) bus.publish(stepWorld(world));
    expect(seen).toEqual(['spawned 1', 'arrived 1 false']);
  });
});

describe('determinism', () => {
  /** A scripted game: four tanks, crossing orders, reorders mid-move. */
  function script(): { tick: number; player: number; cmd: Command }[] {
    const map = mapFromAscii(OPEN);
    const c = (x: number, y: number) => cellAt(map, x, y);
    return [
      { tick: 0, player: 0, cmd: { t: 'spawn', def: 'medium_tank', owner: 0, cell: c(0, 0), facing: 0 } },
      { tick: 0, player: 0, cmd: { t: 'spawn', def: 'light_tank', owner: 0, cell: c(0, 3), facing: 40 } },
      { tick: 0, player: 1, cmd: { t: 'spawn', def: 'medium_tank', owner: 1, cell: c(15, 0), facing: 200 } },
      { tick: 0, player: 1, cmd: { t: 'spawn', def: 'ranger', owner: 1, cell: c(15, 3), facing: 128 } },
      { tick: 5, player: 0, cmd: { t: 'move', ids: [1], cell: c(14, 3) } },
      { tick: 5, player: 1, cmd: { t: 'move', ids: [3], cell: c(1, 3) } },
      { tick: 9, player: 0, cmd: { t: 'move', ids: [2], cell: c(15, 1) } },
      { tick: 40, player: 1, cmd: { t: 'move', ids: [4], cell: c(0, 1) } },
      { tick: 75, player: 0, cmd: { t: 'move', ids: [1, 2], cell: c(7, 2) } },
      { tick: 200, player: 1, cmd: { t: 'move', ids: [3, 4], cell: c(12, 0) } },
    ];
  }

  function hashes(commands: { tick: number; player: number; cmd: Command }[], seed: number): number[] {
    const world = newWorld(mapFromAscii(OPEN), seed);
    for (const c of commands) world.enqueue(c);
    const out: number[] = [];
    for (let t = 1; t <= 600; t++) {
      stepWorld(world);
      if (t % 30 === 0) out.push(hashWorldState(world.state));
    }
    return out;
  }

  it('same seed and command log give the same hash every 30 ticks', () => {
    const a = hashes(script(), 42);
    const b = hashes(script(), 42);
    expect(a).toHaveLength(20);
    expect(b).toEqual(a);
  });

  it('a different command log gives a different hash', () => {
    const a = hashes(script(), 42);
    const changed = script();
    changed[4] = { ...changed[4]!, tick: 6 };
    expect(hashes(changed, 42)).not.toEqual(a);
  });

  it('commands enqueued in a different order within a tick still apply in (player, seq) order', () => {
    const forward = script();
    // Player 1's commands enqueued before player 0's; each player's own order kept.
    const byPlayer = (p: number) => forward.filter((c) => c.player === p);
    const interleaved = [...byPlayer(1), ...byPlayer(0)];
    expect(hashes(interleaved, 42)).toEqual(hashes(forward, 42));
  });
});
