import { describe, expect, it } from 'vitest';
import { FACING_EAST } from '../../src/core/fixed';
import { createRng, rngRange } from '../../src/core/rng';
import type { Command } from '../../src/sim/commands';
import { hashWorldState } from '../../src/sim/hash';
import { markCellChanged, OVERLAY } from '../../src/sim/map/cells';
import { LAND, LOCO, ZONE_CRUSHER, type GameMap } from '../../src/sim/map/types';
import { zoneOf } from '../../src/sim/map/zones';
import { findPath, octile } from '../../src/sim/path/astar';
import { CellHeap } from '../../src/sim/path/heap';
import { nearestCell } from '../../src/sim/path/groupDest';
import { defaultRules } from '../../src/sim/rules/load';
import { canEnter } from '../../src/sim/systems/movement';
import { runTicks, stepWorld } from '../../src/sim/tick';
import { createWorld, getActor, type World } from '../../src/sim/world';
import type { SimEvent } from '../../src/sim/events';
import { cellAt, mapFromAscii } from '../helpers/mapFromAscii';
import { readFileSync } from 'node:fs';
import { loadMap } from '../../src/sim/map/load';
import { OUT_DIR } from '../../tools/compile-map';

const rules = defaultRules();
const BUDGET = rules.constants.pathBudgetPerTick;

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

function spawn(world: World, x: number, y: number, def = 'medium_tank', owner = 0, facing = FACING_EAST): void {
  world.enqueue({ tick: world.state.tick, player: owner, cmd: { t: 'spawn', def, owner, cell: cellAt(world.state.map, x, y), facing } });
}

function move(world: World, ids: number[], x: number, y: number, player = 0): void {
  world.enqueue({ tick: world.state.tick, player, cmd: { t: 'move', ids, cell: cellAt(world.state.map, x, y) } });
}

type Arrived = SimEvent & { kind: 'moveArrived' };

/** Steps until every listed actor has a moveArrived event; checks occupancy each tick. */
function runUntilAllArrived(world: World, ids: number[], limit = 3000): Map<number, Arrived> {
  const done = new Map<number, Arrived>();
  for (let t = 0; t < limit && done.size < ids.length; t++) {
    for (const e of stepWorld(world)) if (e.kind === 'moveArrived' && ids.includes(e.id)) done.set(e.id, e);
    expectNoSharedCells(world);
  }
  if (done.size < ids.length) throw new Error(`only ${done.size} of ${ids.length} arrived in ${limit} ticks`);
  return done;
}

/** No two vehicles stand in or claim the same cell, and the occupancy layer agrees. */
function expectNoSharedCells(world: World): void {
  const s = world.state;
  const claimed = new Map<number, number>();
  for (const a of s.actors) {
    // Projectiles (card 302) hold no cells; infantry (card 304 crew survivors here) hold spots, not cells.
    if (a.projectile || a.pos?.spot !== undefined) continue;
    const cells = [a.pos!.cell];
    if (a.mobile && a.mobile.nextCell >= 0) cells.push(a.mobile.nextCell);
    for (const c of cells) {
      const other = claimed.get(c);
      if (other !== undefined) throw new Error(`actors ${other} and ${a.id} share cell ${c} on tick ${s.tick}`);
      claimed.set(c, a.id);
      if (s.vehicleAt[c] !== a.id) throw new Error(`vehicleAt[${c}] is ${s.vehicleAt[c]}, expected ${a.id}`);
    }
  }
}

/** Cells an actor visits, start included, until its order ends. */
function trace(world: World, id: number, limit = 3000): { cells: number[]; event: Arrived } {
  const cells = [getActor(world.state, id)!.pos!.cell];
  for (let t = 0; t < limit; t++) {
    const events = stepWorld(world);
    const c = getActor(world.state, id)!.pos!.cell;
    if (c !== cells[cells.length - 1]) cells.push(c);
    for (const e of events) if (e.kind === 'moveArrived' && e.id === id) return { cells, event: e };
  }
  throw new Error(`actor ${id} did not arrive`);
}

