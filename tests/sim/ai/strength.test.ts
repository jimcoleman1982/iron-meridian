/**
 * Card 1101: strength metadata. Ratings come from the weapons and the
 * warhead versus armor table, the content's `ai` blocks (source ours)
 * override them, and threat rises with cost within a class.
 */
import { describe, expect, it } from 'vitest';
import { forceValue, strengthOf, strengthTable, threatOf } from '../../../src/sim/ai';
import { BUNDLED_CONTENT, defaultRules } from '../../../src/sim/rules/load';
import { runTicks } from '../../../src/sim/tick';
import { debugRules } from '../../helpers/debugRules';
import { buildFixture } from '../query.fixture';

const rules = defaultRules();
const s = (id: string) => strengthOf(rules, id)!;
const costOf = (id: string): number => (rules.unitById[id] ?? rules.structureById[id])!.cost;

/** Classes of like types: within each, threat must not fall as cost rises. */
const CLASSES: Record<string, string[]> = {
  tanks: ['light_tank', 'medium_tank', 'heavy_tank', 'super_heavy_tank'],
  infantry: ['rifle_infantry', 'grenadier', 'attack_dog', 'rocket_infantry', 'commando'],
  ships: ['gunboat', 'destroyer', 'cruiser'],
  pillboxes: ['pillbox', 'camo_pillbox'],
  antiArmorDefenses: ['gun_turret', 'arc_tower'],
  power: ['power_plant', 'advanced_power_plant'],
};

describe('strength metadata', () => {
  it('covers every unit and structure in content order', () => {
    const t = strengthTable(rules);
    expect(t.units.map((x) => x.defId)).toEqual(rules.units.map((u) => u.id));
    expect(t.structures.map((x) => x.defId)).toEqual(rules.structures.map((d) => d.id));
    for (const x of [...t.units, ...t.structures]) expect(x.threat).toBeGreaterThanOrEqual(1);
    expect(strengthTable(rules)).toBe(t);
  });

  it('threat is monotonic with cost within a class', () => {
    for (const [name, ids] of Object.entries(CLASSES)) {
      const sorted = [...ids].sort((a, b) => costOf(a) - costOf(b));
      for (let i = 1; i < sorted.length; i++) {
        expect(threatOf(rules, sorted[i]!), `${name}: ${sorted[i]} vs ${sorted[i - 1]}`).toBeGreaterThanOrEqual(threatOf(rules, sorted[i - 1]!));
      }
    }
  });

  it('derives ratings from the warhead versus armor table', () => {
    // Small arms do 100% to infantry and at most 60% to armor; armor piercing the reverse.
    expect(s('rifle_infantry').antiInfantry).toBeGreaterThan(s('rifle_infantry').antiArmor);
    expect(s('medium_tank').antiArmor).toBeGreaterThan(s('medium_tank').antiInfantry);
    // Only weapons that can hit the air layer rate against aircraft.
    expect(s('rifle_infantry').antiAir).toBe(0);
    expect(s('rocket_infantry').antiAir).toBeGreaterThan(0);
    expect(s('aa_gun')).toMatchObject({ antiInfantry: 0, antiArmor: 0, targets: ['air'] });
    expect(s('sam_site').antiAir).toBeGreaterThan(0);
    expect(s('submarine').targets).toEqual(['naval', 'submerged']);
    expect(s('submarine').antiArmor).toBeGreaterThan(0);
    // Unarmed types attack nothing and are worth a fraction of their cost.
    expect(s('harvester')).toMatchObject({ antiInfantry: 0, antiArmor: 0, antiAir: 0, targets: [], threat: 35 });
    expect(s('construction_yard').targets).toEqual([]);
  });

  it('content ai blocks override the derived values and are tagged ours', () => {
    expect(s('attack_dog')).toMatchObject({ antiInfantry: 150, override: true });
    expect(s('engineer')).toMatchObject({ threat: 50, override: true, targets: [] });
    expect(s('medium_tank').override).toBe(false);
    const raw = [...(BUNDLED_CONTENT.units as { ai?: { source: string } }[]), ...(BUNDLED_CONTENT.structures as { ai?: { source: string } }[])];
    const blocks = raw.filter((r) => r.ai);
    expect(blocks.length).toBeGreaterThan(0);
    for (const r of blocks) expect(r.ai!.source).toBe('ours');
  });

  it('force value sums threat scaled by health', () => {
    const r = debugRules();
    const f = buildFixture(2, r);
    const ids = f.nearTanks;
    const full = ids.reduce((sum, id) => sum + threatOf(r, f.world.state.actors.find((a) => a.id === id)!.defId), 0);
    expect(forceValue(f.world.state, r, ids)).toBe(full);
    expect(forceValue(f.world.state, r, [9999])).toBe(0);
    // Halve the first medium tank (400 HP): its share halves.
    f.world.enqueue({ tick: f.world.state.tick, player: 0, cmd: { t: 'damage', id: ids[0]!, amount: 200, warhead: 'super' } });
    runTicks(f.world, 1);
    expect(f.world.state.actors.find((a) => a.id === ids[0])!.health!.hp).toBe(200);
    expect(forceValue(f.world.state, r, ids)).toBe(full - (threatOf(r, 'medium_tank') - (threatOf(r, 'medium_tank') >> 1)));
  });
});
