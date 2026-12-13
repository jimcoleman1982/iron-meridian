/**
 * Card 405: selling, the repair wrench, the service depot and engineer
 * capture (src/sim/systems/sell.ts, repair.ts, capture.ts).
 */
import { describe, expect, it } from 'vitest';
import type { Command } from '../../src/sim/commands';
import type { SimEvent, SimEventOf } from '../../src/sim/events';
import { hashWorldState } from '../../src/sim/hash';
import { BUNDLED_CONTENT, loadRules, type Rules } from '../../src/sim/rules/load';
import type { RawContent } from '../../src/sim/rules/schema';
import { deserialize, serialize } from '../../src/sim/serialize';
import { enterAction } from '../../src/sim/systems/capture';
import { SMUDGE } from '../../src/sim/map/cells';
import { headItem } from '../../src/sim/systems/production';
import { canRepair, repairCharge } from '../../src/sim/systems/repair';
import { canSell, sellRefund } from '../../src/sim/systems/sell';
import { buildupTicks, spawnStructure, STRUCTURE_STATE } from '../../src/sim/systems/structures';
import { buildableIds } from '../../src/sim/systems/techTree';
import { recountObjects } from '../../src/sim/systems/victory';
import { stepWorld } from '../../src/sim/tick';
import type { Actor } from '../../src/sim/types';
import { createWorld, getActor, worldFromState, type World } from '../../src/sim/world';
import { debugRules, rulesWithFlags } from '../helpers/debugRules';
import { cellAt, mapFromAscii } from '../helpers/mapFromAscii';

const rules = debugRules();
const PICTURE = Array.from({ length: 16 }, () => Array.from({ length: 32 }, () => '.').join(' ')).join('\n');

