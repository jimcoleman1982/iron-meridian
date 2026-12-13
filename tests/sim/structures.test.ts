import { describe, expect, it } from 'vitest';
import { NO_ACTOR } from '../../src/core/ids';
import type { CommandInput } from '../../src/sim/commands';
import type { SimEvent } from '../../src/sim/events';
import { hashWorldState } from '../../src/sim/hash';
import { OVERLAY, SMUDGE } from '../../src/sim/map/cells';
import { LOCO, type GameMap } from '../../src/sim/map/types';
import { zoneOf } from '../../src/sim/map/zones';
import { defaultRules } from '../../src/sim/rules/load';
import { deserialize, serialize } from '../../src/sim/serialize';
import { canEnter } from '../../src/sim/systems/movement';
import {
  buildupTicks,
  canPlace,
  deployOrigin,
  footprintOf,
  spawnStructure,
  STRUCTURE_STATE,
  type PlaceReason,
} from '../../src/sim/systems/structures';
import { stepWorld } from '../../src/sim/tick';
import type { Actor } from '../../src/sim/types';
import { createWorld, getActor, worldFromState, type World } from '../../src/sim/world';
import { debugRules } from '../helpers/debugRules';
import { cellAt, mapFromAscii } from '../helpers/mapFromAscii';

const rules = debugRules();

/**
 * 30 x 16: open ground with rough at (10,2), a tree at (12,2), ore at
 * (14,2) and (15,8), a strip of sea along the bottom (rows 12 to 15) and a
 * far pond in the top right corner (26..29, 0..3).
 */
const PICTURE = `
  . . . . . . . . . . . . . . . . . . . . . . . . . . ~ ~ ~ ~
  . . . . . . . . . . . . . . . . . . . . . . . . . . ~ ~ ~ ~
  . 1 . . . . . . . . , . T . . . . . . . . . . . . . ~ ~ ~ ~
  . . . . . . . . . . . . . . . . . . . . . . . . . . ~ ~ ~ ~
  . . . . . . . . . . . . . . . . . . . . . . . . . . . . . .
  . . . . . . . . . . . . . . . . . . . . . . . . . . . . . .
  . . . . . . . . . . . . . . . . . . . . . . . . . . . . . .
  . . . . . . . . . . . . . . . . . . . . . . . . . . . . . .
  . . . . . . . . . . . . . . . . . . . . . . . . . . . . . .
  . . . . . . . . . . . . . . . . . . . . . . . . . . . . . .
  . . . . . . . . . . . . . . . . . . . . . . . . . . . . . .
  . . . . . . . . . . . . . . . . . . . . . . . . . . . . . .
  ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~
  ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~
  ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~
  ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~`;
const ORE = `
  . . . . . . . . . . . . . . . . . . . . . . . . . . . . . .
  . . . . . . . . . . . . . . . . . . . . . . . . . . . . . .
  . . . . . . . . . . . . . . o . . . . . . . . . . . . . . .
  . . . . . . . . . . . . . . . . . . . . . . . . . . . . . .
  . . . . . . . . . . . . . . . . . . . . . . . . . . . . . .
  . . . . . . . . . . . . . . . . . . . . . . . . . . . . . .
  . . . . . . . . . . . . . . . . . . . . . . . . . . . . . .
  . . . . . . . . . . . . . . . . . . . . . . . . . . . . . .
  . . . . . . . . . . . . . . . o . . . . . . . . . . . . . .
  . . . . . . . . . . . . . . . . . . . . . . . . . . . . . .
  . . . . . . . . . . . . . . . . . . . . . . . . . . . . . .
  . . . . . . . . . . . . . . . . . . . . . . . . . . . . . .
  . . . . . . . . . . . . . . . . . . . . . . . . . . . . . .
  . . . . . . . . . . . . . . . . . . . . . . . . . . . . . .
  . . . . . . . . . . . . . . . . . . . . . . . . . . . . . .
  . . . . . . . . . . . . . . . . . . . . . . . . . . . . . .`;

function newWorld(map: GameMap = mapFromAscii(PICTURE, { resources: ORE }), r = rules): World {
  return createWorld({
    rules: r,
    map,
    seed: 0x1996,
    players: [
      { faction: 'concord', credits: 0 },
      { faction: 'directorate', credits: 0, ai: true },
    ],
  });
}

function run(world: World, n: number): SimEvent[] {
  const out: SimEvent[] = [];
  for (let i = 0; i < n; i++) out.push(...stepWorld(world));
  return out;
}

