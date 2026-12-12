import { describe, expect, it } from 'vitest';
import { cellCenterLepton, FACING_EAST, FACING_WEST } from '../../src/core/fixed';
import { NO_ACTOR } from '../../src/core/ids';
import type { Replay } from '../../src/game/replay';
import { forceSpawnCommands } from '../../src/game/session';
import { ControlGroups, dropRemovedUnits, Selection } from '../../src/input/selection';
import type { CommandInput } from '../../src/sim/commands';
import { SimEventBus, type SimEvent, type SimEventOf } from '../../src/sim/events';
import { hashWorldState } from '../../src/sim/hash';
import { INFANTRY_SPOTS, SMUDGE } from '../../src/sim/map/cells';
import type { GameMap } from '../../src/sim/map/types';
import { deserialize, serialize } from '../../src/sim/serialize';
import { bucketOfCell } from '../../src/sim/spatial';
import { applyDamage } from '../../src/sim/systems/damage';
import { DEATH, deathKind, dyingPercent, killActor, maxSurvivors, SURVIVOR_DEF } from '../../src/sim/systems/death';
import { MISSION } from '../../src/sim/rules/schema';
import { stepWorld } from '../../src/sim/tick';
import type { Actor } from '../../src/sim/types';
import { addActor, createWorld, getActor, worldFromState, type World } from '../../src/sim/world';
import { playReplay, replayWorld, rulesHash } from '../helpers/golden';
import { debugRules } from '../helpers/debugRules';
import { cellAt, mapFromAscii } from '../helpers/mapFromAscii';

const rules = debugRules();
const K = rules.constants;

const OPEN = `
  . . . . . . . . . . . .
  . . . . . . . . . . . .
  . . . . . . . . . . . .
  . . . . . . . . . . . .
  . . . . . . . . . . . .
  . . . . . . . . . . . .`;

function newWorld(seed = 0x1996, map: GameMap = mapFromAscii(OPEN)): World {
  return createWorld({
    rules,
    map,
    seed,
    players: [
      { faction: 'concord', credits: 0 },
      { faction: 'directorate', credits: 0, ai: true },
    ],
  });
}

/** Spawns a unit through the command queue (Sleep, so it does nothing by itself) and runs the tick. */
function spawn(world: World, def: string, x: number, y: number, owner = 0): Actor {
  const before = world.state.nextId;
  world.enqueue({ tick: world.state.tick, player: owner, cmd: { t: 'spawn', def, owner, cell: cellAt(world.state.map, x, y), mission: 'sleep' } });
  stepWorld(world);
  const a = getActor(world.state, before);
  if (!a) throw new Error(`could not spawn ${def} at ${x},${y}`);
  return a;
}

function step(world: World, n: number): SimEvent[] {
  const out: SimEvent[] = [];
  for (let i = 0; i < n; i++) out.push(...stepWorld(world));
  return out;
}

function of<K extends SimEvent['kind']>(events: readonly SimEvent[], kind: K): SimEventOf<K>[] {
  return events.filter((e): e is SimEventOf<K> => e.kind === kind);
}

/** Places a structure actor by hand on its footprint (structures arrive with card 401), with its bib row smudged. */
function placeStructure(world: World, defId: string, x: number, y: number, owner: number): Actor {
  const def = rules.structureById[defId]!;
  const s = world.state;
  const w = s.map.w;
  const a = addActor(s, {
    defId,
    typeIndex: def.index,
    owner,
    pos: { x: cellCenterLepton(x), y: cellCenterLepton(y), cell: y * w + x, height: 0 },
    health: { hp: def.hp, max: def.hp },
  });
  def.footprint.cells.forEach((row, dy) => {
    for (let dx = 0; dx < row.length; dx++) if (row[dx] !== '.') s.buildingAt[(y + dy) * w + x + dx] = a.id;
  });
  if (def.footprint.bib) for (let dx = 0; dx < def.footprint.w; dx++) s.smudge[(y + def.footprint.h) * w + x + dx] = SMUDGE.bib;
  return a;
}

