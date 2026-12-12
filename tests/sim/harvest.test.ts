import { describe, expect, it } from 'vitest';
import type { Command } from '../../src/sim/commands';
import type { SimEvent, SimEventOf } from '../../src/sim/events';
import { hashWorldState } from '../../src/sim/hash';
import { RES } from '../../src/sim/map/types';
import type { Rules } from '../../src/sim/rules/load';
import { MISSION } from '../../src/sim/rules/schema';
import { deserialize, serialize } from '../../src/sim/serialize';
import { depositOre, dockCell, HARVEST_STATE, isRefinery, loadValue } from '../../src/sim/systems/harvest';
import { canGerminate } from '../../src/sim/systems/ore';
import { availableFunds, refundFunds, spendFunds } from '../../src/sim/systems/production';
import { spawnUnit } from '../../src/sim/systems/spawn';
import { buildupTicks, spawnStructure } from '../../src/sim/systems/structures';
import { stepWorld } from '../../src/sim/tick';
import type { Actor } from '../../src/sim/types';
import { createWorld, getActor, worldFromState, type World } from '../../src/sim/world';
import { debugRules } from '../helpers/debugRules';
import { cellAt, mapFromAscii, type AsciiMapOptions } from '../helpers/mapFromAscii';

const rules: Rules = debugRules();
const K = rules.constants;

const W = 32;
const H = 16;
const blank = (): string[][] => Array.from({ length: H }, () => Array.from({ length: W }, () => '.'));
const picture = (rows: string[][]): string => rows.map((r) => r.join(' ')).join('\n');

/** A clear 32 x 16 map with resources painted in a rectangle (x0..x1, y0..y1) using `ch` (o O * G). */
function resourceMap(ch: string, x0: number, y0: number, x1: number, y1: number, options: AsciiMapOptions = {}, terrain = blank()) {
  const res = blank();
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) res[y]![x] = ch;
  return mapFromAscii(picture(terrain), { resources: picture(res), ...options });
}

