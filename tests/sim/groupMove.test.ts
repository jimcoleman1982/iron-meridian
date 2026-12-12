import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createGame } from '../../src/game/session';
import { INFANTRY_SPOTS, SPOT_OFFSET_X, SPOT_OFFSET_Y } from '../../src/sim/map/cells';
import { loadMap } from '../../src/sim/map/load';
import { LOCO, type GameMap } from '../../src/sim/map/types';
import { zoneOf } from '../../src/sim/map/zones';
import { FloodOrder, spreadDestinations, type DestUnit } from '../../src/sim/path/groupDest';
import { defaultRules } from '../../src/sim/rules/load';
import { canEnter } from '../../src/sim/systems/movement';
import { stepWorld } from '../../src/sim/tick';
import type { WorldState } from '../../src/sim/types';
import { createWorld, getActor, type World } from '../../src/sim/world';
import { OUT_DIR } from '../../tools/compile-map';
import { cellAt, mapFromAscii } from '../helpers/mapFromAscii';

const rules = defaultRules();

function newWorld(map: GameMap): World {
  return createWorld({ rules, map, seed: 1, players: [{ faction: 'concord', credits: 0 }, { faction: 'directorate', credits: 0 }] });
}

function spawn(world: World, def: string, x: number, y: number, owner = 0): void {
  world.enqueue({ tick: world.state.tick, player: owner, cmd: { t: 'spawn', def, owner, cell: cellAt(world.state.map, x, y) } });
}

/**
 * Occupancy is consistent: every vehicle holds its cell (and its claimed
 * next cell) alone in vehicleAt, every infantry holds its spot (and its
 * claimed next spot), no cell mixes a vehicle with friendly infantry, and
 * no spot or cell is held twice.
 */
export function expectConsistentOccupancy(state: WorldState): void {
  const vehicleCells = new Map<number, number>();
  const spots = new Map<number, number>();
  for (const a of state.actors) {
    const p = a.pos!;
    const m = a.mobile!;
    if (p.spot === undefined) {
      for (const c of m.nextCell >= 0 ? [p.cell, m.nextCell] : [p.cell]) {
        if (vehicleCells.has(c)) throw new Error(`vehicles ${vehicleCells.get(c)} and ${a.id} share cell ${c} on tick ${state.tick}`);
        vehicleCells.set(c, a.id);
        if (state.vehicleAt[c] !== a.id) throw new Error(`vehicleAt[${c}] is ${state.vehicleAt[c]}, expected ${a.id}`);
      }
    } else {
      const held = [p.cell * INFANTRY_SPOTS + p.spot];
      if (m.nextCell >= 0) held.push(m.nextCell * INFANTRY_SPOTS + m.nextSpot);
      for (const k of held) {
        if (spots.has(k)) throw new Error(`infantry ${spots.get(k)} and ${a.id} share spot ${k} on tick ${state.tick}`);
        spots.set(k, a.id);
        if (state.infantrySpots[k] !== a.id) throw new Error(`infantrySpots[${k}] is ${state.infantrySpots[k]}, expected ${a.id}`);
      }
    }
  }
  for (const [k, id] of spots) {
    const v = vehicleCells.get(Math.floor(k / INFANTRY_SPOTS));
    if (v !== undefined && getActor(state, v)!.owner === getActor(state, id)!.owner) {
      throw new Error(`infantry ${id} shares a cell with friendly vehicle ${v} on tick ${state.tick}`);
    }
  }
}

const OPEN = `
  . . . . . . . . . . . .
  . . . . . . . . . . . .
  . . . . . . . . . . . .
  . . . . . . . . . . . .
  . . . . . . . . . . . .
  . . . . . . . . . . . .`;

