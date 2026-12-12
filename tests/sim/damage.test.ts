import { describe, expect, it } from 'vitest';
import { cellCenterLepton } from '../../src/core/fixed';
import { NO_ACTOR } from '../../src/core/ids';
import type { SimEvent } from '../../src/sim/events';
import { hashWorldState } from '../../src/sim/hash';
import { INFANTRY_SPOTS, OVERLAY } from '../../src/sim/map/cells';
import { LAND, type GameMap } from '../../src/sim/map/types';
import { defaultRules, type Rules } from '../../src/sim/rules/load';
import { deserialize, serialize } from '../../src/sim/serialize';
import {
  applyDamage,
  areaDamage,
  damageWall,
  DamageOverride,
  falloffStep,
  modifyDamage,
  removeDeadActors,
} from '../../src/sim/systems/damage';
import { runTicks, stepWorld } from '../../src/sim/tick';
import type { Actor } from '../../src/sim/types';
import { addActor, createWorld, getActor, worldFromState, type World } from '../../src/sim/world';
import { debugRules } from '../helpers/debugRules';
import { cellAt, mapFromAscii } from '../helpers/mapFromAscii';

const rules = debugRules();
const K = rules.constants;
const W = rules.warheadById;
const HE = W.high_explosive!;
const SA = W.small_arms!;
const AP = W.armor_piercing!;
const RADIUS = K.explosionRadiusLeptons;

const OPEN = `
  . . . . . . . . . .
  . . . . . . . . . .
  . . . . . . . . . .
  . . . . . . . . . .
  . . . . . . . . . .`;

function newWorld(map: GameMap = mapFromAscii(OPEN), r: Rules = rules, seed = 0x1996): World {
  return createWorld({
    rules: r,
    map,
    seed,
    players: [
      { faction: 'concord', credits: 0 },
      { faction: 'directorate', credits: 0 },
    ],
  });
}

/** Spawns a unit through the command queue and runs the tick; returns the new actor. */
function spawn(world: World, def: string, x: number, y: number, owner = 0): Actor {
  const before = world.state.nextId;
  world.enqueue({ tick: world.state.tick, player: owner, cmd: { t: 'spawn', def, owner, cell: cellAt(world.state.map, x, y) } });
  stepWorld(world);
  const a = getActor(world.state, before);
  if (!a) throw new Error(`could not spawn ${def} at ${x},${y}`);
  return a;
}

/** Cell center in leptons. */
function center(x: number, y: number): { x: number; y: number } {
  return { x: cellCenterLepton(x), y: cellCenterLepton(y) };
}

const hp = (a: Actor): number => a.health!.hp;

