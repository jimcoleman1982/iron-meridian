/**
 * Card 901: naval movement, yards and surface combat (research/08 sections
 * 3, 4.1, 4.2, 4.4 and 4.5), on a small ASCII sea and on Inland Sea.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Command } from '../../src/sim/commands';
import type { SimEvent, SimEventOf } from '../../src/sim/events';
import { hashWorldState } from '../../src/sim/hash';
import { loadMap } from '../../src/sim/map/load';
import { LAND, LOCO, type GameMap } from '../../src/sim/map/types';
import { zoneOf } from '../../src/sim/map/zones';
import { MISSION } from '../../src/sim/rules/schema';
import { deserialize, serialize } from '../../src/sim/serialize';
import { canEnter } from '../../src/sim/systems/movement';
import { isSubmarine, sonarPulse } from '../../src/sim/systems/naval';
import { canPlace, footprintOf, nextToStructure, spawnStructure } from '../../src/sim/systems/structures';
import { canTarget } from '../../src/sim/systems/targeting';
import { chooseWeapon, targetLayer } from '../../src/sim/systems/weapons';
import { stepWorld } from '../../src/sim/tick';
import type { Actor } from '../../src/sim/types';
import { createWorld, getActor, worldFromState, type World } from '../../src/sim/world';
import { OUT_DIR, readMapContent } from '../../tools/compile-map';
import { debugRules } from '../helpers/debugRules';
import { cellAt, mapFromAscii } from '../helpers/mapFromAscii';

const rules = debugRules();

/**
 * 24 x 17. A north channel (rows 0, 1) and a south channel (rows 6 to 10)
 * joined only by open water on the east edge (x 22, 23). The land block
 * between them (rows 2 to 5) is cut by a river at x 3, a short cut ships
 * may not take, and holds a pond (10..11, 3..4) no ship can reach. Beach on
 * row 11, open ground below for a base.
 */
const SEA = `
  ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~
  ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~
  . . . r . . . . . . . . . . . . . . . . . . ~ ~
  . . . r . . . . . . ~ ~ . . . . . . . . . . ~ ~
  . . . r . . . . . . ~ ~ . . . . . . . . . . ~ ~
  . . . r . . . . . . . . . . . . . . . . . . ~ ~
  ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~
  ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~
  ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~
  ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~
  ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~
  b b b b b b b b b b b b b b b b b b b b b b b b
  . . . . . . . . . . . . . . . . . . . . . . . .
  . . . . . . . . . . . . . . . . . . . . . . . .
  . . . . . . . . . . . . . . . . . . . . . . . .
  . . . . . . . . . . . . . . . . . . . . . . . .
  . . . . . . . . . . . . . . . . . . . . . . . .`;

const content = readMapContent();
const inlandSea = (): GameMap => loadMap(JSON.parse(readFileSync(`${OUT_DIR}inland-sea.json`, 'utf8')), content.terrain);

function newWorld(map: GameMap = mapFromAscii(SEA), credits = 5000): World {
  // Both sides human-controlled, so nothing reacts by itself unless a test orders it.
  return createWorld({
    rules,
    map,
    seed: 0x1996,
    players: [
      { faction: 'concord', credits },
      { faction: 'directorate', credits },
    ],
  });
}

const at = (world: World, x: number, y: number): number => cellAt(world.state.map, x, y);

function run(world: World, n: number): SimEvent[] {
  const out: SimEvent[] = [];
  for (let i = 0; i < n; i++) out.push(...stepWorld(world));
  return out;
}

function command(world: World, player: number, cmd: Command): SimEvent[] {
  world.enqueue({ tick: world.state.tick, player, cmd });
  return [...stepWorld(world)];
}

/** Spawns a unit through the spawn command and returns it. */
function unit(world: World, def: string, owner: number, x: number, y: number, mission: 'guard' | 'sleep' = 'sleep'): Actor {
  const before = world.state.nextId;
  command(world, owner, { t: 'spawn', def, owner, cell: at(world, x, y), mission });
  const a = getActor(world.state, before);
  if (!a || a.defId !== def) throw new Error(`${def} refused at ${x},${y}`);
  return a;
}