function isDiagonalStep(w: number, a: number, b: number): boolean {
  return a % w !== b % w && Math.floor(a / w) !== Math.floor(b / w);
}

describe('binary heap', () => {
  it('pops by lower f, then lower h, then lower cell index, with decrease-key', () => {
    const f = Int32Array.from([5, 3, 3, 3, 9, 1]);
    const h = Int32Array.from([0, 2, 1, 1, 0, 0]);
    const heap = new CellHeap(6, f, h);
    for (const c of [0, 1, 2, 3, 4]) heap.push(c);
    f[4] = 2;
    heap.decrease(4);
    const out: number[] = [];
    while (heap.size > 0) out.push(heap.pop());
    expect(out).toEqual([4, 2, 3, 1, 0]);
    expect(heap.pop()).toBe(-1);
  });
});

describe('A* search', () => {
  it('routes around a wall', () => {
    const map = mapFromAscii(`
      . . . . . . .
      . . . w . . .
      . . . w . . .
      . . . w . . .
      . . . . . . .`);
    expect(map.land[cellAt(map, 3, 2)]).toBe(LAND.wall);
    const world = newWorld(map);
    spawn(world, 1, 2);
    stepWorld(world);
    move(world, [1], 5, 2);
    const { cells, event } = trace(world, 1);
    expect(event.blocked).toBe(false);
    expect(cells[cells.length - 1]).toBe(cellAt(map, 5, 2));
    for (const c of cells) expect(map.land[c]).not.toBe(LAND.wall);
    // Over the wall's top or under its bottom, never through it.
    expect(cells.some((c) => c === cellAt(map, 3, 0) || c === cellAt(map, 3, 4))).toBe(true);
  });

  it('never cuts a corner between two blocked cells', () => {
    const map = mapFromAscii(`
      . . . .
      . ^ . .
      . . ^ .
      . . . .`);
    const start = cellAt(map, 1, 2);
    const goal = cellAt(map, 2, 1);
    const r = findPath({ grid: map, kind: LOCO.track, loco: LOCO.track, start, goal, nodeLimit: 1000 });
    expect(r.reached).toBe(true);
    const cells = [start, ...[...r.path].reverse()];
    expect(cells.length).toBeGreaterThan(2);
    for (let i = 1; i < cells.length; i++) {
      const a = cells[i - 1]!;
      const b = cells[i]!;
      if (!isDiagonalStep(map.w, a, b)) continue;
      const ax = a % map.w;
      const ay = Math.floor(a / map.w);
      const bx = b % map.w;
      const by = Math.floor(b / map.w);
      expect(map.land[ay * map.w + bx]).not.toBe(LAND.rock);
      expect(map.land[by * map.w + ax]).not.toBe(LAND.rock);
    }
    // And the step itself is refused by canEnter.
    const world = newWorld(map);
    spawn(world, 1, 2);
    stepWorld(world);
    expect(canEnter(world, getActor(world.state, 1)!, goal)).toBe('terrain');
  });

  it('costs 10 straight and 14 diagonal over 100% land, scaled up on slower land', () => {
    const road = mapFromAscii(`
      = = = =
      = = = =
      = = = =`);
    const r = findPath({ grid: road, kind: LOCO.track, loco: LOCO.track, start: cellAt(road, 0, 0), goal: cellAt(road, 3, 2), nodeLimit: 100 });
    expect(r.path).toHaveLength(3);
    expect(octile(road.w, cellAt(road, 0, 0), cellAt(road, 3, 2))).toBe(10 + 14 + 14);
    // A wheel prefers a road detour over rough ground (40%).
    const map = mapFromAscii(`
      . = = = = = .
      . , , , , , .`);
    const w = findPath({ grid: map, kind: LOCO.wheel, loco: LOCO.wheel, start: cellAt(map, 0, 1), goal: cellAt(map, 6, 1), nodeLimit: 100 });
    expect(w.reached).toBe(true);
    expect(w.path.filter((c) => map.land[c] === LAND.road).length).toBe(5);
  });

  it('gives the same path every time (fixed tie-breaks)', () => {
    const map = mapFromAscii(`
      . . . . . . . .
      . . . . . . . .
      . . . . . . . .
      . . . . . . . .`);
    const q = { grid: map, kind: LOCO.track, loco: LOCO.track, start: cellAt(map, 0, 0), goal: cellAt(map, 7, 3), nodeLimit: 1000 };
    const first = findPath(q).path;
    for (let i = 0; i < 5; i++) expect(findPath(q).path).toEqual(first);
  });

  it('returns a partial path toward the goal when the node limit runs out', () => {
    const map = mapFromAscii(`
      . . . . . . . . . . . . . . . . . . . .
      . . . . . . . . . . . . . . . . . . . .
      . . . . . . . . . . . . . . . . . . . .`);
    const r = findPath({ grid: map, kind: LOCO.track, loco: LOCO.track, start: cellAt(map, 0, 1), goal: cellAt(map, 19, 1), nodeLimit: 5 });
    expect(r.reached).toBe(false);
    expect(r.path.length).toBeGreaterThan(0);
    expect(r.path[0]! % map.w).toBeGreaterThan(0);
  });
});

