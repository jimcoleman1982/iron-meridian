import { describe, expect, it } from 'vitest';
import type { Command } from '../../src/sim/commands';
import type { SimEvent, SimEventOf } from '../../src/sim/events';
import { hashWorldState, PRODUCTION_ITEM_HASH_COVERAGE } from '../../src/sim/hash';
import { BUNDLED_CONTENT, defaultRules, loadRules, type Rules } from '../../src/sim/rules/load';
import type { RawContent } from '../../src/sim/rules/schema';
import { deserialize, serialize } from '../../src/sim/serialize';
import { buildTicks, exitCellsOf, headItem, PRODUCTION_STATE } from '../../src/sim/systems/production';
import { buildupTicks, spawnStructure } from '../../src/sim/systems/structures';
import { buildableIds, buildCheck, canBuild, holdings } from '../../src/sim/systems/techTree';
import { stepWorld } from '../../src/sim/tick';
import type { Actor, ProductionItem, WorldState } from '../../src/sim/types';
import { createWorld, getActor, worldFromState, type World } from '../../src/sim/world';
import { cellAt, mapFromAscii } from '../helpers/mapFromAscii';

/**
 * The bundled content with debug commands on and the medium tank priced at
 * 1000 credits, so the card's 1000-credit unit exists (nothing in the roster
 * costs exactly 1000 but the radar and the destroyer).
 */
function testRules(): Rules {
  const raw = JSON.parse(JSON.stringify(BUNDLED_CONTENT)) as RawContent & {
    rules: { flags: { debugCommands: { value: boolean } } };
    units: { id: string; cost: number }[];
  };
  raw.rules.flags.debugCommands.value = true;
  raw.units.find((u) => u.id === 'medium_tank')!.cost = 1000;
  return loadRules(raw);
}

const rules = testRules();
const shipped = defaultRules();

const PICTURE = Array.from({ length: 14 }, () => Array.from({ length: 32 }, () => '.').join(' ')).join('\n');

