import { describe, expect, it } from 'vitest';
import { LAND, LOCO } from '../../src/sim/map/types';
import { zoneOf } from '../../src/sim/map/zones';
import { isRevealed } from '../../src/sim/map/visibility';
import {
  buildableDefFor,
  canAfford,
  canBuild,
  defHasTag,
  findPlacement,
  getControlGroup,
  getKnownEnemyStructures,
  getOwnedUnits,
  getSelection,
  getStructures,
  health,
  isUnitIdle,
  nearestPathable,
  normalizeTag,
} from '../../src/sim/query';
import { deserialize, serialize } from '../../src/sim/serialize';
import { canPlace, footprintOf } from '../../src/sim/systems/structures';
import { runTicks } from '../../src/sim/tick';
import { getActor, worldFromState } from '../../src/sim/world';
import { debugRules } from '../helpers/debugRules';
import { BASE, buildFixture } from './query.fixture';

describe('the card 1201 fixture', () => {
  it('spawns every actor with the expected id and def', () => {
    const f = buildFixture();
    const s = f.world.state;
    expect(getActor(s, f.yard)?.defId).toBe('construction_yard');
    expect(getActor(s, f.refinery)?.defId).toBe('refinery');
    expect(getActor(s, f.enemyYard)?.owner).toBe(1);
    expect(f.nearTanks.map((id) => getActor(s, id)?.defId)).toEqual(['medium_tank', 'medium_tank', 'medium_tank', 'light_tank']);
    expect(getActor(s, f.others.apc)?.defId).toBe('apc');
  });
});

describe('query: units and structures', () => {
  const f = buildFixture();
  const { world } = f;

  it('reads tags as snake_case and matches def ids too', () => {
    expect(normalizeTag('heavyTank')).toBe('heavy_tank');
    expect(defHasTag(world.rules.unitById.medium_tank, 'tank')).toBe(true);
    expect(defHasTag(world.rules.unitById.medium_tank, 'medium_tank')).toBe(true);
    expect(defHasTag(world.rules.unitById.medium_tank, 'mediumTank')).toBe(true);
    expect(defHasTag(world.rules.unitById.harvester, 'tank')).toBe(false);
  });

  it('getOwnedUnits filters by tag, place, exclusion and the army', () => {
    const tanks = [...f.nearTanks, f.farTank].sort((a, b) => a - b);
    expect(getOwnedUnits(world, 0, { tags: ['tank'] })).toEqual(tanks);
    expect(getOwnedUnits(world, 0, { tags: ['tank'], near: { x: 3, y: 9, radius: 8 } })).toEqual(f.nearTanks);
    expect(getOwnedUnits(world, 0, { tags: ['tank'], except: ['light_tank'] })).toEqual(tanks.filter((id) => id !== f.nearTanks[3]));
    expect(getOwnedUnits(world, 0, { combat: true })).toEqual([...tanks, f.others.rifle_infantry].sort((a, b) => a - b));
    expect(getOwnedUnits(world, 1, { tags: ['tank'] })).toEqual([]);
  });

  it('idle, damaged and new states', () => {
    expect(isUnitIdle(world, f.nearTanks[0]!)).toBe(true);
    expect(isUnitIdle(world, f.yard)).toBe(false);
    expect(getOwnedUnits(world, 0, { tags: ['tank'], state: 'damaged' })).toEqual([]);
    const tank = getActor(world.state, f.farTank)!;
    const saved = tank.health!.hp;
    tank.health!.hp = (tank.health!.max >> 1) - 1;
    expect(getOwnedUnits(world, 0, { tags: ['tank'], state: 'damaged' })).toEqual([f.farTank]);
    expect(health(world, f.farTank)!.percent).toBeLessThan(50);
    tank.health!.hp = saved;
    const tick = world.state.tick;
    expect(getOwnedUnits(world, 0, { tags: ['tank'], state: 'new' })).toEqual([]);
    expect(getOwnedUnits(world, 0, { tags: ['tank'], state: 'new' }, { producedAt: { [f.farTank]: tick } })).toEqual([f.farTank]);
  });

  it('a unit with a move under way is not idle', () => {
    const g = buildFixture();
    const id = g.nearTanks[0]!;
    g.world.enqueue({ tick: g.world.state.tick, player: 0, cmd: { t: 'move', ids: [id], cell: 20 * g.world.state.map.w + 8 } });
    runTicks(g.world, 1);
    expect(isUnitIdle(g.world, id)).toBe(false);
  });

  it('getStructures by owner and tag', () => {
    expect(getStructures(world, 0)).toEqual([f.yard, f.refinery, f.power]);
    expect(getStructures(world, 0, 'refinery')).toEqual([f.refinery]);
    expect(getStructures(world, 0, 'power')).toEqual([f.power]);
    expect(getStructures(world, 1, 'construction_yard')).toEqual([f.enemyYard]);
  });

  it('selection and control groups come from the UI context and drop dead or foreign units', () => {
    const ui = { selection: [f.farTank, f.enemyYard, 9999], groups: [[], [f.nearTanks[1]!, f.nearTanks[0]!]] };
    expect(getSelection(world, 0, ui)).toEqual([f.farTank]);
    expect(getControlGroup(world, 0, 1, ui)).toEqual([f.nearTanks[0], f.nearTanks[1]]);
    expect(getControlGroup(world, 0, 2, ui)).toEqual([]);
    expect(getSelection(world, 0)).toEqual([]);
  });
});