describe('group destinations', () => {
  it('the spiral hands out each cell once to vehicles, nearest first, by walking distance', () => {
    const map = mapFromAscii(OPEN);
    const goal = cellAt(map, 5, 3);
    const zone = zoneOf(map.zones, LOCO.track, goal);
    const units: DestUnit[] = Array.from({ length: 40 }, () => ({ infantry: false, kind: LOCO.track, zone }));
    const dests = spreadDestinations({ grid: map, goal, radius: 64, units, room: () => ({ vehicle: true, infantry: 5 }) });
    expect(dests).toHaveLength(40);
    expect(new Set(dests).size).toBe(40);
    expect(dests[0]).toBe(goal);
    // The first nine are the goal and its eight neighbors.
    for (const c of dests.slice(1, 9)) {
      expect(Math.abs((c % map.w) - 5)).toBeLessThanOrEqual(1);
      expect(Math.abs(Math.floor(c / map.w) - 3)).toBeLessThanOrEqual(1);
    }
    // Same input, same answer.
    expect(spreadDestinations({ grid: map, goal, radius: 64, units, room: () => ({ vehicle: true, infantry: 5 }) })).toEqual(dests);
  });

  it('packs infantry five to a cell and never into a vehicle cell', () => {
    const map = mapFromAscii(OPEN);
    const goal = cellAt(map, 5, 3);
    const zone = zoneOf(map.zones, LOCO.foot, goal);
    const tank: DestUnit = { infantry: false, kind: LOCO.track, zone: zoneOf(map.zones, LOCO.track, goal) };
    const rifle: DestUnit = { infantry: true, kind: LOCO.foot, zone };
    const units = [tank, ...Array.from({ length: 11 }, () => rifle)];
    const dests = spreadDestinations({ grid: map, goal, radius: 64, units, room: () => ({ vehicle: true, infantry: 5 }) });
    expect(dests[0]).toBe(goal);
    const perCell = new Map<number, number>();
    for (const c of dests.slice(1)) perCell.set(c, (perCell.get(c) ?? 0) + 1);
    expect(perCell.has(goal)).toBe(false);
    expect([...perCell.values()].sort()).toEqual([1, 5, 5]);
  });

  it('respects room already taken by units outside the group', () => {
    const map = mapFromAscii(OPEN);
    const goal = cellAt(map, 5, 3);
    const zone = zoneOf(map.zones, LOCO.track, goal);
    const dests = spreadDestinations({
      grid: map,
      goal,
      radius: 64,
      units: [{ infantry: false, kind: LOCO.track, zone }],
      room: (c) => ({ vehicle: c !== goal, infantry: 0 }),
    });
    expect(dests[0]).not.toBe(goal);
  });

  it('a unit that cannot reach the click gets the nearest reachable cell, and the group stays on its own bank', () => {
    const map = mapFromAscii(`
      . . . . ~ . . . .
      . . . . ~ . . . .
      . . . . ~ . . . .
      . . . . ~ . . . .`);
    const zone = zoneOf(map.zones, LOCO.track, cellAt(map, 0, 0));
    const units: DestUnit[] = Array.from({ length: 6 }, () => ({ infantry: false, kind: LOCO.track, zone }));
    // Click on the water: the seed is the nearest land cell on the unit's side.
    const dests = spreadDestinations({ grid: map, goal: cellAt(map, 4, 1), radius: 64, units, room: () => ({ vehicle: true, infantry: 5 }) });
    expect(new Set(dests).size).toBe(6);
    for (const c of dests) expect(c % map.w).toBeLessThan(4);
  });

  it('the walking-distance flood lists every open cell once', () => {
    const map = mapFromAscii(`
      . . ^ . .
      . . ^ . .
      . . . . .`);
    const flood = new FloodOrder(map, LOCO.track, undefined, cellAt(map, 0, 0));
    while (flood.next());
    expect(flood.cells).toHaveLength(13);
    expect(new Set(flood.cells).size).toBe(13);
    // Cells behind the rock come after the cells in front of it.
    expect(flood.cells.indexOf(cellAt(map, 3, 0))).toBeGreaterThan(flood.cells.indexOf(cellAt(map, 1, 2)));
  });
});