function structure(world: World, def: string, owner: number, x: number, y: number): Actor {
  const a = spawnStructure(world, def, owner, at(world, x, y));
  if (!a) throw new Error(`${def} refused at ${x},${y}`);
  return a;
}

/** Runs until an event of the kind shows (at most `limit` ticks), recording every cell `watch` stands in or claims. */
function runUntil<K extends SimEvent['kind']>(
  world: World,
  kind: K,
  limit: number,
  match: (e: SimEventOf<K>) => boolean = () => true,
  watch?: Actor,
  cells?: Set<number>,
): { event: SimEventOf<K>; events: SimEvent[] } {
  const events: SimEvent[] = [];
  for (let i = 0; i < limit; i++) {
    const got = stepWorld(world);
    events.push(...got);
    if (watch && cells) {
      cells.add(watch.pos!.cell);
      if (watch.mobile!.nextCell >= 0) cells.add(watch.mobile!.nextCell);
    }
    const e = got.find((x) => x.kind === kind && match(x as SimEventOf<K>));
    if (e) return { event: e as SimEventOf<K>, events };
  }
  throw new Error(`no ${kind} within ${limit} ticks`);
}

const kinds = <K extends SimEvent['kind']>(events: SimEvent[], kind: K): SimEventOf<K>[] => events.filter((e) => e.kind === kind) as SimEventOf<K>[];

/** Sails a ship to a cell and returns every cell it stood in or claimed on the way. */
function sail(world: World, ship: Actor, x: number, y: number, limit = 3000): Set<number> {
  const cells = new Set<number>([ship.pos!.cell]);
  command(world, ship.owner, { t: 'move', ids: [ship.id], cell: at(world, x, y) });
  runUntil(world, 'moveArrived', limit, (e) => e.id === ship.id, ship, cells);
  return cells;
}

const allWater = (world: World, cells: Set<number>): boolean => [...cells].every((c) => world.state.map.land[c] === LAND.water);

describe('float locomotor (card 901)', () => {
  it('ships path around land, never through the river, and arrive', () => {
    const world = newWorld();
    const map = world.state.map;
    // The river joins the two channels for nobody: north and south are one float zone only through the east water.
    expect(zoneOf(map.zones, LOCO.float, at(world, 3, 3))).toBe(0);
    expect(zoneOf(map.zones, LOCO.float, at(world, 3, 0))).toBe(zoneOf(map.zones, LOCO.float, at(world, 3, 7)));
    const boat = unit(world, 'gunboat', 0, 3, 7);
    const cells = sail(world, boat, 3, 0);
    expect(boat.pos!.cell).toBe(at(world, 3, 0));
    expect(allWater(world, cells)).toBe(true);
    // It went the long way round, by the east water.
    expect([...cells].some((c) => c % map.w >= 22)).toBe(true);
    expect(cells.has(at(world, 3, 3))).toBe(false);
  });

  it('a ship ordered onto land or into the pond stops on the nearest water it can reach', () => {
    const world = newWorld();
    const boat = unit(world, 'destroyer', 0, 8, 8);
    const pond = sail(world, boat, 10, 3);
    expect(allWater(world, pond)).toBe(true);
    expect(zoneOf(world.state.map.zones, LOCO.float, boat.pos!.cell)).toBe(zoneOf(world.state.map.zones, LOCO.float, at(world, 8, 8)));
    const shore = sail(world, boat, 6, 13);
    expect(allWater(world, shore)).toBe(true);
    expect(boat.pos!.cell).toBe(at(world, 6, 10));
  });

  it('ships take the ROT from the data, hold one whole cell each, and cannot be spawned on land', () => {
    const world = newWorld();
    expect(rules.unitById.cruiser!.turnRate).toBe(5);
    expect(rules.unitById.destroyer!.turnRate).toBe(7);
    expect(rules.unitById.transport_ship!.turnRate).toBe(10);
    const a = unit(world, 'cruiser', 0, 5, 7);
    const b = unit(world, 'gunboat', 0, 6, 7);
    expect(world.state.vehicleAt[a.pos!.cell]).toBe(a.id);
    expect(canEnter(world, b, a.pos!.cell)).toBe('unit');
    expect(canEnter(world, b, at(world, 6, 5))).toBe('terrain');
    const before = world.state.actors.length;
    command(world, 0, { t: 'spawn', def: 'gunboat', owner: 0, cell: at(world, 6, 13) });
    command(world, 0, { t: 'spawn', def: 'gunboat', owner: 0, cell: at(world, 3, 3) });
    expect(world.state.actors.length).toBe(before);
  });
});