describe('modifyDamage: the research/02 section 3.2 worked examples', () => {
  // HE: spread 6, so the falloff step is 30 leptons. 100 damage against armor none (90%) is 90.
  it('HE falloff step is 30 leptons, SA 15, spread 0 is 2', () => {
    expect(falloffStep(HE.spread)).toBe(30);
    expect(falloffStep(SA.spread)).toBe(15);
    expect(falloffStep(W.organic!.spread)).toBe(2);
  });

  it('HE does full damage within 59 leptons of impact', () => {
    for (const d of [0, 1, 29, 30, 59]) expect(modifyDamage(100, HE, 'none', d, K), `distance ${d}`).toBe(90);
  });

  it('HE does half damage at 60 leptons', () => {
    expect(modifyDamage(100, HE, 'none', 60, K)).toBe(45);
    expect(modifyDamage(100, HE, 'none', 89, K)).toBe(45);
  });

  it('HE does one eighth at one full cell (256 leptons)', () => {
    expect(modifyDamage(100, HE, 'none', 256, K)).toBe(11); // 90 / 8, integer
    expect(modifyDamage(800, HE, 'none', 256, K)).toBe(90); // 720 / 8
  });

  it('SA is near zero one cell away (the divisor is clamped at 16)', () => {
    // A rifle round (15 damage, SA vs none 100%): 256 / 15 = 17 steps, clamped to 16, 15 / 16 = 0.
    expect(modifyDamage(15, SA, 'none', 256, K)).toBe(0);
    expect(modifyDamage(160, SA, 'none', 256, K)).toBe(10);
    expect(modifyDamage(160, SA, 'none', 5000, K)).toBe(10);
  });

  it('a hit at distance 0 takes base times the warhead percent for the armor class', () => {
    expect(modifyDamage(30, AP, 'heavy', 0, K)).toBe(30);
    expect(modifyDamage(30, AP, 'none', 0, K)).toBe(9);
    expect(modifyDamage(100, SA, 'heavy', 0, K)).toBe(25);
    expect(modifyDamage(100, W.organic!, 'heavy', 0, K)).toBe(0);
  });

  it('zero damage stays zero', () => {
    expect(modifyDamage(0, HE, 'none', 0, K)).toBe(0);
  });

  it('the minimum of 1 holds within 4 falloff steps, not beyond', () => {
    expect(K.damageMin).toBe(1);
    // SA step 15: 45 leptons is 3 steps, 60 is 4.
    expect(modifyDamage(2, SA, 'none', 45, K)).toBe(1);
    expect(modifyDamage(2, SA, 'none', 60, K)).toBe(0);
    // A product of 0 after the armor percent gets no minimum.
    expect(modifyDamage(1, SA, 'heavy', 0, K)).toBe(0);
  });

  it('the maximum is 1000', () => {
    expect(K.damageMax).toBe(1000);
    expect(modifyDamage(2000, HE, 'concrete', 0, K)).toBe(1000);
    expect(modifyDamage(1000, HE, 'concrete', 0, K)).toBe(1000);
  });

  it('healing applies in full only at point blank on armor none', () => {
    expect(modifyDamage(-50, W.organic!, 'none', 0, K)).toBe(-50);
    expect(modifyDamage(-50, W.organic!, 'none', 7, K)).toBe(-50);
    expect(modifyDamage(-50, W.organic!, 'none', 8, K)).toBe(0);
    expect(modifyDamage(-50, W.organic!, 'heavy', 0, K)).toBe(0);
  });
});