/** Sends a command for the current tick and runs that tick; returns its events. */
function command(world: World, player: number, cmd: CommandInput['cmd']): SimEvent[] {
  world.enqueue({ tick: world.state.tick, player, cmd });
  return [...stepWorld(world)];
}

function at(world: World, x: number, y: number): number {
  return cellAt(world.state.map, x, y);
}

/** A finished construction yard for player 0 with its top-left at (2, 2): solid 2..4 x 2..4, bib row 5. */
function withYard(world: World): Actor {
  const yard = spawnStructure(world, 'construction_yard', 0, at(world, 2, 2));
  if (!yard) throw new Error('yard refused');
  return yard;
}

function reason(world: World, def: string, x: number, y: number, player = 0): PlaceReason {
  return canPlace(world.state, world.rules, def, at(world, x, y), player).reason;
}

describe('canPlace (card 401)', () => {
  it('accepts a power plant touching the yard and lists every placement cell, bib row included', () => {
    const world = newWorld();
    withYard(world);
    const r = canPlace(world.state, rules, 'power_plant', at(world, 5, 2), 0);
    expect(r.ok).toBe(true);
    expect(r.near).toBe(true);
    expect(r.cells).toHaveLength(6);
    expect(r.cells.filter((c) => c.kind === 'bib').map((c) => [c.x, c.y])).toEqual([
      [5, 4],
      [6, 4],
    ]);
  });

  it('refuses land that is not Clear or Road (rough, water) as terrain', () => {
    const world = newWorld();
    withYard(world);
    // The power plant's 2 x 3 box at (9,1) covers the rough cell (10,2); adjacency would fail too, but a cell reason comes first.
    expect(reason(world, 'power_plant', 5, 10)).toBe('terrain');
    const rough = canPlace(world.state, rules, 'power_plant', at(world, 9, 1), 0);
    expect(rough.cells.find((c) => c.x === 10 && c.y === 2)?.verdict).toBe('terrain');
  });

  it('refuses ore (an overlay), a wall overlay and a tree', () => {
    const world = newWorld();
    withYard(world);
    const ore = canPlace(world.state, rules, 'silo', at(world, 14, 2), 0);
    expect(world.state.overlay[at(world, 14, 2)]).toBe(OVERLAY.ore);
    expect(ore.cells[0]!.verdict).toBe('overlay');
    world.state.overlay[at(world, 5, 3)] = OVERLAY.wall;
    expect(reason(world, 'silo', 5, 3)).toBe('overlay');
    const tree = canPlace(world.state, rules, 'silo', at(world, 12, 2), 0);
    expect(tree.cells[0]!.verdict).toBe('object');
  });

  it('refuses a bib cell, a unit and another building', () => {
    const world = newWorld();
    withYard(world);
    expect(world.state.smudge[at(world, 3, 5)]).toBe(SMUDGE.bib);
    expect(reason(world, 'silo', 3, 5)).toBe('bib');
    expect(reason(world, 'silo', 3, 3)).toBe('building');
    command(world, 1, { t: 'spawn', def: 'light_tank', owner: 1, cell: at(world, 5, 3), mission: 'sleep' });
    expect(reason(world, 'silo', 5, 3)).toBe('unit');
    command(world, 1, { t: 'spawn', def: 'rifle_infantry', owner: 1, cell: at(world, 5, 4), mission: 'sleep' });
    expect(reason(world, 'silo', 5, 4)).toBe('unit');
  });

  it('refuses a spot outside the playable area', () => {
    const world = newWorld(mapFromAscii(PICTURE, { resources: ORE, bounds: [1, 1, 28, 14] }));
    withYard(world);
    expect(reason(world, 'silo', 0, 3)).toBe('bounds');
    expect(reason(world, 'power_plant', 1, 0)).toBe('bounds');
  });

  it('adjacency: touching or one cell away passes, two cells away fails, and only own anchors count', () => {
    const world = newWorld();
    withYard(world);
    // Yard solid cells reach x = 4. A power plant at x 5, 6 passes; at x 7 (gap of 2) fails.
    expect(reason(world, 'power_plant', 5, 2)).toBe('ok');
    expect(reason(world, 'power_plant', 6, 2)).toBe('ok');
    expect(reason(world, 'power_plant', 7, 2)).toBe('adjacency');
    // The bib row counts as the yard's: a silo two rows under it (y 7) passes, three rows (y 8) fails.
    expect(reason(world, 'silo', 3, 7)).toBe('ok');
    expect(reason(world, 'silo', 3, 8)).toBe('adjacency');
    // Player 1 has no base here.
    expect(reason(world, 'power_plant', 5, 2, 1)).toBe('adjacency');
    // With nothing at all, nothing may be placed.
    expect(reason(newWorld(), 'power_plant', 5, 2)).toBe('adjacency');
  });

  it('a defense is an anchor; a naval yard is not', () => {
    const world = newWorld();
    withYard(world);
    expect(spawnStructure(world, 'pillbox', 0, at(world, 6, 2))).toBeDefined();
    expect(reason(world, 'power_plant', 8, 2)).toBe('ok');
    const sea = newWorld();
    withYard(sea);
    expect(spawnStructure(sea, 'naval_yard', 0, at(sea, 8, 12))).toBeDefined();
    // Two cells right of the yard (x 11..13, y 12) would touch the naval yard, but it does not anchor.
    expect(reason(sea, 'naval_yard', 12, 12)).toBe('ok');
    expect(reason(sea, 'silo', 9, 11)).toBe('adjacency');
  });

  it('naval yards and sub pens need water and stay within 8 cells of the base', () => {
    const world = newWorld();
    withYard(world);
    expect(reason(world, 'naval_yard', 5, 12)).toBe('ok');
    expect(reason(world, 'sub_pen', 5, 12)).toBe('ok');
    // On land.
    expect(reason(world, 'naval_yard', 6, 2)).toBe('water');
    // Half on land, half in the sea.
    expect(reason(world, 'naval_yard', 5, 10)).toBe('water');
    // The pond is water but far from the yard.
    expect(reason(world, 'naval_yard', 26, 0)).toBe('radius');
    expect(reason(world, 'sub_pen', 26, 0)).toBe('radius');
    // A land structure is refused on water as terrain.
    expect(reason(world, 'power_plant', 5, 12)).toBe('terrain');
  });

  it('refuses defs it does not place: walls, mines, units and unknown ids', () => {
    const world = newWorld();
    withYard(world);
    for (const def of ['sandbag', 'av_mine', 'medium_tank', 'no_such_thing']) expect(reason(world, def, 5, 2)).toBe('unknown');
  });

  it('is pure: it changes nothing in the world', () => {
    const world = newWorld();
    withYard(world);
    const before = hashWorldState(world.state);
    for (let x = 0; x < 30; x++) canPlace(world.state, rules, 'power_plant', at(world, x, 4), 0);
    expect(hashWorldState(world.state)).toBe(before);
  });
});