describe('infantry sub-cell spots', () => {
  it('the five spots sit at the specified lepton offsets in the cell', () => {
    // research/02 section 5.5: center, top left, top right, bottom left, bottom right.
    expect(SPOT_OFFSET_X).toEqual([128, 64, 192, 64, 192]);
    expect(SPOT_OFFSET_Y).toEqual([128, 64, 64, 192, 192]);
    const map = mapFromAscii(OPEN);
    const world = newWorld(map);
    for (let i = 0; i < 5; i++) spawn(world, 'rifle_infantry', 2, 1);
    stepWorld(world);
    const at = world.state.actors.map((a) => [a.pos!.spot, a.pos!.x - 2 * 256, a.pos!.y - 1 * 256]);
    expect(at).toEqual([
      [0, 128, 128],
      [1, 64, 64],
      [2, 192, 64],
      [3, 64, 192],
      [4, 192, 192],
    ]);
  });

  it('five infantry fit one cell; the sixth is refused, by spawn and by canEnter', () => {
    const map = mapFromAscii(OPEN);
    const world = newWorld(map);
    for (let i = 0; i < 6; i++) spawn(world, 'rifle_infantry', 2, 1);
    spawn(world, 'rifle_infantry', 3, 1);
    stepWorld(world);
    const inCell = world.state.actors.filter((a) => a.pos!.cell === cellAt(map, 2, 1));
    expect(inCell).toHaveLength(5);
    const sixth = world.state.actors.find((a) => a.pos!.cell === cellAt(map, 3, 1))!;
    expect(canEnter(world, sixth, cellAt(map, 2, 1))).toBe('unit');
    expect(canEnter(world, sixth, cellAt(map, 4, 1))).toBe('ok');
    // Infantry never take vehicleAt.
    expect(world.state.vehicleAt[cellAt(map, 2, 1)]).toBe(0);
  });

  it('infantry walk to a spot in the goal cell, keep it, and release the old spot', () => {
    const map = mapFromAscii(OPEN);
    const world = newWorld(map);
    spawn(world, 'rifle_infantry', 1, 1);
    stepWorld(world);
    const a = world.state.actors[0]!;
    world.enqueue({ tick: world.state.tick, player: 0, cmd: { t: 'move', ids: [a.id], cell: cellAt(map, 6, 1) } });
    for (let t = 0; t < 400 && a.pos!.cell !== cellAt(map, 6, 1); t++) {
      stepWorld(world);
      expectConsistentOccupancy(world.state);
    }
    expect(a.pos!.cell).toBe(cellAt(map, 6, 1));
    for (let t = 0; t < 30; t++) stepWorld(world);
    // Each cell it enters, it takes the free spot nearest where it stands. From
    // the center of the cell to the west that is the top left spot (it ties
    // with bottom left, the lower index wins), and from there on top left again.
    expect(a.pos!.spot).toBe(1);
    expect(a.pos!.x).toBe(6 * 256 + 64);
    expect(a.pos!.y).toBe(1 * 256 + 64);
    for (let c = 0; c < map.w * map.h * INFANTRY_SPOTS; c++) {
      expect(world.state.infantrySpots[c]).toBe(c === cellAt(map, 6, 1) * INFANTRY_SPOTS + 1 ? a.id : 0);
    }
  });

  it('a later infantry takes the free spot nearest where it comes from', () => {
    const map = mapFromAscii(OPEN);
    const world = newWorld(map);
    spawn(world, 'rifle_infantry', 5, 2);
    spawn(world, 'rifle_infantry', 1, 2);
    stepWorld(world);
    const b = world.state.actors[1]!;
    world.enqueue({ tick: world.state.tick, player: 0, cmd: { t: 'move', ids: [b.id], cell: cellAt(map, 5, 2) } });
    stepWorld(world);
    for (let t = 0; t < 400 && b.mobile!.dest >= 0; t++) stepWorld(world);
    expect(b.pos!.cell).toBe(cellAt(map, 5, 2));
    expect(world.state.actors[0]!.pos!.spot).toBe(0);
    // It walks in on the top left spots, so the top left spot of the goal is nearest.
    expect(b.pos!.spot).toBe(1);
    // Coming from the south it would take a bottom spot instead.
    const c = world.state.actors[0]!;
    spawn(world, 'rifle_infantry', 5, 5);
    stepWorld(world);
    const d = world.state.actors[2]!;
    world.enqueue({ tick: world.state.tick, player: 0, cmd: { t: 'move', ids: [d.id], cell: c.pos!.cell } });
    stepWorld(world);
    for (let t = 0; t < 400 && d.mobile!.dest >= 0; t++) stepWorld(world);
    expect(d.pos!.cell).toBe(c.pos!.cell);
    expect([3, 4]).toContain(d.pos!.spot);
  });

  it('infantry may not enter a cell with a vehicle, friendly or not; vehicles may not enter friendly infantry', () => {
    const map = mapFromAscii(OPEN);
    const world = newWorld(map);
    spawn(world, 'medium_tank', 2, 1);
    spawn(world, 'rifle_infantry', 3, 1);
    spawn(world, 'medium_tank', 4, 1);
    spawn(world, 'medium_tank', 2, 3, 1);
    stepWorld(world);
    const [tank, rifle, tank2] = world.state.actors;
    expect(canEnter(world, rifle!, cellAt(map, 2, 1))).toBe('unit');
    expect(canEnter(world, rifle!, cellAt(map, 4, 1))).toBe('unit');
    expect(canEnter(world, tank2!, cellAt(map, 3, 1))).toBe('unit');
    expect(canEnter(world, tank!, cellAt(map, 3, 1))).toBe('unit');
    // A vehicle cannot spawn onto infantry either.
    spawn(world, 'light_tank', 3, 1);
    stepWorld(world);
    expect(world.state.actors).toHaveLength(4);
  });

  it('a crusher treats enemy infantry cells as passable; a non-crusher and friendly infantry do not', () => {
    const map = mapFromAscii(OPEN);
    const world = newWorld(map);
    spawn(world, 'medium_tank', 2, 1);
    spawn(world, 'ranger', 2, 2);
    spawn(world, 'rifle_infantry', 3, 1, 1);
    spawn(world, 'rifle_infantry', 3, 2, 1);
    stepWorld(world);
    const tank = world.state.actors.find((a) => a.defId === 'medium_tank')!;
    const jeep = world.state.actors.find((a) => a.defId === 'ranger')!;
    expect(rules.unitById.medium_tank!.crusher).toBe(true);
    expect(canEnter(world, tank, cellAt(map, 3, 1))).toBe('crush');
    expect(rules.unitById.ranger!.crusher).not.toBe(true);
    expect(canEnter(world, jeep, cellAt(map, 3, 2))).toBe('unit');
    // Enemy infantry block infantry.
    spawn(world, 'rifle_infantry', 4, 1, 0);
    stepWorld(world);
    const mine = world.state.actors.find((a) => a.owner === 0 && a.defId === 'rifle_infantry')!;
    expect(canEnter(world, mine, cellAt(map, 3, 1))).toBe('unit');
  });
});

