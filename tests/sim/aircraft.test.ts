/**
 * Card 801: aircraft, pads, reload and the anti-aircraft rules (research/08
 * sections 1 and 2).
 */
import { describe, expect, it } from 'vitest';
import type { Command, OrderableMission } from '../../src/sim/commands';
import type { SimEvent, SimEventOf } from '../../src/sim/events';
import { playReplay, type Replay } from '../../src/game/replay';
import { hashWorldState } from '../../src/sim/hash';
import { defaultRules, type Rules } from '../../src/sim/rules/load';
import { MISSION } from '../../src/sim/rules/schema';
import { deserialize, serialize } from '../../src/sim/serialize';
import { AIR_STATE, AIR_TASK } from '../../src/sim/systems/aircraft';
import { deliverAircraft, reloadTicks } from '../../src/sim/systems/pads';
import { spawnStructure } from '../../src/sim/systems/structures';
import { buildableIds, buildCheck, holdings } from '../../src/sim/systems/techTree';
import { canTargetActor } from '../../src/sim/systems/targeting';
import { targetLayer } from '../../src/sim/systems/weapons';
import { stepWorld } from '../../src/sim/tick';
import type { Actor } from '../../src/sim/types';
import { createWorld, getActor, worldFromState, type World } from '../../src/sim/world';
import { debugRules } from '../helpers/debugRules';
import { compiledMapJson } from '../helpers/golden';
import { cellAt, mapFromAscii } from '../helpers/mapFromAscii';

const rules = debugRules();
const K = rules.constants;
const RELOAD = K.padReloadTicksPerAmmo;
const CLIMB_TICKS = 256 / K.aircraftClimbLeptonsPerTick;
const PICTURE = Array.from({ length: 24 }, () => Array.from({ length: 48 }, () => '.').join(' ')).join('\n');

function newWorld(r: Rules = rules, credits = 0): World {
  return createWorld({
    rules: r,
    map: mapFromAscii(PICTURE),
    seed: 0x1996,
    players: [
      { faction: 'concord', credits },
      { faction: 'directorate', credits },
    ],
  });
}

function place(world: World, defId: string, x: number, y: number, owner: number): Actor {
  const a = spawnStructure(world, defId, owner, cellAt(world.state.map, x, y));
  if (!a) throw new Error(`${defId} refused at ${x},${y}`);
  return a;
}

function spawn(world: World, def: string, x: number, y: number, owner: number, mission: OrderableMission = 'sleep', facing = 0): Actor {
  const id = world.state.nextId;
  world.enqueue({ tick: world.state.tick, player: owner, cmd: { t: 'spawn', def, owner, cell: cellAt(world.state.map, x, y), mission, facing } });
  stepWorld(world);
  const a = getActor(world.state, id);
  if (!a) throw new Error(`could not spawn ${def}`);
  return a;
}

function command(world: World, player: number, cmd: Command): void {
  world.enqueue({ tick: world.state.tick, player, cmd });
}

function run(world: World, n: number, each?: (events: readonly SimEvent[]) => void): SimEvent[] {
  const all: SimEvent[] = [];
  for (let i = 0; i < n; i++) {
    const events = stepWorld(world);
    each?.(events);
    all.push(...events);
  }
  return all;
}

/** Runs until the test passes (at most `limit` ticks); returns the tick it passed on. */
function runUntil(world: World, test: () => boolean, limit: number, events: SimEvent[] = []): number {
  for (let i = 0; i < limit; i++) {
    if (test()) return world.state.tick;
    events.push(...stepWorld(world));
  }
  if (test()) return world.state.tick;
  throw new Error(`condition not met within ${limit} ticks`);
}

function of<K extends SimEvent['kind']>(events: readonly SimEvent[], kind: K): SimEventOf<K>[] {
  return events.filter((e): e is SimEventOf<K> => e.kind === kind);
}

const firedBy = (events: readonly SimEvent[], id: number): SimEventOf<'fired'>[] => of(events, 'fired').filter((e) => e.id === id);
const gaps = (ticks: number[]): number[] => ticks.slice(1).map((t, i) => t - ticks[i]!);

/** Watches an aircraft's flight state each tick; returns the ticks each state was first entered after `from`. */
function stateLog(a: Actor): { log: { tick: number; state: number }[]; watch: (tick: number) => void } {
  const log: { tick: number; state: number }[] = [];
  let last = a.air!.state;
  return {
    log,
    watch(tick: number) {
      if (a.air!.state !== last) {
        last = a.air!.state;
        log.push({ tick, state: last });
      }
    },
  };
}