describe('death kinds', () => {
  it('infantry die by the killing warhead, vehicles by size, structures collapse', () => {
    const world = newWorld();
    const rifle = spawn(world, 'rifle_infantry', 1, 1);
    const light = spawn(world, 'light_tank', 3, 1);
    const big = spawn(world, 'super_heavy_tank', 5, 1);
    expect(deathKind(rules, rifle, 'small_arms')).toBe(DEATH.shot);
    expect(deathKind(rules, rifle, 'high_explosive')).toBe(DEATH.blast);
    expect(deathKind(rules, rifle, 'armor_piercing')).toBe(DEATH.flung);
    expect(deathKind(rules, rifle, 'fire')).toBe(DEATH.fire);
    expect(deathKind(rules, rifle, 'super')).toBe(DEATH.electro);
    expect(deathKind(rules, rifle, 'organic')).toBe(DEATH.instant);
    expect(deathKind(rules, rifle, null)).toBe(DEATH.shot);
    expect(deathKind(rules, light, 'armor_piercing')).toBe(DEATH.explosion);
    // Above 400 max HP: the big explosion.
    expect(deathKind(rules, big, 'armor_piercing')).toBe(DEATH.bigExplosion);
    const yard = placeStructure(world, 'power_plant', 8, 1, 1);
    expect(deathKind(rules, yard, 'high_explosive')).toBe(DEATH.collapse);
  });

  it('a kill starts a dying period with kind and progress, then the actor is removed', () => {
    const world = newWorld();
    const rifle = spawn(world, 'rifle_infantry', 1, 1, 1);
    world.events.length = 0;
    applyDamage(world, rifle.id, 500, 'fire', NO_ACTOR, 0);
    expect(rifle.dead).toBe(true);
    expect(rifle.health!.hp).toBe(0);
    expect(rifle.dying).toEqual({ kind: DEATH.fire, age: 0, ticks: K.infantryDyingTicks, killer: NO_ACTOR, crew: [] });
    expect(dyingPercent(rifle)).toBe(0);
    expect(world.events.map((e) => e.kind)).toEqual(['damaged', 'destroyed', 'unitLost']);
    step(world, 5);
    expect(dyingPercent(rifle)).toBe(Math.floor((5 * 100) / K.infantryDyingTicks));
    const events = step(world, K.infantryDyingTicks - 5);
    expect(of(events, 'removed')).toEqual([{ kind: 'removed', tick: world.state.tick - 1, id: rifle.id }]);
    expect(getActor(world.state, rifle.id)).toBeUndefined();
  });

  it('a crusher kill is a crushed death (the hook card 205 calls)', () => {
    const world = newWorld();
    const rifle = spawn(world, 'rifle_infantry', 1, 1, 1);
    const tank = spawn(world, 'light_tank', 3, 1, 0);
    killActor(world, rifle, tank.id, null, DEATH.crushed);
    expect(rifle.dying).toMatchObject({ kind: DEATH.crushed, killer: tank.id });
  });
});

