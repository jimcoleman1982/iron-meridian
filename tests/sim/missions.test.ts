/**
 * Card 303: targeting, missions and retaliation.
 */
import { describe, expect, it } from 'vitest';
import { cellCenterLepton, distance } from '../../src/core/fixed';
import type { Replay } from '../../src/game/replay';
import type { CommandInput, OrderableMission } from '../../src/sim/commands';
import type { SimEvent, SimEventOf } from '../../src/sim/events';
import { hashWorldState } from '../../src/sim/hash';
import { defaultRules } from '../../src/sim/rules/load';
import { MISSION } from '../../src/sim/rules/schema';
import { deserialize, serialize } from '../../src/sim/serialize';
import { createBuckets, rebuildBuckets } from '../../src/sim/spatial';
import { damageFor } from '../../src/sim/systems/damage';
import { onDamaged } from '../../src/sim/systems/missions';
import { canTarget } from '../../src/sim/systems/targeting';
import { stepWorld } from '../../src/sim/tick';
import type { Actor } from '../../src/sim/types';
import { createWorld, getActor, worldFromState, type World } from '../../src/sim/world';
import { rulesWithFlags } from '../helpers/debugRules';
import { playReplay, rulesHash } from '../helpers/golden';
import { cellAt, mapFromAscii } from '../helpers/mapFromAscii';

const rules = defaultRules();
const K = rules.constants;

const ROW = '. '.repeat(24);
const OPEN = Array.from({ length: 16 }, () => ROW).join('\n');

function newWorld(opts: { ai1?: boolean; r?: typeof rules } = {}): World {
  return createWorld({
    rules: opts.r ?? rules,
    map: mapFromAscii(OPEN),
    seed: 0x1996,
    players: [
      { faction: 'concord', credits: 0 },
      { faction: 'directorate', credits: 0, ai: opts.ai1 === true },
    ],
  });
}

/** Spawns a unit through the command queue and runs the tick; returns it. */
function spawn(world: World, def: string, x: number, y: number, owner = 0, mission?: OrderableMission, facing = 64): Actor {
  const id = world.state.nextId;
  world.enqueue({
    tick: world.state.tick,
    player: owner,
    cmd: { t: 'spawn', def, owner, cell: cellAt(world.state.map, x, y), facing, ...(mission ? { mission } : {}) },
  });
  stepWorld(world);
  const a = getActor(world.state, id);
  if (!a) throw new Error(`could not spawn ${def}`);
  return a;
}

function order(world: World, player: number, cmd: CommandInput['cmd']): void {
  world.enqueue({ tick: world.state.tick, player, cmd });
}

function of<K extends SimEvent['kind']>(events: readonly SimEvent[], kind: K): SimEventOf<K>[] {
  return events.filter((e): e is SimEventOf<K> => e.kind === kind);
}

function run(world: World, limit: number, stop: (events: readonly SimEvent[]) => boolean = () => false): SimEvent[] {
  const all: SimEvent[] = [];
  for (let t = 0; t < limit; t++) {
    const events = stepWorld(world);
    all.push(...events);
    if (stop(events)) break;
  }
  return all;
}

const alive = (world: World, a: Actor): boolean => getActor(world.state, a.id) !== undefined;