describe('placing a structure (card 401)', () => {
  it('places a power plant next to the yard: solid cells take the id, the bib row is smudged, build-up then idle', () => {
    const world = newWorld();
    withYard(world);
    const events = command(world, 0, { t: 'placeStructure', def: 'power_plant', cell: at(world, 5, 2) });
    const placed = events.find((e) => e.kind === 'structurePlaced');
    expect(placed).toMatchObject({ owner: 0, defId: 'power_plant', cell: at(world, 5, 2) });
    const plant = getActor(world.state, (placed as { id: number }).id)!;
    expect(plant.health).toEqual({ hp: 400, max: 400 });
    expect(plant.structure).toMatchObject({ origin: at(world, 5, 2), state: STRUCTURE_STATE.building });
    for (const [x, y] of [
      [5, 2],
      [6, 2],
      [5, 3],
      [6, 3],
    ] as const) expect(world.state.buildingAt[at(world, x, y)]).toBe(plant.id);
    for (const x of [5, 6]) {
      expect(world.state.buildingAt[at(world, x, 4)]).toBe(NO_ACTOR);
      expect(world.state.smudge[at(world, x, 4)]).toBe(SMUDGE.bib);
    }
    // Build-up: the 14-frame animation at 12 frames a second is 18 ticks at 15 ticks a second.
    expect(buildupTicks(rules)).toBe(18);
    run(world, buildupTicks(rules) - 2);
    expect(plant.structure!.state).toBe(STRUCTURE_STATE.building);
    run(world, 1);
    // Card 402: an idle power plant is always active; producing stays false until card 403.
    // Card 405: the wrench is off and the plant was never captured.
    expect(plant.structure).toEqual({
      origin: at(world, 5, 2),
      state: STRUCTURE_STATE.idle,
      progress: 0,
      active: true,
      producing: false,
      repairing: false,
      repairTimer: 0,
      captured: false,
    });
  });

  it('a power plant two cells further than touching is refused with an event, and nothing changes', () => {
    const world = newWorld();
    withYard(world);
    const before = world.state.actors.length;
    const events = command(world, 0, { t: 'placeStructure', def: 'power_plant', cell: at(world, 7, 2) });
    expect(events).toContainEqual(expect.objectContaining({ kind: 'placementRefused', player: 0, defId: 'power_plant', reason: 'adjacency' }));
    expect(world.state.actors).toHaveLength(before);
  });

  it('without debug commands placement waits for production (card 403): notReady', () => {
    const world = newWorld(undefined, defaultRules());
    withYard(world);
    const events = command(world, 0, { t: 'placeStructure', def: 'power_plant', cell: at(world, 5, 2) });
    expect(events).toContainEqual(expect.objectContaining({ kind: 'placementRefused', reason: 'notReady' }));
    expect(world.state.actors.filter((a) => a.structure)).toHaveLength(1);
  });

  it("a structure's solid cells block movement and zones; its bib does not", () => {
    const world = newWorld();
    withYard(world);
    command(world, 0, { t: 'placeStructure', def: 'power_plant', cell: at(world, 5, 2) });
    const zones = world.state.map.zones;
    expect(zoneOf(zones, LOCO.track, at(world, 5, 2))).toBe(0);
    expect(zoneOf(zones, LOCO.foot, at(world, 3, 3))).toBe(0);
    expect(zoneOf(zones, LOCO.track, at(world, 5, 4))).toBe(zoneOf(zones, LOCO.track, at(world, 8, 8)));
    // A tank west of the plant ordered east drives around it, never through a solid cell, and may cross the bib row.
    command(world, 0, { t: 'spawn', def: 'medium_tank', owner: 0, cell: at(world, 7, 1), mission: 'sleep' });
    const tank = world.state.actors[world.state.actors.length - 1]!;
    expect(canEnter(world, tank, at(world, 6, 2))).toBe('building');
    command(world, 0, { t: 'move', ids: [tank.id], cell: at(world, 5, 6) });
    const visited = new Set<number>();
    for (let t = 0; t < 300 && tank.pos!.cell !== at(world, 5, 6); t++) {
      stepWorld(world);
      visited.add(tank.pos!.cell);
    }
    expect(tank.pos!.cell).toBe(at(world, 5, 6));
    for (const c of visited) expect(world.state.buildingAt[c]).toBe(NO_ACTOR);
  });
});