describe('applyDamage', () => {
  it('applies the formula to a unit, emits damaged, and kills at 0 HP with destroyed', () => {
    const world = newWorld();
    const tank = spawn(world, 'medium_tank', 2, 2, 1);
    const shooter = spawn(world, 'medium_tank', 5, 2, 0);
    world.events.length = 0;
    expect(applyDamage(world, tank.id, 30, 'armor_piercing', shooter.id, 0)).toBe(30);
    expect(hp(tank)).toBe(370);
    expect(world.events).toEqual([{ kind: 'damaged', tick: world.state.tick, victim: tank.id, attacker: shooter.id, amount: 30 }]);
    world.events.length = 0;
    // A big hit removes only what is left and reports the kill.
    expect(applyDamage(world, tank.id, 1000, 'armor_piercing', shooter.id, 0)).toBe(370);
    expect(hp(tank)).toBe(0);
    expect(tank.dead).toBe(true);
    // Card 304: the loss event follows destroyed.
    expect(world.events.map((e) => e.kind)).toEqual(['damaged', 'destroyed', 'unitLost']);
    expect(world.events[1]).toEqual({ kind: 'destroyed', tick: world.state.tick, victim: tank.id, attacker: shooter.id });
    expect(world.events[2]).toEqual({ kind: 'unitLost', tick: world.state.tick, owner: 1, id: tank.id, defId: 'medium_tank' });
    // A dead target takes nothing more.
    expect(applyDamage(world, tank.id, 30, 'armor_piercing', shooter.id, 0)).toBe(0);
  });

  it('reports no attacker as 0 and ignores unknown targets and warheads', () => {
    const world = newWorld();
    const rifle = spawn(world, 'rifle_infantry', 2, 2);
    world.events.length = 0;
    applyDamage(world, rifle.id, 10, 'small_arms', null, 0);
    expect(world.events[0]).toMatchObject({ kind: 'damaged', attacker: NO_ACTOR, amount: 10 });
    expect(applyDamage(world, 999, 10, 'small_arms', null, 0)).toBe(0);
    expect(applyDamage(world, rifle.id, 10, 'no_such_warhead', null, 0)).toBe(0);
    expect(hp(rifle)).toBe(40);
  });

  it('flying targets (height above 0) take half', () => {
    const world = newWorld();
    const ground = spawn(world, 'medium_tank', 2, 2);
    const flying = spawn(world, 'medium_tank', 4, 2);
    flying.pos!.height = 256;
    expect(K.flyingDamagePercent).toBe(50);
    expect(applyDamage(world, ground.id, 100, 'armor_piercing', null, 0)).toBe(100);
    expect(applyDamage(world, flying.id, 100, 'armor_piercing', null, 0)).toBe(50);
    // The minimum still holds after the half: a 1-point hit does 1.
    expect(applyDamage(world, flying.id, 1, 'armor_piercing', null, 0)).toBe(1);
  });

  it('applies house firepower and armor biases from player state', () => {
    const world = newWorld();
    const victim = spawn(world, 'rifle_infantry', 2, 2, 1);
    const shooter = spawn(world, 'rifle_infantry', 5, 2, 0);
    expect(world.state.players[0]).toMatchObject({ firepowerPercent: 100, armorPercent: 100 });
    world.state.players[0]!.firepowerPercent = 110;
    // 40 x 110% = 44, vs armor none (SA 100%).
    expect(applyDamage(world, victim.id, 40, 'small_arms', shooter.id, 0)).toBe(44);
    world.state.players[0]!.firepowerPercent = 100;
    world.state.players[1]!.armorPercent = 200;
    expect(applyDamage(world, victim.id, 4, 'small_arms', shooter.id, 0)).toBe(2);
  });

  it('heals with a negative amount, never above max', () => {
    const world = newWorld();
    const rifle = spawn(world, 'rifle_infantry', 2, 2);
    const tank = spawn(world, 'medium_tank', 4, 2);
    applyDamage(world, rifle.id, 30, 'small_arms', null, 0);
    applyDamage(world, tank.id, 30, 'armor_piercing', null, 0);
    world.events.length = 0;
    expect(applyDamage(world, rifle.id, -50, 'organic', null, 0)).toBe(-30);
    expect(hp(rifle)).toBe(50);
    expect(applyDamage(world, tank.id, -50, 'organic', null, 0)).toBe(0);
    expect(hp(tank)).toBe(370);
    expect(world.events).toEqual([]);
  });
});

describe('damage overrides', () => {
  it('the dog bite (victimHp, carried by the weapon) kills whatever the armor', () => {
    const bite = rules.weaponById.dog_bite!;
    expect(bite.damageOverride).toBe(DamageOverride.victimHp);
    expect(rules.weaponById.rifle_carbine!.damageOverride).toBe(DamageOverride.none);
    const world = newWorld();
    const rifle = spawn(world, 'rifle_infantry', 2, 2, 1);
    const tank = spawn(world, 'medium_tank', 4, 2, 1);
    expect(applyDamage(world, rifle.id, bite.damage, bite.warhead, null, 0, bite.damageOverride)).toBe(50);
    expect(rifle.dead).toBe(true);
    // Organic does 0% to heavy armor, but the override skips the table.
    expect(applyDamage(world, tank.id, bite.damage, bite.warhead, null, 0, bite.damageOverride)).toBe(400);
    expect(tank.dead).toBe(true);
  });

  it('chronoKill kills an infantry unit at full health', () => {
    const world = newWorld();
    const rifle = spawn(world, 'commando', 2, 2, 1);
    expect(applyDamage(world, rifle.id, 0, 'super', null, 0, DamageOverride.chronoKill)).toBe(100);
    expect(rifle.dead).toBe(true);
  });

  it('buildingHp (the commando charge) destroys a structure, ignoring the 1000 cap', () => {
    const world = newWorld();
    const def = rules.structureById.construction_yard!;
    const yard = addActor(world.state, {
      defId: def.id,
      typeIndex: def.index,
      owner: 1,
      pos: { ...center(6, 2), cell: cellAt(world.state.map, 6, 2), height: 0 },
      health: { hp: def.hp + 500, max: def.hp + 500 },
    });
    expect(applyDamage(world, yard.id, 0, 'high_explosive', null, 0, DamageOverride.buildingHp)).toBe(1500);
    expect(yard.dead).toBe(true);
  });

  it('curtainZero deals nothing and emits nothing', () => {
    const world = newWorld();
    const tank = spawn(world, 'medium_tank', 2, 2);
    world.events.length = 0;
    expect(applyDamage(world, tank.id, 1000, 'armor_piercing', null, 0, DamageOverride.curtainZero)).toBe(0);
    expect(hp(tank)).toBe(400);
    expect(world.events).toEqual([]);
  });
});