function newWorld(r: Rules = rules, credits = 5000, techSetting?: number): World {
  return createWorld({
    rules: r,
    map: mapFromAscii(PICTURE),
    seed: 0x1996,
    players: [
      { faction: 'concord', credits, ...(techSetting === undefined ? {} : { techSetting }) },
      { faction: 'directorate', credits, ai: true },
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

function place(world: World, defId: string, x: number, y: number, owner = 0): Actor {
  const a = spawnStructure(world, defId, owner, cellAt(world.state.map, x, y));
  if (!a) throw new Error(`${defId} refused at ${x},${y}`);
  return a;
}

/** Runs until an event of the kind shows (at most `limit` ticks); returns it and every event seen. */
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

/** A powered vehicle base for player 0: plant (+100) and a war factory (-30) with its exit (1,2) at cell 11,4. */
function vehicleBase(world: World): { plant: Actor; factory: Actor } {
  const plant = place(world, 'power_plant', 2, 2);
  const factory = place(world, 'war_factory', 10, 2);
  run(world, 1);
  return { plant, factory };
}

function item(world: World, player: number, category: Parameters<typeof headItem>[1]): ProductionItem | undefined {
  return headItem(world.state.players[player]!, category);
}

describe('build time (card 403)', () => {
  it('a 1000-credit unit builds in 720 ticks with one factory and 360 with two', () => {
    for (const [factories, expected] of [
      [1, 720],
      [2, 360],
    ] as const) {
      const world = newWorld();
      vehicleBase(world);
      if (factories === 2) place(world, 'war_factory', 16, 2);
      place(world, 'power_plant', 22, 2);
      run(world, 1);
      const start = world.state.tick;
      const events = command(world, 0, { t: 'queueBuild', def: 'medium_tank' });
      expect(kinds(events, 'buildStarted')).toEqual([{ kind: 'buildStarted', tick: start, player: 0, category: 'vehicle', defId: 'medium_tank', ticks: expected, resumed: false }]);
      const { event, events: seen } = runUntil(world, 'unitProduced');
      // The queue tick counts as the first tick of the build.
      expect(event.tick - start + 1).toBe(expected);
      expect(kinds([...events, ...seen], 'buildProgress')).toHaveLength(54);
      expect(world.state.players[0]!.credits).toBe(5000 - 1000);
      expect(item(world, 0, 'vehicle')).toBeUndefined();
    }
  });

  it('the formula: cost x 0.72, house biases, factory count, low power, at least 1 tick per step', () => {
    const world = newWorld();
    vehicleBase(world);
    const p = world.state.players[0]!;
    expect(buildTicks(world, p, 'medium_tank')).toBe(720);
    expect(buildTicks(world, p, 'light_tank')).toBe(504);
    p.countryBuildPercent = 80;
    expect(buildTicks(world, p, 'medium_tank')).toBe(576);
    p.difficultyBuildPercent = 50;
    expect(buildTicks(world, p, 'medium_tank')).toBe(288);
    p.countryBuildPercent = 100;
    p.difficultyBuildPercent = 100;
    // A rifleman (100 credits) would take 72 ticks; two barracks would take 36, clamped to 54 (one tick a step).
    place(world, 'barracks_west', 16, 2);
    place(world, 'barracks_west', 20, 2);
    run(world, 1);
    expect(buildTicks(world, p, 'rifle_infantry')).toBe(54);
    // Low power: the war factory and barracks drain 30 + 20 + 20 against 100: still full. Take the plant's output away.
    p.powerOutput = 60;
    p.powerDrain = 70;
    expect(buildTicks(world, p, 'medium_tank')).toBe(960);
  });

  it('the rate is fixed at start: a power change mid-build counts only after a hold and resume', () => {
    const world = newWorld();
    const { plant } = vehicleBase(world);
    command(world, 0, { t: 'queueBuild', def: 'medium_tank' });
    run(world, 100);
    // Half the plant's HP: output 50 against drain 30 is still full power; take it to a quarter (25 < 30).
    command(world, 1, { t: 'damage', id: plant.id, amount: 300, warhead: 'super' });
    expect(world.state.players[0]!.lowPower).toBe(true);
    expect(item(world, 0, 'vehicle')!.ticks).toBe(720);
    command(world, 0, { t: 'holdBuild', category: 'vehicle' });
    const events = command(world, 0, { t: 'queueBuild', def: 'medium_tank' });
    const resumed = kinds(events, 'buildStarted')[0]!;
    expect(resumed.resumed).toBe(true);
    // 25 of 30 is 83%: the 1.33x clamp (card 402).
    expect(resumed.ticks).toBe(960);
  });
});

describe('paying as you go (card 403)', () => {
  it('cancel at step 20 refunds exactly what was spent', () => {
    const world = newWorld();
    vehicleBase(world);
    command(world, 0, { t: 'queueBuild', def: 'medium_tank' });
    runUntil(world, 'buildProgress', 3000, (e) => e.step === 20);
    const p = world.state.players[0]!;
    const it0 = item(world, 0, 'vehicle')!;
    expect(it0.step).toBe(20);
    const spent = 5000 - p.credits;
    expect(it0.spent).toBe(spent);
    // Each step charges what is left over the steps left (1000 / 54, then 982 / 53, ... all 18 for the first 20).
    let paid = 0;
    for (let s = 0; s < 20; s++) paid += Math.floor((1000 - paid) / (54 - s));
    expect(spent).toBe(paid);
    expect(spent).toBe(360);
    // The first cancel holds (the right click); the second cancels and refunds.
    const first = command(world, 0, { t: 'cancelBuild', category: 'vehicle' });
    expect(kinds(first, 'productionHeld')).toHaveLength(1);
    expect(item(world, 0, 'vehicle')!.state).toBe(PRODUCTION_STATE.held);
    const second = command(world, 0, { t: 'cancelBuild', category: 'vehicle' });
    expect(kinds(second, 'productionCancelled')).toEqual([
      { kind: 'productionCancelled', tick: world.state.tick - 1, player: 0, category: 'vehicle', defId: 'medium_tank', refund: spent, reason: 'player' },
    ]);
    expect(p.credits).toBe(5000);
    expect(item(world, 0, 'vehicle')).toBeUndefined();
    expect(kinds(run(world, 800), 'unitProduced')).toEqual([]);
  });

  it('cancel with now ends a building item at once', () => {
    const world = newWorld();
    vehicleBase(world);
    command(world, 0, { t: 'queueBuild', def: 'medium_tank' });
    run(world, 200);
    const events = command(world, 0, { t: 'cancelBuild', category: 'vehicle', now: true });
    expect(kinds(events, 'productionCancelled')[0]!.refund).toBeGreaterThan(0);
    expect(world.state.players[0]!.credits).toBe(5000);
  });

  it('a hold then resume keeps the money spent and finishes at the full price', () => {
    const world = newWorld();
    vehicleBase(world);
    command(world, 0, { t: 'queueBuild', def: 'medium_tank' });
    run(world, 300);
    const p = world.state.players[0]!;
    const held = command(world, 0, { t: 'holdBuild', category: 'vehicle' });
    expect(kinds(held, 'productionHeld')).toEqual([{ kind: 'productionHeld', tick: world.state.tick - 1, player: 0, category: 'vehicle', defId: 'medium_tank' }]);
    const at = { ...item(world, 0, 'vehicle')! };
    const credits = p.credits;
    expect(at.spent).toBe(5000 - credits);
    const quiet = run(world, 500);
    expect(kinds(quiet, 'buildProgress')).toEqual([]);
    expect(item(world, 0, 'vehicle')).toMatchObject({ step: at.step, spent: at.spent, state: PRODUCTION_STATE.held });
    expect(p.credits).toBe(credits);
    // The factory stops showing as producing while held.
    expect(world.state.actors.find((a) => a.defId === 'war_factory')!.structure!.producing).toBe(false);
    command(world, 0, { t: 'queueBuild', def: 'medium_tank' });
    const { events } = runUntil(world, 'unitProduced');
    expect(kinds(events, 'buildProgress')).toHaveLength(54 - at.step);
    expect(p.credits).toBe(4000);
  });

  it('with no money a step holds, insufficientFunds fires once, and the build resumes when money arrives', () => {
    const world = newWorld(rules, 100);
    vehicleBase(world);
    const p = world.state.players[0]!;
    command(world, 0, { t: 'queueBuild', def: 'medium_tank' });
    const events = run(world, 400);
    expect(kinds(events, 'insufficientFunds')).toHaveLength(1);
    const it0 = item(world, 0, 'vehicle')!;
    expect(it0.waiting).toBe(true);
    expect(it0.spent).toBe(90);
    expect(p.credits).toBe(10);
    // Money arrives: the due step is paid on the next tick.
    p.credits += 2000;
    const after = run(world, 1);
    expect(kinds(after, 'buildProgress')).toHaveLength(1);
    expect(item(world, 0, 'vehicle')!.waiting).toBe(false);
    // Run short again within two minutes: no second event.
    p.credits = 0;
    expect(kinds(run(world, 100), 'insufficientFunds')).toEqual([]);
    p.credits = 5000;
    runUntil(world, 'unitProduced');
  });

  it('a build cannot start without the money for its first step', () => {
    const world = newWorld(rules, 10);
    vehicleBase(world);
    const events = command(world, 0, { t: 'queueBuild', def: 'medium_tank' });
    expect(kinds(events, 'buildRefused')).toEqual([{ kind: 'buildRefused', tick: world.state.tick - 1, player: 0, defId: 'medium_tank', reason: 'funds' }]);
    expect(kinds(events, 'insufficientFunds')).toHaveLength(1);
    expect(item(world, 0, 'vehicle')).toBeUndefined();
  });

  it('one item per category: a second queueBuild is refused as busy', () => {
    const world = newWorld();
    vehicleBase(world);
    command(world, 0, { t: 'queueBuild', def: 'medium_tank' });
    const events = command(world, 0, { t: 'queueBuild', def: 'light_tank' });
    expect(kinds(events, 'buildRefused')[0]!.reason).toBe('busy');
    expect(world.state.players[0]!.production[2]!.items).toHaveLength(1);
  });

  it('the infantry queue and the vehicle queue run at the same time', () => {
    const world = newWorld();
    vehicleBase(world);
    place(world, 'barracks_west', 16, 2);
    run(world, 1);
    command(world, 0, { t: 'queueBuild', def: 'medium_tank' });
    command(world, 0, { t: 'queueBuild', def: 'rifle_infantry' });
    const events = run(world, 100);
    const produced = kinds(events, 'unitProduced');
    expect(produced.map((e) => e.defId)).toEqual(['rifle_infantry']);
    const progress = kinds(events, 'buildProgress');
    expect(progress.some((e) => e.category === 'vehicle')).toBe(true);
    expect(progress.filter((e) => e.category === 'infantry')).toHaveLength(54);
    // Both factories showed as producing while both built.
    const { event } = runUntil(world, 'unitProduced');
    expect(event.defId).toBe('medium_tank');
  });
});

describe('finishing (card 403)', () => {
  it('a structure waits in the slot until placed, and placing clears it', () => {
    const world = newWorld(shipped);
    place(world, 'construction_yard', 2, 2);
    run(world, 1);
    command(world, 0, { t: 'queueBuild', def: 'power_plant' });
    const { event } = runUntil(world, 'structureReady');
    expect(event).toMatchObject({ owner: 0, defId: 'power_plant' });
    run(world, 200);
    expect(item(world, 0, 'structure')).toMatchObject({ defId: 'power_plant', state: PRODUCTION_STATE.ready, spent: 300 });
    expect(world.state.players[0]!.credits).toBe(4700);
    // The slot is blocked meanwhile, and only the finished def can be placed.
    expect(kinds(command(world, 0, { t: 'queueBuild', def: 'power_plant' }), 'buildRefused')[0]!.reason).toBe('busy');
    const wrong = command(world, 0, { t: 'placeStructure', def: 'barracks_west', cell: cellAt(world.state.map, 6, 2) });
    expect(kinds(wrong, 'placementRefused')[0]!.reason).toBe('notReady');
    const placed = command(world, 0, { t: 'placeStructure', def: 'power_plant', cell: cellAt(world.state.map, 6, 2) });
    expect(kinds(placed, 'structurePlaced')).toHaveLength(1);
    expect(item(world, 0, 'structure')).toBeUndefined();
    // A second placement has nothing to place.
    expect(kinds(command(world, 0, { t: 'placeStructure', def: 'power_plant', cell: cellAt(world.state.map, 9, 2) }), 'placementRefused')).toHaveLength(1);
    // The slot is free again.
    expect(kinds(command(world, 0, { t: 'queueBuild', def: 'power_plant' }), 'buildStarted')).toHaveLength(1);
  });

  it('a ready structure is cancelled with a full refund', () => {
    const world = newWorld(shipped);
    place(world, 'construction_yard', 2, 2);
    run(world, 1);
    command(world, 0, { t: 'queueBuild', def: 'power_plant' });
    runUntil(world, 'structureReady');
    const events = command(world, 0, { t: 'cancelBuild', category: 'structure' });
    expect(kinds(events, 'productionCancelled')[0]!.refund).toBe(300);
    expect(world.state.players[0]!.credits).toBe(5000);
  });

  it('the unit appears on the exit cell, faces out and drives one cell clear', () => {
    const world = newWorld();
    const { factory } = vehicleBase(world);
    const map = world.state.map;
    const exit = cellAt(map, 11, 4);
    expect(exitCellsOf(world.state, world.rules, factory)[0]).toBe(exit);
    command(world, 0, { t: 'queueBuild', def: 'medium_tank' });
    const { event } = runUntil(world, 'unitProduced');
    expect(event.factory).toBe(factory.id);
    const tank = getActor(world.state, event.id)!;
    expect(tank.pos!.cell).toBe(exit);
    expect(tank.facing).toBe(128);
    run(world, 60);
    expect(tank.pos!.cell).toBe(cellAt(map, 11, 5));
    expect(world.state.vehicleAt[exit]).toBe(0);
  });

  it('a blocked exit moves on to the next exit cell in the list', () => {
    const world = newWorld();
    vehicleBase(world);
    const map = world.state.map;
    world.enqueue({ tick: world.state.tick, player: 0, cmd: { t: 'spawn', def: 'light_tank', owner: 0, cell: cellAt(map, 11, 4), mission: 'sleep' } });
    command(world, 0, { t: 'queueBuild', def: 'medium_tank' });
    const { event } = runUntil(world, 'unitProduced');
    // Next in the war factory's list: (-1, 3).
    expect(getActor(world.state, event.id)!.pos!.cell).toBe(cellAt(map, 9, 5));
  });

  it('units leave from the primary factory; the first built is primary until another is chosen', () => {
    const world = newWorld();
    const { factory } = vehicleBase(world);
    const second = place(world, 'war_factory', 18, 2);
    run(world, 1);
    expect(world.state.players[0]!.primaryFactory[2]).toBe(factory.id);
    command(world, 0, { t: 'setPrimary', id: second.id });
    expect(world.state.players[0]!.primaryFactory[2]).toBe(second.id);
    command(world, 0, { t: 'queueBuild', def: 'light_tank' });
    expect(second.structure!.producing).toBe(true);
    expect(factory.structure!.producing).toBe(false);
    const { event } = runUntil(world, 'unitProduced');
    expect(event.factory).toBe(second.id);
    expect(getActor(world.state, event.id)!.pos!.cell).toBe(cellAt(world.state.map, 19, 4));
    // Another player's or a non-factory id is ignored.
    command(world, 1, { t: 'setPrimary', id: factory.id });
    expect(world.state.players[1]!.primaryFactory[2]).toBe(0);
    // Losing the primary falls back to the first factory left.
    command(world, 1, { t: 'damage', id: second.id, amount: 5000, warhead: 'super' });
    run(world, 1);
    expect(world.state.players[0]!.primaryFactory[2]).toBe(factory.id);
  });

  it('infantry leave the barracks by its exit list', () => {
    const world = newWorld();
    place(world, 'power_plant', 2, 2);
    const barracks = place(world, 'barracks_west', 10, 2);
    run(world, 1);
    command(world, 0, { t: 'queueBuild', def: 'rifle_infantry' });
    const { event } = runUntil(world, 'unitProduced');
    expect(event.factory).toBe(barracks.id);
    const man = getActor(world.state, event.id)!;
    expect(man.pos!.cell).toBe(cellAt(world.state.map, 11, 4));
    run(world, 60);
    expect(man.pos!.cell).toBe(cellAt(world.state.map, 11, 5));
  });
});

describe('losing access (card 403)', () => {
  it('losing the war factory cancels the tank with a refund', () => {
    const world = newWorld();
    const { factory } = vehicleBase(world);
    command(world, 0, { t: 'queueBuild', def: 'medium_tank' });
    run(world, 300);
    const p = world.state.players[0]!;
    const spent = item(world, 0, 'vehicle')!.spent;
    expect(spent).toBeGreaterThan(0);
    const events = command(world, 1, { t: 'damage', id: factory.id, amount: 5000, warhead: 'super' });
    expect(kinds(events, 'productionCancelled')).toEqual([
      { kind: 'productionCancelled', tick: world.state.tick - 1, player: 0, category: 'vehicle', defId: 'medium_tank', refund: spent, reason: 'factory' },
    ]);
    expect(kinds(events, 'optionsLost')[0]!.ids).toContain('medium_tank');
    expect(p.credits).toBe(5000);
    expect(item(world, 0, 'vehicle')).toBeUndefined();
  });

  it('another factory of the kind keeps the build going', () => {
    const world = newWorld();
    const { factory } = vehicleBase(world);
    place(world, 'war_factory', 18, 2);
    run(world, 1);
    command(world, 0, { t: 'queueBuild', def: 'medium_tank' });
    run(world, 100);
    const events = command(world, 1, { t: 'damage', id: factory.id, amount: 5000, warhead: 'super' });
    expect(kinds(events, 'productionCancelled')).toEqual([]);
    expect(runUntil(world, 'unitProduced').event.defId).toBe('medium_tank');
  });

  it('prerequisites gate: an AND list, the tech level, the faction, and a factory', () => {
    const world = newWorld();
    place(world, 'construction_yard', 2, 2);
    run(world, 1);
    const p0 = world.state.players[0]!;
    const check = (defId: string): string => buildCheck(world.state, world.rules, p0, defId);
    expect(check('power_plant')).toBe('ok');
    expect(check('refinery')).toBe('prerequisite');
    expect(check('rifle_infantry')).toBe('factory');
    expect(check('barracks_east')).toBe('faction');
    expect(check('construction_yard')).toBe('techLevel');
    expect(check('sandbag')).toBe('unsupported');
    expect(check('nothing')).toBe('unknown');
    place(world, 'power_plant', 6, 2);
    place(world, 'refinery', 10, 2);
    place(world, 'war_factory', 14, 2);
    run(world, 1);
    // Tech center: war factory AND radar.
    expect(check('tech_center_west')).toBe('prerequisite');
    place(world, 'radar', 18, 2);
    run(world, 1);
    expect(check('tech_center_west')).toBe('ok');
    expect(buildableIds(world.state, world.rules, p0)).toEqual(expect.arrayContaining(['refinery', 'radar', 'light_tank', 'harvester']));
    // Tech setting 3 is tech level 5: the medium tank (6) is out, the light tank (4) in.
    const low = newWorld(rules, 5000, 3);
    expect(low.state.players[0]!.techLevel).toBe(5);
    vehicleBase(low);
    expect(buildCheck(low.state, low.rules, low.state.players[0]!, 'medium_tank')).toBe('techLevel');
    expect(canBuild(low.state, low.rules, low.state.players[0]!, 'light_tank')).toBe(true);
    // The default setting 10 is tech level 13: everything.
    expect(world.state.players[0]!.techLevel).toBe(13);
  });

  it('equivalences: the advanced power plant counts as a power plant, either tech center as both', () => {
    const world = newWorld();
    place(world, 'construction_yard', 2, 2, 1);
    place(world, 'advanced_power_plant', 6, 2, 1);
    run(world, 1);
    const p1 = world.state.players[1]!;
    expect(buildCheck(world.state, world.rules, p1, 'refinery')).toBe('ok');
    expect(buildCheck(world.state, world.rules, p1, 'missile_silo')).toBe('prerequisite');
    // A captured western tech center satisfies the eastern one's prerequisite (missile silo).
    place(world, 'tech_center_west', 10, 2, 1);
    run(world, 1);
    expect(holdings(world.state, world.rules, 1).satisfied.has('tech_center_east')).toBe(true);
    expect(buildCheck(world.state, world.rules, p1, 'missile_silo')).toBe('ok');
  });

  it('a structure still in its build-up does not count yet', () => {
    const world = newWorld();
    place(world, 'construction_yard', 2, 2);
    run(world, 1);
    command(world, 0, { t: 'placeStructure', def: 'power_plant', cell: cellAt(world.state.map, 6, 2) });
    const p0 = world.state.players[0]!;
    expect(buildCheck(world.state, world.rules, p0, 'refinery')).toBe('prerequisite');
    const events = run(world, buildupTicks(world.rules) + 1);
    expect(buildCheck(world.state, world.rules, p0, 'refinery')).toBe('ok');
    expect(kinds(events, 'newOptions')[0]!.ids).toEqual(expect.arrayContaining(['refinery', 'barracks_west']));
  });

  it('losing a prerequisite revokes access live: the build is cancelled with a refund and optionsLost fires', () => {
    const world = newWorld();
    place(world, 'construction_yard', 2, 2);
    const plant = place(world, 'power_plant', 6, 2);
    const first = run(world, 1);
    expect(kinds(first, 'newOptions')[0]!.ids).toEqual(expect.arrayContaining(['power_plant', 'refinery', 'barracks_west']));
    command(world, 0, { t: 'queueBuild', def: 'refinery' });
    run(world, 100);
    const spent = item(world, 0, 'structure')!.spent;
    const events = command(world, 1, { t: 'damage', id: plant.id, amount: 5000, warhead: 'super' });
    expect(kinds(events, 'productionCancelled')).toEqual([
      { kind: 'productionCancelled', tick: world.state.tick - 1, player: 0, category: 'structure', defId: 'refinery', refund: spent, reason: 'prerequisite' },
    ]);
    const lost = kinds(events, 'optionsLost')[0]!.ids;
    expect(lost).toEqual(expect.arrayContaining(['refinery', 'barracks_west']));
    expect(lost).not.toContain('power_plant');
    expect(world.state.players[0]!.credits).toBe(5000);
    // A held item whose prerequisite goes is cancelled too.
    const w2 = newWorld();
    place(w2, 'construction_yard', 2, 2);
    const plant2 = place(w2, 'power_plant', 6, 2);
    run(w2, 1);
    command(w2, 0, { t: 'queueBuild', def: 'refinery' });
    run(w2, 50);
    command(w2, 0, { t: 'holdBuild', category: 'structure' });
    const e2 = command(w2, 1, { t: 'damage', id: plant2.id, amount: 5000, warhead: 'super' });
    expect(kinds(e2, 'productionCancelled')).toHaveLength(1);
    expect(w2.state.players[0]!.credits).toBe(5000);
  });
});

describe('determinism and saves (card 403)', () => {
  function scripted(): { world: World; hashes: number[] } {
    const world = newWorld();
    vehicleBase(world);
    place(world, 'barracks_west', 16, 2);
    place(world, 'construction_yard', 22, 2);
    run(world, 1);
    const at = world.state.tick;
    const cmds: [number, Command][] = [
      [at, { t: 'queueBuild', def: 'medium_tank' }],
      [at + 1, { t: 'queueBuild', def: 'rifle_infantry' }],
      [at + 2, { t: 'queueBuild', def: 'power_plant' }],
      [at + 200, { t: 'holdBuild', category: 'vehicle' }],
      [at + 260, { t: 'queueBuild', def: 'medium_tank' }],
      [at + 300, { t: 'queueBuild', def: 'rifle_infantry' }],
    ];
    for (const [tick, cmd] of cmds) world.enqueue({ tick, player: 0, cmd });
    const hashes: number[] = [];
    for (let i = 0; i < 900; i++) {
      stepWorld(world);
      if (i % 30 === 0) hashes.push(hashWorldState(world.state));
    }
    return { world, hashes };
  }

  it('the same command log gives the same hashes twice with production running', () => {
    const a = scripted();
    const b = scripted();
    expect(b.hashes).toEqual(a.hashes);
    expect(a.world.state.actors.filter((x) => x.defId === 'medium_tank')).toHaveLength(1);
  });

  it('the hash sees every production item field and the new player fields', () => {
    const world = newWorld();
    vehicleBase(world);
    command(world, 0, { t: 'queueBuild', def: 'medium_tank' });
    run(world, 50);
    const base = hashWorldState(world.state);
    const copy = (): WorldState => deserialize(JSON.parse(JSON.stringify(serialize(world.state, rules))), rules);
    for (const [key, how] of Object.entries(PRODUCTION_ITEM_HASH_COVERAGE)) {
      if (how !== 'hashed') continue;
      const s = copy();
      const it0 = s.players[0]!.production[2]!.items[0]! as unknown as Record<string, unknown>;
      const v = it0[key];
      it0[key] = typeof v === 'number' ? v + 1 : typeof v === 'boolean' ? !v : `${String(v)}x`;
      expect(hashWorldState(s), key).not.toBe(base);
    }
    const s = copy();
    s.players[0]!.production[1]!.items.push({ ...s.players[0]!.production[2]!.items[0]! });
    expect(hashWorldState(s)).not.toBe(base);
  });

  it('a save taken mid-build restores the progress and plays on identically', () => {
    const world = newWorld();
    vehicleBase(world);
    place(world, 'barracks_west', 16, 2);
    run(world, 1);
    command(world, 0, { t: 'queueBuild', def: 'medium_tank' });
    command(world, 0, { t: 'queueBuild', def: 'rifle_infantry' });
    run(world, 333);
    const blob = JSON.parse(JSON.stringify(serialize(world.state, rules))) as unknown;
    const loaded = worldFromState(rules, deserialize(blob, rules));
    expect(loaded.state.players).toEqual(world.state.players);
    expect(item(loaded, 0, 'vehicle')).toEqual(item(world, 0, 'vehicle'));
    expect(hashWorldState(loaded.state)).toBe(hashWorldState(world.state));
    const a = runUntil(world, 'unitProduced', 3000, (e) => e.defId === 'medium_tank');
    const b = runUntil(loaded, 'unitProduced', 3000, (e) => e.defId === 'medium_tank');
    expect(b.event).toEqual(a.event);
    expect(hashWorldState(loaded.state)).toBe(hashWorldState(world.state));
  });
});