describe('naval yards and sub pens (card 901)', () => {
  it('every factory exit cell lies outside its solid footprint', () => {
    for (const def of rules.structures) {
      const solid = new Set(footprintOf(def).filter((f) => f.kind === 'solid').map((f) => `${f.dx},${f.dy}`));
      for (const [dx, dy] of def.exitCells) expect(solid.has(`${dx},${dy}`), `${def.id} exit ${dx},${dy}`).toBe(false);
    }
  });

  it('a produced destroyer leaves the naval yard onto water and moves one cell clear', () => {
    const world = newWorld();
    structure(world, 'construction_yard', 0, 2, 12);
    structure(world, 'power_plant', 0, 6, 12);
    const yard = structure(world, 'naval_yard', 0, 8, 8);
    run(world, 1);
    command(world, 0, { t: 'queueBuild', def: 'destroyer' });
    const { event } = runUntil(world, 'unitProduced', 3000);
    expect(event.factory).toBe(yard.id);
    const ship = getActor(world.state, event.id)!;
    expect(ship.defId).toBe('destroyer');
    const exit = ship.pos!.cell;
    expect(world.state.map.land[exit]).toBe(LAND.water);
    expect(nextToStructure(world.state, rules, exit, yard)).toBe(true);
    run(world, 120);
    expect(ship.pos!.cell).not.toBe(exit);
    expect(ship.pos!.cell).toBe(ship.mission!.home);
    expect(world.state.map.land[ship.pos!.cell]).toBe(LAND.water);
  });

  it('a produced submarine leaves the sub pen from its first exit cell, on the water below it', () => {
    const world = newWorld();
    structure(world, 'construction_yard', 1, 16, 12);
    structure(world, 'power_plant', 1, 20, 12);
    const pen = structure(world, 'sub_pen', 1, 14, 7);
    run(world, 1);
    command(world, 1, { t: 'queueBuild', def: 'submarine' });
    const { event } = runUntil(world, 'unitProduced', 3000);
    expect(event.factory).toBe(pen.id);
    const sub = getActor(world.state, event.id)!;
    // Exit (0, 3) from the pen's top-left (14, 7).
    expect(sub.pos!.cell).toBe(at(world, 14, 10));
    expect(world.state.map.land[sub.pos!.cell]).toBe(LAND.water);
  });
});