describe('areaDamage', () => {
  it('hits the impact cell and its 8 neighbors within 1.5 cells, nothing further', () => {
    expect(RADIUS).toBe(384);
    const world = newWorld();
    const mid = spawn(world, 'rifle_infantry', 4, 2, 1);
    const side = spawn(world, 'rifle_infantry', 5, 2, 1);
    const diag = spawn(world, 'rifle_infantry', 5, 3, 1);
    const far = spawn(world, 'rifle_infantry', 6, 2, 1);
    const farDiag = spawn(world, 'rifle_infantry', 2, 0, 1);
    world.events.length = 0;
    areaDamage(world, center(4, 2), RADIUS, 100, 'high_explosive', null);
    // Linear falloff: 100 x (384 - d) / 384, then HE vs none 90%.
    expect(50 - hp(mid)).toBe(50); // 90, capped by its 50 HP
    expect(50 - hp(side)).toBe(29); // d 256: 33, then 29
    expect(50 - hp(diag)).toBe(4); // d 362: 5, then 4
    expect(hp(far)).toBe(50);
    expect(hp(farDiag)).toBe(50);
    // Visited in ascending id order.
    const damaged = world.events.filter((e): e is Extract<SimEvent, { kind: 'damaged' }> => e.kind === 'damaged').map((e) => e.victim);
    expect(damaged).toEqual([mid.id, side.id, diag.id]);
  });

  it('has friendly fire on and spares only the source itself', () => {
    const world = newWorld();
    const source = spawn(world, 'grenadier', 3, 2, 0);
    const friend = spawn(world, 'rifle_infantry', 4, 2, 0);
    const enemy = spawn(world, 'rifle_infantry', 2, 2, 1);
    areaDamage(world, center(3, 2), RADIUS, 50, 'high_explosive', source.id);
    expect(hp(source)).toBe(50);
    expect(hp(friend)).toBeLessThan(50);
    expect(hp(enemy)).toBe(hp(friend));
  });

  it('does not touch flying actors', () => {
    const world = newWorld();
    const flying = spawn(world, 'medium_tank', 4, 2);
    flying.pos!.height = 512;
    areaDamage(world, center(4, 2), RADIUS, 300, 'high_explosive', null);
    expect(hp(flying)).toBe(400);
  });

  it('stepped falloff hands the distance to the warhead formula (a weapon impact)', () => {
    const world = newWorld();
    const hit = spawn(world, 'medium_tank', 4, 2, 1);
    const next = spawn(world, 'medium_tank', 5, 2, 1);
    areaDamage(world, center(4, 2), RADIUS, 160, 'armor_piercing', null, 'stepped');
    expect(400 - hp(hit)).toBe(160);
    expect(400 - hp(next)).toBe(10); // 256 / 15 steps, clamped to 16: 160 / 16
  });

  it('counts a structure covering the impact cell as distance 0', () => {
    const world = newWorld();
    const def = rules.structureById.power_plant!;
    const plant = addActor(world.state, {
      defId: def.id,
      typeIndex: def.index,
      owner: 1,
      pos: { ...center(5, 2), cell: cellAt(world.state.map, 5, 2), height: 0 },
      health: { hp: def.hp, max: def.hp },
    });
    for (const [x, y] of [[4, 1], [5, 1], [4, 2], [5, 2]] as const) world.state.buildingAt[cellAt(world.state.map, x, y)] = plant.id;
    // Impact in the plant's top-left cell, 362 leptons from its recorded center.
    areaDamage(world, center(4, 1), RADIUS, 100, 'high_explosive', null);
    expect(def.hp - hp(plant)).toBe(75); // HE vs wood 75%, full damage
  });
});

