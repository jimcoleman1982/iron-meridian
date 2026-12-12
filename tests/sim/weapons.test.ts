import { describe, expect, it } from 'vitest';
import { cellCenterLepton, distance, facingDelta, iabs, idiv } from '../../src/core/fixed';
import { createRng } from '../../src/core/rng';
import type { Replay } from '../../src/game/replay';
import type { CommandInput, OrderableMission } from '../../src/sim/commands';
import { MISSION } from '../../src/sim/rules/schema';
import type { SimEvent, SimEventOf } from '../../src/sim/events';
import type { GameMap } from '../../src/sim/map/types';
import { defaultRules, type Rules } from '../../src/sim/rules/load';
import { scatterAim, scatterRadius } from '../../src/sim/systems/projectiles';
import { chooseWeapon, fireWeapon, isInaccurate } from '../../src/sim/systems/weapons';
import { stepWorld } from '../../src/sim/tick';
import type { Actor } from '../../src/sim/types';
import { createWorld, getActor, type World } from '../../src/sim/world';
import { rulesWithFlags } from '../helpers/debugRules';
import { playReplay, rulesHash } from '../helpers/golden';
import { cellAt, mapFromAscii } from '../helpers/mapFromAscii';

const rules = defaultRules();
const K = rules.constants;

const OPEN = `
  . . . . . . . . . . . . . . . .
  . . . . . . . . . . . . . . . .
  . . . . . . . . . . . . . . . .
  . . . . . . . . . . . . . . . .
  . . . . . . . . . . . . . . . .
  . . . . . . . . . . . . . . . .
  . . . . . . . . . . . . . . . .
  . . . . . . . . . . . . . . . .
  . . . . . . . . . . . . . . . .
  . . . . . . . . . . . . . . . .`;

function newWorld(r: Rules = rules, map: GameMap = mapFromAscii(OPEN)): World {
  return createWorld({
    rules: r,
    map,
    seed: 0x1996,
    players: [
      { faction: 'concord', credits: 0 },
      { faction: 'directorate', credits: 0 },
    ],
  });
}

/**
 * Spawns a unit through the command queue and runs the tick; returns it.
 * Targets that must not shoot back (card 303 gives every unit a Guard
 * mission) are spawned asleep.
 */
function spawn(world: World, def: string, x: number, y: number, owner = 0, facing = 64, mission?: OrderableMission): Actor {
  const id = world.state.nextId;
  world.enqueue({ tick: world.state.tick, player: owner, cmd: { t: 'spawn', def, owner, cell: cellAt(world.state.map, x, y), facing, ...(mission ? { mission } : {}) } });
  stepWorld(world);
  const a = getActor(world.state, id);
  if (!a) throw new Error(`could not spawn ${def}`);
  return a;
}

function attack(world: World, shooter: Actor, target: Actor): void {
  world.enqueue({ tick: world.state.tick, player: shooter.owner, cmd: { t: 'attack', ids: [shooter.id], target: target.id } });
}

function of<K extends SimEvent['kind']>(events: readonly SimEvent[], kind: K): SimEventOf<K>[] {
  return events.filter((e): e is SimEventOf<K> => e.kind === kind);
}

/** Runs ticks, collecting every event, until `stop` says so or the limit. */
function run(world: World, limit: number, stop: (events: readonly SimEvent[]) => boolean = () => false): SimEvent[] {
  const all: SimEvent[] = [];
  for (let t = 0; t < limit; t++) {
    const events = stepWorld(world);
    all.push(...events);
    if (stop(events)) break;
  }
  return all;
}

