import { describe, expect, it } from 'vitest';
import type { CommandInput } from '../../src/sim/commands';
import type { SimEvent } from '../../src/sim/events';
import { hashWorldState } from '../../src/sim/hash';
import type { Rules } from '../../src/sim/rules/load';
import { deserialize, serialize } from '../../src/sim/serialize';
import { lowPowerBuildTicks, powerFractionOf, productionSpeedFactor, structurePowered } from '../../src/sim/systems/power';
import { buildupTicks, spawnStructure } from '../../src/sim/systems/structures';
import { stepWorld } from '../../src/sim/tick';
import type { Actor } from '../../src/sim/types';
import { createWorld, getActor, worldFromState, type World } from '../../src/sim/world';
import { debugRules, rulesWithFlags } from '../helpers/debugRules';
import { cellAt, mapFromAscii } from '../helpers/mapFromAscii';

const rules = debugRules();

const PICTURE = Array.from({ length: 12 }, () => Array.from({ length: 30 }, () => '.').join(' ')).join('\n');

function newWorld(r: Rules = rules): World {
  return createWorld({
    rules: r,
    map: mapFromAscii(PICTURE),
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

function command(world: World, player: number, cmd: CommandInput['cmd']): SimEvent[] {
  world.enqueue({ tick: world.state.tick, player, cmd });
  return [...stepWorld(world)];
}

function place(world: World, defId: string, x: number, y: number, owner = 0): Actor {
  const a = spawnStructure(world, defId, owner, cellAt(world.state.map, x, y));
  if (!a) throw new Error(`${defId} refused at ${x},${y}`);
  return a;
}

/** A plant (+100) feeding a radar (-40) and a war factory (-30): drain 70, plus an AA gun (powered, -50) when asked. */
function base(world: World, withAa = false): { plant: Actor; radar: Actor; factory: Actor; aa?: Actor; pillbox: Actor } {
  const plant = place(world, 'power_plant', 2, 2);
  const radar = place(world, 'radar', 6, 2);
  const factory = place(world, 'war_factory', 10, 2);
  const pillbox = place(world, 'pillbox', 20, 2); // -15, not powered
  const aa = withAa ? place(world, 'aa_gun', 16, 2) : undefined;
  return { plant, radar, factory, pillbox, ...(aa ? { aa } : {}) };
}

const kinds = (events: SimEvent[], kind: SimEvent['kind']): SimEvent[] => events.filter((e) => e.kind === kind);

describe('power totals (card 402)', () => {
  it('sums output and drain at the end of the tick and reports the change once', () => {
    const world = newWorld();
    base(world);
    const p = world.state.players[0]!;
    expect(p.powerOutput).toBe(0);
    const events = run(world, 1);
    expect(p).toMatchObject({ powerOutput: 100, powerDrain: 85, powerFraction: 100, lowPower: false, radarOnline: true, padReloadPercent: 100 });
    expect(kinds(events, 'powerChanged')).toEqual([{ kind: 'powerChanged', tick: 0, player: 0, output: 100, drain: 85 }]);
    expect(kinds(run(world, 5), 'powerChanged')).toEqual([]);
    // Player 1 has nothing: fully powered, no radar.
    expect(world.state.players[1]).toMatchObject({ powerOutput: 0, powerDrain: 0, powerFraction: 100, lowPower: false, radarOnline: false });
  });

  it('a placed structure counts from placement, through its build-up', () => {
    const world = newWorld();
    place(world, 'construction_yard', 2, 2);
    run(world, 1);
    const events = command(world, 0, { t: 'placeStructure', def: 'power_plant', cell: cellAt(world.state.map, 5, 2) });
    expect(kinds(events, 'structurePlaced')).toHaveLength(1);
    expect(world.state.players[0]!.powerOutput).toBe(100);
    expect(kinds(events, 'powerChanged')).toEqual([expect.objectContaining({ output: 100, drain: 0 })]);
  });

  it('damaging a plant to half HP halves its output and slows a build by the expected factor', () => {
    const world = newWorld();
    const { plant } = base(world);
    run(world, 1);
    const p = world.state.players[0]!;
    // Full power: 1000 credits take 720 ticks with one factory (card 403's base time).
    expect(productionSpeedFactor(rules, p)).toEqual({ num: 1, den: 1 });
    expect(lowPowerBuildTicks(rules, p, 720)).toBe(720);
    const events = command(world, 1, { t: 'damage', id: plant.id, amount: 200, warhead: 'super' });
    expect(plant.health).toEqual({ hp: 200, max: 400 });
    expect(p.powerOutput).toBe(50);
    expect(kinds(events, 'powerChanged')).toEqual([expect.objectContaining({ player: 0, output: 50, drain: 85 })]);
    // 50 / 85 is 58%: between the 50% floor and the 75% ceiling time is divided by the fraction itself.
    expect(p).toMatchObject({ powerFraction: 58, lowPower: true });
    expect(productionSpeedFactor(rules, p)).toEqual({ num: 17, den: 10 });
    expect(lowPowerBuildTicks(rules, p, 720)).toBe(1224);
  });

  it('productionSpeedFactor: the card 4 clamp, and the stacked code curve behind its flag', () => {
    const at = (output: number, r: Rules = rules) => productionSpeedFactor(r, { powerOutput: output, powerDrain: 100 });
    expect(at(100)).toEqual({ num: 1, den: 1 });
    expect(at(150)).toEqual({ num: 1, den: 1 });
    expect(at(99)).toEqual({ num: 4, den: 3 });
    expect(at(75)).toEqual({ num: 4, den: 3 });
    expect(at(60)).toEqual({ num: 5, den: 3 });
    expect(at(50)).toEqual({ num: 2, den: 1 });
    expect(at(49)).toEqual({ num: 2, den: 1 });
    expect(at(0)).toEqual({ num: 2, den: 1 });
    expect(productionSpeedFactor(rules, { powerOutput: 0, powerDrain: 0 })).toEqual({ num: 1, den: 1 });
    // research/01 section 2.2 table: x1.48 at 0.9, x1.78 at 0.75, x4 at 0.5, x8 at 0.25, x32 at 0.
    const harsh = rulesWithFlags({ harshLowPowerCurve: true });
    expect(at(90, harsh)).toEqual({ num: 40, den: 27 });
    expect(at(75, harsh)).toEqual({ num: 16, den: 9 });
    expect(at(50, harsh)).toEqual({ num: 4, den: 1 });
    expect(at(25, harsh)).toEqual({ num: 8, den: 1 });
    expect(at(0, harsh)).toEqual({ num: 32, den: 1 });
    expect(at(100, harsh)).toEqual({ num: 1, den: 1 });
  });

  it('powerFraction is output over drain in whole percent, rounded down, capped at 100', () => {
    expect(powerFractionOf(0, 0)).toBe(100);
    expect(powerFractionOf(200, 100)).toBe(100);
    expect(powerFractionOf(100, 100)).toBe(100);
    expect(powerFractionOf(299, 300)).toBe(99);
    expect(powerFractionOf(0, 10)).toBe(0);
  });

  it('pad reload slows by 1 over the fraction, at most 2x; support power charge pauses', () => {
    const world = newWorld();
    const { plant } = base(world);
    run(world, 1);
    const p = world.state.players[0]!;
    expect(p).toMatchObject({ supportPowerPaused: false, padReloadPercent: 100 });
    command(world, 1, { t: 'damage', id: plant.id, amount: 100, warhead: 'super' });
    // 75 / 85 is 88%.
    expect(p).toMatchObject({ powerFraction: 88, supportPowerPaused: true, padReloadPercent: 113 });
    command(world, 1, { t: 'damage', id: plant.id, amount: 200, warhead: 'super' });
    expect(p).toMatchObject({ powerOutput: 25, powerFraction: 29, padReloadPercent: 200 });
  });
});

describe('low power effects (card 402)', () => {
  it('losing the last plant drops radar and stops a powered defense; an unpowered one keeps working', () => {
    const world = newWorld();
    const { plant, radar, aa, pillbox } = base(world, true);
    run(world, 1);
    const p = world.state.players[0]!;
    // 100 against 135: already short. Add a second plant first so the base starts fully powered.
    const plant2 = place(world, 'power_plant', 24, 2);
    run(world, 1);
    expect(p).toMatchObject({ powerOutput: 200, powerDrain: 135, lowPower: false, radarOnline: true });
    expect(structurePowered(world, aa!)).toBe(true);
    expect(aa!.structure!.active).toBe(true);
    command(world, 1, { t: 'damage', id: plant.id, amount: 1000, warhead: 'super' });
    expect(plant.dead).toBe(true);
    expect(p).toMatchObject({ powerOutput: 100, lowPower: true, radarOnline: false });
    command(world, 1, { t: 'damage', id: plant2.id, amount: 1000, warhead: 'super' });
    expect(p).toMatchObject({ powerOutput: 0, powerFraction: 0, lowPower: true, radarOnline: false });
    expect(structurePowered(world, aa!)).toBe(false);
    expect(structurePowered(world, pillbox)).toBe(true);
    expect(aa!.structure!.active).toBe(false);
    expect(pillbox.structure!.active).toBe(true);
    expect(radar.structure!.active).toBe(false);
    // A unit is never held by power.
    command(world, 0, { t: 'spawn', def: 'light_tank', owner: 0, cell: cellAt(world.state.map, 5, 9), mission: 'sleep' });
    const tank = world.state.actors.find((a) => a.defId === 'light_tank')!;
    expect(structurePowered(world, tank)).toBe(true);
  });

  it('with the faithful flags off, low power keeps radar and powered defenses working', () => {
    const r = rulesWithFlags({ debugCommands: true, lowPowerStopsPoweredDefenses: false, lowPowerDisablesRadar: false });
    const world = newWorld(r);
    const { aa } = base(world, true);
    run(world, 1);
    expect(world.state.players[0]).toMatchObject({ lowPower: true, radarOnline: true });
    expect(structurePowered(world, aa!)).toBe(true);
  });

  it('radar needs a finished radar structure', () => {
    const world = newWorld();
    place(world, 'construction_yard', 2, 2);
    place(world, 'power_plant', 5, 2);
    run(world, 1);
    command(world, 0, { t: 'placeStructure', def: 'radar', cell: cellAt(world.state.map, 7, 2) });
    expect(world.state.players[0]!.radarOnline).toBe(false);
    run(world, buildupTicks(rules));
    expect(world.state.players[0]!.radarOnline).toBe(true);
  });

  it('active anim: plants always, defenses while powered, factories while producing, the rest unless in low power', () => {
    const world = newWorld();
    const { plant, radar, factory, pillbox } = base(world);
    run(world, 1);
    expect([plant, radar, factory, pillbox].map((a) => a.structure!.active)).toEqual([true, true, false, true]);
    // Card 403 sets producing while the factory builds something.
    world.state.players[0]!.credits = 5000;
    command(world, 0, { t: 'queueBuild', def: 'light_tank' });
    expect(factory.structure!.producing).toBe(true);
    expect(factory.structure!.active).toBe(true);
    command(world, 1, { t: 'damage', id: plant.id, amount: 300, warhead: 'super' });
    expect(world.state.players[0]!.lowPower).toBe(true);
    expect([plant, radar, factory, pillbox].map((a) => a.structure!.active)).toEqual([true, false, true, true]);
    // Under build-up nothing is active.
    const events = command(world, 0, { t: 'placeStructure', def: 'power_plant', cell: cellAt(world.state.map, 2, 6) });
    const placed = events.find((e) => e.kind === 'structurePlaced') as { id: number } | undefined;
    expect(getActor(world.state, placed!.id)!.structure!.active).toBe(false);
  });
});

describe('power events and hysteresis (card 402)', () => {
  it('lowPower fires once and powerRestored once across a flickering plant', () => {
    const world = newWorld();
    const { plant } = base(world);
    const p = world.state.players[0]!;
    const all: SimEvent[] = [];
    all.push(...run(world, 1));
    // Down to 250 HP: 62 against 85.
    all.push(...command(world, 1, { t: 'damage', id: plant.id, amount: 150, warhead: 'super' }));
    expect(p).toMatchObject({ lowPower: true, powerAlert: true });
    const delay = rules.constants.powerRestoredDelayTicks;
    // Flicker: repaired, damaged, repaired again within the delay (hit points set directly; repair is card 405).
    for (let i = 0; i < 3; i++) {
      plant.health!.hp = 400;
      all.push(...run(world, delay - 5));
      expect(p.lowPower, 'effects switch at once').toBe(false);
      expect(p.powerAlert).toBe(true);
      plant.health!.hp = 250;
      all.push(...run(world, 2));
      expect(p.lowPower).toBe(true);
    }
    expect(kinds(all, 'lowPower')).toHaveLength(1);
    expect(kinds(all, 'powerRestored')).toHaveLength(0);
    // Settle: fully powered for the whole delay.
    plant.health!.hp = 400;
    const tail = run(world, delay - 1);
    expect(kinds(tail, 'powerRestored')).toHaveLength(0);
    const last = run(world, 1);
    expect(kinds(last, 'powerRestored')).toEqual([{ kind: 'powerRestored', tick: world.state.tick - 1, player: 0 }]);
    all.push(...tail, ...last, ...run(world, 60));
    expect(kinds(all, 'lowPower')).toHaveLength(1);
    expect(kinds(all, 'powerRestored')).toHaveLength(1);
    expect(p.powerAlert).toBe(false);
    // A fresh drop announces again.
    expect(kinds(command(world, 1, { t: 'damage', id: plant.id, amount: 200, warhead: 'super' }), 'lowPower')).toHaveLength(1);
  });
});

describe('power state is deterministic and saved (card 402)', () => {
  /** Commands that build a base, starve it, and repair nothing: same log, same hashes. */
  function scripted(): { world: World; hashes: number[] } {
    const world = newWorld();
    const map = world.state.map;
    const cmds: CommandInput[] = [
      { tick: 0, player: 0, cmd: { t: 'spawn', def: 'power_plant', owner: 0, cell: cellAt(map, 2, 2) } },
      { tick: 0, player: 0, cmd: { t: 'spawn', def: 'radar', owner: 0, cell: cellAt(map, 6, 2) } },
      { tick: 0, player: 0, cmd: { t: 'spawn', def: 'aa_gun', owner: 0, cell: cellAt(map, 16, 2) } },
      { tick: 3, player: 1, cmd: { t: 'damage', id: 1, amount: 250, warhead: 'super' } },
      { tick: 20, player: 1, cmd: { t: 'damage', id: 1, amount: 200, warhead: 'super' } },
    ];
    for (const c of cmds) world.enqueue(c);
    const hashes: number[] = [];
    for (let i = 0; i < 80; i++) {
      stepWorld(world);
      hashes.push(hashWorldState(world.state));
    }
    return { world, hashes };
  }

  it('replays to the same hashes and the hash sees the power state', () => {
    const a = scripted();
    const b = scripted();
    expect(b.hashes).toEqual(a.hashes);
    const s = a.world.state;
    const before = hashWorldState(s);
    s.players[0]!.powerSteadyTicks++;
    expect(hashWorldState(s)).not.toBe(before);
  });

  it('a save taken in low power restores the flags and plays on identically', () => {
    const world = newWorld();
    const { plant } = base(world);
    run(world, 1);
    command(world, 1, { t: 'damage', id: plant.id, amount: 200, warhead: 'super' });
    run(world, 3);
    const p = world.state.players[0]!;
    expect(p).toMatchObject({ lowPower: true, powerAlert: true, radarOnline: false });
    const blob = JSON.parse(JSON.stringify(serialize(world.state, rules))) as unknown;
    const loaded = worldFromState(rules, deserialize(blob, rules));
    expect(loaded.state.players).toEqual(world.state.players);
    expect(loaded.state.actors.map((a) => a.structure?.active)).toEqual(world.state.actors.map((a) => a.structure?.active));
    expect(hashWorldState(loaded.state)).toBe(hashWorldState(world.state));
    // Both repair and settle the same way: no second lowPower after the load, one powerRestored on the same tick.
    plant.health!.hp = 400;
    getActor(loaded.state, plant.id)!.health!.hp = 400;
    const delay = rules.constants.powerRestoredDelayTicks;
    const ea = run(world, delay + 2);
    const eb = run(loaded, delay + 2);
    expect(kinds(eb, 'lowPower')).toHaveLength(0);
    expect(kinds(eb, 'powerRestored')).toEqual(kinds(ea, 'powerRestored'));
    expect(kinds(eb, 'powerRestored')).toHaveLength(1);
    expect(hashWorldState(loaded.state)).toBe(hashWorldState(world.state));
  });
});