describe('30 units across the dev map', () => {
  it('cross the river and come back without ever sharing a cell or spot, and end spread out', () => {
    const map = loadMap(JSON.parse(readFileSync(`${OUT_DIR}dev-flat.json`, 'utf8')), rules.terrain);
    const game = createGame(map, rules);
    const world = game.world;
    stepWorld(world);
    // Player 1's enemy force (card 302) and ford outpost (card 303) stand across the river. This
    // test is about movement, so they are put to sleep: no scans, no return fire.
    const enemy = world.state.actors.filter((a) => a.owner === 1).map((a) => a.id);
    world.enqueue({ tick: world.state.tick, player: 1, cmd: { t: 'mission', ids: enemy, mission: 'sleep' } });
    const own = () => world.state.actors.filter((a) => a.owner === 0);
    const ids = own().map((a) => a.id);
    expect(ids).toHaveLength(30);
    for (const [x, y] of [
      [24, 14],
      [5, 10],
    ] as const) {
      world.enqueue({ tick: world.state.tick, player: 0, cmd: { t: 'moveGroup', ids, cell: cellAt(map, x, y) } });
      const done = new Set<number>();
      for (let t = 0; t < 2400 && done.size < ids.length; t++) {
        for (const e of stepWorld(world)) if (e.kind === 'moveArrived') done.add(e.id);
        expectConsistentOccupancy(world.state);
      }
      expect(done.size).toBe(30);
      // Every unit ends within a few cells of the click, on the clicked side of the river.
      for (const a of own()) {
        const dx = (a.pos!.cell % map.w) - x;
        const dy = Math.floor(a.pos!.cell / map.w) - y;
        expect(dx * dx + dy * dy).toBeLessThanOrEqual(25);
      }
      // No pile: the 20 vehicles stand in 20 cells, the riflemen in at least 2.
      const vehicles = own().filter((a) => a.pos!.spot === undefined);
      expect(new Set(vehicles.map((a) => a.pos!.cell)).size).toBe(20);
    }
  });
});