describe('the dying', () => {
  it('are ignored by targeting, orders and damage, and a dead vehicle drops its claim on the next cell at once', () => {
    const world = newWorld();
    const s = world.state;
    const tank = spawn(world, 'light_tank', 1, 2, 1);
    const shooter = spawn(world, 'medium_tank', 4, 2, 0);
    world.enqueue({ tick: s.tick, player: 1, cmd: { t: 'move', ids: [tank.id], cell: cellAt(s.map, 1, 5) } });
    for (let i = 0; i < 60 && tank.mobile!.nextCell < 0; i++) stepWorld(world);
    const next = tank.mobile!.nextCell;
    expect(next).toBeGreaterThanOrEqual(0);
    applyDamage(world, tank.id, 5000, 'armor_piercing', shooter.id, 0);
    expect(s.vehicleAt[next]).toBe(NO_ACTOR);
    expect(s.vehicleAt[tank.pos!.cell]).toBe(tank.id);
    expect(tank.mobile).toMatchObject({ nextCell: -1, dest: -1, path: [] });
    // No more damage, no orders, no target.
    expect(applyDamage(world, tank.id, 50, 'armor_piercing', shooter.id, 0)).toBe(0);
    world.enqueue({ tick: s.tick, player: 1, cmd: { t: 'move', ids: [tank.id], cell: cellAt(s.map, 6, 5) } });
    world.enqueue({ tick: s.tick, player: 0, cmd: { t: 'attack', ids: [shooter.id], target: tank.id } });
    stepWorld(world);
    expect(tank.mobile!.dest).toBe(-1);
    expect(shooter.mission!.target).toBe(NO_ACTOR);
  });

  it('a dead unit vanishes from buckets, occupancy, spots, the actor list, selection and control groups', () => {
    const world = newWorld();
    const s = world.state;
    const rifle = spawn(world, 'rifle_infantry', 2, 2, 0);
    const tank = spawn(world, 'apc', 5, 2, 0);
    const keep = spawn(world, 'rifle_infantry', 2, 2, 0);
    const spot = rifle.pos!.cell * INFANTRY_SPOTS + rifle.pos!.spot!;
    const bus = new SimEventBus();
    const selection = new Selection();
    const groups = new ControlGroups();
    dropRemovedUnits(bus, selection, groups);
    selection.set([rifle.id, tank.id, keep.id]);
    groups.assign(3, [rifle.id, tank.id, keep.id]);
    applyDamage(world, rifle.id, 500, 'small_arms', null, 0);
    applyDamage(world, tank.id, 5000, 'armor_piercing', null, 0);
    // While dying they hold their cells but can no longer be picked.
    expect(s.infantrySpots[spot]).toBe(rifle.id);
    expect(s.vehicleAt[tank.pos!.cell]).toBe(tank.id);
    expect(groups.members(3, s)).toEqual([keep.id]);
    groups.assign(3, [rifle.id, tank.id, keep.id]);
    let removed = 0;
    for (let i = 0; i < 40 && removed < 2; i++) {
      const events = stepWorld(world);
      removed += of(events, 'removed').length;
      bus.publish(events);
    }
    expect(removed).toBe(2);
    for (const id of [rifle.id, tank.id]) {
      expect(getActor(s, id)).toBeUndefined();
      expect(s.buckets.some((b) => b.includes(id))).toBe(false);
      expect(s.vehicleAt.includes(id)).toBe(false);
      expect(s.infantrySpots.includes(id)).toBe(false);
      expect(selection.has(id)).toBe(false);
      expect(groups.groupOf(id)).toBe(-1);
    }
    expect(s.infantrySpots[spot]).toBe(NO_ACTOR);
    // The unhurt rifleman stays in all of them.
    expect(selection.ids).toEqual([keep.id]);
    expect(groups.groupOf(keep.id)).toBe(3);
    expect(s.buckets[bucketOfCell(s, keep.pos!.cell)]).toContain(keep.id);
    // An APC is not crewed: nobody climbs out.
    expect(s.actors.map((a) => a.id)).toEqual([keep.id]);
  });
});

