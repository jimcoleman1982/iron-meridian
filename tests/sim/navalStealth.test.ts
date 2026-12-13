/**
 * Card 902: submarine stealth and the landing transport (research/08
 * sections 4.3 and 4.6, "What this means" items 5 and 8), on a small ASCII
 * sea and across the Inland Sea.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { NO_ACTOR } from '../../src/core/ids';
import type { Command } from '../../src/sim/commands';
import type { SimEvent, SimEventOf } from '../../src/sim/events';
import { hashWorldState } from '../../src/sim/hash';
import { loadMap } from '../../src/sim/map/load';
import { LAND, type GameMap } from '../../src/sim/map/types';
import { actorVisibleTo, STEALTH_STATE } from '../../src/sim/map/visibility';
import { MISSION } from '../../src/sim/rules/schema';
import { deserialize, serialize } from '../../src/sim/serialize';
import { killActor } from '../../src/sim/systems/death';
import { canEnter } from '../../src/sim/systems/movement';
import { canBoardShip, sonarPulse } from '../../src/sim/systems/naval';
import { spawnStructure } from '../../src/sim/systems/structures';
import { canTarget, scanNearby } from '../../src/sim/systems/targeting';
import { chooseWeapon } from '../../src/sim/systems/weapons';
import { stepWorld } from '../../src/sim/tick';
import type { Actor } from '../../src/sim/types';
import { createWorld, getActor, worldFromState, type World } from '../../src/sim/world';
import { OUT_DIR, readMapContent } from '../../tools/compile-map';
import { debugRules } from '../helpers/debugRules';
import { cellAt, mapFromAscii } from '../helpers/mapFromAscii';

const rules = debugRules();
const SUB = rules.unitById.submarine!.naval!.submerge!;

/** 24 x 13: open water on rows 1 to 9, land above, beach and land below. */
const SEA = `
  . . . . . . . . . . . . . . . . . . . . . . . .
  ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~
  ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~
  ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~
  ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~
  ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~
  ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~
  ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~
  ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~
  ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~
  b b b b b b b b b b b b b b b b b b b b b b b b
  . . . . . . . . . . . . . . . . . . . . . . . .
  . . . . . . . . . . . . . . . . . . . . . . . .`;

/** 14 x 3: a channel one cell wide between two shores. */
const CHANNEL = `
  . . . . . . . . . . . . . .
  ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~
  . . . . . . . . . . . . . .`;

const content = readMapContent();
const inlandSea = (): GameMap => loadMap(JSON.parse(readFileSync(`${OUT_DIR}inland-sea.json`, 'utf8')), content.terrain);