describe('connectivity zones', () => {
  const SPLIT = `
    . . . ~ ~ . . .
    . . . ~ ~ . . .
    . . . ~ ~ . . .`;

  it('splits land by water for tracks but keeps the water whole for ships', () => {
    const map = mapFromAscii(SPLIT);
    const west = cellAt(map, 0, 1);
    const east = cellAt(map, 7, 1);
    expect(zoneOf(map.zones, LOCO.track, west)).not.toBe(0);
    expect(zoneOf(map.zones, LOCO.track, west)).not.toBe(zoneOf(map.zones, LOCO.track, east));
    expect(map.zones.counts[LOCO.track]).toBe(2);
    expect(map.zones.counts[LOCO.float]).toBe(1);
    expect(zoneOf(map.zones, LOCO.float, cellAt(map, 3, 0))).toBe(zoneOf(map.zones, LOCO.float, cellAt(map, 4, 2)));
    expect(zoneOf(map.zones, LOCO.float, west)).toBe(0);
    expect(zoneOf(map.zones, LOCO.wing, west)).toBe(zoneOf(map.zones, LOCO.wing, east));
  });

  it('gives crushers their own zone that crosses crushable walls but not concrete', () => {
    const map = mapFromAscii(`
      . . w . .
      . . w . .
      . . w . .`);
    const world = newWorld(map);
    const zones = world.state.map.zones;
    const west = cellAt(map, 0, 1);
    const east = cellAt(map, 4, 1);
    expect(world.state.overlay[cellAt(map, 2, 1)]).toBe(OVERLAY.wall);
    expect(zoneOf(zones, LOCO.track, west)).not.toBe(zoneOf(zones, LOCO.track, east));
    expect(zoneOf(zones, ZONE_CRUSHER, west)).toBe(zoneOf(zones, ZONE_CRUSHER, east));
    // Swap the sandbags for concrete: the crusher zone splits too, after the tick ends.
    const concrete = rules.structureById.concrete_wall!.index;
    for (let y = 0; y < 3; y++) {
      world.state.overlayType[cellAt(map, 2, y)] = concrete;
      markCellChanged(world.state, rules, 2, y);
    }
    expect(world.state.zonesDirty).toBe(true);
    stepWorld(world);
    expect(world.state.zonesDirty).toBe(false);
    expect(zoneOf(zones, ZONE_CRUSHER, west)).not.toBe(zoneOf(zones, ZONE_CRUSHER, east));
  });

  it('rebuilds at the end of the tick when a bridge falls, and paths see the cut', () => {
    const map = mapFromAscii(
      `
      . . . r . . .
      . . . # . . .
      . . . r . . .`,
      { extra: '[bridges]\nspan 3 1' },
    );
    const world = newWorld(map);
    const west = cellAt(map, 1, 1);
    const east = cellAt(map, 5, 1);
    expect(zoneOf(map.zones, LOCO.track, west)).toBe(zoneOf(map.zones, LOCO.track, east));
    map.baseLand[cellAt(map, 3, 1)] = LAND.river;
    markCellChanged(world.state, rules, 3, 1);
    expect(map.land[cellAt(map, 3, 1)]).toBe(LAND.river);
    expect(zoneOf(map.zones, LOCO.track, west)).toBe(zoneOf(map.zones, LOCO.track, east)); // not yet
    stepWorld(world);
    expect(zoneOf(map.zones, LOCO.track, west)).not.toBe(zoneOf(map.zones, LOCO.track, east));
  });
});

