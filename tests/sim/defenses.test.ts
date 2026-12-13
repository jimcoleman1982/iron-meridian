/**
 * Card 407: base defenses acquire targets and fire (research/03 section 5,
 * research/02 sections 4.1 and 4.2).
 */
import { describe, expect, it } from 'vitest';
import { distance, facingFromDelta } from '../../src/core/fixed';
import type { CommandInput, OrderableMission } from '../../src/sim/commands';
import type { SimEvent, SimEventOf } from '../../src/sim/events';
import { hashWorldState } from '../../src/sim/hash';
import { MISSION } from '../../src/sim/rules/schema';
import type { Rules } from '../../src/sim/rules/load';
import { deserialize, serialize } from '../../src/sim/serialize';
import { captureStructure } from '../../src/sim/systems/capture';
import { spawnStructure } from '../../src/sim/systems/structures';
import { canTargetActor, longestRange } from '../../src/sim/systems/targeting';
import { chooseWeapon, targetLayer } from '../../src/sim/systems/weapons';
import { stepWorld } from '../../src/sim/tick';
import type { Actor } from '../../src/sim/types';
import { createWorld, getActor, worldFromState, type World } from '../../src/sim/world';
import { debugRules } from '../helpers/debugRules';
import { cellAt, mapFromAscii } from '../helpers/mapFromAscii';

const rules = debugRules();
const PICTURE = Array.from({ length: 16 }, () => Array.from({ length: 32 }, () => '.').join(' ')).join('\n');
const SCAN = rules.missions[MISSION.guard]!.scanTicks;
const ARC_CHARGE = rules.weaponById['arc_zap']!.chargeTicks!;