describe('crew survivors', () => {
  /** One crewed light tank killed on a fresh world with this seed; returns the survivors that climbed out. */
  function killTank(seed: number, def = 'light_tank'): { survivors: Actor[]; events: SimEvent[]; tank: Actor } {
    const world = newWorld(seed);
    const tank = spawn(world, def, 5, 3, 1);
    applyDamage(world, tank.id, 5000, 'armor_piercing', null, 0);
    const events = step(world, K.vehicleDyingTicks);
    const survivors = of(events, 'survivorSpawned').map((e) => getActor(world.state, e.id)!);
    return { survivors, events, tank };
  }

  it('the crewed flags follow the original: every ground vehicle but the APC and the convoy truck', () => {
    const crewed = rules.units.filter((u) => u.kind === 'vehicle' && u.crewed).map((u) => u.id);
    expect(crewed).toContain('light_tank');
    expect(crewed).toContain('harvester');
    expect(crewed).not.toContain('apc');
    expect(crewed).not.toContain('supply_truck');
    expect(rules.units.filter((u) => u.kind === 'vehicle' && !u.crewed).map((u) => u.id).sort()).toEqual(['apc', 'supply_truck']);
  });

  it('a crewed vehicle lets one rifleman out about half the time over 200 seeded deaths', () => {
    let out = 0;
    for (let seed = 1; seed <= 200; seed++) {
      const { survivors, events, tank } = killTank(seed);
      expect(survivors.length).toBeLessThanOrEqual(1);
      const s = survivors[0];
      if (!s) continue;
      out++;
      expect(s.defId).toBe(SURVIVOR_DEF);
      expect(s.owner).toBe(1);
      // 5 to 50 percent of a rifleman's 50 HP.
      expect(s.health!.hp).toBeGreaterThanOrEqual(2);
      expect(s.health!.hp).toBeLessThanOrEqual(25);
      // It climbs out where the tank stood, after the tank is gone.
      expect(s.pos!.cell).toBe(tank.pos!.cell);
      const kinds = events.map((e) => e.kind);
      expect(kinds.indexOf('removed')).toBeLessThan(kinds.indexOf('survivorSpawned'));
      expect(of(events, 'survivorSpawned')[0]).toMatchObject({ from: tank.id, owner: 1 });
    }
    expect(out).toBeGreaterThan(70);
    expect(out).toBeLessThan(130);
  });

  it('survivors fill the vehicle cell first, then a free neighbor; an uncrewed vehicle has none', () => {
    const world = newWorld(3);
    const tank = spawn(world, 'light_tank', 5, 3, 1);
    const cell = tank.pos!.cell;
    applyDamage(world, tank.id, 5000, 'armor_piercing', null, 0);
    // Six survivors (more than one is never rolled for a vehicle) show where the overflow goes: five spots, then north.
    tank.dying!.crew = [20, 20, 20, 20, 20, 20];
    const events = step(world, K.vehicleDyingTicks);
    const out = of(events, 'survivorSpawned');
    expect(out.map((e) => e.cell)).toEqual([cell, cell, cell, cell, cell, cell - world.state.map.w]);
    expect(killTank(3, 'apc').survivors).toHaveLength(0);
  });
});

describe('death blasts (explodes)', () => {
  it('a flamethrower death burns the infantry around it; a rifleman death does not', () => {
    const world = newWorld();
    const flamer = spawn(world, 'flamethrower_infantry', 5, 2, 1);
    const near = spawn(world, 'rifle_infantry', 5, 2, 1);
    const next = spawn(world, 'rifle_infantry', 6, 2, 0);
    const far = spawn(world, 'rifle_infantry', 9, 2, 0);
    world.events.length = 0;
    applyDamage(world, flamer.id, 500, 'small_arms', null, 0);
    const hits = of(world.events, 'damaged').filter((e) => e.attacker === flamer.id);
    expect(hits.map((e) => e.victim).sort()).toEqual([near.id, next.id].sort());
    expect(near.health!.hp).toBeLessThan(50);
    expect(next.health!.hp).toBeLessThan(50);
    expect(far.health!.hp).toBe(50);

    const calm = newWorld();
    const rifle = spawn(calm, 'rifle_infantry', 5, 2, 1);
    const buddy = spawn(calm, 'rifle_infantry', 5, 2, 1);
    applyDamage(calm, rifle.id, 500, 'small_arms', null, 0);
    expect(buddy.health!.hp).toBe(50);
  });

  it('a grenadier death blast can chain into another grenadier', () => {
    const world = newWorld();
    const a = spawn(world, 'grenadier', 5, 2, 1);
    const b = spawn(world, 'grenadier', 5, 2, 1);
    b.health!.hp = 5;
    world.events.length = 0;
    applyDamage(world, a.id, 500, 'small_arms', null, 0);
    expect(b.dead).toBe(true);
    expect(of(world.events, 'destroyed').map((e) => e.victim)).toEqual([a.id, b.id]);
    expect(b.dying!.kind).toBe(DEATH.blast);
  });

  it('a barrel (a structure with explodes) bursts on death', () => {
    const world = newWorld();
    const barrel = placeStructure(world, 'barrel', 5, 2, 1);
    const rifle = spawn(world, 'rifle_infantry', 5, 3, 0);
    applyDamage(world, barrel.id, 500, 'small_arms', null, 0);
    expect(rifle.health!.hp).toBeLessThan(50);
  });
});