describe('unreachable goals', () => {
  it('retarget to the nearest reachable cell by the spiral', () => {
    const map = mapFromAscii(`
      . . . . . . . . .
      . . . . ~ ~ ~ ~ ~
      . . . . ~ ~ ~ ~ ~
      . . . . ~ ~ ~ ~ ~`);
    const world = newWorld(map);
    spawn(world, 0, 0);
    stepWorld(world);
    move(world, [1], 7, 2); // in the lake
    stepWorld(world);
    const a = getActor(world.state, 1)!;
    // Nearest land to (7,2): (7,0) at distance 2 beats (3,2) at distance 4.
    expect(a.mobile!.dest).toBe(cellAt(map, 7, 0));
    const { event } = trace(world, 1);
    expect(event).toMatchObject({ blocked: false, cell: cellAt(map, 7, 0) });
  });

  it('a goal on the far side of water fails the zone check and retargets to the near shore', () => {
    const map = mapFromAscii(`
      . . ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ . .
      . . ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ . .`);
    const world = newWorld(map);
    spawn(world, 0, 0);
    stepWorld(world);
    move(world, [1], 13, 1);
    const events = stepWorld(world);
    // Zones differ, so no search runs toward the far bank; the nearest cell in the tank's zone wins.
    expect(getActor(world.state, 1)!.mobile!.dest).toBe(cellAt(map, 1, 1));
    expect(events.filter((e) => e.kind === 'moveArrived')).toHaveLength(0);
  });

  it('spiral picks the nearest accepted cell, ties to the lower index', () => {
    const grid = { w: 9, h: 9 };
    const center = 4 * 9 + 4;
    expect(nearestCell(grid, center, 8, (c) => c === center)).toBe(center);
    // (4,1) is 3 away straight; (6,2) is sqrt 8 away and wins.
    expect(nearestCell(grid, center, 8, (c) => c === 1 * 9 + 4 || c === 2 * 9 + 6)).toBe(2 * 9 + 6);
    expect(nearestCell(grid, center, 8, (c) => c === 3 * 9 + 3 || c === 5 * 9 + 5)).toBe(3 * 9 + 3);
    expect(nearestCell(grid, center, 1, (c) => c === 0)).toBe(-1);
  });
});

describe('path budget', () => {
  it('serves 8 searches per tick and defers the 9th to the next tick', () => {
    expect(BUDGET).toBe(8);
    const map = mapFromAscii(`
      . . . . . . . . . . . .
      . . . . . . . . . . . .
      . . . . . . . . . . . .`);
    const world = newWorld(map);
    for (let x = 0; x < 9; x++) spawn(world, x, 0);
    stepWorld(world);
    const ids = world.state.actors.map((a) => a.id);
    expect(ids).toHaveLength(9);
    for (const id of ids) world.enqueue({ tick: world.state.tick, player: 0, cmd: { t: 'move', ids: [id], cell: cellAt(map, id - 1, 2) } });
    stepWorld(world);
    const pending = () => world.state.actors.filter((a) => a.mobile!.pathPending).map((a) => a.id);
    expect(pending()).toEqual([9]);
    expect(world.state.pathQueue).toEqual([{ id: 9, tick: 1 }]);
    expect(getActor(world.state, 9)!.mobile!.path).toEqual([]);
    stepWorld(world);
    expect(pending()).toEqual([]);
    expect(world.state.pathQueue).toEqual([]);
    runUntilAllArrived(world, ids);
  });
});