describe('canTarget, in one place', () => {
  it('special cases: dogs bite only infantry, spies only fall to dogs, medics only treat hurt friendly infantry', () => {
    const world = newWorld();
    const dog = spawn(world, 'attack_dog', 2, 2, 1, 'sleep');
    const rifle = spawn(world, 'rifle_infantry', 3, 2, 0, 'sleep');
    const tank = spawn(world, 'light_tank', 2, 4, 0, 'sleep');
    const spy = spawn(world, 'spy', 3, 3, 0, 'sleep');
    const enemyRifle = spawn(world, 'rifle_infantry', 4, 3, 1, 'sleep');
    const medic = spawn(world, 'medic', 4, 4, 0, 'sleep');
    const friend = spawn(world, 'rifle_infantry', 5, 4, 0, 'sleep');
    const heli = spawn(world, 'attack_heli_west', 6, 6, 1, 'sleep');
    const c = (a: Actor, b: Actor, forced = false): boolean => canTarget(world, a.id, b.id, forced);
    // Dogs: infantry only.
    expect(c(dog, rifle)).toBe(true);
    expect(c(dog, tank)).toBe(false);
    // Spies: only a dog targets one, unless the player forces fire.
    expect(c(dog, spy)).toBe(true);
    expect(c(enemyRifle, spy)).toBe(false);
    expect(c(enemyRifle, spy, true)).toBe(true);
    // Medics: only hurt friendly infantry.
    expect(c(medic, friend)).toBe(false);
    friend.health!.hp -= 10;
    expect(c(medic, friend)).toBe(true);
    expect(c(medic, enemyRifle)).toBe(false);
    expect(c(medic, tank)).toBe(false);
    // Allies only by force fire; never yourself.
    expect(c(tank, rifle)).toBe(false);
    expect(c(tank, rifle, true)).toBe(true);
    expect(c(tank, tank, true)).toBe(false);
    // Layers: a tank cannot hit a flying helicopter, a rocket soldier can.
    heli.pos!.height = 256;
    const rockets = spawn(world, 'rocket_infantry', 7, 7, 0, 'sleep');
    expect(c(tank, heli)).toBe(false);
    expect(c(rockets, heli)).toBe(true);
    // Unarmed units target nothing.
    const engineer = spawn(world, 'engineer', 8, 8, 0, 'sleep');
    expect(c(engineer, enemyRifle)).toBe(false);
    expect(canTarget(world, 999, rifle.id)).toBe(false);
  });
});

describe('Guard and Area Guard', () => {
  it('a guarding tank engages an enemy that walks into weapon range without leaving its post', () => {
    const world = newWorld();
    const tank = spawn(world, 'medium_tank', 4, 8);
    const home = tank.pos!.cell;
    const jeep = spawn(world, 'ranger', 16, 8, 1, 'sleep');
    // Out of range: nothing happens.
    expect(of(run(world, 60), 'fired')).toHaveLength(0);
    order(world, 1, { t: 'move', ids: [jeep.id], cell: cellAt(world.state.map, 8, 8) });
    const events = run(world, 900, (e) => e.some((x) => x.kind === 'destroyed'));
    const shots = of(events, 'fired').filter((e) => e.id === tank.id);
    expect(shots.length).toBeGreaterThan(0);
    expect(of(events, 'destroyed')[0]?.victim).toBe(jeep.id);
    expect(tank.pos!.cell).toBe(home);
    expect(tank.mission).toMatchObject({ kind: MISSION.guard, home });
  });

  it('scans are staggered: a unit looks only on ticks where tick + id is a multiple of its mission rate', () => {
    const world = newWorld();
    const tank = spawn(world, 'medium_tank', 4, 8);
    spawn(world, 'rifle_infantry', 6, 8, 1, 'sleep');
    const rate = rules.missions[MISSION.guard]!.scanTicks;
    expect(rate).toBe(45);
    let acquired = -1;
    for (let t = 0; t < 100 && acquired < 0; t++) {
      const tick = world.state.tick;
      stepWorld(world);
      if (tank.mission!.target !== 0) acquired = tick;
    }
    expect((acquired + tank.id) % rate).toBe(0);
  });

  it('Area Guard chases an enemy out of weapon range but inside its area, kills it, and walks back to its post', () => {
    const world = newWorld();
    const tank = spawn(world, 'medium_tank', 4, 8);
    const home = cellAt(world.state.map, 4, 8);
    order(world, 0, { t: 'mission', ids: [tank.id], mission: 'areaGuard' });
    // 7 cells: beyond the 4.75 cell cannon, inside twice that.
    const rifle = spawn(world, 'rifle_infantry', 11, 8, 1, 'sleep');
    let left = false;
    run(world, 900, () => {
      if (tank.pos!.cell !== home) left = true;
      return !alive(world, rifle);
    });
    expect(alive(world, rifle)).toBe(false);
    expect(left).toBe(true);
    run(world, 300, () => tank.pos!.cell === home && tank.mobile!.dest < 0);
    expect(tank.pos!.cell).toBe(home);
    expect(tank.mission).toMatchObject({ kind: MISSION.areaGuard, target: 0, home });
  });

  it('a guarding dog runs out to its guard range, bites, and returns to its post', () => {
    const world = newWorld();
    const dog = spawn(world, 'attack_dog', 4, 8, 1);
    const home = dog.pos!.cell;
    // 6 cells: past the bite, inside the dog's 7 cell guard range.
    const rifle = spawn(world, 'rifle_infantry', 10, 8, 0, 'sleep');
    run(world, 600, () => !alive(world, rifle));
    expect(alive(world, rifle)).toBe(false);
    run(world, 300, () => dog.pos!.cell === home && dog.mobile!.dest < 0);
    expect(dog.pos!.cell).toBe(home);
  });
});