function newWorld(r: Rules = rules, credits = 5000): World {
  return createWorld({
    rules: r,
    map: mapFromAscii(PICTURE),
    seed: 0x1996,
    players: [
      { faction: 'concord', credits },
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

function unit(world: World, defId: string, x: number, y: number, owner = 0): Actor {
  const before = world.state.nextId;
  command(world, owner, { t: 'spawn', def: defId, owner, cell: cellAt(world.state.map, x, y) });
  const a = getActor(world.state, before);
  if (!a || a.defId !== defId) throw new Error(`${defId} refused at ${x},${y}`);
  return a;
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

function reload(world: World): World {
  const text = JSON.stringify(serialize(world.state, world.rules));
  return worldFromState(world.rules, deserialize(JSON.parse(text), world.rules));
}

/** Runs both worlds side by side for n ticks, checking the hashes match every tick. */
function lockstep(a: World, b: World, n: number): void {
  for (let i = 0; i < n; i++) {
    stepWorld(a);
    stepWorld(b);
    expect(hashWorldState(b.state), `tick ${a.state.tick}`).toBe(hashWorldState(a.state));
  }
}

describe('selling (card 405)', () => {
  it('a power plant plays its build-up backwards, refunds half its value, lets its crew out, leaves no crater', () => {
    const world = newWorld();
    const plant = place(world, 'power_plant', 4, 4);
    run(world, 1);
    expect(world.state.players[0]!.powerOutput).toBe(100);
    const credits = world.state.players[0]!.credits;
    const footprint = [cellAt(world.state.map, 4, 4), cellAt(world.state.map, 5, 4), cellAt(world.state.map, 4, 5), cellAt(world.state.map, 5, 5)];
    const start = world.state.tick;
    command(world, 0, { t: 'sellStructure', id: plant.id });
    expect(plant.structure!.state).toBe(STRUCTURE_STATE.selling);
    expect(plant.structure!.progress).toBe(1);
    const { event, events } = runUntil(world, 'structureSold');
    // The rules keep the sale as long as our build-up; the original's was 54 ticks.
    expect(world.rules.constants.sellTicks).toBe(buildupTicks(world.rules));
    expect(event.tick - start + 1).toBe(world.rules.constants.sellTicks);
    expect(event).toMatchObject({ id: plant.id, owner: 0, defId: 'power_plant', refund: 150, ore: 0 });
    expect(world.state.players[0]!.credits).toBe(credits + 150);
    expect(kinds(events, 'destroyed')).toHaveLength(0);
    expect(kinds(events, 'structureLost')).toHaveLength(0);
    expect(kinds(events, 'removed').map((e) => e.id)).toEqual([plant.id]);
    // crewCount 1: one rifleman at full health walks out on the footprint.
    const survivors = kinds(events, 'survivorSpawned');
    expect(survivors).toHaveLength(1);
    expect(survivors[0]!.from).toBe(plant.id);
    expect(footprint).toContain(survivors[0]!.cell);
    const s = getActor(world.state, survivors[0]!.id)!;
    expect(s.defId).toBe('rifle_infantry');
    expect(s.health!.hp).toBe(s.health!.max);
    expect(getActor(world.state, plant.id)).toBeUndefined();
    for (const c of footprint) {
      expect(world.state.buildingAt[c]).toBe(0);
      expect(world.state.smudge[c]).not.toBe(SMUDGE.crater);
      expect(world.state.smudge[c]).not.toBe(SMUDGE.scorch);
    }
    expect(world.state.players[0]!.powerOutput).toBe(0);
  });

  it('the refund formula: 50% of valueForRefund (a refinery refunds 300, not 1000); a computer player gets it all, as in the original', () => {
    const human = { ai: false };
    const ai = { ai: true };
    const refinery = rules.structureById.refinery!;
    expect(sellRefund(rules, human, rules.structureById.power_plant!)).toBe(150);
    expect(sellRefund(rules, human, refinery)).toBe(300);
    expect(sellRefund(rules, human, rules.structureById.construction_yard!)).toBe(1250);
    expect(sellRefund(rules, ai, refinery)).toBe(600);
    expect(sellRefund(rulesWithFlags({ aiFullSellRefund: false }), ai, refinery)).toBe(300);
    // And in play: a refinery sold by the human player.
    const world = newWorld();
    const r = place(world, 'refinery', 4, 4);
    run(world, 1);
    const credits = world.state.players[0]!.credits;
    command(world, 0, { t: 'sellStructure', id: r.id });
    const { event } = runUntil(world, 'structureSold');
    expect(event.refund).toBe(300);
    expect(world.state.players[0]!.credits).toBe(credits + 300);
  });

  it('stored ore that no longer fits moves into credits before a silo or a refinery goes', () => {
    const world = newWorld();
    const refinery = place(world, 'refinery', 4, 4);
    const silo = place(world, 'silo', 9, 4);
    run(world, 1);
    const p = world.state.players[0]!;
    expect(p.oreCapacity).toBe(3500);
    p.ore = 3200;
    const credits = p.credits;
    command(world, 0, { t: 'sellStructure', id: silo.id });
    const { event } = runUntil(world, 'structureSold');
    expect(event).toMatchObject({ refund: 75, ore: 1200 });
    run(world, 1);
    expect(p.oreCapacity).toBe(2000);
    expect(p.ore).toBe(2000);
    expect(p.credits).toBe(credits + 1200 + 75);
    // Now the refinery: all 2000 move into credits, plus its 300.
    command(world, 0, { t: 'sellStructure', id: refinery.id });
    const second = runUntil(world, 'structureSold').event;
    expect(second).toMatchObject({ refund: 300, ore: 2000 });
    expect(p.ore).toBe(0);
    expect(p.credits).toBe(credits + 1275 + 2300);
  });

  it('selling the last war factory cancels its tank with a full refund (card 403 rule)', () => {
    const world = newWorld();
    place(world, 'power_plant', 2, 2);
    place(world, 'power_plant', 2, 6);
    place(world, 'refinery', 6, 2);
    const factory = place(world, 'war_factory', 12, 2);
    run(world, 1);
    const p = world.state.players[0]!;
    const before = p.credits;
    command(world, 0, { t: 'queueBuild', def: 'medium_tank' });
    run(world, 100);
    const spent = headItem(p, 'vehicle')!.spent;
    expect(spent).toBeGreaterThan(0);
    command(world, 0, { t: 'sellStructure', id: factory.id });
    const { event, events } = runUntil(world, 'productionCancelled');
    expect(event).toMatchObject({ category: 'vehicle', defId: 'medium_tank', refund: event.refund, reason: 'factory' });
    expect(kinds(events, 'structureSold')).toHaveLength(1);
    const sold = kinds(events, 'structureSold')[0]!;
    expect(headItem(p, 'vehicle')).toBeUndefined();
    // Everything spent came back, plus the factory's 1000.
    expect(p.credits).toBe(before + sold.refund);
    expect(sold.refund).toBe(1000);
  });

  it('only an own, finished, sellable structure can be sold', () => {
    const world = newWorld();
    const mine = place(world, 'power_plant', 2, 2);
    const theirs = place(world, 'power_plant', 10, 2, 1);
    const barrel = place(world, 'barrel', 16, 2);
    run(world, 1);
    expect(canSell(world.state, rules, 0, mine)).toBe(true);
    expect(canSell(world.state, rules, 0, theirs)).toBe(false);
    expect(canSell(world.state, rules, 0, barrel)).toBe(false);
    command(world, 0, { t: 'sellStructure', id: theirs.id });
    command(world, 0, { t: 'sellStructure', id: barrel.id });
    expect(theirs.structure!.state).toBe(STRUCTURE_STATE.idle);
    expect(barrel.structure!.state).toBe(STRUCTURE_STATE.idle);
    // Mid build-up is refused too.
    mine.structure!.state = STRUCTURE_STATE.building;
    expect(canSell(world.state, rules, 0, mine)).toBe(false);
  });

  it('a save taken mid-sale restores and finishes the sale on the same tick with the same hashes', () => {
    const world = newWorld();
    const plant = place(world, 'power_plant', 4, 4);
    run(world, 1);
    command(world, 0, { t: 'sellStructure', id: plant.id });
    run(world, 6);
    const restored = reload(world);
    expect(hashWorldState(restored.state)).toBe(hashWorldState(world.state));
    expect(getActor(restored.state, plant.id)!.structure!.state).toBe(STRUCTURE_STATE.selling);
    lockstep(world, restored, 30);
    expect(getActor(restored.state, plant.id)).toBeUndefined();
    expect(restored.state.players[0]!.credits).toBe(world.state.players[0]!.credits);
  });
});

describe('the repair wrench (card 405)', () => {
  it('the step charge spreads exactly 20% of the value over a full repair', () => {
    const total = (value: number, max: number, step: number): number => {
      let sum = 0;
      for (let hp = 0; hp < max; hp = Math.min(max, hp + step)) sum += repairCharge(value, 20, max, hp, Math.min(max, hp + step));
      return sum;
    };
    expect(total(300, 400, 7)).toBe(60);
    expect(total(2500, 1000, 7)).toBe(500);
    expect(total(150, 300, 7)).toBe(30);
    // Single steps differ by at most one credit: a power plant pays 1 or 2 per 7 HP.
    for (let hp = 0; hp < 400; hp += 7) expect([1, 2]).toContain(repairCharge(300, 20, 400, hp, Math.min(400, hp + 7)));
  });

  it('every 14 ticks adds 7 HP and charges a step; a full repair costs 20% of the cost, then the wrench goes off', () => {
    const world = newWorld();
    const plant = place(world, 'power_plant', 4, 4);
    run(world, 1);
    plant.health!.hp = 1;
    const p = world.state.players[0]!;
    const credits = p.credits;
    const on = command(world, 0, { t: 'toggleRepair', id: plant.id });
    expect(kinds(on, 'repairChanged')).toEqual([{ kind: 'repairChanged', tick: on[0]!.tick, id: plant.id, owner: 0, on: true, reason: 'player' }]);
    expect(plant.structure!.repairing).toBe(true);
    run(world, 12);
    expect(plant.health!.hp).toBe(1);
    run(world, 1);
    expect(plant.health!.hp).toBe(8);
    const { event } = runUntil(world, 'repairChanged');
    expect(event).toMatchObject({ on: false, reason: 'done' });
    expect(plant.health!.hp).toBe(400);
    expect(plant.structure!.repairing).toBe(false);
    const spent = credits - p.credits;
    expect(spent).toBe(60);
    expect(spent * 100).toBeGreaterThanOrEqual(19 * 300);
    expect(spent * 100).toBeLessThanOrEqual(21 * 300);
  });

  it('a refinery repairs at 20% of its 600 refund value, not its 2000 price', () => {
    const world = newWorld();
    const r = place(world, 'refinery', 4, 4);
    run(world, 1);
    r.health!.hp = 1;
    const credits = world.state.players[0]!.credits;
    command(world, 0, { t: 'toggleRepair', id: r.id });
    runUntil(world, 'repairChanged', 3000, (e) => !e.on);
    expect(credits - world.state.players[0]!.credits).toBe(120);
  });

  it('stops when the money runs out (one insufficientFunds), and resumes when turned on again', () => {
    const world = newWorld(rules, 3);
    const plant = place(world, 'power_plant', 4, 4);
    run(world, 1);
    plant.health!.hp = 100;
    command(world, 0, { t: 'toggleRepair', id: plant.id });
    const { event, events } = runUntil(world, 'repairChanged', 1000, (e) => !e.on);
    expect(event.reason).toBe('funds');
    expect(kinds(events, 'insufficientFunds')).toHaveLength(1);
    expect(plant.structure!.repairing).toBe(false);
    const hp = plant.health!.hp;
    expect(hp).toBeGreaterThan(100);
    expect(hp).toBeLessThan(400);
    run(world, 60);
    expect(plant.health!.hp).toBe(hp);
    // Broke again soon after: the advisor line is rate limited.
    command(world, 0, { t: 'toggleRepair', id: plant.id });
    const again = runUntil(world, 'repairChanged', 100, (e) => !e.on);
    expect(again.event.reason).toBe('funds');
    expect(kinds(again.events, 'insufficientFunds')).toHaveLength(0);
    world.state.players[0]!.credits += 1000;
    command(world, 0, { t: 'toggleRepair', id: plant.id });
    expect(plant.structure!.repairing).toBe(true);
    expect(runUntil(world, 'repairChanged', 3000, (e) => !e.on).event.reason).toBe('done');
    expect(plant.health!.hp).toBe(400);
  });

  it('only a damaged, repairable, own structure takes the wrench; a second toggle turns it off; selling turns it off', () => {
    const world = newWorld();
    const plant = place(world, 'power_plant', 4, 4);
    const theirs = place(world, 'power_plant', 12, 4, 1);
    run(world, 1);
    expect(canRepair(world.state, rules, 0, plant)).toBe(false);
    command(world, 0, { t: 'toggleRepair', id: plant.id });
    expect(plant.structure!.repairing).toBe(false);
    plant.health!.hp = 200;
    theirs.health!.hp = 200;
    command(world, 0, { t: 'toggleRepair', id: theirs.id });
    expect(theirs.structure!.repairing).toBe(false);
    command(world, 0, { t: 'toggleRepair', id: plant.id });
    expect(plant.structure!.repairing).toBe(true);
    const off = command(world, 0, { t: 'toggleRepair', id: plant.id });
    expect(kinds(off, 'repairChanged')[0]).toMatchObject({ on: false, reason: 'player' });
    command(world, 0, { t: 'toggleRepair', id: plant.id });
    const sold = command(world, 0, { t: 'sellStructure', id: plant.id });
    expect(kinds(sold, 'repairChanged')[0]).toMatchObject({ on: false, reason: 'sold' });
  });

  it('a save taken mid-repair restores the wrench and its step timer', () => {
    const world = newWorld();
    const plant = place(world, 'power_plant', 4, 4);
    run(world, 1);
    plant.health!.hp = 50;
    command(world, 0, { t: 'toggleRepair', id: plant.id });
    run(world, 20);
    const restored = reload(world);
    const copy = getActor(restored.state, plant.id)!;
    expect(copy.structure!.repairing).toBe(true);
    expect(copy.structure!.repairTimer).toBe(plant.structure!.repairTimer);
    lockstep(world, restored, 200);
    expect(copy.health!.hp).toBe(plant.health!.hp);
  });
});

describe('the service depot (card 405)', () => {
  it('a damaged tank ordered onto the depot docks, gains 10 HP per step for a fee from its cost, then is released', () => {
    const world = newWorld();
    const depot = place(world, 'service_depot', 10, 4);
    const tank = unit(world, 'medium_tank', 4, 10);
    tank.health!.hp = 200;
    const p = world.state.players[0]!;
    const credits = p.credits;
    expect(enterAction(world, tank, depot)).toBe('depot');
    command(world, 0, { t: 'enter', ids: [tank.id], target: depot.id });
    let docked = -1;
    for (let t = 0; t < 1500 && docked < 0; t++) {
      stepWorld(world);
      if (tank.service) docked = world.state.tick;
    }
    expect(docked).toBeGreaterThan(0);
    expect(tank.service!.depot).toBe(depot.id);
    const hp = tank.health!.hp;
    run(world, 14);
    expect(tank.health!.hp).toBe(hp + 10);
    const { event } = runUntil(world, 'unitRepaired');
    expect(event).toMatchObject({ id: tank.id, owner: 0, depot: depot.id });
    expect(tank.health!.hp).toBe(400);
    expect(tank.service).toBeUndefined();
    expect(tank.mission!.kind).toBe(1);
    // 200 HP at 20% of 800 over 400 HP: 4 credits per 10 HP, 80 in all.
    expect(repairCharge(800, 20, 400, 200, 210)).toBe(4);
    expect(credits - p.credits).toBe(80);
  });

  it('full-health units, infantry and enemy depots are not served', () => {
    const world = newWorld();
    const depot = place(world, 'service_depot', 10, 4);
    const enemyDepot = place(world, 'service_depot', 20, 4, 1);
    const tank = unit(world, 'medium_tank', 4, 10);
    const rifle = unit(world, 'rifle_infantry', 5, 10);
    expect(enterAction(world, tank, depot)).toBe('none');
    rifle.health!.hp = 10;
    expect(enterAction(world, rifle, depot)).toBe('none');
    tank.health!.hp = 100;
    expect(enterAction(world, tank, enemyDepot)).toBe('none');
    command(world, 0, { t: 'enter', ids: [rifle.id], target: depot.id });
    expect(rifle.mission!.kind).not.toBe(6);
  });
});

describe('engineer capture (card 405)', () => {
  it('at or below 25% HP an engineer captures: ownership moves, HP stays, power and prerequisites follow', () => {
    const world = newWorld();
    place(world, 'construction_yard', 2, 2);
    const plant = place(world, 'power_plant', 12, 4, 1);
    const eng = unit(world, 'engineer', 8, 5);
    run(world, 1);
    expect(buildableIds(world.state, rules, world.state.players[0]!)).not.toContain('barracks_west');
    expect(world.state.players[0]!.powerOutput).toBe(0);
    plant.health!.hp = 100;
    expect(enterAction(world, eng, plant)).toBe('capture');
    command(world, 0, { t: 'enter', ids: [eng.id], target: plant.id });
    const { event, events } = runUntil(world, 'structureCaptured', 600);
    expect(event).toMatchObject({ id: plant.id, defId: 'power_plant', from: 1, to: 0, engineer: eng.id });
    expect(plant.owner).toBe(0);
    expect(plant.health!.hp).toBe(100);
    expect(plant.structure!.captured).toBe(true);
    expect(eng.dead).toBe(true);
    expect(kinds(events, 'destroyed')).toHaveLength(0);
    const later = run(world, 1);
    expect(getActor(world.state, eng.id)).toBeUndefined();
    // 100 power x 100 / 400 HP.
    expect(world.state.players[0]!.powerOutput).toBe(25);
    expect(world.state.players[1]!.powerOutput).toBe(0);
    expect(buildableIds(world.state, rules, world.state.players[0]!)).toContain('barracks_west');
    expect([...events, ...later].some((e) => e.kind === 'newOptions' && e.player === 0 && e.ids.includes('barracks_west'))).toBe(true);
    expect(world.state.players.map((p) => p.liveObjects)).toEqual(recountObjects(world.state, rules));
  });

  it('above 25% an engineer deals a third of max HP and is used up: 400, 267, 134, 1, then the fourth captures', () => {
    const world = newWorld();
    place(world, 'construction_yard', 2, 2);
    const plant = place(world, 'power_plant', 12, 4, 1);
    run(world, 1);
    const seen: number[] = [];
    for (let n = 0; n < 4; n++) {
      const eng = unit(world, 'engineer', 9, 5);
      expect(enterAction(world, eng, plant)).toBe(n < 3 ? 'damage' : 'capture');
      command(world, 0, { t: 'enter', ids: [eng.id], target: plant.id });
      if (n < 3) {
        const { event } = runUntil(world, 'structureDamagedByEngineer', 600);
        expect(event).toMatchObject({ id: plant.id, owner: 1, engineer: eng.id, by: 0 });
        seen.push(plant.health!.hp);
      } else runUntil(world, 'structureCaptured', 600);
      run(world, 1);
      expect(getActor(world.state, eng.id)).toBeUndefined();
    }
    expect(seen).toEqual([267, 134, 1]);
    expect(plant.owner).toBe(0);
    expect(plant.health!.hp).toBe(1);
  });

  it('a defense is not capturable: the order is refused and nothing changes', () => {
    const world = newWorld();
    const pillbox = place(world, 'pillbox', 12, 4, 1);
    const eng = unit(world, 'engineer', 4, 12);
    pillbox.health!.hp = 10;
    expect(enterAction(world, eng, pillbox)).toBe('none');
    const events = command(world, 0, { t: 'enter', ids: [eng.id], target: pillbox.id });
    expect(eng.mission!.kind).not.toBe(6);
    events.push(...run(world, 100));
    expect(kinds(events, 'structureCaptured')).toHaveLength(0);
    expect(pillbox.owner).toBe(1);
    expect(eng.dead).toBeUndefined();
  });

  it('an engineer entering an own damaged structure mends it to full and is used up', () => {
    const world = newWorld();
    const plant = place(world, 'power_plant', 12, 4);
    const eng = unit(world, 'engineer', 8, 5);
    expect(enterAction(world, eng, plant)).toBe('none');
    plant.health!.hp = 60;
    command(world, 0, { t: 'enter', ids: [eng.id], target: plant.id });
    const { event } = runUntil(world, 'structureRenovated', 600);
    expect(event).toMatchObject({ id: plant.id, owner: 0, engineer: eng.id });
    expect(plant.health!.hp).toBe(400);
    expect(eng.dead).toBe(true);
  });

  it('a captured structure sold later lets out half its survivors', () => {
    const world = newWorld();
    place(world, 'construction_yard', 2, 2);
    const yard = place(world, 'construction_yard', 14, 4, 1);
    const eng = unit(world, 'engineer', 10, 5);
    yard.health!.hp = 200;
    command(world, 0, { t: 'enter', ids: [eng.id], target: yard.id });
    runUntil(world, 'structureCaptured', 600);
    command(world, 0, { t: 'sellStructure', id: yard.id });
    const { events } = runUntil(world, 'removed', 100, (e) => e.id === yard.id);
    events.push(...run(world, 1));
    // A construction yard has a crew of 5; captured, 2 walk out.
    expect(kinds(events, 'survivorSpawned').filter((e) => e.from === yard.id)).toHaveLength(2);
  });

  it('replays the same: two runs of a sell, repair, depot and capture game give the same hashes', () => {
    const play = (): number[] => {
      const world = newWorld();
      place(world, 'construction_yard', 2, 2);
      const plant = place(world, 'power_plant', 8, 2);
      const depot = place(world, 'service_depot', 14, 2);
      const target = place(world, 'power_plant', 22, 8, 1);
      const tank = unit(world, 'medium_tank', 4, 12);
      const eng = unit(world, 'engineer', 18, 9);
      plant.health!.hp = 100;
      tank.health!.hp = 150;
      target.health!.hp = 90;
      command(world, 0, { t: 'toggleRepair', id: plant.id });
      command(world, 0, { t: 'enter', ids: [tank.id], target: depot.id });
      command(world, 0, { t: 'enter', ids: [eng.id], target: target.id });
      const hashes: number[] = [];
      for (let t = 0; t < 900; t++) {
        if (t === 400) world.enqueue({ tick: world.state.tick, player: 0, cmd: { t: 'sellStructure', id: target.id } });
        stepWorld(world);
        if (t % 30 === 0) hashes.push(hashWorldState(world.state));
      }
      expect(world.state.players.map((p) => p.liveObjects)).toEqual(recountObjects(world.state, world.rules));
      return hashes;
    };
    expect(play()).toEqual(play());
  });
});

/** The shipped content: the sell, repair and capture numbers are re-typed from the research. */
describe('card 405 numbers in rules.json', () => {
  it('match the research tables', () => {
    const raw = JSON.parse(JSON.stringify(BUNDLED_CONTENT)) as RawContent;
    const k = loadRules(raw).constants;
    expect([k.sellRefundPercent, k.repairStepHp, k.repairStepTicks, k.repairCostPercent]).toEqual([50, 7, 14, 20]);
    expect([k.unitRepairStepHp, k.unitRepairCostPercent, k.engineerCaptureHpPercent, k.engineerDamageDivisor]).toEqual([10, 20, 25, 3]);
  });
});