describe('firing at a stationary target', () => {
  it('a light tank kills a medium tank at range in the number of shots its weapon data gives', () => {
    const world = newWorld();
    const tank = spawn(world, 'light_tank', 2, 5);
    // Exactly 4 cells, the light cannon's full range.
    const target = spawn(world, 'medium_tank', 6, 5, 1, 64, 'sleep');
    const w = rules.weaponById.light_cannon!;
    expect(distance(target.pos!.x - tank.pos!.x, 0)).toBe(w.rangeLeptons);
    const perHit = idiv(w.damage * rules.warheadById[w.warhead]!.versus.heavy, 100);
    const shots = Math.ceil(target.health!.hp / perHit);
    expect(shots).toBe(16);
    attack(world, tank, target);
    const events = run(world, 2000, (e) => e.some((x) => x.kind === 'destroyed'));
    const fired = of(events, 'fired').filter((e) => e.id === tank.id);
    expect(fired).toHaveLength(shots);
    expect(of(events, 'damaged').every((e) => e.amount === perHit || e.amount < perHit)).toBe(true);
    expect(of(events, 'destroyed')).toEqual([expect.objectContaining({ victim: target.id, attacker: tank.id })]);
    // Shots fire on cooldown: the rate of fire apart.
    for (let i = 1; i < fired.length; i++) expect(fired[i]!.tick - fired[i - 1]!.tick).toBe(w.rof);
    // It never had to move, and the order ended with the target.
    expect(tank.pos!.cell).toBe(cellAt(world.state.map, 2, 5));
    stepWorld(world);
    expect(tank.mission).toMatchObject({ kind: MISSION.guard, target: 0, home: cellAt(world.state.map, 2, 5) });
  });

  it('a cannon shell is a projectile that flies; a machine gun hits the tick it fires', () => {
    const world = newWorld();
    const tank = spawn(world, 'light_tank', 2, 5);
    const jeep = spawn(world, 'ranger', 3, 7);
    const target = spawn(world, 'medium_tank', 5, 5, 1);
    attack(world, tank, target);
    attack(world, jeep, target);
    const events = run(world, 60, (e) => of(e, 'fired').length > 0 && of(e, 'impact').length > 0);
    const shot = of(events, 'fired').find((e) => e.id === tank.id);
    const burst = of(events, 'fired').find((e) => e.id === jeep.id);
    expect(burst?.projectile).toBe(0);
    if (shot) expect(getActor(world.state, shot.projectile)?.projectile).toBeDefined();
  });
});

describe('turret and body as two facings', () => {
  it('a unit without a turret does not fire until its body faces the target', () => {
    const world = newWorld();
    // Facing north; the target is due south.
    const apc = spawn(world, 'apc', 4, 2, 0, 0);
    const target = spawn(world, 'medium_tank', 4, 5, 1);
    attack(world, apc, target);
    const start = world.state.tick;
    let firstTick = -1;
    for (let t = 0; t < 100 && firstTick < 0; t++) {
      const events = stepWorld(world);
      if (of(events, 'fired').some((e) => e.id === apc.id)) {
        firstTick = world.state.tick - 1;
        expect(apc.facing).toBe(128);
      }
    }
    // A half turn at ROT 5 takes 26 ticks, the last one turning and firing.
    expect(firstTick - start).toBeGreaterThanOrEqual(Math.ceil(128 / rules.unitById.apc!.turnRate) - 1);
    expect(apc.pos!.cell).toBe(cellAt(world.state.map, 4, 2));
  });

  it('a turreted tank tracks the target with its turret at ROT + 1 while the body follows its path', () => {
    const world = newWorld();
    // Facing north, target far to the east: it drives east while the turret swings.
    const tank = spawn(world, 'light_tank', 1, 8, 0, 0);
    const target = spawn(world, 'medium_tank', 14, 1, 1);
    attack(world, tank, target);
    const rate = rules.unitById.light_tank!.turnRate + K.turretRotBonus;
    let prev = tank.turretFacing!;
    let split = false;
    for (let t = 0; t < 120; t++) {
      stepWorld(world);
      expect(iabs(facingDelta(prev, tank.turretFacing!))).toBeLessThanOrEqual(rate);
      prev = tank.turretFacing!;
      if (tank.mobile!.nextCell >= 0 && tank.turretFacing !== tank.facing) split = true;
    }
    expect(split).toBe(true);
  });

  it('an idle turret swings back to the body facing', () => {
    const world = newWorld();
    const tank = spawn(world, 'light_tank', 2, 5, 0, 64);
    tank.turretFacing = 0;
    run(world, 20);
    expect(tank.turretFacing).toBe(64);
  });
});