describe('cell reservation and blocking', () => {
  it('two units ordered into the same cell never share it', () => {
    const map = mapFromAscii(`
      . . . . . . . . . .
      . . . . . . . . . .
      . . . . . . . . . .
      . . . . . . . . . .`);
    const world = newWorld(map);
    spawn(world, 0, 0);
    spawn(world, 0, 3);
    stepWorld(world);
    move(world, [1, 2], 7, 1);
    const done = runUntilAllArrived(world, [1, 2]);
    const cells = [getActor(world.state, 1)!.pos!.cell, getActor(world.state, 2)!.pos!.cell];
    expect(cells[0]).not.toBe(cells[1]);
    expect(cells).toContain(cellAt(map, 7, 1));
    // The one that lost the race stopped close by, reported as blocked.
    const loser = [...done.values()].find((e) => e.cell !== cellAt(map, 7, 1))!;
    expect(loser.blocked).toBe(true);
  });

  it('a unit in the way: wait, then re-path around it', () => {
    const map = mapFromAscii(`
      . . . . . . . . . . . .
      . . . . . . . . . . . .
      . . . . . . . . . . . .`);
    const world = newWorld(map);
    spawn(world, 1, 1);
    stepWorld(world);
    move(world, [1], 10, 1);
    runTicks(world, 30); // under way along row 1
    const a = getActor(world.state, 1)!;
    const ahead = a.mobile!.path[a.mobile!.path.length - 2]!;
    // A second tank appears two cells ahead, after the path was made.
    world.enqueue({ tick: world.state.tick, player: 0, cmd: { t: 'spawn', def: 'medium_tank', owner: 0, cell: ahead, facing: 0 } });
    let waited = 0;
    let event: Arrived | undefined;
    for (let t = 0; t < 600 && !event; t++) {
      for (const e of stepWorld(world)) if (e.kind === 'moveArrived' && e.id === 1) event = e;
      if (a.mobile!.blockedTicks > waited) waited = a.mobile!.blockedTicks;
      expectNoSharedCells(world);
    }
    expect(event).toMatchObject({ blocked: false, cell: cellAt(map, 10, 1) });
    expect(waited).toBe(rules.constants.blockedWaitTicks - 1);
  });

  it('terrain that appears in the path makes the unit re-path at once', () => {
    const map = mapFromAscii(`
      . . . . . . . . . .
      . . . . . . . . . .
      . . . . . . . . . .`);
    const world = newWorld(map);
    spawn(world, 0, 1);
    stepWorld(world);
    move(world, [1], 9, 1);
    stepWorld(world);
    // A tree-like block lands on the planned path.
    map.baseLand[cellAt(map, 5, 1)] = LAND.rock;
    markCellChanged(world.state, rules, 5, 1);
    const { cells, event } = trace(world, 1);
    expect(event.blocked).toBe(false);
    expect(cells).not.toContain(cellAt(map, 5, 1));
  });
});

describe('the dev map', () => {
  it('the tank crosses the river by the ford or the bridge and drives around rocks and water', () => {
    const map = loadMap(JSON.parse(readFileSync(`${OUT_DIR}dev-flat.json`, 'utf8')), rules.terrain);
    const world = newWorld(map);
    const start = map.starts[0]!;
    spawn(world, start.x, start.y);
    stepWorld(world);
    move(world, [1], 25, 10);
    const { cells, event } = trace(world, 1);
    expect(event).toMatchObject({ blocked: false, cell: cellAt(map, 25, 10) });
    const crossings = cells.filter((c) => c % map.w === 15).map((c) => map.land[c]);
    expect(crossings.length).toBeGreaterThan(0);
    for (const land of crossings) expect([LAND.ford, LAND.bridge]).toContain(land);
    for (const c of cells) expect([LAND.water, LAND.river, LAND.rock, LAND.wall]).not.toContain(map.land[c]);
  });
});