describe('walls', () => {
  const wallWorld = (type: string, seed = 0x1996): { world: World; cell: number } => {
    const map = mapFromAscii(OPEN, { extra: `[objects]\nwall ${type} 5 2 5 2` });
    const world = newWorld(map, rules, seed);
    return { world, cell: cellAt(map, 5, 2) };
  };

  it('a concrete wall drops a damage level per hit and is removed after three', () => {
    const { world, cell } = wallWorld('concrete_wall');
    const s = world.state;
    const def = rules.structureById.concrete_wall!;
    expect(def.wall).toMatchObject({ damageLevels: 3, pointsPerLevel: 70 });
    expect(s.overlay[cell]).toBe(OVERLAY.wall);
    expect(s.map.land[cell]).toBe(LAND.wall);
    for (const level of [1, 2]) {
      areaDamage(world, center(5, 2), RADIUS, 100, 'high_explosive', null);
      expect(s.overlay[cell]).toBe(OVERLAY.wall);
      expect(s.overlayLevel[cell]).toBe(level);
    }
    areaDamage(world, center(5, 2), RADIUS, 100, 'high_explosive', null);
    expect(s.overlay[cell]).toBe(OVERLAY.none);
    expect(s.overlayLevel[cell]).toBe(0);
    expect(s.map.land[cell]).toBe(LAND.clear);
    expect(s.zonesDirty).toBe(true);
    stepWorld(world);
    expect(s.zonesDirty).toBe(false);
  });

  it('a sandbag wall goes in one hit; small arms and fire do not touch it', () => {
    const { world, cell } = wallWorld('sandbag');
    const s = world.state;
    expect(damageWall(world, cell, 500, 'small_arms', null, 0)).toBe(false);
    expect(damageWall(world, cell, 500, 'fire', null, 0)).toBe(false);
    expect(s.overlay[cell]).toBe(OVERLAY.wall);
    expect(damageWall(world, cell, 20, 'high_explosive', null, 0)).toBe(true);
    expect(s.overlay[cell]).toBe(OVERLAY.none);
  });

  it('fire burns a wood fence (wood damage), as the original allows', () => {
    const { world, cell } = wallWorld('wood_fence');
    expect(damageWall(world, cell, 10, 'fire', null, 0)).toBe(true);
    expect(world.state.overlay[cell]).toBe(OVERLAY.none);
  });

  it('uses the formula against the wall armor: armor piercing does 50% to concrete', () => {
    const { world, cell } = wallWorld('concrete_wall');
    // 140 AP is 70 against concrete: exactly the points per level, so a sure drop.
    expect(damageWall(world, cell, 140, 'armor_piercing', null, 0)).toBe(true);
    expect(world.state.overlayLevel[cell]).toBe(1);
  });

  it('a hit under the points per level drops a level by chance, the same way for the same seed', () => {
    const run = (seed: number): number[] => {
      const { world, cell } = wallWorld('concrete_wall', seed);
      const drops: number[] = [];
      for (let i = 0; i < 40 && world.state.overlay[cell] === OVERLAY.wall; i++) {
        if (damageWall(world, cell, 10, 'high_explosive', null, 0)) drops.push(i);
      }
      return drops;
    };
    const a = run(0x1996);
    expect(a.length).toBeGreaterThan(0);
    expect(a.length).toBeLessThan(40);
    expect(run(0x1996)).toEqual(a);
  });
});