describe('MCV deploy (card 401)', () => {
  it('the MCV turns into a construction yard around itself; the bib cells are passable but not buildable', () => {
    const world = newWorld();
    command(world, 0, { t: 'spawn', def: 'mcv', owner: 0, cell: at(world, 4, 6), mission: 'sleep' });
    const mcv = world.state.actors[0]!;
    const events = command(world, 0, { t: 'deploy', id: mcv.id });
    expect(getActor(world.state, mcv.id)).toBeUndefined();
    expect(world.state.vehicleAt[at(world, 4, 6)]).toBe(NO_ACTOR);
    const deployed = events.find((e) => e.kind === 'deployed') as { structure: number } | undefined;
    expect(deployed).toBeDefined();
    // Card 405: player 1 owns nothing, so it is defeated on this tick too; those events are not this test's business.
    // Card 501: the yard's sight reveals cells (cellRevealed), not this test's business either.
    const victory = new Set(['playerDefeated', 'gameOver', 'cellRevealed']);
    expect(events.map((e) => e.kind).filter((k) => !victory.has(k))).toEqual(['removed', 'structurePlaced', 'deployed']);
    const yard = getActor(world.state, deployed!.structure)!;
    expect(yard.defId).toBe('construction_yard');
    // Top-left at the cell north-west of the MCV.
    expect(yard.structure!.origin).toBe(at(world, 3, 5));
    expect(deployOrigin(world.state, rules.structureById.construction_yard!, at(world, 4, 6))).toBe(at(world, 3, 5));
    for (let y = 5; y <= 7; y++) for (let x = 3; x <= 5; x++) expect(world.state.buildingAt[at(world, x, y)]).toBe(yard.id);
    // Bib row y 8: no building, passable, not buildable.
    for (let x = 3; x <= 5; x++) {
      const c = at(world, x, 8);
      expect(world.state.buildingAt[c]).toBe(NO_ACTOR);
      expect(world.state.smudge[c]).toBe(SMUDGE.bib);
      expect(zoneOf(world.state.map.zones, LOCO.wheel, c)).not.toBe(0);
      expect(reason(world, 'silo', x, 8)).toBe('bib');
    }
    // A power plant next to the new yard passes adjacency; one two cells further fails.
    expect(reason(world, 'power_plant', 6, 5)).toBe('ok');
    expect(reason(world, 'power_plant', 8, 5)).toBe('adjacency');
  });

  it('refuses with an event when the 3 x 3 box plus bib is blocked, and the MCV stays', () => {
    const world = newWorld();
    command(world, 0, { t: 'spawn', def: 'mcv', owner: 0, cell: at(world, 4, 6), mission: 'sleep' });
    const mcv = world.state.actors[0]!;
    // A rifleman on the bib row.
    command(world, 1, { t: 'spawn', def: 'rifle_infantry', owner: 1, cell: at(world, 5, 8), mission: 'sleep' });
    const events = command(world, 0, { t: 'deploy', id: mcv.id });
    expect(events).toContainEqual(expect.objectContaining({ kind: 'deployRefused', id: mcv.id, owner: 0, reason: 'unit' }));
    expect(getActor(world.state, mcv.id)).toBe(mcv);
    // On ore, too.
    const ore = newWorld();
    command(ore, 0, { t: 'spawn', def: 'mcv', owner: 0, cell: at(ore, 14, 3), mission: 'sleep' });
    expect(command(ore, 0, { t: 'deploy', id: ore.state.actors[0]!.id })).toContainEqual(expect.objectContaining({ kind: 'deployRefused', reason: 'overlay' }));
  });

  it('ignores a deploy for another player, a unit that does not deploy, or a dead id', () => {
    const world = newWorld();
    command(world, 0, { t: 'spawn', def: 'mcv', owner: 0, cell: at(world, 4, 6), mission: 'sleep' });
    command(world, 0, { t: 'spawn', def: 'medium_tank', owner: 0, cell: at(world, 10, 6), mission: 'sleep' });
    const before = hashWorldState(world.state);
    world.enqueue({ tick: world.state.tick, player: 1, cmd: { t: 'deploy', id: 1 } });
    world.enqueue({ tick: world.state.tick, player: 0, cmd: { t: 'deploy', id: 2 } });
    world.enqueue({ tick: world.state.tick, player: 0, cmd: { t: 'deploy', id: 99 } });
    const events = stepWorld(world);
    expect(events.filter((e) => e.kind === 'deployed' || e.kind === 'deployRefused')).toEqual([]);
    expect(world.state.actors.filter((a) => a.structure)).toHaveLength(0);
    expect(hashWorldState(world.state)).not.toBe(before); // only the tick moved
  });
});