describe('Hunt', () => {
  it('units on Hunt find an idle enemy squad across the map and destroy it', () => {
    const world = newWorld();
    const hunters = [spawn(world, 'medium_tank', 1, 1), spawn(world, 'medium_tank', 1, 3), spawn(world, 'light_tank', 2, 2)];
    const squad = [
      spawn(world, 'rifle_infantry', 21, 13, 1, 'sleep'),
      spawn(world, 'rifle_infantry', 21, 13, 1, 'sleep'),
      spawn(world, 'rifle_infantry', 22, 14, 1, 'sleep'),
      spawn(world, 'grenadier', 20, 14, 1, 'sleep'),
    ];
    // On Guard, nothing happens: they are far out of range.
    expect(of(run(world, 90), 'fired')).toHaveLength(0);
    order(world, 0, { t: 'mission', ids: hunters.map((h) => h.id), mission: 'hunt' });
    run(world, 3000, () => squad.every((s) => !alive(world, s)));
    expect(squad.filter((s) => alive(world, s))).toHaveLength(0);
    run(world, 2);
    // With nothing left to hunt they stay on Hunt, idle.
    expect(hunters.every((h) => h.mission!.kind === MISSION.hunt && h.mission!.target === 0)).toBe(true);
  });

  it('a hunter picks the nearest target unless a farther one is worth proportionally more', () => {
    const world = newWorld();
    const hunter = spawn(world, 'medium_tank', 2, 8);
    const near = spawn(world, 'rifle_infantry', 8, 8, 1, 'sleep');
    spawn(world, 'rifle_infantry', 14, 8, 1, 'sleep');
    order(world, 0, { t: 'mission', ids: [hunter.id], mission: 'hunt' });
    run(world, 20, () => hunter.mission!.target !== 0);
    expect(hunter.mission!.target).toBe(near.id);
    const world2 = newWorld();
    const hunter2 = spawn(world2, 'medium_tank', 2, 8);
    spawn(world2, 'rifle_infantry', 8, 8, 1, 'sleep');
    // A heavy tank (50 points) at twice the distance outweighs a rifleman (5 points).
    const big = spawn(world2, 'heavy_tank', 14, 8, 1, 'sleep');
    order(world2, 0, { t: 'mission', ids: [hunter2.id], mission: 'hunt' });
    run(world2, 20, () => hunter2.mission!.target !== 0);
    expect(hunter2.mission!.target).toBe(big.id);
  });
});