describe('scatter', () => {
  it('an artillery shell lands within its scatter radius of the aim point and never beyond', () => {
    const world = newWorld();
    const arty = spawn(world, 'artillery', 1, 5);
    const aim = { x: cellCenterLepton(7), y: cellCenterLepton(5) };
    const radius = scatterRadius(K, distance(aim.x - arty.pos!.x, aim.y - arty.pos!.y), true);
    expect(radius).toBe(32); // 6 cells: 1536 / 16 - 64
    world.enqueue({ tick: world.state.tick, player: 0, cmd: { t: 'attack', ids: [arty.id], cell: cellAt(world.state.map, 7, 5) } });
    const impacts = of(run(world, 30 * rules.weaponById.howitzer_shell!.rof), 'impact');
    expect(impacts.length).toBeGreaterThanOrEqual(25);
    const misses = impacts.map((e) => distance(e.x - aim.x, e.y - aim.y));
    expect(Math.max(...misses)).toBeLessThanOrEqual(radius);
    expect(misses.some((m) => m > 0)).toBe(true);
  });

  it('long range arcing shells scatter up to the 2 cell cap, straight shots up to 1 cell, along the line', () => {
    const rng = createRng(42);
    // 22 cells, the heavy naval gun's range.
    const far = 22 * 256;
    const r = scatterRadius(K, far, true);
    expect(r).toBe(idiv(far, 16) - 64);
    let max = 0;
    for (let i = 0; i < 2000; i++) {
      const p = scatterAim(rng, K, 0, 0, far, 0, true);
      const d = distance(p.x - far, p.y);
      expect(d).toBeLessThanOrEqual(r);
      max = Math.max(max, d);
    }
    expect(max).toBeGreaterThan(idiv(r * 9, 10));
    expect(scatterRadius(K, 40 * 256, false)).toBe(K.straightScatterMaxLeptons);
    for (let i = 0; i < 200; i++) expect(scatterAim(rng, K, 0, 0, far, 0, false).y).toBe(0);
  });

  it('firing while moving is less accurate than standing (statistical, seeded)', () => {
    const misses = (moving: boolean): number[] => {
      const world = newWorld();
      const tank = spawn(world, 'medium_tank', 2, 2);
      const target = spawn(world, 'heavy_tank', 9, 2, 1);
      if (moving) {
        world.enqueue({ tick: world.state.tick, player: 0, cmd: { t: 'move', ids: [tank.id], cell: cellAt(world.state.map, 2, 8) } });
        for (let t = 0; t < 40 && tank.mobile!.nextCell < 0; t++) stepWorld(world);
        expect(tank.mobile!.nextCell).toBeGreaterThanOrEqual(0);
      }
      const w = rules.weaponById.medium_cannon!;
      expect(isInaccurate(world, tank, w, target)).toBe(moving);
      const out: number[] = [];
      for (let i = 0; i < 400; i++) {
        const next = world.state.nextId;
        fireWeapon(world, tank, w, target, target.pos!.x, target.pos!.y);
        const p = getActor(world.state, next)!.projectile!;
        out.push(distance(p.tx - target.pos!.x, p.ty - target.pos!.y));
      }
      return out;
    };
    const standing = misses(false);
    const moving = misses(true);
    expect(standing.every((m) => m === 0)).toBe(true);
    const mean = moving.reduce((s, m) => s + m, 0) / moving.length;
    expect(mean).toBeGreaterThan(5);
    expect(Math.max(...moving)).toBeLessThanOrEqual(K.straightScatterMaxLeptons);
    // Same seed, same misses.
    expect(misses(true)).toEqual(moving);
  });
});

