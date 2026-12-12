/**
 * Card 104 spot checks on the full content data: counts, build time from
 * rules.json, sell values, two-shooters, target layers and the card 4 flags.
 */
import { describe, expect, it } from 'vitest';
import type { Content, RawContent } from '../../src/sim/rules/schema';
import { validateContent } from '../../src/sim/rules/validate';
import { readContent, validateContentDir } from '../../tools/validate-rules';

function load(): Content {
  const result = validateContentDir();
  expect(result.errors).toEqual([]);
  return result.content!;
}

const c = load();
const unit = (id: string) => {
  const u = c.units.find((x) => x.id === id);
  if (!u) throw new Error(`unit ${id} missing`);
  return u;
};
const structure = (id: string) => {
  const s = c.structures.find((x) => x.id === id);
  if (!s) throw new Error(`structure ${id} missing`);
  return s;
};
const weapon = (id: string) => {
  const w = c.weapons.find((x) => x.id === id);
  if (!w) throw new Error(`weapon ${id} missing`);
  return w;
};

/** Build ticks at full power with the given number of factories, from rules.json. */
function buildTicks(cost: number, factories: number): number {
  return Math.floor((cost * c.rules.constants.buildTicksPer1000Credits.value) / 1000 / factories);
}

describe('full content data (card 104)', () => {
  it('has every roster row', () => {
    const kinds = (k: string) => c.units.filter((u) => u.kind === k).length;
    expect(kinds('infantry')).toBe(11);
    expect(kinds('vehicle')).toBe(14);
    expect(kinds('aircraft')).toBe(7);
    expect(kinds('vessel')).toBe(5);
    const walls = c.structures.filter((s) => s.wall !== undefined);
    const props = c.structures.filter((s) => s.wall === undefined && s.tags.includes('map_only'));
    expect(walls).toHaveLength(6);
    expect(c.structures.length - walls.length - props.length).toBe(34);
    expect(c.warheads).toHaveLength(8);
    expect(c.terrain).toHaveLength(9);
  });

  it('a 1000-credit item builds in 720 ticks at full power with one factory', () => {
    expect(buildTicks(1000, 1)).toBe(720);
    expect(buildTicks(structure('radar').cost, 1)).toBe(720);
    expect(buildTicks(structure('power_plant').cost, 1)).toBe(216);
    expect(buildTicks(1000, 2)).toBe(360);
  });

  it('refinery and helipad refunds exclude their free unit', () => {
    const pct = c.rules.constants.sellRefundPercent.value;
    const refinery = structure('refinery');
    expect(refinery.bundledUnit).toEqual({ concord: 'harvester', directorate: 'harvester' });
    expect(refinery.valueForRefund).toBe(refinery.cost - unit('harvester').cost);
    expect(((refinery.valueForRefund ?? refinery.cost) * pct) / 100).toBe(300);
    const helipad = structure('helipad');
    expect(helipad.valueForRefund).toBe(helipad.cost - unit('attack_heli_west').cost);
    expect(((helipad.valueForRefund ?? helipad.cost) * pct) / 100).toBe(150);
    expect(structure('power_plant').valueForRefund).toBeUndefined();
  });

  it('the heavy tank is a two-shooter', () => {
    const t = unit('heavy_tank');
    const primary = weapon(t.primary!);
    const twoShooter = t.primary === t.secondary || primary.burst > 1;
    expect(twoShooter).toBe(true);
    expect(c.rules.constants.twoShooterRearmTicks.value).toBe(3);
  });

  it('every defense weapon declares its target layers', () => {
    const defenses = c.structures.filter((s) => s.tags.includes('defense'));
    expect(defenses.length).toBeGreaterThanOrEqual(7);
    for (const s of defenses) {
      expect(s.weapons.length, s.id).toBeGreaterThan(0);
      for (const id of s.weapons) {
        const targets = weapon(id).targets;
        expect(targets, `${s.id} -> ${id}`).toBeDefined();
        expect(targets!.length).toBeGreaterThan(0);
      }
    }
    expect(weapon('flak_cannon').targets).toEqual(['air']);
    expect(weapon('sam_missile').antiAir).toBe(true);
    expect(weapon('arc_zap').targets).not.toContain('air');
    expect(weapon('depth_charge_rack').targets).toEqual(['submerged']);
    expect(weapon('depth_charge_rack').antiSub).toBe(true);
  });

  it('every weapon declares target layers', () => {
    for (const w of c.weapons) expect(w.targets, w.id).toBeDefined();
  });

  it('sets the card 4 flags', () => {
    const f = c.rules.flags;
    expect(f.buildQueue.value).toBe(false);
    expect(f.attackMove.value).toBe(false);
    expect(f.stances.value).toBe(false);
    expect(f.selectByType.value).toBe(false);
    expect(f.fogRehides.value).toBe(false);
    expect(f.veterancy.value).toBe(false);
    expect(f.husks.value).toBe(false);
    expect(f.transportHeliBuildable.value).toBe(true);
    expect(f.defaultCredits.value).toBe(10000);
    expect(f.aiOmniscientAt.value).toEqual(['hard']);
    expect(f.aircraftRevealShroud.value).toBe(false);
    expect(f.harshLowPowerCurve.value).toBe(false);
  });

  it('holds the economy constants from research/01', () => {
    const k = c.rules.constants;
    expect(k.ticksPerSecond.value).toBe(15);
    expect(k.leptonsPerCell.value).toBe(256);
    expect(k.repairStepTicks.value).toBe(14);
    expect(k.navalYardRadiusCells.value).toBe(8);
    expect(k.refineryStorage.value).toBe(2000);
    expect(k.siloStorage.value).toBe(1500);
    expect(k.oreValuePerBale.value).toBe(25);
    expect(k.gemValuePerBale.value).toBe(50);
    expect(k.harvesterCapacityBales.value).toBe(28);
    expect(k.scoopTicksPerBale.value).toBe(9);
    expect(k.dumpTicks.value).toBe(22);
    expect(k.sellRefundPercent.value).toBe(50);
    expect(k.engineerCaptureHpPercent.value).toBe(25);
    expect(k.buildAdjacencyCells.value).toBe(2);
    expect(k.buildAdjacencyCells.note).toContain('research/12');
    expect(structure('refinery').storage).toBe(k.refineryStorage.value);
    expect(structure('silo').storage).toBe(k.siloStorage.value);
    expect(unit('harvester').special?.harvester?.capacityBales).toBe(k.harvesterCapacityBales.value);
  });

  it('every row has tags and 2 to 6 voice aliases', () => {
    const rows = [...c.units, ...c.structures, ...c.weapons, ...c.warheads, ...c.projectiles];
    for (const r of rows) {
      expect(r.tags.length, r.id).toBeGreaterThan(0);
      expect(r.voiceAliases.length, r.id).toBeGreaterThanOrEqual(2);
      expect(r.voiceAliases.length, r.id).toBeLessThanOrEqual(6);
    }
  });
});

describe('validator checks added in card 104', () => {
  const raw = (): RawContent => JSON.parse(JSON.stringify(readContent())) as RawContent;
  const entry = (r: RawContent, key: keyof RawContent, id: string) =>
    (r[key] as Record<string, unknown>[]).find((x) => x.id === id)!;

  it('fails when a unit is built at a structure that makes another kind', () => {
    const r = raw();
    entry(r, 'units', 'light_tank').builtAt = ['barracks_west'];
    const result = validateContent(r);
    expect(result.errors).toContain('units.light_tank: builtAt "barracks_west" produces infantry, not vehicle');
  });

  it('fails when a weapon targets air through a projectile that cannot', () => {
    const r = raw();
    const w = entry(r, 'weapons', 'light_cannon');
    w.targets = ['ground', 'air'];
    w.antiAir = true;
    const result = validateContent(r);
    expect(result.errors).toContain('weapons.light_cannon: targets air but projectile "cannon_shell" is not anti-air');
  });

  it('fails when antiAir disagrees with targets', () => {
    const r = raw();
    entry(r, 'weapons', 'flak_cannon').antiAir = false;
    const result = validateContent(r);
    expect(result.errors).toContain('weapons.flak_cannon: antiAir is false but targets include air');
  });
});