describe('building death (the path card 401 calls)', () => {
  it('scorches or craters every solid footprint cell, keeps the bib, frees the cells, lets survivors out to fight the killer', () => {
    const def = rules.structureById.power_plant!;
    let sawSurvivors = false;
    for (let seed = 1; seed <= 12; seed++) {
      const world = newWorld(seed);
      const s = world.state;
      const w = s.map.w;
      const killer = spawn(world, 'medium_tank', 9, 1, 1);
      const plant = placeStructure(world, 'power_plant', 3, 1, 0);
      const cells = [1 * w + 3, 1 * w + 4, 2 * w + 3, 2 * w + 4];
      const bib = [3 * w + 3, 3 * w + 4];
      world.events.length = 0;
      applyDamage(world, plant.id, 5000, 'high_explosive', killer.id, 0);
      expect(world.events.map((e) => e.kind)).toEqual(['damaged', 'destroyed', 'structureLost']);
      expect(plant.dying).toMatchObject({ kind: DEATH.collapse, ticks: K.structureDyingTicks, killer: killer.id });
      for (const c of cells) expect([SMUDGE.crater, SMUDGE.scorch]).toContain(s.smudge[c]);
      for (const c of bib) expect(s.smudge[c]).toBe(SMUDGE.bib);
      const crew = plant.dying!.crew.length;
      expect(crew).toBeLessThanOrEqual(maxSurvivors(rules, def));
      // Still standing while it burns.
      expect(s.buildingAt[cells[0]!]).toBe(plant.id);
      const events = step(world, K.structureDyingTicks);
      for (const c of cells) expect(s.buildingAt[c]).toBe(NO_ACTOR);
      for (const c of bib) expect(s.smudge[c]).toBe(SMUDGE.bib);
      const out = of(events, 'survivorSpawned');
      expect(out).toHaveLength(crew);
      for (const e of out) {
        expect(cells).toContain(e.cell);
        const a = getActor(s, e.id)!;
        expect(a.owner).toBe(0);
        expect(a.health!.hp).toBeGreaterThanOrEqual(K.survivorMinHp);
        expect(a.mission).toMatchObject({ kind: MISSION.attack, target: killer.id });
        sawSurvivors = true;
      }
    }
    expect(maxSurvivors(rules, def)).toBe(1);
    expect(sawSurvivors).toBe(true);
  });
});

describe('save mid-dying', () => {
  it('restores a death in progress and finishes it the same way, survivor included', () => {
    // Find a seed whose tank kill lets a survivor out.
    let seed = 1;
    for (; seed < 50; seed++) {
      const w = newWorld(seed);
      const t = spawn(w, 'medium_tank', 5, 3, 1);
      applyDamage(w, t.id, 5000, 'armor_piercing', null, 0);
      if (t.dying!.crew.length === 1) break;
    }
    const world = newWorld(seed);
    const tank = spawn(world, 'medium_tank', 5, 3, 1);
    spawn(world, 'rifle_infantry', 1, 1, 0);
    applyDamage(world, tank.id, 5000, 'armor_piercing', null, 0);
    step(world, 3);
    expect(tank.dying!.age).toBe(3);
    const restored = worldFromState(rules, deserialize(JSON.parse(JSON.stringify(serialize(world.state, rules))), rules));
    expect(getActor(restored.state, tank.id)?.dying).toEqual(tank.dying);
    const a: number[] = [];
    const b: number[] = [];
    let survivorsA = 0;
    let survivorsB = 0;
    for (let i = 0; i < K.vehicleDyingTicks + 5; i++) {
      survivorsA += of(stepWorld(world), 'survivorSpawned').length;
      survivorsB += of(stepWorld(restored), 'survivorSpawned').length;
      a.push(hashWorldState(world.state));
      b.push(hashWorldState(restored.state));
    }
    expect(b).toEqual(a);
    expect(survivorsA).toBe(1);
    expect(survivorsB).toBe(1);
    expect(getActor(restored.state, tank.id)).toBeUndefined();
  });
});