describe('weapon legality (card 901)', () => {
  function duel(): { world: World; gunboat: Actor; destroyer: Actor; cruiser: Actor; sub: Actor } {
    const world = newWorld();
    const gunboat = unit(world, 'gunboat', 0, 6, 7);
    const destroyer = unit(world, 'destroyer', 0, 6, 9);
    const cruiser = unit(world, 'cruiser', 0, 4, 8);
    const sub = unit(world, 'submarine', 1, 9, 8);
    return { world, gunboat, destroyer, cruiser, sub };
  }

  it('a submarine is a sub-only target to ships and an ordinary naval target to everyone else', () => {
    const { world, gunboat, destroyer, cruiser, sub } = duel();
    const tank = unit(world, 'medium_tank', 0, 9, 12);
    expect(isSubmarine(world, sub)).toBe(true);
    expect(targetLayer(world, sub)).toBe('naval');
    expect(targetLayer(world, sub, tank)).toBe('naval');
    expect(targetLayer(world, sub, destroyer)).toBe('submerged');
    // The deck guns never hit it: the gunboat and destroyer pick their depth charges, the cruiser has none.
    expect(chooseWeapon(world, gunboat, sub, 768)?.id).toBe('depth_charge_rack');
    expect(chooseWeapon(world, destroyer, sub, 768)?.id).toBe('depth_charge_rack');
    expect(canTarget(world, cruiser.id, sub.id)).toBe(false);
    // Land units hit a surfaced sub; the sub's torpedoes hit surface ships.
    expect(canTarget(world, tank.id, sub.id)).toBe(true);
    expect(canTarget(world, sub.id, destroyer.id)).toBe(true);
    // Against surface ships the guns are used, never the depth charges.
    expect(chooseWeapon(world, gunboat, cruiser, 768)?.id).toBe('naval_gun_light');
  });

  it('a ship without anti-sub weapons cannot hurt a submarine; a destroyer depth charge can', () => {
    const { world, destroyer, cruiser, sub } = duel();
    const full = sub.health!.hp;
    const missed = command(world, 0, { t: 'attack', ids: [cruiser.id], target: sub.id });
    missed.push(...run(world, 300));
    expect(kinds(missed, 'fired').filter((e) => e.id === cruiser.id)).toHaveLength(0);
    expect(sub.health!.hp).toBe(full);
    // Card 902: by now the idle sub has dived out of reach; a sonar pulse holds it up for the depth charges.
    sonarPulse(world, 0);
    const events = command(world, 0, { t: 'attack', ids: [destroyer.id], target: sub.id });
    events.push(...run(world, 300));
    const shots = kinds(events, 'fired').filter((e) => e.id === destroyer.id);
    expect(shots.length).toBeGreaterThan(0);
    expect(shots.every((e) => e.weapon === 'depth_charge_rack')).toBe(true);
    expect(sub.dead === true || sub.health!.hp < full).toBe(true);
  });

  it('the destroyer shoots at flying aircraft through its missiles', () => {
    const world = newWorld();
    const destroyer = unit(world, 'destroyer', 0, 6, 8);
    // Spawned over open water, a helicopter cannot land: it hovers at its flight level.
    const heli = unit(world, 'attack_heli_east', 1, 10, 7);
    expect(heli.pos!.height).toBeGreaterThan(0);
    expect(targetLayer(world, heli)).toBe('air');
    expect(chooseWeapon(world, destroyer, heli, 1024)?.id).toBe('ship_missile');
    expect(canTarget(world, destroyer.id, heli.id)).toBe(true);
  });

  it('a tank on the shore hits a ship, and a ship shells shore units in range', () => {
    const world = newWorld();
    const tank = unit(world, 'medium_tank', 0, 6, 12);
    const boat = unit(world, 'gunboat', 1, 6, 9);
    const full = boat.health!.hp;
    command(world, 0, { t: 'attack', ids: [tank.id], target: boat.id });
    run(world, 200);
    expect(boat.health!.hp).toBeLessThan(full);
    const tankHp = tank.health!.hp;
    command(world, 1, { t: 'attack', ids: [boat.id], target: tank.id });
    const events = run(world, 200);
    expect(kinds(events, 'fired').some((e) => e.id === boat.id && e.weapon === 'naval_gun_light')).toBe(true);
    expect(tank.health!.hp).toBeLessThan(tankHp);
  });

  it('a guarding destroyer acquires a shore pillbox in range by itself', () => {
    const world = newWorld();
    world.state.players[0]!.ai = true;
    const pillbox = structure(world, 'pillbox', 1, 8, 12);
    unit(world, 'destroyer', 0, 8, 7, 'guard');
    run(world, 300);
    expect(pillbox.dead === true || pillbox.health!.hp < pillbox.health!.max).toBe(true);
  });
});