describe('death and removal', () => {
  it('a destroyed actor gives up the cell it was entering at once, and the rest when its dying period ends', () => {
    const world = newWorld();
    const tank = spawn(world, 'medium_tank', 2, 2);
    const rifle = spawn(world, 'rifle_infantry', 6, 2);
    const s = world.state;
    const tankCell = tank.pos!.cell;
    const rifleSpot = rifle.pos!.cell * INFANTRY_SPOTS + rifle.pos!.spot!;
    // Start the tank driving so it also holds a claim on its next cell.
    world.enqueue({ tick: s.tick, player: 0, cmd: { t: 'move', ids: [tank.id], cell: cellAt(s.map, 8, 2) } });
    let claimed = -1;
    for (let i = 0; i < 60 && claimed < 0; i++) {
      stepWorld(world);
      if (tank.mobile!.nextCell >= 0) claimed = tank.mobile!.nextCell;
    }
    expect(claimed).toBeGreaterThanOrEqual(0);
    const held = tank.pos!.cell;
    expect(s.vehicleAt[held]).toBe(tank.id);
    expect(s.vehicleAt[claimed]).toBe(tank.id);
    applyDamage(world, tank.id, 2000, 'armor_piercing', null, 0);
    applyDamage(world, rifle.id, 2000, 'small_arms', null, 0);
    expect(getActor(s, tank.id)?.dead).toBe(true);
    // Card 304: the claim on the next cell goes at once; the cell it stands on stays held while it dies.
    expect(s.vehicleAt[claimed]).toBe(NO_ACTOR);
    expect(s.vehicleAt[held]).toBe(tank.id);
    removeDeadActors(world);
    expect(getActor(s, tank.id)).toBeDefined();
    tank.dying!.age = tank.dying!.ticks;
    rifle.dying!.age = rifle.dying!.ticks;
    removeDeadActors(world);
    expect(getActor(s, tank.id)).toBeUndefined();
    expect(getActor(s, rifle.id)).toBeUndefined();
    expect(s.vehicleAt[held]).toBe(NO_ACTOR);
    expect(s.vehicleAt[claimed]).toBe(NO_ACTOR);
    expect(s.vehicleAt[tankCell]).toBe(NO_ACTOR);
    expect(s.infantrySpots[rifleSpot]).toBe(NO_ACTOR);
    expect(s.actors).toHaveLength(0);
  });
});

describe('the debug damage command', () => {
  it('is refused when the rules do not allow debug commands', () => {
    const shipped = defaultRules();
    expect(shipped.flags.debugCommands).toBe(false);
    const world = newWorld(mapFromAscii(OPEN), shipped);
    const tank = spawn(world, 'medium_tank', 2, 2);
    world.enqueue({ tick: world.state.tick, player: 0, cmd: { t: 'damage', id: tank.id, amount: 100, warhead: 'armor_piercing' } });
    stepWorld(world);
    expect(hp(tank)).toBe(400);
  });

  it('applies one hit through world.enqueue, and a kill removes the actor when its dying period ends', () => {
    const world = newWorld();
    const tank = spawn(world, 'medium_tank', 2, 2);
    const t = world.state.tick;
    world.enqueue({ tick: t, player: 1, cmd: { t: 'damage', id: tank.id, amount: 100, warhead: 'armor_piercing', distance: 30 } });
    const events = stepWorld(world);
    expect(hp(tank)).toBe(350); // 100 / 2 steps
    expect(events).toContainEqual({ kind: 'damaged', tick: t, victim: tank.id, attacker: NO_ACTOR, amount: 50 });
    world.enqueue({ tick: t + 1, player: 1, cmd: { t: 'damage', id: tank.id, amount: 0, warhead: 'organic', override: 'victimHp' } });
    const after = stepWorld(world);
    expect(after.map((e) => e.kind).slice(0, 3)).toEqual(['damaged', 'destroyed', 'unitLost']);
    expect(getActor(world.state, tank.id)?.dying).toMatchObject({ age: 1, ticks: K.vehicleDyingTicks });
    runTicks(world, K.vehicleDyingTicks - 1);
    expect(getActor(world.state, tank.id)).toBeUndefined();
    expect(world.state.vehicleAt[cellAt(world.state.map, 2, 2)]).toBe(NO_ACTOR);
  });

  it('drops malformed damage commands', () => {
    const world = newWorld();
    const tank = spawn(world, 'medium_tank', 2, 2);
    const t = world.state.tick;
    const bad = [
      { t: 'damage', id: tank.id, amount: 1.5, warhead: 'armor_piercing' },
      { t: 'damage', id: tank.id, amount: 100, warhead: 'nope' },
      { t: 'damage', id: tank.id, amount: 100, warhead: 'armor_piercing', distance: -1 },
      { t: 'damage', id: tank.id, amount: 100, warhead: 'armor_piercing', override: 'everything' },
    ] as const;
    for (const cmd of bad) world.enqueue({ tick: t, player: 0, cmd: cmd as never });
    stepWorld(world);
    expect(hp(tank)).toBe(400);
  });
});