function newWorld(r: Rules = rules): World {
  return createWorld({
    rules: r,
    map: mapFromAscii(PICTURE),
    seed: 0x1996,
    players: [
      { faction: 'concord', credits: 0 },
      { faction: 'directorate', credits: 0 },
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

function command(world: World, player: number, cmd: CommandInput['cmd']): void {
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

function of<K extends SimEvent['kind']>(events: readonly SimEvent[], kind: K): SimEventOf<K>[] {
  return events.filter((e): e is SimEventOf<K> => e.kind === kind);
}

const firedBy = (events: readonly SimEvent[], id: number): SimEventOf<'fired'>[] => of(events, 'fired').filter((e) => e.id === id);
const facingTo = (from: Actor, to: Actor): number => facingFromDelta(to.pos!.x - from.pos!.x, to.pos!.y - from.pos!.y);

describe('defense components (card 407)', () => {
  it('armed structures get a weapon, a Guard mission and, when turreted, a turret facing; others get nothing', () => {
    const world = newWorld();
    const pillbox = place(world, 'pillbox', 4, 4, 0);
    const turret = place(world, 'gun_turret', 8, 4, 0);
    const arc = place(world, 'arc_tower', 12, 4, 1);
    const plant = place(world, 'power_plant', 16, 4, 0);
    for (const d of [pillbox, turret, arc]) {
      expect(d.weapon).toEqual({ rearm: 0, barrel: 0, ammo: -1, reload: 0, setup: 0, charge: 0 });
      expect(d.mission).toMatchObject({ kind: MISSION.guard, target: 0, home: d.pos!.cell });
    }
    // Fixed defenses have no facing at all; the arc tower is fixed (the original coil has no turret).
    expect(pillbox.turretFacing).toBeUndefined();
    expect(arc.turretFacing).toBeUndefined();
    expect(pillbox.facing).toBeUndefined();
    expect(turret.turretFacing).toBe(0);
    expect(plant.weapon).toBeUndefined();
    expect(plant.mission).toBeUndefined();
    // Their weapons come from the structure def, and they sit in the spatial buckets.
    expect(longestRange(world, turret)).toBe(rules.weaponById['turret_cannon']!.rangeLeptons);
    expect(longestRange(world, arc)).toBe(rules.weaponById['arc_zap']!.rangeLeptons);
    for (const d of [pillbox, turret, arc, plant]) expect(world.state.buckets.flat()).toContain(d.id);
    expect(targetLayer(world, pillbox)).toBe('ground');
  });
});

describe('fixed and turreted defenses (card 407)', () => {
  it('a pillbox kills approaching infantry before it arrives', () => {
    const world = newWorld();
    const pillbox = place(world, 'pillbox', 5, 7, 0);
    const rifle = spawn(world, 'rifle_infantry', 28, 7, 1);
    command(world, 1, { t: 'move', ids: [rifle.id], cell: cellAt(world.state.map, 6, 7) });
    const events = run(world, 600);
    const shots = firedBy(events, pillbox.id);
    expect(shots.length).toBeGreaterThanOrEqual(2);
    expect(shots.every((e) => e.target === rifle.id && e.weapon === 'heavy_machine_gun')).toBe(true);
    expect(of(events, 'destroyed')).toEqual([expect.objectContaining({ victim: rifle.id, attacker: pillbox.id })]);
    expect(of(events, 'moveArrived').filter((e) => e.id === rifle.id)).toEqual([]);
    // It opened fire inside its 5-cell range and never moved or turned.
    expect(pillbox.turretFacing).toBeUndefined();
    expect(pillbox.mission!.target).toBe(0);
  });

  it('a gun turret turns to a tank before firing, then tracks it as it drives', () => {
    const world = newWorld();
    const turret = place(world, 'gun_turret', 5, 7, 0);
    const tank = spawn(world, 'medium_tank', 10, 7, 1);
    const rot = rules.structureById['gun_turret']!.turretRot!;
    let prev = turret.turretFacing!;
    let firstShot: SimEventOf<'fired'> | undefined;
    let facingAtShot = -1;
    run(world, 120, (events) => {
      const f = turret.turretFacing!;
      const step = Math.min((f - prev) & 255, (prev - f) & 255);
      expect(step).toBeLessThanOrEqual(rot);
      prev = f;
      const shot = firedBy(events, turret.id)[0];
      if (shot && !firstShot) {
        firstShot = shot;
        facingAtShot = f;
      }
    });
    expect(firstShot).toBeDefined();
    expect(firstShot!.target).toBe(tank.id);
    // Due east is 64; from north at 12 a tick it takes 6 ticks, and it fired only once lined up.
    expect(facingAtShot).toBe(facingTo(turret, tank));
    expect(facingAtShot).toBe(64);
    // The tank drives north-west, staying in range: the turret follows it and fires again from the new bearing.
    command(world, 1, { t: 'move', ids: [tank.id], cell: cellAt(world.state.map, 8, 3) });
    const later = run(world, 240);
    expect(of(later, 'moveArrived').some((e) => e.id === tank.id)).toBe(true);
    const shots = firedBy(later, turret.id);
    expect(shots.length).toBeGreaterThan(0);
    const want = facingTo(turret, tank);
    expect(want).not.toBe(64);
    expect(turret.turretFacing).toBe(want);
    expect(tank.health!.hp).toBeLessThan(tank.health!.max);
  });

  it('an AA gun and a SAM site ignore ground units but fire at a flying aircraft', () => {
    const world = newWorld();
    place(world, 'power_plant', 1, 1, 0);
    place(world, 'power_plant', 1, 11, 1);
    const aa = place(world, 'aa_gun', 6, 6, 0);
    const sam = place(world, 'sam_site', 20, 7, 1);
    const tank = spawn(world, 'medium_tank', 9, 7, 1);
    const enemyTank = spawn(world, 'medium_tank', 17, 7, 0);
    let events = run(world, 200);
    expect(firedBy(events, aa.id)).toEqual([]);
    expect(firedBy(events, sam.id)).toEqual([]);
    expect(aa.mission!.target).toBe(0);
    expect(canTargetActor(world, aa, tank)).toBe(false);
    expect(canTargetActor(world, sam, enemyTank)).toBe(false);
    // A flying helicopter for each side (card 801 will fly them; here it is lifted by hand).
    const heli = spawn(world, 'attack_heli_east', 9, 4, 1);
    const heli2 = spawn(world, 'attack_heli_west', 18, 5, 0);
    heli.pos!.height = 256;
    heli2.pos!.height = 256;
    expect(targetLayer(world, heli)).toBe('air');
    expect(chooseWeapon(world, aa, heli, 0)?.id).toBe('flak_cannon');
    events = run(world, 200);
    const aaShots = firedBy(events, aa.id);
    expect(aaShots.length).toBeGreaterThan(2);
    expect(aaShots.every((e) => e.target === heli.id)).toBe(true);
    // The AA gun's two equal weapons make it a two-shooter: barrels alternate.
    expect(new Set(aaShots.map((e) => e.barrel))).toEqual(new Set([0, 1]));
    const samShots = firedBy(events, sam.id);
    expect(samShots.length).toBeGreaterThan(0);
    expect(samShots.every((e) => e.target === heli2.id)).toBe(true);
  });
});

describe('the arc tower (card 407)', () => {
  function arcScene(): { world: World; arc: Actor; tank: Actor; plants: Actor[] } {
    const world = newWorld();
    const plants = [place(world, 'power_plant', 1, 1, 1), place(world, 'power_plant', 1, 5, 1)];
    const arc = place(world, 'arc_tower', 8, 6, 1);
    // At the edge of the 8.5-cell range, already facing east so it can drive off at once.
    const tank = spawn(world, 'medium_tank', 16, 9, 0, 'sleep', 64);
    return { world, arc, tank, plants };
  }

  it('charges for its charge time, announcing it, then fires; the next charge waits for the rearm', () => {
    const { world, arc, tank } = arcScene();
    let start = -1;
    let charges: number[] = [];
    const events = run(world, 400, (ev) => {
      const c = of(ev, 'arcCharging')[0];
      if (c && start < 0) {
        start = c.tick;
        expect(c).toEqual({ kind: 'arcCharging', tick: c.tick, id: arc.id, owner: 1, weapon: 'arc_zap', target: tank.id, ticks: ARC_CHARGE });
      }
      if (start >= 0 && charges.length < ARC_CHARGE) charges.push(arc.weapon!.charge!);
    });
    expect(start).toBeGreaterThanOrEqual(0);
    const shots = firedBy(events, arc.id);
    expect(shots.length).toBeGreaterThanOrEqual(2);
    // Fires on the charge's last tick, ARC_CHARGE ticks counting the first.
    expect(shots[0]!.tick).toBe(start + ARC_CHARGE - 1);
    expect(firedBy(events.filter((e) => e.tick < shots[0]!.tick), arc.id)).toEqual([]);
    expect(charges.slice(0, ARC_CHARGE - 1)).toEqual(Array.from({ length: ARC_CHARGE - 1 }, (_, i) => i + 1));
    expect(charges[ARC_CHARGE - 1]).toBe(0);
    // One charge event per shot, and the second charge starts only after the rate of fire.
    const announced = of(events, 'arcCharging');
    expect(announced[1]!.tick).toBe(shots[0]!.tick + rules.weaponById['arc_zap']!.rof);
    expect(shots[1]!.tick).toBe(announced[1]!.tick + ARC_CHARGE - 1);
    // Super warhead: 100 a hit against heavy armor.
    expect(of(events, 'damaged').filter((e) => e.attacker === arc.id).map((e) => e.amount)).toEqual(shots.map(() => 100));
    charges = [];
  });

  it('a charge breaks off when the target leaves range, and starts over when it comes back', () => {
    const { world, arc, tank } = arcScene();
    let peak = 0;
    let events = run(world, 400, (ev) => {
      if (of(ev, 'arcCharging').length > 0 && tank.mission!.kind === MISSION.sleep) {
        // At the edge of range: drive off east mid-charge.
        command(world, 0, { t: 'move', ids: [tank.id], cell: cellAt(world.state.map, 30, 7) });
      }
      peak = Math.max(peak, arc.weapon!.charge ?? 0);
    });
    expect(of(events, 'arcCharging')).toHaveLength(1);
    expect(peak).toBeGreaterThan(0);
    expect(peak).toBeLessThan(ARC_CHARGE - 1);
    expect(firedBy(events, arc.id)).toEqual([]);
    expect(distance(tank.pos!.x - arc.pos!.x, tank.pos!.y - arc.pos!.y)).toBeGreaterThan(rules.weaponById['arc_zap']!.rangeLeptons);
    expect(tank.health!.hp).toBe(tank.health!.max);
    expect(arc.weapon!.charge).toBe(0);
    expect(arc.mission!.target).toBe(0);
    // Back in range: a fresh charge from 0, then the shot.
    command(world, 0, { t: 'move', ids: [tank.id], cell: cellAt(world.state.map, 13, 7) });
    events = run(world, 300);
    const again = of(events, 'arcCharging');
    expect(again.length).toBeGreaterThan(0);
    expect(firedBy(events, arc.id)[0]!.tick).toBe(again[0]!.tick + ARC_CHARGE - 1);
  });
});

describe('power and ownership (card 407)', () => {
  it('a powered defense stops when its plant dies and resumes when one is rebuilt; an unpowered one keeps firing', () => {
    const world = newWorld();
    const plants = [place(world, 'power_plant', 1, 1, 1), place(world, 'power_plant', 1, 5, 1)];
    const arc = place(world, 'arc_tower', 8, 6, 1);
    const flame = place(world, 'flame_tower', 8, 11, 1);
    const tank = spawn(world, 'heavy_tank', 14, 7, 0);
    const light = spawn(world, 'light_tank', 11, 11, 0);
    // 200 output against 170 drain: powered.
    let events = run(world, 300);
    expect(world.state.players[1]!.lowPower).toBe(false);
    expect(firedBy(events, arc.id).length).toBeGreaterThan(0);
    expect(firedBy(events, flame.id).length).toBeGreaterThan(0);
    command(world, 0, { t: 'damage', id: plants[0]!.id, amount: 5000, warhead: 'super' });
    run(world, 1);
    expect(world.state.players[1]!.lowPower).toBe(true);
    const tankHp = tank.health!.hp;
    events = run(world, 400);
    expect(firedBy(events, arc.id)).toEqual([]);
    expect(of(events, 'arcCharging')).toEqual([]);
    expect(arc.mission!.target).toBe(0);
    expect(arc.weapon!.charge).toBe(0);
    expect(arc.structure!.active).toBe(false);
    expect(tank.health!.hp).toBe(tankHp);
    // The flame tower needs no power.
    expect(firedBy(events, flame.id).length).toBeGreaterThan(0);
    expect(light.health!.hp).toBeLessThan(light.health!.max);
    // A new plant brings the house back up; the coil finds its target on its next scan and fires again.
    place(world, 'power_plant', 1, 9, 1);
    events = run(world, SCAN + ARC_CHARGE + 2);
    expect(world.state.players[1]!.lowPower).toBe(false);
    expect(of(events, 'arcCharging').length).toBe(1);
    expect(firedBy(events, arc.id).length).toBe(1);
    expect(tank.health!.hp).toBe(tankHp - 100);
  });

  it('a captured defense fires for its new owner and drops its old target', () => {
    const world = newWorld();
    const pillbox = place(world, 'pillbox', 8, 7, 0);
    const enemy = spawn(world, 'medium_tank', 11, 7, 1);
    const friend = spawn(world, 'medium_tank', 8, 10, 0);
    const engineer = spawn(world, 'engineer', 20, 12, 1);
    let events = run(world, SCAN + 5);
    expect(pillbox.mission!.target).toBe(enemy.id);
    expect(firedBy(events, pillbox.id).every((e) => e.target === enemy.id)).toBe(true);
    captureStructure(world, pillbox, 1, engineer);
    expect(pillbox.owner).toBe(1);
    events = run(world, SCAN + 60);
    const shots = firedBy(events, pillbox.id);
    expect(shots.length).toBeGreaterThan(0);
    expect(shots.every((e) => e.target === friend.id)).toBe(true);
    expect(pillbox.mission!.target).toBe(friend.id);
    expect(friend.health!.hp).toBeLessThan(friend.health!.max);
  });

  it('picks the closest target weighted by its value (research/02 section 4.1)', () => {
    const world = newWorld();
    const tower = place(world, 'flame_tower', 8, 7, 1);
    const rifle = spawn(world, 'rifle_infantry', 9, 7, 0);
    const tank = spawn(world, 'light_tank', 8, 10, 0);
    // Rifleman: 5 points, 1 cell; light tank: 30 points, 3 cells. 2 x 30 / 4 beats 2 x 5 / 2.
    for (let i = 0; i < SCAN + 1 && tower.mission!.target === 0; i++) stepWorld(world);
    expect(tower.mission!.target).toBe(tank.id);
    expect(rifle.dead).toBeUndefined();
  });

  it('an AI defense hit by an attacker in range turns on it', () => {
    const world = createWorld({
      rules,
      map: mapFromAscii(PICTURE),
      seed: 0x1996,
      players: [
        { faction: 'concord', credits: 0 },
        { faction: 'directorate', credits: 0, ai: true },
      ],
    });
    const pillbox = place(world, 'pillbox', 8, 7, 1);
    const near = spawn(world, 'rifle_infantry', 9, 7, 0);
    const shooter = spawn(world, 'rifle_infantry', 8, 11, 0);
    for (let i = 0; i < SCAN + 1 && pillbox.mission!.target === 0; i++) stepWorld(world);
    expect(pillbox.mission!.target).toBe(near.id);
    command(world, 0, { t: 'damage', id: pillbox.id, amount: 10, warhead: 'super', source: shooter.id });
    stepWorld(world);
    expect(pillbox.mission!.target).toBe(shooter.id);
    // An attacker out of range is not answered: it cannot chase.
    const far = spawn(world, 'light_tank', 20, 7, 0);
    command(world, 0, { t: 'damage', id: pillbox.id, amount: 10, warhead: 'super', source: far.id });
    stepWorld(world);
    expect(pillbox.mission!.target).not.toBe(far.id);
  });
});

describe('determinism and saves (card 407)', () => {
  /** Two bases with every kind of defense, and an assault on each from the command log alone. */
  function assault(): { world: World; hashes: number[]; events: SimEvent[] } {
    const world = newWorld();
    const map = world.state.map;
    const at = (x: number, y: number): number => cellAt(map, x, y);
    const cmds: CommandInput[] = [
      { tick: 0, player: 0, cmd: { t: 'spawn', def: 'power_plant', owner: 0, cell: at(1, 1) } },
      { tick: 0, player: 0, cmd: { t: 'spawn', def: 'pillbox', owner: 0, cell: at(6, 4) } },
      { tick: 0, player: 0, cmd: { t: 'spawn', def: 'gun_turret', owner: 0, cell: at(6, 8) } },
      { tick: 0, player: 0, cmd: { t: 'spawn', def: 'aa_gun', owner: 0, cell: at(4, 10) } },
      { tick: 0, player: 1, cmd: { t: 'spawn', def: 'power_plant', owner: 1, cell: at(28, 1) } },
      { tick: 0, player: 1, cmd: { t: 'spawn', def: 'power_plant', owner: 1, cell: at(28, 5) } },
      { tick: 0, player: 1, cmd: { t: 'spawn', def: 'arc_tower', owner: 1, cell: at(24, 6) } },
      { tick: 0, player: 1, cmd: { t: 'spawn', def: 'flame_tower', owner: 1, cell: at(24, 10) } },
    ];
    for (let i = 0; i < 4; i++) {
      cmds.push({ tick: 1, player: 1, cmd: { t: 'spawn', def: i < 2 ? 'heavy_tank' : 'rifle_infantry', owner: 1, cell: at(16, 4 + i * 2) } });
      cmds.push({ tick: 1, player: 0, cmd: { t: 'spawn', def: i < 2 ? 'medium_tank' : 'rifle_infantry', owner: 0, cell: at(14, 5 + i * 2) } });
    }
    for (const c of cmds) world.enqueue(c);
    const events: SimEvent[] = [...stepWorld(world)];
    events.push(...stepWorld(world));
    const ids = (owner: number) => world.state.actors.filter((a) => a.owner === owner && !a.structure).map((a) => a.id);
    world.enqueue({ tick: 2, player: 1, cmd: { t: 'move', ids: ids(1), cell: at(8, 6) } });
    world.enqueue({ tick: 2, player: 0, cmd: { t: 'move', ids: ids(0), cell: at(22, 8) } });
    world.enqueue({ tick: 400, player: 1, cmd: { t: 'mission', ids: ids(1), mission: 'hunt' } });
    const hashes: number[] = [];
    for (let i = 0; i < 900; i++) {
      events.push(...stepWorld(world));
      if (world.state.tick % 30 === 0) hashes.push(hashWorldState(world.state));
    }
    return { world, hashes, events };
  }

  it('a base assault replays to the same hashes, with every defense firing', () => {
    const a = assault();
    const b = assault();
    expect(b.hashes).toEqual(a.hashes);
    const defOf = new Map<number, string>();
    for (const e of of(a.events, 'structurePlaced')) defOf.set(e.id, e.defId);
    for (const e of of(a.events, 'spawned')) defOf.set(e.id, e.defId);
    const shooters = new Set(of(a.events, 'fired').map((e) => defOf.get(e.id) ?? getActor(a.world.state, e.id)?.defId ?? 'gone'));
    for (const def of ['pillbox', 'gun_turret', 'arc_tower', 'flame_tower']) expect(shooters, def).toContain(def);
    expect(of(a.events, 'arcCharging').length).toBeGreaterThan(0);
    expect(of(a.events, 'destroyed').length).toBeGreaterThan(2);
  });

  it('a save taken mid-charge restores the charge and plays on identically', () => {
    const world = newWorld();
    place(world, 'power_plant', 1, 1, 1);
    place(world, 'power_plant', 1, 5, 1);
    const arc = place(world, 'arc_tower', 8, 6, 1);
    const turret = place(world, 'gun_turret', 8, 12, 1);
    spawn(world, 'medium_tank', 14, 7, 0);
    spawn(world, 'medium_tank', 12, 13, 0);
    for (let i = 0; i < 400 && (arc.weapon!.charge ?? 0) < 6; i++) stepWorld(world);
    expect(arc.weapon!.charge).toBe(6);
    const blob = JSON.parse(JSON.stringify(serialize(world.state, rules))) as unknown;
    const loaded = worldFromState(rules, deserialize(blob, rules));
    expect(hashWorldState(loaded.state)).toBe(hashWorldState(world.state));
    const arc2 = getActor(loaded.state, arc.id)!;
    expect(arc2.weapon).toEqual(arc.weapon);
    expect(arc2.mission).toEqual(arc.mission);
    expect(getActor(loaded.state, turret.id)!.turretFacing).toBe(turret.turretFacing);
    const ea = run(world, 200);
    const eb = run(loaded, 200);
    expect(firedBy(eb, arc.id).map((e) => e.tick)).toEqual(firedBy(ea, arc.id).map((e) => e.tick));
    expect(firedBy(ea, arc.id)[0]!.tick).toBe(world.state.tick - 200 + ARC_CHARGE - 7);
    expect(hashWorldState(loaded.state)).toBe(hashWorldState(world.state));
  });
});