function newWorld(map: GameMap = mapFromAscii(SEA)): World {
  // Both sides human-controlled, so nothing reacts by itself unless a test orders it.
  return createWorld({
    rules,
    map,
    seed: 0x1996,
    players: [
      { faction: 'concord', credits: 5000 },
      { faction: 'directorate', credits: 5000 },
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

function unit(world: World, def: string, owner: number, x: number, y: number, mission: 'guard' | 'sleep' = 'sleep'): Actor {
  const before = world.state.nextId;
  command(world, owner, { t: 'spawn', def, owner, cell: at(world, x, y), mission });
  const a = getActor(world.state, before);
  if (!a || a.defId !== def) throw new Error(`${def} refused at ${x},${y}`);
  return a;
}

/** Steps until `done` holds (at most `limit` ticks); returns the events and the ticks taken. */
function runWhile(world: World, done: (events: readonly SimEvent[]) => boolean, limit: number): { events: SimEvent[]; ticks: number } {
  const events: SimEvent[] = [];
  for (let i = 1; i <= limit; i++) {
    const got = stepWorld(world);
    events.push(...got);
    if (done(got)) return { events, ticks: i };
  }
  throw new Error(`condition not met within ${limit} ticks`);
}

const kinds = <K extends SimEvent['kind']>(events: readonly SimEvent[], kind: K): SimEventOf<K>[] => events.filter((e) => e.kind === kind) as SimEventOf<K>[];
const has = <K extends SimEvent['kind']>(events: readonly SimEvent[], kind: K, id: number): boolean => kinds(events, kind).some((e) => (e as { id: number }).id === id);

/** Lets a fresh submarine dive: it waits out the stay-up delay, then the transition. */
function dive(world: World, sub: Actor): number {
  const { ticks } = runWhile(world, (got) => has(got, 'submerged', sub.id), 200);
  expect(sub.stealth!.state).toBe(STEALTH_STATE.submerged);
  return ticks;
}

describe('submarine stealth (card 902)', () => {
  it('a new sub dives after the stay-up delay plus the transition, and its own side still sees it', () => {
    const world = newWorld();
    const sub = unit(world, 'submarine', 1, 4, 5);
    expect(sub.stealth?.state ?? STEALTH_STATE.surfaced).toBe(STEALTH_STATE.surfaced);
    // Its first tick made the component and counted one quiet tick; 18 quiet ticks, then 38 stages down.
    const ticks = dive(world, sub);
    expect(ticks + 1).toBe(SUB.stayUpTicks + SUB.cloakStages);
    expect(sub.stealth!.stage).toBe(SUB.cloakStages);
    expect(actorVisibleTo(world.state, 1, sub)).toBe(true);
    expect(actorVisibleTo(world.state, 0, sub)).toBe(false);
    // Still on the map and still holding its cell.
    expect(world.state.vehicleAt[sub.pos!.cell]).toBe(sub.id);
  });

  it('a submerged sub ambushes a destroyer: invisible until it fires, then visible, then dives again after 18 quiet ticks', () => {
    const world = newWorld();
    const sub = unit(world, 'submarine', 1, 4, 5, 'guard');
    const destroyer = unit(world, 'destroyer', 0, 21, 5, 'guard');
    dive(world, sub);
    // Nobody outside its side may target it, not even by force fire, and no scan finds it.
    expect(canTarget(world, destroyer.id, sub.id)).toBe(false);
    expect(canTarget(world, destroyer.id, sub.id, true)).toBe(false);
    expect(scanNearby(world, destroyer, sub.pos!.x, sub.pos!.y, 1024, false)).toBe(NO_ACTOR);
    expect(actorVisibleTo(world.state, 0, sub)).toBe(false);
    // The destroyer sails into torpedo range (6 cells off, beyond its depth charges' 5, inside its sight); the guarding sub takes it.
    command(world, 0, { t: 'move', ids: [destroyer.id], cell: at(world, 10, 5) });
    const { events } = runWhile(world, (got) => kinds(got, 'fired').some((e) => e.id === sub.id), 600);
    const up = kinds(events, 'surfacing').filter((e) => e.id === sub.id);
    expect(up.map((e) => e.cause)).toEqual(['fire']);
    // Hidden right up to the moment it started up; the shot came once it was fully surfaced.
    const firedAt = world.state.tick - 1;
    expect(firedAt - up[0]!.tick).toBeGreaterThanOrEqual(SUB.cloakStages);
    expect(kinds(events, 'fired').find((e) => e.id === sub.id)!.weapon).toBe('torpedo_tube');
    expect(sub.stealth!.state).toBe(STEALTH_STATE.surfaced);
    expect(actorVisibleTo(world.state, 0, sub)).toBe(true);
    expect(canTarget(world, destroyer.id, sub.id)).toBe(true);
    expect(chooseWeapon(world, destroyer, sub, 2048)?.id).toBe('depth_charge_rack');
    // Quiet: the sub is told to sleep (target dropped). It stays up while it rearms, then 18 quiet ticks, then dives.
    command(world, 1, { t: 'mission', ids: [sub.id], mission: 'sleep' });
    runWhile(world, () => sub.weapon!.rearm === 0, 200);
    expect(sub.stealth!.state).toBe(STEALTH_STATE.surfaced);
    run(world, SUB.stayUpTicks - 1);
    expect(sub.stealth!.state).toBe(STEALTH_STATE.surfaced);
    run(world, 1);
    expect(sub.stealth!.state).toBe(STEALTH_STATE.diving);
    const { ticks } = runWhile(world, (got) => has(got, 'submerged', sub.id), 100);
    expect(ticks).toBe(SUB.cloakStages);
    expect(actorVisibleTo(world.state, 0, sub)).toBe(false);
    expect(canTarget(world, destroyer.id, sub.id)).toBe(false);
  });

  it('a sub next to an enemy gunboat surfaces and stays up while it is there; two cells off it does not', () => {
    const world = newWorld();
    const sub = unit(world, 'submarine', 1, 4, 5);
    dive(world, sub);
    const boat = unit(world, 'gunboat', 0, 6, 5);
    const quiet = run(world, 60);
    expect(kinds(quiet, 'surfacing')).toEqual([]);
    expect(sub.stealth!.state).toBe(STEALTH_STATE.submerged);
    command(world, 0, { t: 'move', ids: [boat.id], cell: at(world, 5, 4) });
    const { events } = runWhile(world, (got) => has(got, 'surfacing', sub.id), 200);
    expect(kinds(events, 'surfacing').find((e) => e.id === sub.id)!.cause).toBe('scanner');
    run(world, 200);
    expect(sub.stealth!.state).toBe(STEALTH_STATE.surfaced);
    expect(actorVisibleTo(world.state, 0, sub)).toBe(true);
  });

  it('enemy infantry on the shore find a sub beside it; its own infantry do not', () => {
    const world = newWorld();
    const sub = unit(world, 'submarine', 1, 4, 9);
    unit(world, 'rifle_infantry', 1, 4, 10);
    dive(world, sub);
    expect(run(world, 30).some((e) => e.kind === 'surfacing')).toBe(false);
    // The rifleman's spawn tick is the tick the sub feels him.
    const events = command(world, 0, { t: 'spawn', def: 'rifle_infantry', owner: 0, cell: at(world, 5, 10), mission: 'sleep' });
    expect(kinds(events, 'surfacing').map((e) => [e.id, e.cause])).toEqual([[sub.id, 'scanner']]);
  });

  it('damage brings a sub up, and a sonar pulse holds it up for the lock time', () => {
    const world = newWorld();
    const sub = unit(world, 'submarine', 1, 4, 5);
    dive(world, sub);
    const hit = command(world, 0, { t: 'damage', id: sub.id, amount: 5, warhead: 'armor_piercing' });
    expect(kinds(hit, 'surfacing').map((e) => e.cause)).toEqual(['damage']);
    dive(world, sub);
    sonarPulse(world, 0);
    expect(sub.stealth!.state).toBe(STEALTH_STATE.surfacing);
    run(world, SUB.sonarLockTicks - 1);
    expect(sub.stealth!.state).toBe(STEALTH_STATE.surfaced);
    // The lock runs out; then the usual 18 quiet ticks and the dive.
    run(world, SUB.stayUpTicks);
    expect(sub.stealth!.state).toBe(STEALTH_STATE.diving);
  });

  it('a submerged sub still blocks enemy ships: none can enter or path through its cell', () => {
    const world = newWorld(mapFromAscii(CHANNEL));
    const sub = unit(world, 'submarine', 1, 7, 1);
    dive(world, sub);
    const boat = unit(world, 'gunboat', 0, 1, 1);
    expect(canEnter(world, boat, sub.pos!.cell)).toBe('unit');
    command(world, 0, { t: 'move', ids: [boat.id], cell: at(world, 13, 1) });
    const subCell = sub.pos!.cell;
    for (let i = 0; i < 600; i++) {
      stepWorld(world);
      expect(boat.pos!.cell).not.toBe(subCell);
      expect(boat.mobile!.nextCell).not.toBe(subCell);
    }
    expect(boat.pos!.cell).toBeLessThan(subCell);
    expect(sub.pos!.cell).toBe(subCell);
  });

  it('a torpedo sinks a naval yard; torpedoes cannot hit a land structure, and ground guns still hit the yard', () => {
    const world = newWorld();
    const yard = spawnStructure(world, 'naval_yard', 0, at(world, 12, 4))!;
    const plant = spawnStructure(world, 'power_plant', 0, at(world, 2, 11))!;
    const sub = unit(world, 'submarine', 1, 3, 5);
    const tank = unit(world, 'medium_tank', 1, 20, 11);
    expect(chooseWeapon(world, sub, yard, 0)?.id).toBe('torpedo_tube');
    expect(chooseWeapon(world, sub, plant, 0)).toBeNull();
    expect(chooseWeapon(world, tank, yard, 0)).not.toBeNull();
    command(world, 1, { t: 'attack', ids: [sub.id], target: yard.id });
    const events: SimEvent[] = [];
    for (let i = 0; i < 4000 && !yard.dead; i++) events.push(...stepWorld(world));
    expect(yard.dead).toBe(true);
    const shots = kinds(events, 'fired').filter((e) => e.id === sub.id);
    expect(shots.length).toBeGreaterThan(0);
    expect(shots.every((e) => e.weapon === 'torpedo_tube')).toBe(true);
  });
});

describe('landing transport (card 902)', () => {
  /** A transport on the west shore of the Inland Sea, four tanks and a rifleman inland of the beach. */
  function landingParty(world: World): { lst: Actor; party: Actor[] } {
    const lst = unit(world, 'transport_ship', 0, 18, 47);
    const party = [
      unit(world, 'medium_tank', 0, 14, 45),
      unit(world, 'medium_tank', 0, 14, 47),
      unit(world, 'medium_tank', 0, 14, 49),
      unit(world, 'medium_tank', 0, 12, 47),
      unit(world, 'rifle_infantry', 0, 15, 46),
    ];
    return { lst, party };
  }

  function load(world: World, lst: Actor, party: Actor[]): void {
    command(world, 0, { t: 'enter', ids: party.map((a) => a.id), target: lst.id });
    runWhile(world, () => lst.cargo!.length === party.length, 2000);
  }

  it('loads a tank squad from the beach, carries it across the Inland Sea and unloads it on the far shore', () => {
    const world = newWorld(inlandSea());
    const { lst, party } = landingParty(world);
    expect(party.every((a) => canBoardShip(world, a, lst))).toBe(true);
    // A transport out at sea, with no shore beside it, takes nobody.
    const offshore = unit(world, 'transport_ship', 0, 30, 47);
    expect(canBoardShip(world, party[0]!, offshore)).toBe(false);
    command(world, 0, { t: 'enter', ids: [party[0]!.id], target: offshore.id });
    expect(party[0]!.mission!.kind).not.toBe(MISSION.enter);
    load(world, lst, party);
    for (const a of party) {
      expect(a.pos).toBeUndefined();
      expect(a.carrier).toBe(lst.id);
    }
    // Full: a sixth unit is refused.
    const late = unit(world, 'medium_tank', 0, 15, 48);
    expect(canBoardShip(world, late, lst)).toBe(false);
    const order = [...lst.cargo!];
    // Across the channel to the east shore, then unload with deploy.
    command(world, 0, { t: 'move', ids: [lst.id], cell: at(world, 77, 47) });
    runWhile(world, (got) => kinds(got, 'moveArrived').some((e) => e.id === lst.id), 3000);
    expect(lst.pos!.cell).toBe(at(world, 77, 47));
    command(world, 0, { t: 'deploy', id: lst.id });
    const { events } = runWhile(world, () => lst.cargo!.length === 0, 400);
    const out = kinds(events, 'unloaded').filter((e) => e.transport === lst.id);
    expect(out.map((e) => e.id)).toEqual(order);
    run(world, 120);
    for (const a of party) {
      expect(a.carrier).toBeUndefined();
      expect(a.dead).toBeUndefined();
      expect(a.pos!.cell % world.state.map.w).toBeGreaterThanOrEqual(78);
      expect(world.state.map.land[a.pos!.cell]).not.toBe(LAND.water);
    }
    expect(lst.mission!.kind).toBe(MISSION.guard);
  });

  it('the unload order with a cell sails there first; cargo dies with the transport', () => {
    const world = newWorld(inlandSea());
    const { lst, party } = landingParty(world);
    load(world, lst, party.slice(0, 2));
    command(world, 0, { t: 'unload', ids: [lst.id], cell: at(world, 79, 47) });
    run(world, 200);
    expect(lst.mobile!.dest >= 0 || lst.mobile!.nextCell >= 0).toBe(true);
    expect(lst.cargo!.length).toBe(2);
    killActor(world, lst, NO_ACTOR, null);
    for (const a of party.slice(0, 2)) expect(a.dead).toBe(true);
    expect(lst.cargo).toEqual([]);
  });
});

describe('determinism (card 902)', () => {
  /** The id of the n-th unit spawned below (the map's own objects take the first ids). */
  let first = 0;
  function scenario(): World {
    const world = newWorld(inlandSea());
    first = world.state.nextId;
    const id = (n: number): number => first + n - 1;
    const cell = (x: number, y: number): number => at(world, x, y);
    const spawn = (def: string, owner: number, x: number, y: number, mission: 'guard' | 'sleep' = 'sleep'): void => {
      world.enqueue({ tick: 0, player: owner, cmd: { t: 'spawn', def, owner, cell: cell(x, y), mission } });
    };
    spawn('transport_ship', 0, 18, 47); // 1
    spawn('medium_tank', 0, 14, 45); // 2
    spawn('medium_tank', 0, 14, 47); // 3
    spawn('medium_tank', 0, 14, 49); // 4
    spawn('destroyer', 0, 30, 35, 'guard'); // 5
    spawn('submarine', 1, 60, 40, 'guard'); // 6 (player 1's spawn runs after player 0's on the same tick)
    world.enqueue({ tick: 1, player: 0, cmd: { t: 'enter', ids: [id(2), id(3), id(4)], target: id(1) } });
    world.enqueue({ tick: 120, player: 0, cmd: { t: 'unload', ids: [id(1)], cell: cell(79, 47) } });
    world.enqueue({ tick: 120, player: 0, cmd: { t: 'move', ids: [id(5)], cell: cell(55, 40) } });
    return world;
  }

  // A 96 x 96 world hashes slowly, so these compare every few ticks (and every tick of the first stretch).
  const checked = (i: number): boolean => i < 150 || i % 5 === 0;

  it('replays loading, the crossing and the ambush hash for hash', () => {
    const a = scenario();
    const b = scenario();
    const events: SimEvent[] = [];
    for (let i = 0; i < 900; i++) {
      events.push(...stepWorld(a));
      stepWorld(b);
      if (checked(i)) expect(hashWorldState(b.state), `tick ${i}`).toBe(hashWorldState(a.state));
    }
    expect(hashWorldState(b.state)).toBe(hashWorldState(a.state));
    // The sub dived, then the destroyer's approach brought it up; the tanks went aboard.
    const sub = first + 5;
    expect(getActor(a.state, sub)?.defId ?? 'submarine').toBe('submarine');
    expect(has(events, 'submerged', sub)).toBe(true);
    expect(has(events, 'surfacing', sub)).toBe(true);
    expect(kinds(events, 'boarded').length).toBe(3);
  }, 30_000);

  it('a game saved mid-crossing restores, runs on identically, and lands the tanks', () => {
    const a = scenario();
    run(a, 1);
    const lst = getActor(a.state, first)!;
    runWhile(a, () => a.state.tick > 120 && lst.cargo!.length === 3 && lst.mobile!.nextCell >= 0, 2000);
    run(a, 60);
    expect(lst.cargo!.length).toBe(3);
    expect(lst.mobile!.dest >= 0 || lst.mobile!.nextCell >= 0).toBe(true);
    const b = worldFromState(rules, deserialize(JSON.parse(JSON.stringify(serialize(a.state, rules))), rules));
    expect(hashWorldState(b.state)).toBe(hashWorldState(a.state));
    const start = a.state.tick;
    for (let i = 0; i < 1000; i++) {
      stepWorld(a);
      stepWorld(b);
      if (checked(i)) expect(hashWorldState(b.state), `tick ${start + i}`).toBe(hashWorldState(a.state));
    }
    expect(hashWorldState(b.state)).toBe(hashWorldState(a.state));
    const lst2 = getActor(b.state, first)!;
    expect(lst2.cargo).toEqual([]);
    for (const n of [1, 2, 3]) {
      const t = getActor(b.state, first + n)!;
      expect(t.carrier).toBeUndefined();
      expect(t.pos!.cell % b.state.map.w).toBeGreaterThanOrEqual(78);
    }
  }, 30_000);
});