describe('production onto pads (card 801)', () => {
  it('a helicopter built at a helipad parks on it, assigned to it; a second one waits in line on the ground', () => {
    const world = newWorld(rules, 5000);
    place(world, 'power_plant', 1, 1, 0);
    const pad = place(world, 'helipad', 8, 8, 0);
    expect(pad.pad).toEqual({ dock: 0, queue: [] });
    command(world, 0, { t: 'queueBuild', def: 'attack_heli_west' });
    const events: SimEvent[] = [];
    runUntil(world, () => of(events, 'unitProduced').length > 0, 1200, events);
    const heli = getActor(world.state, of(events, 'unitProduced')[0]!.id)!;
    expect(of(events, 'unitProduced')[0]!.factory).toBe(pad.id);
    expect(heli.pos).toMatchObject({ x: pad.pos!.x, y: pad.pos!.y, height: 0 });
    expect(heli.air).toMatchObject({ state: AIR_STATE.landed, pad: pad.id, lz: -1 });
    expect(pad.pad!.dock).toBe(heli.id);
    // Parked on the pad: it holds no ground cell.
    expect([...world.state.vehicleAt].includes(heli.id)).toBe(false);
    expect(heli.weapon!.ammo).toBe(6);
    // Helicopters are not capped by pads: a second one builds, starts over the pad and lands beside it in line.
    expect(buildCheck(world.state, world.rules, world.state.players[0]!, 'attack_heli_west')).toBe('ok');
    command(world, 0, { t: 'queueBuild', def: 'attack_heli_west' });
    const more: SimEvent[] = [];
    runUntil(world, () => of(more, 'unitProduced').length > 0, 1200, more);
    const second = getActor(world.state, of(more, 'unitProduced')[0]!.id)!;
    expect(second.air!.pad).toBe(0);
    runUntil(world, () => second.air!.state === AIR_STATE.landed, 200);
    expect(second.air!.queue).toBe(pad.id);
    expect(pad.pad!.queue).toEqual([second.id]);
    expect(second.air!.lz).toBeGreaterThanOrEqual(0);
    expect(world.state.vehicleAt[second.air!.lz]).toBe(second.id);
    // The first one is lost: the pad goes to the one in line, which takes off, flies over and lands on it.
    command(world, 0, { t: 'damage', id: heli.id, amount: 5000, warhead: 'armor_piercing' });
    runUntil(world, () => second.air!.pad === pad.id, 5);
    expect(pad.pad).toEqual({ dock: second.id, queue: [] });
    runUntil(world, () => second.air!.state === AIR_STATE.landed && second.air!.lz < 0, 200);
    expect(second.pos).toMatchObject({ x: pad.pos!.x, y: pad.pos!.y, height: 0 });
  });

  it('a helipad finishing its build-up delivers its free helicopter onto itself', () => {
    const world = newWorld(rules, 0);
    place(world, 'construction_yard', 2, 2, 1);
    place(world, 'radar', 6, 2, 1);
    run(world, 1);
    command(world, 1, { t: 'placeStructure', def: 'helipad', cell: cellAt(world.state.map, 8, 2) });
    const events = run(world, 40);
    expect(of(events, 'placementRefused')).toEqual([]);
    const pad = world.state.actors.find((a) => a.defId === 'helipad')!;
    const produced = of(events, 'unitProduced');
    expect(produced).toHaveLength(1);
    expect(produced[0]).toMatchObject({ defId: 'attack_heli_east', factory: pad.id, owner: 1 });
    expect(pad.pad!.dock).toBe(produced[0]!.id);
  });

  it('a jet cannot be built without an airfield, nor beyond one jet per airfield', () => {
    const world = newWorld(rules, 5000);
    place(world, 'power_plant', 1, 1, 1);
    place(world, 'radar', 5, 1, 1);
    const p = world.state.players[1]!;
    const check = (id: string): string => buildCheck(world.state, world.rules, p, id, holdings(world.state, world.rules, 1));
    expect(check('fighter_heavy')).toBe('factory');
    command(world, 1, { t: 'queueBuild', def: 'fighter_heavy' });
    expect(of(run(world, 1), 'buildRefused')).toEqual([expect.objectContaining({ defId: 'fighter_heavy', reason: 'factory' })]);
    const field = place(world, 'airfield', 10, 4, 1);
    expect(check('fighter_heavy')).toBe('ok');
    expect(check('fighter_light')).toBe('ok');
    // One airfield, one jet: the cap is reached, the sidebar loses both jets, a queueBuild is refused.
    const jet = deliverAircraft(world, 'fighter_light', 1, [field])!;
    expect(jet.air).toMatchObject({ state: AIR_STATE.landed, pad: field.id });
    expect(check('fighter_heavy')).toBe('padLimit');
    expect(check('fighter_light')).toBe('padLimit');
    expect(buildableIds(world.state, world.rules, p)).not.toContain('fighter_heavy');
    command(world, 1, { t: 'queueBuild', def: 'fighter_heavy' });
    expect(of(run(world, 1), 'buildRefused')).toEqual([expect.objectContaining({ defId: 'fighter_heavy', reason: 'padLimit' })]);
    // A second airfield lifts the cap.
    place(world, 'airfield', 16, 4, 1);
    expect(check('fighter_heavy')).toBe('ok');
  });
});