describe('driving through bends', () => {
  it('keeps driving through a 45 degree bend instead of stopping to turn', () => {
    // A road that runs east, then bends south-east.
    const map = mapFromAscii(`
      . . . . . . . . . .
      . . . . . . . . . .
      . . . . . . . . . .
      . . . . . . . . . .`);
    const world = newWorld(map);
    spawn(world, 0, 0);
    stepWorld(world);
    move(world, [1], 8, 3);
    const a = getActor(world.state, 1)!;
    let stoppedMidRoute = 0;
    let lastX = a.pos!.x;
    let lastY = a.pos!.y;
    for (let t = 0; t < 400; t++) {
      const events = stepWorld(world);
      if (events.some((e) => e.kind === 'moveArrived')) break;
      if (t > 0 && a.pos!.x === lastX && a.pos!.y === lastY) stoppedMidRoute++;
      lastX = a.pos!.x;
      lastY = a.pos!.y;
    }
    expect(a.pos!.cell).toBe(cellAt(map, 8, 3));
    expect(stoppedMidRoute).toBe(0);
  });
});

describe('determinism', () => {
  const FIELD = `
    . . . . . . . . . . . . . . . . . . . . . . . .
    . . . . ^ ^ . . . . . . . . . . . . . . . . . .
    . . . . ^ ^ . . . . . ~ ~ ~ . . . . . . . . . .
    . . . . . . . . . . . ~ ~ ~ . . . . . , , . . .
    . . . . . . . . . . . ~ ~ ~ . . . . . , , . . .
    . . . . . . . . . . . . . . . . . . . . . . . .
    = = = = = = = = = = = = = = = = = = = = = = = =
    . . . . . . . . w w w . . . . . . . . . . . . .
    . . . . . . . . . . . . . . . . . ^ ^ . . . . .
    . . . . . . . . . . . . . . . . . ^ ^ . . . . .
    . . . . . . . . . . . . . . . . . . . . . . . .
    . . . . . . . . . . . . . . . . . . . . . . . .`;

  /**
   * 20 tanks of two players on random walks, every order drawn from the
   * seeded RNG. Since card 303 the two sides guard and shoot at each other
   * between moves, so the walk is also a running fight.
   */
  function script(seed: number): { tick: number; player: number; cmd: Command }[] {
    const map = mapFromAscii(FIELD);
    const rng = createRng(seed);
    const out: { tick: number; player: number; cmd: Command }[] = [];
    const taken = new Set<number>();
    const defs = ['medium_tank', 'light_tank', 'ranger', 'heavy_tank'];
    while (taken.size < 20) {
      const c = cellAt(map, rngRange(rng, 0, map.w - 1), rngRange(rng, 0, map.h - 1));
      if (taken.has(c) || map.land[c] !== LAND.clear && map.land[c] !== LAND.road) continue;
      taken.add(c);
      const owner = taken.size % 2;
      out.push({ tick: 0, player: owner, cmd: { t: 'spawn', def: defs[taken.size % defs.length]!, owner, cell: c, facing: rngRange(rng, 0, 255) } });
    }
    for (let tick = 1; tick < 900; tick += rngRange(rng, 5, 40)) {
      const id = rngRange(rng, 1, 20);
      const owner = id % 2 === 1 ? 1 : 0;
      out.push({ tick, player: owner, cmd: { t: 'move', ids: [id], cell: rngRange(rng, 0, map.w * map.h - 1) } });
    }
    return out;
  }

  function run(seed: number): number[] {
    const world = newWorld(mapFromAscii(FIELD), seed);
    for (const c of script(seed)) world.enqueue(c);
    const hashes: number[] = [];
    for (let t = 1; t <= 900; t++) {
      stepWorld(world);
      expectNoSharedCells(world);
      if (t % 30 === 0) hashes.push(hashWorldState(world.state));
    }
    // Card 304: crew survivors climb out of destroyed tanks, so only the vehicles are counted.
    expect(world.state.actors.filter((a) => !a.projectile && a.pos?.spot === undefined).length).toBeLessThanOrEqual(20);
    return hashes;
  }

  it('a 20-unit random walk hashes the same on two runs', () => {
    const a = run(7);
    const b = run(7);
    expect(a).toHaveLength(30);
    expect(b).toEqual(a);
    expect(run(8)).not.toEqual(a);
  });
});