describe('query: production', () => {
  const f = buildFixture();
  const { world } = f;

  it('canBuild and buildableDefFor go through the tech tree for the faction', () => {
    expect(buildableDefFor(world, 0, 'power_plant')).toEqual({ defId: 'power_plant', reason: 'ok' });
    // Player 0 is Concord: "barracks" is its own barracks.
    expect(buildableDefFor(world, 0, 'barracks')).toEqual({ defId: 'barracks_west', reason: 'ok' });
    expect(buildableDefFor(world, 0, 'war_factory')).toEqual({ defId: 'war_factory', reason: 'ok' });
    // No war factory yet: tanks need one.
    expect(canBuild(world, 0, 'medium_tank')).toBe(false);
    expect(buildableDefFor(world, 0, 'medium_tank').reason).toBe('factory');
    expect(buildableDefFor(world, 0, 'flying_saucer')).toEqual({ defId: undefined, reason: 'unknown' });
  });

  it('canAfford compares the full price with credits plus stored ore', () => {
    const p = world.state.players[0]!;
    const credits = p.credits;
    p.credits = 299;
    p.ore = 0;
    expect(canAfford(world, 0, 'power_plant')).toBe(false);
    p.ore = 1;
    expect(canAfford(world, 0, 'power_plant')).toBe(true);
    p.credits = credits;
    p.ore = 0;
  });
});

describe('query: placement and pathable cells', () => {
  it('findPlacement returns a legal, revealed spot next to the base', () => {
    const f = buildFixture();
    const { world } = f;
    const near = { x: BASE.yard[0] + 1, y: BASE.yard[1] + 1 };
    const spot = findPlacement(world, 0, 'power_plant', near, 10)!;
    expect(spot).not.toBeNull();
    expect(spot.defId).toBe('power_plant');
    const origin = spot.origin.y * world.state.map.w + spot.origin.x;
    const result = canPlace(world.state, world.rules, 'power_plant', origin, 0);
    expect(result.ok).toBe(true);
    for (const c of result.cells) expect(isRevealed(world.state, 0, c.cell)).toBe(true);
    // The spot is the nearest legal one: the yard itself is in the way, so it lies off its footprint.
    expect(footprintOf(world.rules.structureById.power_plant!).length).toBeGreaterThan(0);
    // Nothing fits far outside the base (adjacency).
    expect(findPlacement(world, 0, 'power_plant', { x: 20, y: 28 }, 2)).toBeNull();
  });

  it('nearestPathable finds water for water, land for land and any cell for air', () => {
    const f = buildFixture();
    const { world } = f;
    const map = world.state.map;
    const water = nearestPathable(world, { x: 18, y: 5 }, 'water')!;
    expect(map.land[water.y * map.w + water.x]).toBe(LAND.water);
    expect(zoneOf(map.zones, LOCO.float, water.y * map.w + water.x)).not.toBe(0);
    expect(water).toEqual({ x: 21, y: 5 });
    const land = nearestPathable(world, { x: 24, y: 4 }, 'land')!;
    expect(zoneOf(map.zones, LOCO.foot, land.y * map.w + land.x)).not.toBe(0);
    expect(map.land[land.y * map.w + land.x]).not.toBe(LAND.water);
    // A structure cell is not land to stand on.
    const onYard = nearestPathable(world, { x: BASE.yard[0] + 1, y: BASE.yard[1] + 1 }, 'land')!;
    expect(world.state.buildingAt[onYard.y * map.w + onYard.x]).toBe(0);
    expect(nearestPathable(world, { x: 24, y: 4 }, 'air')).toEqual({ x: 24, y: 4 });
  });
});

describe('query: last-known enemy structures', () => {
  it('nothing is known before the enemy is seen; a scout reveals it; the memory survives a save', () => {
    const f = buildFixture();
    const { world } = f;
    expect(getKnownEnemyStructures(world, 0)).toEqual([]);
    world.enqueue({ tick: world.state.tick, player: 0, cmd: { t: 'spawn', def: 'ranger', owner: 0, cell: 21 * world.state.map.w + 25 } });
    runTicks(world, 2);
    const known = getKnownEnemyStructures(world, 0);
    expect(known.map((k) => k.id)).toEqual([f.enemyYard, f.enemyPower]);
    expect(known[0]).toMatchObject({ defId: 'construction_yard', owner: 1, origin: { x: 27, y: 20 }, center: { x: 28, y: 21 }, alive: true });
    // The enemy knows nothing of player 0's base.
    expect(getKnownEnemyStructures(world, 1)).toEqual([]);
    const restored = worldFromState(world.rules, deserialize(JSON.parse(JSON.stringify(serialize(world.state, world.rules))), world.rules));
    expect(getKnownEnemyStructures(restored, 0)).toEqual(known);
  });

  it('a known structure destroyed in sight is forgotten', () => {
    const f = buildFixture(2, debugRules());
    const { world } = f;
    world.enqueue({ tick: world.state.tick, player: 0, cmd: { t: 'spawn', def: 'ranger', owner: 0, cell: 21 * world.state.map.w + 25 } });
    runTicks(world, 2);
    expect(getKnownEnemyStructures(world, 0).map((k) => k.id)).toContain(f.enemyPower);
    world.enqueue({ tick: world.state.tick, player: 0, cmd: { t: 'damage', id: f.enemyPower, amount: 5000, warhead: world.rules.warheads[0]!.id } });
    runTicks(world, 60);
    expect(getActor(world.state, f.enemyPower)).toBeUndefined();
    expect(getKnownEnemyStructures(world, 0).map((k) => k.id)).toEqual([f.enemyYard]);
  });
});