describe('helicopter sortie (card 801)', () => {
  it('takes off, closes to range, hovers and fires its six missiles, flies home, lands and reloads one point per 36 ticks', () => {
    const world = newWorld(rules, 5000);
    place(world, 'power_plant', 1, 1, 0);
    const pad = place(world, 'helipad', 6, 10, 0);
    const heli = deliverAircraft(world, 'attack_heli_west', 0, [pad])!;
    const tank = spawn(world, 'heavy_tank', 30, 11, 1, 'sleep');
    const states = stateLog(heli);
    command(world, 0, { t: 'attack', ids: [heli.id], target: tank.id });
    const events: SimEvent[] = [];
    const ammo: { tick: number; ammo: number }[] = [];
    runUntil(
      world,
      () => {
        states.watch(world.state.tick);
        const last = ammo[ammo.length - 1];
        if (!last || last.ammo !== heli.weapon!.ammo) ammo.push({ tick: world.state.tick, ammo: heli.weapon!.ammo });
        return heli.weapon!.ammo === 6 && heli.air!.state === AIR_STATE.landed && states.log.length >= 4;
      },
      2000,
      events,
    );
    // Take off, fly, land, then sit: each climb and descent is a short timer.
    expect(states.log.map((s) => s.state)).toEqual([AIR_STATE.takingOff, AIR_STATE.flying, AIR_STATE.landing, AIR_STATE.landed]);
    const [up, flying, down, landed] = states.log.map((s) => s.tick) as [number, number, number, number];
    expect(flying - up).toBe(CLIMB_TICKS);
    expect(landed - down).toBe(CLIMB_TICKS);
    // Six shots: three pairs, 3 ticks inside a pair and the 60-tick rate of fire between pairs; all from a hover in range.
    const shots = firedBy(events, heli.id);
    expect(shots).toHaveLength(6);
    expect(shots.every((e) => e.weapon === 'heli_missile' && e.target === tank.id)).toBe(true);
    expect(gaps(shots.map((e) => e.tick))).toEqual([3, 60, 3, 60, 3]);
    // Home on its own pad, and the reload: one point every 36 ticks at full power, 216 ticks for all six.
    expect(heli.pos).toMatchObject({ x: pad.pos!.x, y: pad.pos!.y, height: 0 });
    expect(heli.air).toMatchObject({ pad: pad.id, task: AIR_TASK.idle, lz: -1 });
    expect(heli.mission!.kind).toBe(MISSION.guard);
    const reload = ammo.filter((a) => a.tick > landed);
    expect(reload.map((a) => a.ammo)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(gaps(reload.map((a) => a.tick))).toEqual([RELOAD, RELOAD, RELOAD, RELOAD, RELOAD]);
    expect(reload[0]!.tick - landed).toBeLessThanOrEqual(RELOAD + 1);
  });

  it('reloads at half speed in low power (72 ticks a point)', () => {
    const world = newWorld();
    const pad = place(world, 'helipad', 6, 6, 0);
    const heli = deliverAircraft(world, 'attack_heli_east', 0, [pad])!;
    heli.weapon!.ammo = 0;
    run(world, 1);
    expect(world.state.players[0]!.lowPower).toBe(true);
    expect(reloadTicks(world, world.state.players[0])).toBe(RELOAD * 2);
    const ticks: number[] = [];
    let last = 0;
    run(world, RELOAD * 2 * 3 + 2, () => {
      if (heli.weapon!.ammo !== last) {
        last = heli.weapon!.ammo;
        ticks.push(world.state.tick);
      }
    });
    expect(heli.weapon!.ammo).toBe(3);
    expect(gaps(ticks)).toEqual([RELOAD * 2, RELOAD * 2]);
  });

  it('a helicopter whose pad is destroyed takes off and lands on open ground', () => {
    const world = newWorld();
    const pad = place(world, 'helipad', 10, 10, 0);
    const heli = deliverAircraft(world, 'attack_heli_west', 0, [pad])!;
    run(world, 2);
    command(world, 0, { t: 'damage', id: pad.id, amount: 5000, warhead: 'high_explosive' });
    run(world, 1);
    expect(pad.dead).toBe(true);
    expect(heli.air!.state).toBe(AIR_STATE.takingOff);
    runUntil(world, () => heli.air!.state === AIR_STATE.landed, 200);
    expect(heli.air!.pad).toBe(0);
    expect(heli.air!.lz).toBeGreaterThanOrEqual(0);
    expect(world.state.vehicleAt[heli.air!.lz]).toBe(heli.id);
    expect(heli.pos!.height).toBe(0);
    expect(heli.pos!.cell).toBe(heli.air!.lz);
    // It kept its ammo and holds the cell while parked.
    expect(heli.weapon!.ammo).toBe(6);
  });

  it('a stop leaves a helicopter hovering; a move flies it there and it hovers; jets ignore a move', () => {
    const world = newWorld();
    const heli = spawn(world, 'attack_heli_west', 4, 4, 0, 'guard');
    expect(heli.air!.state).toBe(AIR_STATE.landed);
    command(world, 0, { t: 'move', ids: [heli.id], cell: cellAt(world.state.map, 20, 12) });
    runUntil(world, () => heli.air!.task === AIR_TASK.idle && heli.air!.state === AIR_STATE.flying, 400);
    expect(heli.pos!.cell).toBe(cellAt(world.state.map, 20, 12));
    expect(heli.pos!.height).toBe(256);
    expect(heli.mission!.kind).toBe(MISSION.guard);
    run(world, 30);
    expect(heli.pos!.cell).toBe(cellAt(world.state.map, 20, 12));
    const jet = spawn(world, 'fighter_light', 30, 4, 1, 'guard');
    expect(jet.air!.state).toBe(AIR_STATE.flying);
    command(world, 1, { t: 'move', ids: [jet.id], cell: cellAt(world.state.map, 40, 20) });
    run(world, 1);
    expect(jet.air!.task).not.toBe(AIR_TASK.move);
  });
});

describe('jet sortie (card 801)', () => {
  it('a strike jet built at an airfield takes off, makes one pass firing its three missiles, returns and reloads in 108 ticks', () => {
    const world = newWorld(rules, 5000);
    place(world, 'power_plant', 1, 1, 1);
    place(world, 'radar', 1, 5, 1);
    const field = place(world, 'airfield', 6, 10, 1);
    command(world, 1, { t: 'queueBuild', def: 'fighter_heavy' });
    const built: SimEvent[] = [];
    runUntil(world, () => of(built, 'unitProduced').length > 0, 1200, built);
    const jet = getActor(world.state, of(built, 'unitProduced')[0]!.id)!;
    expect(jet.air).toMatchObject({ state: AIR_STATE.landed, pad: field.id });
    expect(jet.pos).toMatchObject({ x: field.pos!.x, y: field.pos!.y, height: 0 });
    const tank = spawn(world, 'heavy_tank', 36, 12, 0, 'sleep');
    const states = stateLog(jet);
    command(world, 1, { t: 'attack', ids: [jet.id], target: tank.id });
    const events: SimEvent[] = [];
    const ammo: { tick: number; ammo: number }[] = [];
    let minSpeed = Infinity;
    let flown = 0;
    let prev = { x: jet.pos!.x, y: jet.pos!.y };
    runUntil(
      world,
      () => {
        states.watch(world.state.tick);
        // Every tick in the air after the one it reached its flight level on.
        if (jet.air!.state === AIR_STATE.flying && flown++ > 0) minSpeed = Math.min(minSpeed, Math.hypot(jet.pos!.x - prev.x, jet.pos!.y - prev.y));
        prev = { x: jet.pos!.x, y: jet.pos!.y };
        const last = ammo[ammo.length - 1];
        if (!last || last.ammo !== jet.weapon!.ammo) ammo.push({ tick: world.state.tick, ammo: jet.weapon!.ammo });
        return jet.weapon!.ammo === 3 && jet.air!.state === AIR_STATE.landed && states.log.length >= 4;
      },
      3000,
      events,
    );
    expect(states.log.map((s) => s.state)).toEqual([AIR_STATE.takingOff, AIR_STATE.flying, AIR_STATE.landing, AIR_STATE.landed]);
    const [up, flying, down, landed] = states.log.map((s) => s.tick) as [number, number, number, number];
    expect(flying - up).toBe(CLIMB_TICKS);
    expect(landed - down).toBe(CLIMB_TICKS);
    // It never stopped or slowed while flying.
    expect(minSpeed).toBeGreaterThanOrEqual(rules.unitById['fighter_heavy']!.maxSpeed - 1);
    // One pass: the three missiles 3 ticks apart (a two-shooter with a 3-tick rate of fire).
    const shots = firedBy(events, jet.id);
    expect(shots).toHaveLength(3);
    expect(gaps(shots.map((e) => e.tick))).toEqual([3, 3]);
    expect(shots.every((e) => e.weapon === 'jet_missile' && e.target === tank.id)).toBe(true);
    expect(jet.pos).toMatchObject({ x: field.pos!.x, y: field.pos!.y, height: 0 });
    const reload = ammo.filter((a) => a.tick > landed);
    expect(reload.map((a) => a.ammo)).toEqual([1, 2, 3]);
    expect(gaps(reload.map((a) => a.tick))).toEqual([RELOAD, RELOAD]);
    expect(reload[2]!.tick - landed).toBeLessThanOrEqual(3 * RELOAD + 1);
    expect(tank.health!.hp).toBeLessThan(tank.health!.max);
  });

  it('a player attack is one pass: a strafing plane with rounds left still turns for home after it', () => {
    const world = newWorld();
    const field = place(world, 'airfield', 6, 10, 1);
    const plane = deliverAircraft(world, 'fighter_light', 1, [field])!;
    const tank = spawn(world, 'medium_tank', 34, 11, 0, 'sleep');
    command(world, 1, { t: 'attack', ids: [plane.id], target: tank.id });
    const events: SimEvent[] = [];
    runUntil(world, () => firedBy(events, plane.id).length > 0 && plane.air!.task === AIR_TASK.home, 600, events);
    const shots = firedBy(events, plane.id);
    expect(plane.weapon!.ammo).toBe(15 - shots.length);
    expect(plane.weapon!.ammo).toBeGreaterThan(0);
    // The chain gun is not homing: the strafing run aims straight ahead, so the shots name no target.
    expect(shots.every((e) => e.target === 0 && e.weapon === 'chain_gun')).toBe(true);
    expect(plane.mission!.kind).toBe(MISSION.guard);
    runUntil(world, () => plane.air!.state === AIR_STATE.landed, 600);
    expect(plane.air!.pad).toBe(field.id);
  });

  it('a jet with no free airfield circles; one whose airfield dies as it lands is destroyed', () => {
    const world = newWorld();
    const jet = spawn(world, 'fighter_heavy', 20, 12, 1, 'guard');
    const start = { x: jet.pos!.x, y: jet.pos!.y };
    run(world, 120);
    expect(jet.air!.state).toBe(AIR_STATE.flying);
    expect(jet.dead).toBeUndefined();
    // Circling: it stays near where it started.
    expect(Math.hypot(jet.pos!.x - start.x, jet.pos!.y - start.y)).toBeLessThan(4 * 256);
    const field = place(world, 'airfield', 30, 6, 1);
    runUntil(world, () => jet.air!.state === AIR_STATE.landing, 400);
    expect(jet.air!.pad).toBe(field.id);
    command(world, 1, { t: 'damage', id: field.id, amount: 5000, warhead: 'high_explosive' });
    const events: SimEvent[] = [];
    runUntil(world, () => jet.dead === true, 20, events);
    expect(of(events, 'destroyed').map((e) => e.victim)).toContain(jet.id);
  });
});

describe('anti-aircraft rules (card 801)', () => {
  it('the AA gun, SAM site, rocket soldier and super heavy tank reach flying aircraft through their data; other guns do not', () => {
    const world = newWorld();
    const heli = spawn(world, 'attack_heli_east', 10, 10, 1);
    const jet = spawn(world, 'fighter_heavy', 12, 12, 0);
    heli.pos!.height = 256;
    const rocket = spawn(world, 'rocket_infantry', 8, 10, 0);
    const massif = spawn(world, 'super_heavy_tank', 8, 12, 1);
    const tank = spawn(world, 'medium_tank', 8, 14, 0);
    place(world, 'power_plant', 1, 1, 0);
    const aa = place(world, 'aa_gun', 14, 8, 0);
    const sam = place(world, 'sam_site', 14, 14, 1);
    run(world, 1);
    expect(targetLayer(world, heli)).toBe('air');
    expect(canTargetActor(world, aa, heli)).toBe(true);
    expect(canTargetActor(world, sam, jet)).toBe(true);
    expect(canTargetActor(world, rocket, heli)).toBe(true);
    expect(canTargetActor(world, massif, jet)).toBe(true);
    expect(canTargetActor(world, tank, heli)).toBe(false);
    expect(canTargetActor(world, aa, massif)).toBe(false);
    expect(canTargetActor(world, sam, tank)).toBe(false);
  });

  it('an AA gun and a SAM site hold fire on landed aircraft and open up once they take off', () => {
    const world = newWorld();
    place(world, 'power_plant', 1, 1, 0);
    const aa = place(world, 'aa_gun', 14, 8, 0);
    const sam = place(world, 'sam_site', 30, 8, 1);
    const enemyHeli = spawn(world, 'attack_heli_east', 16, 9, 1, 'guard');
    const ownHeli = spawn(world, 'attack_heli_west', 28, 9, 0, 'guard');
    expect(enemyHeli.pos!.height).toBe(0);
    let events = run(world, 120);
    expect(firedBy(events, aa.id)).toEqual([]);
    expect(firedBy(events, sam.id)).toEqual([]);
    expect(canTargetActor(world, aa, enemyHeli)).toBe(false);
    command(world, 1, { t: 'move', ids: [enemyHeli.id], cell: cellAt(world.state.map, 18, 10) });
    command(world, 0, { t: 'move', ids: [ownHeli.id], cell: cellAt(world.state.map, 27, 10) });
    // Heights at the end of each tick: a shot on tick t was aimed at the height left by tick t - 1.
    const heights = new Map<number, number>([[world.state.tick - 1, enemyHeli.pos!.height]]);
    const ownHeights = new Map<number, number>([[world.state.tick - 1, ownHeli.pos!.height]]);
    events = run(world, 150, () => {
      heights.set(world.state.tick - 1, enemyHeli.pos!.height);
      ownHeights.set(world.state.tick - 1, ownHeli.pos!.height);
    });
    const aaShots = firedBy(events, aa.id);
    const samShots = firedBy(events, sam.id);
    expect(aaShots.length).toBeGreaterThan(0);
    expect(samShots.length).toBeGreaterThan(0);
    expect(aaShots.every((e) => e.target === enemyHeli.id)).toBe(true);
    expect(samShots.every((e) => e.target === ownHeli.id)).toBe(true);
    // Every shot went at an aircraft already off the ground.
    for (const e of aaShots) expect(heights.get(e.tick - 1), `AA shot on tick ${e.tick}`).toBeGreaterThan(0);
    for (const e of samShots) expect(ownHeights.get(e.tick - 1), `SAM shot on tick ${e.tick}`).toBeGreaterThan(0);
  });

  it('a gunship shot down in the air drops a parachuting pilot most of the time; a transport crew does not', () => {
    const world = newWorld();
    const pilots: SimEventOf<'survivorSpawned'>[] = [];
    for (let i = 0; i < 10; i++) {
      const heli = spawn(world, 'attack_heli_west', 4 + i * 3, 6, 0, 'sleep');
      heli.pos!.height = 256;
      command(world, 0, { t: 'damage', id: heli.id, amount: 5000, warhead: 'armor_piercing' });
      pilots.push(...of(run(world, 40), 'survivorSpawned'));
    }
    expect(pilots.length).toBeGreaterThanOrEqual(6);
    for (const e of pilots) {
      expect(e.parachute).toBe(true);
      expect(getActor(world.state, e.id)?.defId).toBe('rifle_infantry');
    }
    const tran = spawn(world, 'transport_heli', 20, 16, 0, 'sleep');
    tran.pos!.height = 256;
    command(world, 0, { t: 'damage', id: tran.id, amount: 5000, warhead: 'armor_piercing' });
    expect(of(run(world, 40), 'survivorSpawned')).toEqual([]);
  });
});

describe('transport helicopter (card 801)', () => {
  function loadedScene(): { world: World; tran: Actor; rifles: Actor[] } {
    const world = newWorld();
    const tran = spawn(world, 'transport_heli', 12, 10, 0, 'guard');
    const rifles = [0, 1, 2, 3, 4, 5].map((i) => spawn(world, 'rifle_infantry', 4 + (i % 3), 8 + (i >> 1), 0, 'guard'));
    return { world, tran, rifles };
  }

  it('is buildable at the helipad at a high tech level (card 4)', () => {
    const world = newWorld(rules, 5000);
    place(world, 'helipad', 6, 6, 0);
    expect(buildCheck(world.state, world.rules, world.state.players[0]!, 'transport_heli')).toBe('ok');
    world.state.players[0]!.techLevel = 10;
    expect(buildCheck(world.state, world.rules, world.state.players[0]!, 'transport_heli')).toBe('techLevel');
  });

  it('loads five infantry while landed (a sixth finds no room), flies, lands, and lets them out in boarding order', () => {
    const { world, tran, rifles } = loadedScene();
    command(world, 0, { t: 'enter', ids: rifles.map((r) => r.id), target: tran.id });
    const events: SimEvent[] = [];
    runUntil(world, () => tran.cargo!.length === 5 && rifles.every((r) => r.mission!.kind !== MISSION.enter), 600, events);
    const boarded = of(events, 'boarded');
    expect(boarded).toHaveLength(5);
    expect(tran.cargo).toEqual(boarded.map((e) => e.id));
    const left = rifles.filter((r) => !tran.cargo!.includes(r.id));
    expect(left).toHaveLength(1);
    expect(left[0]!.pos).toBeDefined();
    for (const id of tran.cargo!) {
      const r = getActor(world.state, id)!;
      expect(r.pos).toBeUndefined();
      expect(r.carrier).toBe(tran.id);
      expect([...world.state.infantrySpots].includes(id)).toBe(false);
      expect(world.state.buckets.flat()).not.toContain(id);
    }
    // Flown across the map: it sets down where it was sent (a transport lands rather than hover).
    command(world, 0, { t: 'move', ids: [tran.id], cell: cellAt(world.state.map, 36, 14) });
    run(world, 1);
    expect(tran.air!.state).toBe(AIR_STATE.takingOff);
    runUntil(world, () => tran.air!.state === AIR_STATE.landed, 600);
    expect(tran.pos!.cell).toBe(cellAt(world.state.map, 36, 14));
    const order = [...tran.cargo!];
    command(world, 0, { t: 'unload', ids: [tran.id] });
    const out: SimEvent[] = [];
    runUntil(world, () => tran.cargo!.length === 0 && tran.air!.task === AIR_TASK.idle, 200, out);
    const unloaded = of(out, 'unloaded');
    expect(unloaded.map((e) => e.id)).toEqual(order);
    expect(gaps(unloaded.map((e) => e.tick))).toEqual([K.transportUnloadTicks, K.transportUnloadTicks, K.transportUnloadTicks, K.transportUnloadTicks]);
    for (const e of unloaded) {
      const r = getActor(world.state, e.id)!;
      expect(r.carrier).toBeUndefined();
      expect(r.pos!.cell).toBe(e.cell);
      expect(r.mission!.kind).toBe(MISSION.guard);
      expect(Math.abs((e.cell % 48) - 36)).toBeLessThanOrEqual(2);
    }
    expect(tran.mission!.kind).toBe(MISSION.guard);
  });

  it('infantry wait beside a hovering transport and board once it lands', () => {
    const world = newWorld();
    const tran = spawn(world, 'transport_heli', 12, 10, 0, 'guard');
    command(world, 0, { t: 'move', ids: [tran.id], cell: cellAt(world.state.map, 12, 10) });
    run(world, 1);
    expect(tran.air!.state).toBe(AIR_STATE.takingOff);
    const rifle = spawn(world, 'rifle_infantry', 11, 10, 0, 'guard');
    command(world, 0, { t: 'enter', ids: [rifle.id], target: tran.id });
    run(world, CLIMB_TICKS);
    expect(rifle.carrier).toBeUndefined();
    runUntil(world, () => rifle.carrier === tran.id, 100);
    expect(tran.air!.state).toBe(AIR_STATE.landed);
  });

  it('passengers die with a transport shot down', () => {
    const { world, tran, rifles } = loadedScene();
    command(world, 0, { t: 'enter', ids: rifles.slice(0, 5).map((r) => r.id), target: tran.id });
    runUntil(world, () => tran.cargo!.length === 5, 600);
    const aboard = [...tran.cargo!];
    command(world, 0, { t: 'move', ids: [tran.id], cell: cellAt(world.state.map, 30, 10) });
    runUntil(world, () => tran.air!.state === AIR_STATE.flying, 40);
    command(world, 0, { t: 'damage', id: tran.id, amount: 5000, warhead: 'armor_piercing' });
    const events = run(world, 40);
    const destroyed = of(events, 'destroyed').map((e) => e.victim);
    expect(destroyed).toEqual([tran.id, ...aboard]);
    expect(of(events, 'survivorSpawned')).toEqual([]);
    for (const id of [tran.id, ...aboard]) expect(getActor(world.state, id)).toBeUndefined();
    expect(world.state.players[0]!.liveObjects).toBe(1);
  });
});

describe('determinism with aircraft (card 801)', () => {
  /** A jet raid in progress: a strike jet and a gunship attacking, a SAM site shooting back. */
  function raid(): World {
    const world = newWorld(rules, 5000);
    place(world, 'power_plant', 1, 1, 0);
    place(world, 'power_plant', 1, 20, 1);
    const pad = place(world, 'helipad', 6, 4, 0);
    const field = place(world, 'airfield', 6, 16, 1);
    const heli = deliverAircraft(world, 'attack_heli_west', 0, [pad])!;
    const jet = deliverAircraft(world, 'fighter_heavy', 1, [field])!;
    const sam = place(world, 'sam_site', 30, 6, 1);
    const plant = place(world, 'power_plant', 34, 14, 0);
    command(world, 0, { t: 'attack', ids: [heli.id], target: sam.id });
    command(world, 1, { t: 'attack', ids: [jet.id], target: plant.id });
    return world;
  }

  it('a world saved mid-flight and restored runs on to the same hashes', () => {
    const world = raid();
    runUntil(world, () => world.state.actors.some((a) => a.air?.state === AIR_STATE.flying) && world.state.actors.some((a) => a.projectile), 400);
    const text = JSON.stringify(serialize(world.state, rules));
    const restored = worldFromState(rules, deserialize(JSON.parse(text), rules));
    expect(hashWorldState(restored.state)).toBe(hashWorldState(world.state));
    expect(JSON.stringify(serialize(restored.state, rules))).toBe(text);
    for (let i = 0; i < 600; i++) {
      stepWorld(world);
      stepWorld(restored);
      expect(hashWorldState(restored.state), `tick ${world.state.tick}`).toBe(hashWorldState(world.state));
    }
  });

  it('a replayed air raid on a base gives the same hashes every time', () => {
    const shipped = defaultRules();
    const probe = playReplay({ map: 'dev-flat', seed: 0x1996, rulesHash: shipped.hash, ticks: 0, hashEvery: 30, commands: [], hashes: [] }, compiledMapJson('dev-flat'), shipped).world;
    const map = probe.state.map;
    const at = (x: number, y: number): number => cellAt(map, x, y);
    const c = (tick: number, player: number, cmd: Command): Replay['commands'][number] => ({ tick, player, cmd });
    const own = probe.state.players[0]!.faction === 'concord' ? 0 : 1;
    const foe = 1 - own;
    const commands: Replay['commands'] = [
      c(0, own, { t: 'spawn', def: 'power_plant', owner: own, cell: at(2, 8) }),
      c(0, own, { t: 'spawn', def: 'helipad', owner: own, cell: at(2, 11) }),
      c(0, own, { t: 'spawn', def: 'attack_heli_west', owner: own, cell: at(9, 9) }),
      c(0, own, { t: 'spawn', def: 'attack_heli_west', owner: own, cell: at(10, 9) }),
      c(0, foe, { t: 'spawn', def: 'power_plant', owner: foe, cell: at(22, 26) }),
      c(0, foe, { t: 'spawn', def: 'sam_site', owner: foe, cell: at(20, 21) }),
      c(0, foe, { t: 'spawn', def: 'airfield', owner: foe, cell: at(17, 28) }),
      c(0, foe, { t: 'spawn', def: 'fighter_heavy', owner: foe, cell: at(24, 18) }),
      c(0, foe, { t: 'spawn', def: 'heavy_tank', owner: foe, cell: at(23, 24) }),
      c(2, own, { t: 'attack', ids: [3, 4], target: 5 }),
      c(2, foe, { t: 'attack', ids: [8], target: 2 }),
    ];
    const replay: Replay = { description: 'card 801 air raid', map: 'dev-flat', seed: 0x1996, rulesHash: shipped.hash, ticks: 1500, hashEvery: 30, commands, hashes: [] };
    // The scenario really is an air raid: every spawn took.
    const setup = playReplay({ ...replay, ticks: 1 }, compiledMapJson('dev-flat'), shipped).world;
    expect(setup.state.actors.map((a) => a.defId)).toEqual(commands.filter((x) => x.cmd.t === 'spawn').map((x) => (x.cmd as { def: string }).def));
    const first = playReplay(replay, compiledMapJson('dev-flat'), shipped);
    const second = playReplay({ ...replay, hashes: first.hashes }, compiledMapJson('dev-flat'), shipped);
    expect(second.divergence).toBeNull();
    expect(second.hashes).toEqual(first.hashes);
    expect(first.hashes).toHaveLength(50);
    expect(new Set(first.hashes).size).toBeGreaterThan(40);
    const damaged = first.world.state.actors.some((a) => a.health && a.health.hp < a.health.max);
    const lost = first.world.state.nextId - 1 > first.world.state.actors.length;
    expect(damaged || lost).toBe(true);
  });
});