describe('repair by adjacency (card 901)', () => {
  it('a damaged ship sent to its yard parks on water beside it and is mended at the depot rate and fee', () => {
    const world = newWorld();
    const yard = structure(world, 'naval_yard', 0, 8, 8);
    const ship = unit(world, 'destroyer', 0, 18, 7);
    ship.health!.hp = 200;
    const credits = world.state.players[0]!.credits;
    command(world, 0, { t: 'enter', ids: [ship.id], target: yard.id });
    expect(ship.mission!.target).toBe(yard.id);
    const cells = new Set<number>();
    const { event, events } = runUntil(world, 'unitRepaired', 4000, (e) => e.id === ship.id, ship, cells);
    expect(event.depot).toBe(yard.id);
    expect(ship.health!.hp).toBe(ship.health!.max);
    expect(ship.service).toBeUndefined();
    expect(allWater(world, cells)).toBe(true);
    expect(nextToStructure(world.state, rules, ship.pos!.cell, yard)).toBe(true);
    // 200 HP back at 20% of 1000 credits for a full repair: 100 credits, in 10 HP steps.
    expect(credits - world.state.players[0]!.credits).toBe(100);
    expect(kinds(events, 'insufficientFunds')).toHaveLength(0);
  });

  it('any damaged ship standing beside its yard is mended; moving away stops it, and a yard of the enemy does nothing', () => {
    const world = newWorld();
    const yard = structure(world, 'naval_yard', 0, 8, 8);
    const ship = unit(world, 'gunboat', 0, 11, 9);
    ship.health!.hp = 100;
    run(world, 30);
    expect(ship.service?.depot).toBe(yard.id);
    expect(ship.health!.hp).toBe(120);
    sail(world, ship, 18, 9);
    expect(ship.service).toBeUndefined();
    const hp = ship.health!.hp;
    run(world, 60);
    expect(ship.health!.hp).toBe(hp);
    const enemy = unit(world, 'destroyer', 1, 11, 7);
    enemy.health!.hp = 100;
    run(world, 60);
    expect(enemy.health!.hp).toBe(100);
    expect(enemy.service).toBeUndefined();
  });

  it('an undamaged ship ignores the enter order; a broke owner pauses the repair', () => {
    const world = newWorld(mapFromAscii(SEA), 0);
    const yard = structure(world, 'naval_yard', 0, 8, 8);
    const whole = unit(world, 'gunboat', 0, 18, 7);
    command(world, 0, { t: 'enter', ids: [whole.id], target: yard.id });
    expect(whole.mission!.kind).not.toBe(MISSION.enter);
    expect(whole.mobile!.dest).toBe(-1);
    const ship = unit(world, 'gunboat', 0, 11, 9);
    ship.health!.hp = 100;
    const events = run(world, 60);
    expect(ship.health!.hp).toBe(100);
    expect(ship.service?.depot).toBe(yard.id);
    expect(kinds(events, 'insufficientFunds').length).toBeGreaterThan(0);
    world.state.players[0]!.credits = 1000;
    run(world, 30);
    expect(ship.health!.hp).toBeGreaterThan(100);
  });
});

describe('determinism (card 901)', () => {
  function scenario(): World {
    const world = newWorld();
    structure(world, 'naval_yard', 0, 8, 8);
    world.enqueue({ tick: 0, player: 0, cmd: { t: 'spawn', def: 'gunboat', owner: 0, cell: at(world, 3, 7) } });
    world.enqueue({ tick: 0, player: 0, cmd: { t: 'spawn', def: 'cruiser', owner: 0, cell: at(world, 15, 7) } });
    world.enqueue({ tick: 0, player: 1, cmd: { t: 'spawn', def: 'submarine', owner: 1, cell: at(world, 20, 9) } });
    world.enqueue({ tick: 0, player: 1, cmd: { t: 'spawn', def: 'pillbox', owner: 1, cell: at(world, 18, 13) } });
    world.enqueue({ tick: 1, player: 0, cmd: { t: 'move', ids: [2], cell: at(world, 3, 0) } });
    world.enqueue({ tick: 1, player: 0, cmd: { t: 'attack', ids: [3], target: 5 } });
    world.enqueue({ tick: 1, player: 1, cmd: { t: 'attack', ids: [4], target: 3 } });
    return world;
  }

  it('replays the same voyage and fight hash for hash', () => {
    const a = scenario();
    const b = scenario();
    for (let i = 0; i < 400; i++) {
      stepWorld(a);
      stepWorld(b);
      expect(hashWorldState(b.state), `tick ${i}`).toBe(hashWorldState(a.state));
    }
    expect(getActor(a.state, 2)!.mobile!.dest).toBeGreaterThanOrEqual(0);
  });

  it('a game saved mid-voyage restores and runs on identically', () => {
    const a = scenario();
    run(a, 150);
    const ship = getActor(a.state, 2)!;
    expect(ship.mobile!.nextCell >= 0 || ship.mobile!.dest >= 0).toBe(true);
    const b = worldFromState(rules, deserialize(JSON.parse(JSON.stringify(serialize(a.state, rules))), rules));
    expect(hashWorldState(b.state)).toBe(hashWorldState(a.state));
    for (let i = 0; i < 600; i++) {
      stepWorld(a);
      stepWorld(b);
      expect(hashWorldState(b.state), `tick ${150 + i}`).toBe(hashWorldState(a.state));
    }
    expect(getActor(b.state, 2)!.pos!.cell).toBe(at(b, 3, 0));
  });
});