describe('destroying a structure (card 401 with card 304)', () => {
  it('frees its cells and zones, keeps the bib and leaves a crater or scorch on every solid cell', () => {
    const world = newWorld();
    withYard(world);
    command(world, 0, { t: 'placeStructure', def: 'power_plant', cell: at(world, 5, 2) });
    const plant = world.state.actors.find((a) => a.defId === 'power_plant')!;
    const solid = footprintOf(rules.structureById.power_plant!)
      .filter((f) => f.kind === 'solid')
      .map((f) => at(world, 5 + f.dx, 2 + f.dy));
    const events = command(world, 0, { t: 'damage', id: plant.id, amount: 5000, warhead: 'high_explosive' });
    expect(events).toContainEqual(expect.objectContaining({ kind: 'structureLost', owner: 0, id: plant.id, defId: 'power_plant' }));
    // Dying: it still holds its cells.
    for (const c of solid) expect(world.state.buildingAt[c]).toBe(plant.id);
    const later = run(world, rules.constants.structureDyingTicks + 1);
    expect(later).toContainEqual(expect.objectContaining({ kind: 'removed', id: plant.id }));
    expect(getActor(world.state, plant.id)).toBeUndefined();
    for (const c of solid) {
      expect(world.state.buildingAt[c]).toBe(NO_ACTOR);
      expect([SMUDGE.crater, SMUDGE.scorch]).toContain(world.state.smudge[c]);
      expect(zoneOf(world.state.map.zones, LOCO.track, c)).not.toBe(0);
    }
    for (const x of [5, 6]) expect(world.state.smudge[at(world, x, 4)]).toBe(SMUDGE.bib);
    // The old bib still blocks building there; craters and scorch marks do not (only survivors standing there may).
    expect(reason(world, 'silo', 5, 4)).toBe('bib');
    for (const c of solid) expect(['ok', 'unit']).toContain(canPlace(world.state, rules, 'silo', c, 0).reason);
  });

  it('a top row of art-only cells (advanced power plant) still gets its smudges on the solid rows', () => {
    const world = newWorld();
    withYard(world);
    const apwr = spawnStructure(world, 'advanced_power_plant', 0, at(world, 5, 2))!;
    expect(world.state.buildingAt[at(world, 5, 2)]).toBe(NO_ACTOR);
    expect(world.state.buildingAt[at(world, 5, 3)]).toBe(apwr.id);
    command(world, 0, { t: 'damage', id: apwr.id, amount: 5000, warhead: 'high_explosive' });
    run(world, rules.constants.structureDyingTicks + 1);
    for (let y = 3; y <= 4; y++) for (let x = 5; x <= 7; x++) expect([SMUDGE.crater, SMUDGE.scorch]).toContain(world.state.smudge[at(world, x, y)]);
    expect(world.state.smudge[at(world, 5, 2)]).toBe(SMUDGE.none);
    for (let x = 5; x <= 7; x++) expect(world.state.smudge[at(world, x, 5)]).toBe(SMUDGE.bib);
  });
});