describe('homing and two-shooters', () => {
  it('a homing rocket turns to follow a moving target and hits it', () => {
    const world = newWorld();
    const soldier = spawn(world, 'rocket_infantry', 2, 1);
    const jeep = spawn(world, 'ranger', 6, 1, 1, 128);
    world.enqueue({ tick: world.state.tick, player: 1, cmd: { t: 'move', ids: [jeep.id], cell: cellAt(world.state.map, 6, 9) } });
    attack(world, soldier, jeep);
    const facings = new Set<number>();
    let rocket = 0;
    let hit = false;
    for (let t = 0; t < 200 && !hit; t++) {
      const events = stepWorld(world);
      const shot = of(events, 'fired').find((e) => e.id === soldier.id);
      if (shot && rocket === 0) {
        expect(shot.weapon).toBe('anti_tank_rocket');
        rocket = shot.projectile;
      }
      const r = rocket ? getActor(world.state, rocket) : undefined;
      if (r?.projectile) facings.add(r.facing!);
      if (of(events, 'damaged').some((e) => e.victim === jeep.id && e.attacker === soldier.id)) hit = true;
    }
    expect(rocket).toBeGreaterThan(0);
    expect(facings.size).toBeGreaterThan(2);
    expect(hit).toBe(true);
  });

  it('a two-shooter fires from alternate barrels: 3 ticks, then its rate of fire', () => {
    const world = newWorld();
    const tank = spawn(world, 'heavy_tank', 2, 5);
    const target = spawn(world, 'super_heavy_tank', 6, 5, 1);
    attack(world, tank, target);
    const fired = of(run(world, 400), 'fired').filter((e) => e.id === tank.id).slice(0, 4);
    expect(fired.map((e) => e.barrel)).toEqual([0, 1, 0, 1]);
    expect(fired[1]!.tick - fired[0]!.tick).toBe(K.twoShooterRearmTicks);
    expect(fired[2]!.tick - fired[1]!.tick).toBe(rules.weaponById.heavy_cannon!.rof);
    // Same barrel, same tip; the two barrels sit apart.
    expect([fired[2]!.x, fired[2]!.y]).toEqual([fired[0]!.x, fired[0]!.y]);
    expect([fired[3]!.x, fired[3]!.y]).toEqual([fired[1]!.x, fired[1]!.y]);
    expect([fired[0]!.x, fired[0]!.y]).not.toEqual([fired[1]!.x, fired[1]!.y]);
  });
});

describe('weapon choice (research/02 section 4.2)', () => {
  it('rocket infantry use the anti-tank rocket on ground targets and the anti-air rocket on flying ones', () => {
    const world = newWorld();
    const soldier = spawn(world, 'rocket_infantry', 2, 2);
    const heli = spawn(world, 'attack_heli_west', 5, 2, 1);
    expect(chooseWeapon(world, soldier, heli, 768)?.id).toBe('anti_tank_rocket');
    heli.pos!.height = 256;
    expect(chooseWeapon(world, soldier, heli, 768)?.id).toBe('anti_air_rocket');
  });

  it('the super heavy tank uses its missiles on infantry and its cannon on tanks; nothing for a cell it cannot hit', () => {
    const world = newWorld();
    const big = spawn(world, 'super_heavy_tank', 2, 2);
    const rifle = spawn(world, 'rifle_infantry', 5, 2, 1);
    const tank = spawn(world, 'light_tank', 5, 4, 1);
    expect(chooseWeapon(world, big, rifle, 768)?.id).toBe('tusk_missiles');
    expect(chooseWeapon(world, big, tank, 768)?.id).toBe('super_heavy_cannon');
    const sam = spawn(world, 'rocket_infantry', 3, 7);
    expect(chooseWeapon(world, sam, undefined, 768)?.id).toBe('anti_tank_rocket');
  });

  it('a move order cancels an attack, and an attack on a target nothing can hurt is dropped', () => {
    const world = newWorld();
    const tank = spawn(world, 'light_tank', 2, 5);
    const target = spawn(world, 'medium_tank', 12, 5, 1);
    attack(world, tank, target);
    stepWorld(world);
    expect(tank.mission).toMatchObject({ kind: MISSION.attack, target: target.id });
    world.enqueue({ tick: world.state.tick, player: 0, cmd: { t: 'move', ids: [tank.id], cell: cellAt(world.state.map, 2, 8) } });
    stepWorld(world);
    expect(tank.mission).toMatchObject({ kind: MISSION.move, target: 0 });
    const heli = spawn(world, 'attack_heli_west', 5, 2, 1);
    heli.pos!.height = 256;
    attack(world, tank, heli);
    run(world, 2);
    expect(tank.mission!.kind).not.toBe(MISSION.attack);
    expect(tank.mission!.target).toBe(0);
  });
});