describe('Inland Sea (card 901)', () => {
  /** Player 0's construction yard on its start (12, 47), top-left one cell up and left. */
  function base(world: World): void {
    structure(world, 'construction_yard', 0, 11, 46);
  }

  it('a naval yard refuses land and beach, accepts water within 8 cells of the base, and refuses water farther out', () => {
    const world = newWorld(inlandSea());
    base(world);
    const reason = (def: string, x: number, y: number): string => canPlace(world.state, rules, def, at(world, x, y), 0).reason;
    expect(reason('naval_yard', 18, 46)).toBe('ok');
    expect(reason('sub_pen', 18, 46)).toBe('ok');
    expect(reason('naval_yard', 14, 46)).toBe('water');
    expect(reason('naval_yard', 17, 46)).toBe('water');
    expect(reason('naval_yard', 30, 30)).toBe('radius');
    expect(reason('naval_yard', 18, 46)).toBe('ok');
  });

  it('a ship sails round the island from the west sea to the east sea on water only', () => {
    const world = newWorld(inlandSea());
    const boat = unit(world, 'gunboat', 0, 25, 47);
    const cells = sail(world, boat, 70, 47, 6000);
    expect(boat.pos!.cell).toBe(at(world, 70, 47));
    expect(allWater(world, cells)).toBe(true);
  });

  it('the cruiser bombards a shore pillbox from range 22 with scatter, out of its reach', () => {
    const world = newWorld(inlandSea());
    const pillbox = structure(world, 'pillbox', 1, 85, 47);
    const cruiser = unit(world, 'cruiser', 0, 63, 47);
    const from = cruiser.pos!.cell;
    command(world, 0, { t: 'attack', ids: [cruiser.id], target: pillbox.id });
    const events: SimEvent[] = [];
    for (let i = 0; i < 3000 && !pillbox.dead; i++) events.push(...stepWorld(world));
    expect(pillbox.dead).toBe(true);
    expect(cruiser.pos!.cell).toBe(from);
    expect(cruiser.health!.hp).toBe(cruiser.health!.max);
    const shots = kinds(events, 'fired').filter((e) => e.id === cruiser.id);
    expect(shots.length).toBeGreaterThan(0);
    expect(shots.every((e) => e.weapon === 'naval_gun_heavy')).toBe(true);
    const cx = pillbox.pos!.x;
    const cy = pillbox.pos!.y;
    const hits = kinds(events, 'impact').filter((e) => e.source === cruiser.id);
    expect(hits.length).toBe(shots.length);
    // Arcing scatter at 22 cells: at most distance / 16 - 64 = 288 leptons off the aim point, and not every shell on it.
    expect(hits.every((e) => Math.hypot(e.x - cx, e.y - cy) <= 300)).toBe(true);
    expect(hits.some((e) => e.x !== cx || e.y !== cy)).toBe(true);
  });

  it('a damaged destroyer repairs beside its yard', () => {
    const world = newWorld(inlandSea());
    base(world);
    const yard = structure(world, 'naval_yard', 0, 18, 46);
    const ship = unit(world, 'destroyer', 0, 28, 38);
    ship.health!.hp = 150;
    command(world, 0, { t: 'enter', ids: [ship.id], target: yard.id });
    runUntil(world, 'unitRepaired', 6000, (e) => e.id === ship.id);
    expect(ship.health!.hp).toBe(ship.health!.max);
    expect(world.state.map.land[ship.pos!.cell]).toBe(LAND.water);
    expect(nextToStructure(world.state, rules, ship.pos!.cell, yard)).toBe(true);
  });
});
