/**
 * Card 1101: the AI's SimView. A filtered view (Easy, Normal) sees only
 * what the player has revealed plus its last-known enemy structures; an
 * omniscient view (Hard) sees everything. Built on the card 1201 dev map
 * base (tests/sim/query.fixture.ts): player 1's base is out of player 0's
 * sight at the start.
 */
import { describe, expect, it } from 'vitest';
import { createSimView, viewModeFor } from '../../../src/sim/ai';
import { hashWorldState } from '../../../src/sim/hash';
import { defaultRules } from '../../../src/sim/rules/load';
import { runTicks } from '../../../src/sim/tick';
import { rulesWithFlags } from '../../helpers/debugRules';
import { buildFixture } from '../query.fixture';

/** Spawns a player 1 tank next to its own base and runs two ticks; returns its id. */
function enemyTank(world: ReturnType<typeof buildFixture>['world']): number {
  const id = world.state.nextId;
  world.enqueue({ tick: world.state.tick, player: 0, cmd: { t: 'spawn', def: 'heavy_tank', owner: 1, cell: 24 * world.state.map.w + 25 } });
  runTicks(world, 2);
  return id;
}

/** Spawns a player 0 scout next to the enemy base (25,21) and runs two ticks; returns its id. */
function scout(world: ReturnType<typeof buildFixture>['world']): number {
  const id = world.state.nextId;
  world.enqueue({ tick: world.state.tick, player: 0, cmd: { t: 'spawn', def: 'ranger', owner: 0, cell: 21 * world.state.map.w + 25 } });
  runTicks(world, 2);
  return id;
}

describe('view mode per difficulty', () => {
  it('Hard is omniscient, Easy and Normal are filtered (rules.json aiOmniscientAt)', () => {
    const rules = defaultRules();
    expect(viewModeFor(rules, 'easy')).toBe('filtered');
    expect(viewModeFor(rules, 'normal')).toBe('filtered');
    expect(viewModeFor(rules, 'hard')).toBe('omniscient');
  });
});

describe('filtered view', () => {
  it('hides unrevealed enemies and sees its own side', () => {
    const f = buildFixture();
    const tank = enemyTank(f.world);
    const view = createSimView(f.world, 0, 'normal');
    expect(view.mode).toBe('filtered');
    expect(view.enemyUnits()).toEqual([]);
    expect(view.enemyStructures()).toEqual([]);
    expect(view.threatNear(26, 22, 10)).toEqual({ value: 0, count: 0, ids: [] });
    // Its own units are all there, by tag.
    expect(view.units('tank').map((u) => u.id)).toEqual([...f.nearTanks, f.farTank]);
    expect(view.units('harvester').map((u) => u.id)).toEqual([f.others.harvester]);
    // Player 1's own view sees its tank, of course.
    expect(createSimView(f.world, 1, 'easy').units().map((u) => u.id)).toEqual([tank]);
  });

  it('sees enemies once revealed and remembers known structures after it loses sight (fog on)', () => {
    const rules = rulesWithFlags({ fogRehides: true, debugCommands: true });
    const f = buildFixture(2, rules);
    const tank = enemyTank(f.world);
    const ranger = scout(f.world);
    const view = createSimView(f.world, 0, 'easy');
    expect(view.enemyUnits().map((u) => u.id)).toEqual([tank]);
    const known = view.enemyStructures();
    expect(known.map((s) => s.id)).toEqual([f.enemyYard, f.enemyPower]);
    expect(known.every((s) => s.seen)).toBe(true);
    expect(view.enemyStructures('power').map((s) => s.defId)).toEqual(['power_plant']);
    expect(view.threatNear(25, 23, 4).ids).toEqual([tank]);
    // The scout dies: the tank drops out of sight, the structures stay remembered.
    f.world.enqueue({ tick: f.world.state.tick, player: 0, cmd: { t: 'damage', id: ranger, amount: 1000, warhead: 'super' } });
    runTicks(f.world, 60);
    expect(view.enemyUnits()).toEqual([]);
    const remembered = view.enemyStructures();
    expect(remembered.map((s) => s.id)).toEqual([f.enemyYard, f.enemyPower]);
    expect(remembered.every((s) => !s.seen)).toBe(true);
    // A remembered yard reports where it stood: footprint center (28,21) from origin (27,20).
    expect(remembered[0]).toMatchObject({ defId: 'construction_yard', owner: 1, x: 28, y: 21, origin: 20 * f.world.state.map.w + 27 });
  });
});

describe('omniscient view', () => {
  it('sees every enemy unit and structure from the start', () => {
    const f = buildFixture();
    const tank = enemyTank(f.world);
    const view = createSimView(f.world, 0, 'hard');
    expect(view.mode).toBe('omniscient');
    expect(view.enemyUnits().map((u) => u.id)).toEqual([tank]);
    expect(view.enemyStructures().map((s) => s.id)).toEqual([f.enemyYard, f.enemyPower]);
    expect(view.threatNear(25, 24, 3).count).toBe(1);
    expect(view.enemyBases().map((b) => b.player)).toEqual([1]);
    expect(createSimView(f.world, 0, 'normal').enemyBases()).toEqual([]);
  });
});

describe('own base state', () => {
  it('lists structures by kind, harvesters, power margin and funds', () => {
    const f = buildFixture();
    const p = f.world.state.players[0]!;
    const base = createSimView(f.world, 0, 'normal').ownBase();
    expect(base.structures['construction_yard']).toEqual([f.yard]);
    expect(base.structures['refinery']).toEqual([f.refinery]);
    expect(base.structureIds).toEqual([f.yard, f.refinery, f.power]);
    expect(base.structureCount).toBe(3);
    expect(base.harvesters).toEqual([f.others.harvester]);
    expect(base.powerMargin).toBe(p.powerOutput - p.powerDrain);
    expect(base.funds).toBe(p.credits + p.ore);
    expect(base.center).toMatchObject({ player: 0, source: 'structures' });
  });
});

describe('determinism', () => {
  it('two identical games give identical views, and reading them changes nothing', () => {
    const a = buildFixture(30);
    const b = buildFixture(30);
    const before = hashWorldState(a.world.state);
    const read = (world: typeof a.world) =>
      (['easy', 'normal', 'hard'] as const).flatMap((d) => [0, 1].map((p) => {
        const v = createSimView(world, p, d);
        return { units: v.units(), enemies: v.enemyUnits(), structures: v.enemyStructures(), base: v.ownBase(), threat: v.threatNear(15, 15, 20), bases: v.enemyBases() };
      }));
    const ra = read(a.world);
    expect(read(b.world)).toEqual(ra);
    expect(JSON.stringify(read(a.world))).toBe(JSON.stringify(ra));
    expect(hashWorldState(a.world.state)).toBe(before);
    runTicks(a.world, 30);
    runTicks(b.world, 30);
    expect(hashWorldState(a.world.state)).toBe(hashWorldState(b.world.state));
  });
});