describe('retaliation', () => {
  /** An artillery piece shells a light tank from beyond the tank's range; the tank's owner decides what it does. */
  function shelled(ai: boolean, r = rules): { world: World; tank: Actor; arty: Actor; start: number } {
    const world = newWorld({ ai1: ai, r });
    const arty = spawn(world, 'artillery', 4, 8, 0, 'sleep');
    // 5.5 cells: inside the howitzer's 6, outside the light cannon's 4.
    const tank = spawn(world, 'light_tank', 9, 8, 1, undefined, 192);
    tank.mission!.home = tank.pos!.cell;
    const start = tank.pos!.cell;
    order(world, 0, { t: 'attack', ids: [arty.id], target: tank.id });
    return { world, tank, arty, start };
  }

  it('a human player unit does not chase an attacker out of range (playerReturnFire off)', () => {
    const { world, tank, start } = shelled(false);
    const events = run(world, 400);
    expect(of(events, 'damaged').some((e) => e.victim === tank.id)).toBe(true);
    expect(tank.pos!.cell).toBe(start);
    expect(of(events, 'fired').filter((e) => e.id === tank.id)).toHaveLength(0);
  });

  it('an AI unit drives to its attacker and fires back', () => {
    const { world, tank, arty, start } = shelled(true);
    const events = run(world, 400, (e) => e.some((x) => x.kind === 'fired' && x.id === tank.id));
    expect(tank.pos!.cell).not.toBe(start);
    expect(of(events, 'fired').some((e) => e.id === tank.id && e.target === arty.id)).toBe(true);
  });

  it('with playerReturnFire on, a human unit answers an attacker in range but still does not chase', () => {
    const r = rulesWithFlags({ playerReturnFire: true });
    const far = shelled(false, r);
    run(far.world, 300);
    expect(far.tank.pos!.cell).toBe(far.start);
    // In range: a rifleman shoots the light tank from 3 cells.
    const world = newWorld({ r });
    const tank = spawn(world, 'light_tank', 9, 8, 1, 'guard', 192);
    const rifle = spawn(world, 'rifle_infantry', 12, 8, 0, 'sleep');
    order(world, 0, { t: 'attack', ids: [rifle.id], target: tank.id });
    // Hit once: the tank answers at once, before any guard scan.
    run(world, 30, (e) => e.some((x) => x.kind === 'damaged' && x.victim === tank.id));
    expect(tank.mission!.target).toBe(rifle.id);
  });
});