describe('two squads fight to the end', () => {
  const MAP = 'dev-flat';
  const SEED = 0x1996;
  /** West of the river on the dev map, eight cells apart. */
  const A = { x: 4, y: 19 };
  const B = { x: 12, y: 19 };

  /** Spawns both squads and sets every unit hunting; returns the command log. */
  function commands(): CommandInput[] {
    const probe = replayWorld(MAP, SEED);
    const w = probe.state.map.w;
    const squadA = forceSpawnCommands(
      probe,
      0,
      A.y * w + A.x,
      [
        { def: 'light_tank', count: 3 },
        { def: 'rifle_infantry', count: 5 },
        { def: 'flamethrower_infantry', count: 1 },
      ],
      FACING_EAST,
    );
    const squadB = forceSpawnCommands(
      probe,
      1,
      B.y * w + B.x,
      [
        { def: 'medium_tank', count: 2 },
        { def: 'rifle_infantry', count: 4 },
        { def: 'grenadier', count: 2 },
      ],
      FACING_WEST,
    );
    const log: CommandInput[] = [...squadA.map((cmd) => ({ tick: 0, player: 0, cmd })), ...squadB.map((cmd) => ({ tick: 0, player: 1, cmd }))];
    const idsA = squadA.map((_, i) => i + 1);
    const idsB = squadB.map((_, i) => squadA.length + i + 1);
    log.push({ tick: 1, player: 0, cmd: { t: 'mission', ids: idsA, mission: 'hunt' } });
    log.push({ tick: 1, player: 1, cmd: { t: 'mission', ids: idsB, mission: 'hunt' } });
    return log;
  }

  /** Runs the log until one side has no live units and nothing is left dying; returns the tick and the winner. */
  function fight(log: CommandInput[]): { end: number; winner: number; losses: number[]; survivors: number } {
    const world = replayWorld(MAP, SEED);
    for (const c of log) world.enqueue(c);
    const losses = [0, 0];
    let survivors = 0;
    for (let t = 0; t < 9000; t++) {
      const events = stepWorld(world);
      for (const e of of(events, 'unitLost')) losses[e.owner]! += 1;
      survivors += of(events, 'survivorSpawned').length;
      if (t < 2) continue;
      const live = [0, 1].map((p) => world.state.actors.filter((a) => a.owner === p && !a.dead && !a.projectile).length);
      const dying = world.state.actors.some((a) => a.dying);
      if ((live[0] === 0 || live[1] === 0) && !dying) return { end: world.state.tick, winner: live[0] === 0 ? 1 : 0, losses, survivors };
    }
    throw new Error('the fight did not end in 9000 ticks');
  }

  it('ends with one side wiped out, and a replay of the log reproduces the exact outcome on two runs', () => {
    const log = commands();
    const result = fight(log);
    expect(result.losses[1 - result.winner]).toBeGreaterThan(0);
    const ticks = Math.ceil((result.end + 30) / 30) * 30;
    const replay: Replay = { map: MAP, seed: SEED, rulesHash: rulesHash(), ticks, hashEvery: 30, commands: log, hashes: [] };
    // The shipped rules (no debug commands) run the replay; the fight uses none.
    const first = playReplay(replay);
    const recorded: Replay = { ...replay, hashes: first.hashes };
    const second = playReplay(recorded);
    expect(second.divergence).toBeNull();
    expect(second.hashes).toEqual(first.hashes);
    expect(hashWorldState(second.world.state)).toBe(hashWorldState(first.world.state));
    const sideOf = (w: World): number[] => [0, 1].map((p) => w.state.actors.filter((a) => a.owner === p && !a.projectile).length);
    expect(sideOf(second.world)[1 - result.winner]).toBe(0);
    expect(sideOf(second.world)).toEqual(sideOf(first.world));
    // The same fight run again outside the replay player ends on the same tick with the same losses.
    expect(fight(log)).toEqual(result);
  });
});