describe('determinism', () => {
  /** Two squads, a wall, damage commands, area blasts with chance wall hits, and deaths. */
  function scenario(): World {
    const map = mapFromAscii(OPEN, { extra: '[objects]\nwall concrete_wall 5 1 5 3' });
    const world = newWorld(map);
    const s = world.state;
    let t = 0;
    const put = (def: string, x: number, y: number, owner: number): void => {
      world.enqueue({ tick: t, player: owner, cmd: { t: 'spawn', def, owner, cell: cellAt(s.map, x, y) } });
    };
    for (let y = 0; y < 5; y++) {
      put('rifle_infantry', 4, y, 0);
      put('rifle_infantry', 4, y, 0);
      put('medium_tank', 6, y, 1);
    }
    t = 1;
    for (let i = 0; i < 40; i++) {
      const id = 1 + ((i * 7) % 15);
      world.enqueue({ tick: t + i, player: 0, cmd: { t: 'damage', id, amount: 15 + i, warhead: i % 2 ? 'armor_piercing' : 'small_arms', distance: i * 3 } });
    }
    return world;
  }

  function run(world: World, ticks: number): number[] {
    const hashes: number[] = [];
    for (let i = 0; i < ticks; i++) {
      stepWorld(world);
      // Area blasts on the wall line between the squads: big ones knock walls down for sure, small ones by chance.
      if (i % 5 === 0) areaDamage(world, center(5, 1 + ((i / 5) % 3)), RADIUS, i % 10 === 0 ? 120 : 30, 'high_explosive', null);
      hashes.push(hashWorldState(world.state));
    }
    return hashes;
  }

  it('the same seed and commands give the same hashes, and a save mid-way plays on identically', () => {
    const a = run(scenario(), 60);
    const b = run(scenario(), 60);
    expect(b).toEqual(a);

    const first = scenario();
    const head = run(first, 30);
    const restored = worldFromState(rules, deserialize(JSON.parse(JSON.stringify(serialize(first.state, rules))), rules));
    expect([...head, ...run(restored, 30)]).toEqual(a);
    // Some died: the dead between ticks are exactly the dying ones (card 304).
    expect(restored.state.actors.filter((x) => !x.dead).length).toBeLessThan(15);
    expect(restored.state.actors.every((x) => (x.dead === true) === (x.dying !== undefined))).toBe(true);
  });

  it('runs headless for a while with nothing left marked dead between ticks but the dying', () => {
    const world = scenario();
    runTicks(world, 45);
    expect(world.state.actors.every((a) => (a.dead === true) === (a.dying !== undefined))).toBe(true);
    expect(world.state.actors.some((a) => a.projectile && a.dead)).toBe(false);
  });
});