describe('replays and saves with structures (card 401)', () => {
  /** A deploy, a placement, a hit on a structure and a fight, as a command log. */
  function script(world: World): CommandInput[] {
    const c = (x: number, y: number): number => at(world, x, y);
    return [
      { tick: 0, player: 0, cmd: { t: 'spawn', def: 'mcv', owner: 0, cell: c(4, 6) } },
      { tick: 0, player: 1, cmd: { t: 'spawn', def: 'pillbox', owner: 1, cell: c(20, 6) } },
      { tick: 0, player: 1, cmd: { t: 'spawn', def: 'heavy_tank', owner: 1, cell: c(22, 8) } },
      { tick: 0, player: 0, cmd: { t: 'spawn', def: 'medium_tank', owner: 0, cell: c(10, 8) } },
      { tick: 3, player: 0, cmd: { t: 'deploy', id: 1 } },
      { tick: 30, player: 0, cmd: { t: 'placeStructure', def: 'power_plant', cell: c(6, 5) } },
      { tick: 40, player: 0, cmd: { t: 'attack', ids: [4], target: 2 } },
      { tick: 60, player: 1, cmd: { t: 'attack', ids: [3], target: 5 } },
    ];
  }

  function hashes(world: World, ticks: number): number[] {
    const out: number[] = [];
    for (let t = 1; t <= ticks; t++) {
      stepWorld(world);
      if (t % 30 === 0) out.push(hashWorldState(world.state));
    }
    return out;
  }

  it('the same command log gives the same hashes twice, and a save in the middle of a build-up plays on the same', () => {
    const a = newWorld();
    for (const c of script(a)) a.enqueue(c);
    const first = hashes(a, 600);
    expect(a.state.actors.filter((x) => x.structure).map((x) => x.defId).sort()).toContain('construction_yard');

    const b = newWorld();
    for (const c of script(b)) b.enqueue(c);
    expect(hashes(b, 600)).toEqual(first);

    const c = newWorld();
    for (const cmd of script(c)) c.enqueue(cmd);
    for (let t = 0; t < 35; t++) stepWorld(c);
    expect(c.state.actors.some((x) => x.structure?.state === STRUCTURE_STATE.building)).toBe(true);
    const restored = worldFromState(rules, deserialize(JSON.parse(JSON.stringify(serialize(c.state, rules))), rules));
    expect(hashWorldState(restored.state)).toBe(hashWorldState(c.state));
    // Zones come back with the structures in them.
    expect(restored.state.map.zones.ids[LOCO.track]).toEqual(c.state.map.zones.ids[LOCO.track]);
    for (let t = 35; t < 600; t++) stepWorld(restored);
    expect(hashWorldState(restored.state)).toBe(hashWorldState(a.state));
  });

  it('the hash tells a unit from a structure with the same index in its own list', () => {
    const world = newWorld();
    const unit = rules.units[0]!;
    const structure = rules.structures[0]!;
    expect(unit.index).toBe(structure.index);
    command(world, 0, { t: 'spawn', def: 'medium_tank', owner: 0, cell: at(world, 10, 8), mission: 'sleep' });
    const actor = world.state.actors[0]!;
    actor.typeIndex = 0;
    actor.defId = unit.id;
    const asUnit = hashWorldState(world.state);
    actor.defId = structure.id;
    expect(hashWorldState(world.state)).not.toBe(asUnit);
  });
});