describe('orders: force fire, stop, scatter', () => {
  it('force fire on the ground fires at that cell until told otherwise', () => {
    const world = newWorld();
    const tank = spawn(world, 'medium_tank', 4, 8);
    const cell = cellAt(world.state.map, 7, 8);
    order(world, 0, { t: 'attack', ids: [tank.id], cell });
    const impacts = of(run(world, 200), 'impact').filter((e) => e.source === tank.id);
    expect(impacts.length).toBeGreaterThanOrEqual(3);
    for (const e of impacts) expect(distance(e.x - cellCenterLepton(7), e.y - cellCenterLepton(8))).toBeLessThanOrEqual(K.straightScatterMaxLeptons);
    expect(tank.mission).toMatchObject({ kind: MISSION.attack, cell });
  });

  it('stop drops the target and the move: the unit guards where it stands', () => {
    const world = newWorld();
    const tank = spawn(world, 'medium_tank', 2, 8);
    const target = spawn(world, 'medium_tank', 20, 8, 1, 'sleep');
    order(world, 0, { t: 'attack', ids: [tank.id], target: target.id });
    run(world, 40);
    expect(tank.mobile!.dest).toBeGreaterThanOrEqual(0);
    order(world, 0, { t: 'stop', ids: [tank.id] });
    run(world, 30);
    expect(tank.mission).toMatchObject({ kind: MISSION.guard, target: 0, home: tank.pos!.cell });
    expect(tank.mobile!.dest).toBe(-1);
    const at = tank.pos!.cell;
    run(world, 60);
    expect(tank.pos!.cell).toBe(at);
  });

  it('scatter moves infantry out of their cell, each to a free neighbor', () => {
    const world = newWorld();
    const squad = [0, 1, 2, 3].map(() => spawn(world, 'rifle_infantry', 8, 8));
    const cell = cellAt(world.state.map, 8, 8);
    expect(squad.every((s) => s.pos!.cell === cell)).toBe(true);
    order(world, 0, { t: 'scatter', ids: squad.map((s) => s.id) });
    run(world, 120);
    for (const s of squad) {
      expect(s.pos!.cell).not.toBe(cell);
      const dx = (s.pos!.cell % 24) - 8;
      const dy = Math.floor(s.pos!.cell / 24) - 8;
      expect(Math.max(Math.abs(dx), Math.abs(dy))).toBe(1);
      expect(s.mission).toMatchObject({ kind: MISSION.guard, home: s.pos!.cell });
    }
  });

  it('a blast scatters idle AI infantry that cannot answer it; a human player\'s stay put (playerScatter off)', () => {
    for (const ai of [true, false]) {
      const world = newWorld({ ai1: ai });
      const engineer = spawn(world, 'engineer', 8, 8, 1);
      const start = engineer.pos!.cell;
      const nade = spawn(world, 'grenadier', 5, 8, 0, 'sleep');
      // A grenade on the next cell: the engineer takes splash, not a direct hit.
      order(world, 0, { t: 'attack', ids: [nade.id], cell: cellAt(world.state.map, 9, 8) });
      run(world, 60, (e) => e.some((x) => x.kind === 'damaged' && x.victim === engineer.id));
      // Back to sleep, or as a guard it would now finish the engineer off.
      order(world, 0, { t: 'mission', ids: [nade.id], mission: 'sleep' });
      run(world, 60);
      expect(alive(world, engineer)).toBe(true);
      expect(engineer.health!.hp).toBeLessThan(engineer.health!.max);
      if (ai) expect(engineer.pos!.cell).not.toBe(start);
      else expect(engineer.pos!.cell).toBe(start);
    }
  });
});

describe('infantry fear and prone', () => {
  it('a hit scares infantry: standing still it lies prone, then stands once the fear wears off', () => {
    const world = newWorld();
    const rifle = spawn(world, 'rifle_infantry', 8, 8, 1, 'sleep');
    const shooter = spawn(world, 'rifle_infantry', 10, 8, 0, 'sleep');
    onDamaged(world, rifle, shooter.id);
    expect(rifle.infantry!.fear).toBe(K.fearScared);
    stepWorld(world);
    expect(rifle.infantry!.prone).toBe(true);
    run(world, K.fearScared);
    expect(rifle.infantry!.prone).toBe(false);
    expect(rifle.infantry!.fear).toBe(0);
  });

  it('prone infantry take half damage from small arms (and every other hit)', () => {
    const world = newWorld();
    const rifle = spawn(world, 'rifle_infantry', 8, 8, 1, 'sleep');
    const w = rules.weaponById.rifle_carbine!;
    const standing = damageFor(world, rifle, w.damage, w.warhead, null, 0);
    rifle.infantry!.prone = true;
    const prone = damageFor(world, rifle, w.damage, w.warhead, null, 0);
    expect(standing).toBe(15);
    expect(prone).toBe(Math.floor(standing * K.proneDamagePercent / 100));
  });

  it('in a fire fight a rifleman goes prone after the first hit and takes half from the next one', () => {
    const world = newWorld();
    const victim = spawn(world, 'rifle_infantry', 8, 8, 1, 'sleep');
    const shooter = spawn(world, 'rifle_infantry', 10, 8, 0, 'sleep');
    order(world, 0, { t: 'attack', ids: [shooter.id], target: victim.id });
    const hits = of(run(world, 120, (e) => of(e, 'damaged').length > 0 && victim.health!.hp < 50 - 15), 'damaged').filter((e) => e.victim === victim.id);
    expect(hits.map((e) => e.amount).slice(0, 2)).toEqual([15, 7]);
  });

  it('a move order gets a prone soldier up and running at full speed', () => {
    const world = newWorld();
    const rifle = spawn(world, 'rifle_infantry', 8, 8);
    rifle.infantry!.fear = K.fearScared;
    stepWorld(world);
    expect(rifle.infantry!.prone).toBe(true);
    order(world, 0, { t: 'move', ids: [rifle.id], cell: cellAt(world.state.map, 14, 8) });
    stepWorld(world);
    expect(rifle.infantry!.prone).toBe(false);
  });
});