function newWorld(map = resourceMap('O', 14, 2, 20, 8), r: Rules = rules): World {
  return createWorld({
    rules: r,
    map,
    seed: 0x1996,
    players: [
      { faction: 'concord', credits: 1000 },
      { faction: 'directorate', credits: 1000, ai: true },
    ],
  });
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

function runUntil<K extends SimEvent['kind']>(world: World, kind: K, limit = 3000, match: (e: SimEventOf<K>) => boolean = () => true): { event: SimEventOf<K>; events: SimEvent[] } {
  const events: SimEvent[] = [];
  for (let i = 0; i < limit; i++) {
    const got = stepWorld(world);
    events.push(...got);
    const e = got.find((x) => x.kind === kind && match(x as SimEventOf<K>));
    if (e) return { event: e as SimEventOf<K>, events };
  }
  throw new Error(`no ${kind} within ${limit} ticks`);
}

const kinds = <K extends SimEvent['kind']>(events: SimEvent[], kind: K): SimEventOf<K>[] => events.filter((e) => e.kind === kind) as SimEventOf<K>[];

/** A finished refinery for player 0 with its top-left at (2, 2); its dock is (3, 4). One tick runs so storage counts it. */
function refinery(world: World, x = 2, y = 2, owner = 0): Actor {
  const r = spawnStructure(world, 'refinery', owner, cellAt(world.state.map, x, y));
  if (!r) throw new Error('refinery refused');
  run(world, 1);
  return r;
}

function harvester(world: World, x: number, y: number, owner = 0): Actor {
  const a = spawnUnit(world, 'harvester', owner, cellAt(world.state.map, x, y), { mission: MISSION.guard, home: -1 });
  if (!a) throw new Error('harvester refused');
  return a;
}

function harvest(world: World, a: Actor, cell?: number): SimEvent[] {
  return command(world, a.owner, { t: 'harvest', ids: [a.id], ...(cell === undefined ? {} : { cell }) });
}

function countRes(world: World, type: number): number {
  let n = 0;
  for (let c = 0; c < world.state.map.resType.length; c++) if (world.state.map.resType[c] === type) n++;
  return n;
}

function stageSum(world: World): number {
  let n = 0;
  for (let c = 0; c < world.state.map.resStage.length; c++) n += world.state.map.resStage[c]!;
  return n;
}

describe('harvest loads and the money pools (card 404)', () => {
  it('a full ore load credits 700 into stored ore', () => {
    const world = newWorld();
    refinery(world);
    const p = world.state.players[0]!;
    expect(p.oreCapacity).toBe(2000);
    const h = harvester(world, 12, 4);
    harvest(world, h);
    expect(h.mission!.kind).toBe(MISSION.harvest);
    const { event } = runUntil(world, 'oreDelivered');
    expect(event).toMatchObject({ player: 0, id: h.id, amount: 700, stored: 700, lost: 0 });
    expect(p.ore).toBe(700);
    expect(p.credits).toBe(1000);
    expect(availableFunds(p)).toBe(1700);
    // 28 bales from stage-11 cells (12 scoops each): two cells emptied, one left at stage 7.
    expect(h.harvester!.cargo).toBe(0);
  });

  it('a full gem load credits 1400: 7 scoops of 4 bales', () => {
    const world = newWorld(resourceMap('G', 14, 2, 20, 8));
    refinery(world);
    const h = harvester(world, 12, 4);
    harvest(world, h);
    const { event, events } = runUntil(world, 'oreDelivered');
    expect(event.amount).toBe(1400);
    expect(world.state.players[0]!.ore).toBe(1400);
    // Each scoop takes one stage off a cell: 7 scoops are 7 changes (two cells emptied, one left at stage 1).
    expect(kinds(events, 'resourceChanged')).toHaveLength(7);
    expect(kinds(events, 'resourceChanged').filter((e) => e.type === RES.none)).toHaveLength(2);
    expect(loadValue(rules, { cargo: 28, gems: 28 })).toBe(1400);
    expect(loadValue(rules, { cargo: 28, gems: 0 })).toBe(700);
  });

  it('storage overflow is lost and silosNeeded fires (rate limited)', () => {
    const world = newWorld();
    refinery(world);
    const p = world.state.players[0]!;
    p.ore = 1800;
    const h = harvester(world, 12, 4);
    harvest(world, h);
    const { event, events } = runUntil(world, 'oreDelivered');
    expect(event).toMatchObject({ amount: 700, stored: 200, lost: 500 });
    expect(p.ore).toBe(2000);
    expect(kinds(events, 'silosNeeded')).toEqual([{ kind: 'silosNeeded', tick: event.tick, player: 0 }]);
    // Again within the cooldown: still lost, no second event.
    const again = depositOre(world, p, 100);
    expect(again).toEqual({ stored: 0, lost: 100 });
    expect(kinds(world.events, 'silosNeeded')).toHaveLength(1);
  });

  it('a silo adds 1500 storage; losing storage loses the ore above it', () => {
    const world = newWorld();
    const r = refinery(world);
    spawnStructure(world, 'silo', 0, cellAt(world.state.map, 7, 2));
    run(world, 1);
    const p = world.state.players[0]!;
    expect(p.oreCapacity).toBe(3500);
    expect(depositOre(world, p, 3000)).toEqual({ stored: 3000, lost: 0 });
    command(world, 0, { t: 'damage', id: r.id, amount: 5000, warhead: 'armor_piercing' });
    run(world, 1);
    expect(p.oreCapacity).toBe(1500);
    expect(p.ore).toBe(1500);
  });

  it('spending drains stored ore before credits; refunds go to credits', () => {
    const world = newWorld();
    const p = world.state.players[0]!;
    p.credits = 1000;
    p.ore = 300;
    spendFunds(p, 200);
    expect([p.ore, p.credits]).toEqual([100, 1000]);
    spendFunds(p, 250);
    expect([p.ore, p.credits]).toEqual([0, 850]);
    refundFunds(p, 50);
    expect([p.ore, p.credits]).toEqual([0, 900]);
  });

  it('production pays its steps from stored ore first', () => {
    const world = newWorld();
    refinery(world);
    spawnStructure(world, 'construction_yard', 0, cellAt(world.state.map, 7, 9));
    run(world, 1);
    const p = world.state.players[0]!;
    p.ore = 100;
    command(world, 0, { t: 'queueBuild', def: 'power_plant' });
    run(world, 200);
    // The power plant costs 300: the 100 of ore went first, the rest came from credits.
    expect(p.ore).toBe(0);
    expect(p.credits).toBeLessThan(1000);
    expect(p.credits).toBeGreaterThanOrEqual(1000 - 200);
  });
});

describe('ore growth, spread and mines (card 404)', () => {
  it('ore spreads to buildable neighbors and grows once a 2-game-minute scan completes', () => {
    const world = newWorld(resourceMap('O', 10, 5, 12, 7));
    const before = countRes(world, RES.ore);
    run(world, K.oreGrowthIntervalTicks - 1);
    expect(countRes(world, RES.ore)).toBe(before);
    const events = run(world, 1);
    expect(countRes(world, RES.ore)).toBeGreaterThan(before);
    const spread = kinds(events, 'resourceChanged').filter((e) => e.stage === 0);
    expect(spread.length).toBeGreaterThan(0);
    for (const e of spread) expect(e.type).toBe(RES.ore);
    // A second scan spreads further.
    const mid = countRes(world, RES.ore);
    run(world, K.oreGrowthIntervalTicks);
    expect(countRes(world, RES.ore)).toBeGreaterThan(mid);
  });

  it('thin ore grows a stage per scan; gems never grow or spread', () => {
    const terrain = blank();
    const res = blank();
    for (let x = 4; x <= 8; x++) res[4]![x] = 'o';
    for (let x = 20; x <= 24; x++) for (let y = 4; y <= 6; y++) res[y]![x] = 'G';
    const world = newWorld(mapFromAscii(picture(terrain), { resources: picture(res) }));
    const gemsBefore = countRes(world, RES.gems);
    const gemStages = [...world.state.map.resStage].filter((_, c) => world.state.map.resType[c] === RES.gems);
    const sum = stageSum(world);
    run(world, K.oreGrowthIntervalTicks);
    expect(stageSum(world)).toBeGreaterThan(sum);
    expect(countRes(world, RES.gems)).toBe(gemsBefore);
    expect([...world.state.map.resStage].filter((_, c) => world.state.map.resType[c] === RES.gems)).toEqual(gemStages);
  });

  it('does not grow or spread with the map flags off', () => {
    const world = newWorld(resourceMap('O', 10, 5, 12, 7, { rules: { oreGrows: false, oreSpreads: false } }));
    const before = countRes(world, RES.ore);
    const sum = stageSum(world);
    run(world, K.oreGrowthIntervalTicks * 2);
    expect(countRes(world, RES.ore)).toBe(before);
    expect(stageSum(world)).toBe(sum);
  });

  it('spreads only with oreSpreads, grows only with oreGrows', () => {
    const growOnly = newWorld(resourceMap('o', 10, 5, 12, 7, { rules: { oreGrows: true, oreSpreads: false } }));
    const n = countRes(growOnly, RES.ore);
    const s = stageSum(growOnly);
    run(growOnly, K.oreGrowthIntervalTicks);
    expect(countRes(growOnly, RES.ore)).toBe(n);
    expect(stageSum(growOnly)).toBeGreaterThan(s);
  });

  it('new ore never lands on rough ground, structures or off the playable area', () => {
    const terrain = blank();
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (x < 9 || x > 13 || y < 4 || y > 8) terrain[y]![x] = ',';
    const world = newWorld(resourceMap('O', 10, 5, 12, 7, {}, terrain));
    run(world, K.oreGrowthIntervalTicks * 6);
    const map = world.state.map;
    for (let c = 0; c < map.resType.length; c++) {
      if (map.resType[c] === RES.none) continue;
      const x = c % map.w;
      const y = (c - x) / map.w;
      expect(x >= 9 && x <= 13 && y >= 4 && y <= 8, `ore at ${x},${y}`).toBe(true);
    }
    expect(canGerminate(world.state, cellAt(map, 0, 0))).toBe(false);
  });

  it('an ore mine seeds a neighbor every 2 game minutes, and not with oreSpreads off', () => {
    const terrain = blank();
    terrain[8]![16] = 'M';
    const world = newWorld(mapFromAscii(picture(terrain)));
    expect(world.state.oreScan.mineTimers).toEqual([K.oreGrowthIntervalTicks]);
    expect(countRes(world, RES.ore)).toBe(0);
    run(world, K.oreGrowthIntervalTicks - 1);
    expect(countRes(world, RES.ore)).toBe(0);
    run(world, 1);
    expect(countRes(world, RES.ore)).toBe(1);
    const map = world.state.map;
    const c = map.resType.findIndex((t) => t === RES.ore);
    expect(Math.abs((c % map.w) - 16)).toBeLessThanOrEqual(1);
    expect(Math.abs(Math.floor(c / map.w) - 8)).toBeLessThanOrEqual(1);
    run(world, K.oreGrowthIntervalTicks);
    expect(countRes(world, RES.ore)).toBeGreaterThanOrEqual(2);

    const off = newWorld(mapFromAscii(picture(terrain), { rules: { oreSpreads: false } }));
    run(off, K.oreGrowthIntervalTicks * 2);
    expect(countRes(off, RES.ore)).toBe(0);
  });
});

describe('the harvester cycle (card 404)', () => {
  it('scoops one bale every 9 ticks and dumps over 22 ticks after docking facing west', () => {
    const world = newWorld();
    const r = refinery(world);
    const h = harvester(world, 13, 4);
    harvest(world, h, cellAt(world.state.map, 14, 4));
    const bales: number[] = [];
    let scoopStart = -1;
    let dumpStart = -1;
    let delivered = -1;
    let last = h.harvester!.cargo;
    let lastState = h.harvester!.state;
    for (let i = 0; i < 2000 && delivered < 0; i++) {
      const events = stepWorld(world);
      const t = world.state.tick - 1;
      const hs = h.harvester!;
      if (hs.state === HARVEST_STATE.scoop && lastState !== HARVEST_STATE.scoop && scoopStart < 0) scoopStart = t;
      if (hs.cargo > last) bales.push(t);
      if (hs.state === HARVEST_STATE.dump && lastState !== HARVEST_STATE.dump) {
        dumpStart = t;
        expect(h.facing).toBe(K.dockFacing);
        expect(h.pos!.cell).toBe(dockCell(world.state, rules, r));
      }
      if (events.some((e) => e.kind === 'oreDelivered')) delivered = t;
      last = hs.cargo;
      lastState = hs.state;
    }
    expect(bales).toHaveLength(28);
    expect(bales[0]! - scoopStart).toBe(K.scoopTicksPerBale);
    // The first twelve bales come from the one cell it was sent to, 9 ticks apart.
    for (let i = 1; i < 12; i++) expect(bales[i]! - bales[i - 1]!).toBe(K.scoopTicksPerBale);
    expect(delivered - dumpStart).toBe(K.dumpTicks);
    expect(K.scoopTicksPerBale).toBe(9);
    expect(K.dumpTicks).toBe(22);
  });

  it('goes back for more after a dump, working the same field', () => {
    const world = newWorld();
    refinery(world);
    const h = harvester(world, 12, 4);
    harvest(world, h);
    runUntil(world, 'oreDelivered');
    const { event } = runUntil(world, 'oreDelivered');
    expect(event.amount).toBe(700);
    expect(world.state.players[0]!.ore).toBe(1400);
  });

  it('idles with harvesterIdle when no ore is reachable', () => {
    const world = newWorld(mapFromAscii(picture(blank())));
    refinery(world);
    const h = harvester(world, 12, 4);
    const events = harvest(world, h);
    expect(kinds(events, 'harvesterIdle')).toEqual([{ kind: 'harvesterIdle', tick: world.state.tick - 1, id: h.id, owner: 0, reason: 'noOre' }]);
    expect(h.harvester!.state).toBe(HARVEST_STATE.idle);
    // Looking again later does not repeat the event.
    expect(kinds(run(world, K.harvesterIdleRetryTicks * 2), 'harvesterIdle')).toHaveLength(0);
  });

  it('a field running dry raises oreDepleted and the part load goes home', () => {
    const world = newWorld(resourceMap('o', 14, 4, 14, 4));
    refinery(world);
    const h = harvester(world, 12, 4);
    expect(world.state.map.resStage[cellAt(world.state.map, 14, 4)]).toBe(0);
    harvest(world, h);
    const { event, events } = runUntil(world, 'oreDelivered');
    expect(kinds(events, 'oreDepleted')).toEqual([expect.objectContaining({ cell: cellAt(world.state.map, 14, 4), id: h.id, owner: 0 })]);
    expect(event.amount).toBe(25);
  });

  it('a harvester with a load and no refinery idles with noRefinery', () => {
    const world = newWorld();
    const h = harvester(world, 12, 4);
    harvest(world, h);
    const { event } = runUntil(world, 'harvesterIdle');
    expect(event.reason).toBe('noRefinery');
    expect(h.harvester!.cargo).toBe(28);
  });

  it('does not flee or fire back when hit, but reports harvesterAttacked', () => {
    const world = newWorld();
    refinery(world);
    const h = harvester(world, 12, 4);
    harvest(world, h);
    run(world, 5);
    const events = command(world, 1, { t: 'damage', id: h.id, amount: 50, warhead: 'armor_piercing' });
    expect(kinds(events, 'harvesterAttacked')).toEqual([{ kind: 'harvesterAttacked', tick: world.state.tick - 1, id: h.id, owner: 0, attacker: 0 }]);
    expect(h.mission!.kind).toBe(MISSION.harvest);
  });

  it('another order takes it off the Harvest mission and keeps its load', () => {
    const world = newWorld();
    refinery(world);
    const h = harvester(world, 13, 4);
    harvest(world, h, cellAt(world.state.map, 14, 4));
    run(world, 60);
    const cargo = h.harvester!.cargo;
    expect(cargo).toBeGreaterThan(0);
    command(world, 0, { t: 'move', ids: [h.id], cell: cellAt(world.state.map, 10, 12) });
    run(world, 30);
    expect(h.mission!.kind).not.toBe(MISSION.harvest);
    expect(h.harvester!.cargo).toBe(cargo);
  });

  it('the harvest command ignores units that are not harvesters and other players', () => {
    const world = newWorld();
    const tank = spawnUnit(world, 'medium_tank', 0, cellAt(world.state.map, 6, 10), { mission: MISSION.guard, home: -1 })!;
    const h = harvester(world, 12, 4);
    command(world, 1, { t: 'harvest', ids: [h.id, tank.id] });
    command(world, 0, { t: 'harvest', ids: [tank.id] });
    expect(h.mission!.kind).toBe(MISSION.guard);
    expect(tank.mission!.kind).toBe(MISSION.guard);
  });
});

describe('the refinery (card 404)', () => {
  it('delivers one free harvester on its dock cell when its build-up ends', () => {
    const world = newWorld();
    spawnStructure(world, 'construction_yard', 0, cellAt(world.state.map, 2, 9));
    run(world, 1);
    const events = command(world, 0, { t: 'placeStructure', def: 'refinery', cell: cellAt(world.state.map, 6, 9) });
    const placed = kinds(events, 'structurePlaced')[0]!;
    const all = run(world, buildupTicks(rules) + 300);
    const spawned = kinds(all, 'spawned').filter((e) => e.defId === 'harvester');
    expect(spawned).toHaveLength(1);
    const ref = getActor(world.state, placed.id)!;
    expect(spawned[0]!.cell).toBe(dockCell(world.state, rules, ref));
    const harvesters = world.state.actors.filter((a) => a.defId === 'harvester');
    expect(harvesters).toHaveLength(1);
    expect(harvesters[0]!.mission!.kind).toBe(MISSION.harvest);
    // No credits were refunded for it.
    expect(world.state.players[0]!.credits).toBe(1000);
  });

  it('scenario setup sets a refinery down finished, with no free harvester', () => {
    const world = newWorld();
    refinery(world);
    run(world, 50);
    expect(world.state.actors.filter((a) => a.defId === 'harvester')).toHaveLength(0);
  });

  it('its refund value excludes the free harvester', () => {
    const def = rules.structureById['refinery']!;
    expect(isRefinery(def)).toBe(true);
    expect(isRefinery(rules.structureById['silo'])).toBe(false);
    expect(def.valueForRefund).toBe(def.cost - rules.unitById['harvester']!.cost);
  });

  it('a factory-built harvester goes straight to work', () => {
    const world = newWorld();
    refinery(world);
    spawnStructure(world, 'war_factory', 0, cellAt(world.state.map, 7, 9));
    spawnStructure(world, 'power_plant', 0, cellAt(world.state.map, 2, 9));
    run(world, 1);
    world.state.players[0]!.credits = 5000;
    command(world, 0, { t: 'queueBuild', def: 'harvester' });
    const { event } = runUntil(world, 'unitProduced', 3000);
    expect(getActor(world.state, event.id)!.mission!.kind).toBe(MISSION.harvest);
  });
});

describe('harvesting replays and saves (card 404)', () => {
  function scenario(): World {
    const world = newWorld(resourceMap('O', 14, 2, 20, 8));
    refinery(world);
    const a = harvester(world, 12, 4);
    const b = harvester(world, 12, 8);
    world.enqueue({ tick: world.state.tick, player: 0, cmd: { t: 'harvest', ids: [a.id, b.id] } });
    return world;
  }

  function hashes(world: World, ticks: number): number[] {
    const out: number[] = [];
    for (let i = 0; i < ticks; i++) {
      stepWorld(world);
      if (world.state.tick % 30 === 0) out.push(hashWorldState(world.state));
    }
    return out;
  }

  it('the same commands give the same hashes, with harvesting and a full ore scan', () => {
    const one = scenario();
    const two = scenario();
    const h1 = hashes(one, K.oreGrowthIntervalTicks + 300);
    expect(hashes(two, K.oreGrowthIntervalTicks + 300)).toEqual(h1);
    expect(one.state.players[0]!.ore).toBeGreaterThan(0);
  });

  it('a save taken mid-scoop restores and plays on to the same hashes', () => {
    const world = scenario();
    const h = world.state.actors.find((a) => a.harvester)!;
    for (let i = 0; i < 2000 && !(h.harvester!.state === HARVEST_STATE.scoop && h.harvester!.timer > 0 && h.harvester!.cargo > 0); i++) stepWorld(world);
    expect(h.harvester!.state).toBe(HARVEST_STATE.scoop);
    const text = JSON.stringify(serialize(world.state, rules));
    const restored = worldFromState(rules, deserialize(JSON.parse(text), rules));
    expect(hashWorldState(restored.state)).toBe(hashWorldState(world.state));
    expect(restored.state.actors.find((a) => a.id === h.id)!.harvester).toEqual(h.harvester);
    expect(hashes(restored, 900)).toEqual(hashes(world, 900));
  });
});