describe('minimum range (weaponMinRange flag)', () => {
  it('off (the original): artillery fires at a target two cells away', () => {
    const world = newWorld();
    const arty = spawn(world, 'artillery', 5, 5);
    const target = spawn(world, 'medium_tank', 7, 5, 1, 64, 'sleep');
    attack(world, arty, target);
    expect(of(run(world, 10), 'fired')).toHaveLength(1);
  });

  it('on: artillery refuses to fire inside 3 cells, backs off a cell, then fires', () => {
    const world = newWorld(rulesWithFlags({ weaponMinRange: true }));
    const arty = spawn(world, 'artillery', 5, 5);
    const target = spawn(world, 'medium_tank', 7, 5, 1, 64, 'sleep');
    const min = world.rules.weaponById.howitzer_shell!.minRangeLeptons;
    expect(min).toBe(768);
    attack(world, arty, target);
    const events = run(world, 400, (e) => e.some((x) => x.kind === 'fired'));
    const shot = of(events, 'fired')[0];
    expect(shot).toBeDefined();
    expect(arty.pos!.cell).toBe(cellAt(world.state.map, 4, 5));
    expect(distance(target.pos!.x - arty.pos!.x, target.pos!.y - arty.pos!.y)).toBeGreaterThanOrEqual(min);
  });
});

describe('replay of a 10-unit fight', () => {
  /** Five light tanks against five medium tanks on the dev map, east of the river, every unit ordered to attack its opposite number. */
  function fightReplay(): Replay {
    const map = { w: 32 };
    const commands: CommandInput[] = [];
    for (let i = 0; i < 5; i++) {
      commands.push({ tick: 0, player: 0, cmd: { t: 'spawn', def: 'light_tank', owner: 0, cell: (9 + i) * map.w + 17, facing: 64 } });
    }
    for (let i = 0; i < 5; i++) {
      commands.push({ tick: 0, player: 1, cmd: { t: 'spawn', def: 'medium_tank', owner: 1, cell: (9 + i) * map.w + 22, facing: 192 } });
    }
    for (let i = 0; i < 5; i++) {
      commands.push({ tick: 1, player: 0, cmd: { t: 'attack', ids: [1 + i], target: 6 + i } });
      commands.push({ tick: 1, player: 1, cmd: { t: 'attack', ids: [6 + i], target: 1 + i } });
    }
    return {
      description: 'card 302: five light tanks against five medium tanks',
      map: 'dev-flat',
      seed: 0x1996,
      rulesHash: rulesHash(),
      ticks: 900,
      hashEvery: 30,
      commands,
      hashes: [],
    };
  }

  it('plays out the same twice: identical hashes every 30 ticks, and units die', () => {
    const replay = fightReplay();
    const first = playReplay(replay);
    const recorded = { ...replay, hashes: first.hashes };
    const second = playReplay(recorded);
    expect(second.hashes).toEqual(first.hashes);
    expect(second.divergence).toBeNull();
    expect(first.hashes.length).toBe(30);
    // A real fight: some tanks died, so the outcome is not trivially equal.
    const tanks = second.world.state.actors.filter((a) => a.health);
    expect(tanks.length).toBeLessThan(10);
  });
});