describe('spatial buckets', () => {
  it('stay equal to a rebuild from the actors through a running fight, and are rebuilt on load', () => {
    const world = newWorld({ ai1: true });
    for (let i = 0; i < 6; i++) spawn(world, i % 2 ? 'light_tank' : 'rifle_infantry', 2 + i, 3 + (i % 3), 0);
    for (let i = 0; i < 6; i++) spawn(world, i % 2 ? 'heavy_tank' : 'grenadier', 16 + i, 10 + (i % 3), 1, 'hunt');
    for (let t = 0; t < 600; t++) {
      stepWorld(world);
      if (t % 25 === 0) {
        const live = world.state.buckets.map((b) => [...b]);
        rebuildBuckets(world.state);
        expect(world.state.buckets).toEqual(live);
      }
    }
    const loaded = deserialize(JSON.parse(JSON.stringify(serialize(world.state, rules))), rules);
    expect(loaded.buckets).toEqual(world.state.buckets);
    expect(createBuckets(24, 16)).toHaveLength(3 * 2);
  });
});

describe('replay of a 20-unit fight', () => {
  /** Ten units a side on the dev map east of the river: player 0's on Guard, player 1's (AI) on Hunt. */
  function fightReplay(): Replay {
    const W = 32;
    const commands: CommandInput[] = [];
    const west = ['medium_tank', 'light_tank', 'rifle_infantry', 'rifle_infantry', 'rocket_infantry'];
    const east = ['heavy_tank', 'light_tank', 'grenadier', 'rifle_infantry', 'flamethrower_infantry'];
    for (let i = 0; i < 10; i++) {
      commands.push({ tick: 0, player: 0, cmd: { t: 'spawn', def: west[i % 5]!, owner: 0, cell: (8 + i) * W + 17 + (i % 2), facing: 64 } });
    }
    for (let i = 0; i < 10; i++) {
      commands.push({ tick: 0, player: 1, cmd: { t: 'spawn', def: east[i % 5]!, owner: 1, cell: (8 + i) * W + 27 + (i % 2), facing: 192, mission: 'hunt' } });
    }
    return {
      description: 'card 303: ten units on Guard against ten AI units on Hunt',
      map: 'dev-flat',
      seed: 0x1996,
      rulesHash: rulesHash(),
      ticks: 1500,
      hashEvery: 30,
      commands,
      hashes: [],
    };
  }

  it('plays out the same twice, and a save mid-fight continues with the same hashes', () => {
    const replay = fightReplay();
    const first = playReplay(replay);
    const second = playReplay({ ...replay, hashes: first.hashes });
    expect(second.hashes).toEqual(first.hashes);
    expect(second.divergence).toBeNull();
    const units = second.world.state.actors.filter((a) => !a.projectile);
    expect(units.length).toBeLessThan(20);
    // Both sides lost units: a real fight.
    expect(units.filter((a) => a.owner === 0).length).toBeLessThan(10);
    expect(units.filter((a) => a.owner === 1).length).toBeLessThan(10);

    const partial = playReplay({ ...replay, ticks: 600, hashes: first.hashes.slice(0, 20) });
    const resumed = worldFromState(rules, deserialize(JSON.parse(JSON.stringify(serialize(partial.world.state, rules))), rules));
    for (let t = 600; t < 1500; t++) {
      stepWorld(resumed);
      if ((t + 1) % 30 === 0) expect(hashWorldState(resumed.state), `tick ${t + 1}`).toBe(first.hashes[(t + 1) / 30 - 1]);
    }
  });
});
