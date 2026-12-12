import { describe, expect, it } from 'vitest';
import { LOCO } from '../../src/sim/map/types';
import {
  BUNDLED_CONTENT,
  defaultRules,
  INSTANT_TURN,
  loadRules,
  minutesToTicks,
  RulesLoadError,
  speedToLeptonsPerTick,
} from '../../src/sim/rules/load';
import type { RawContent } from '../../src/sim/rules/schema';
import { readFileSync } from 'node:fs';
import { CONTENT_DIR, readContent as readDefs } from '../../tools/validate-rules';

/** The content files on disk, with the turret geometry (card 302) that the rules validator does not read. */
function readContent(): RawContent {
  return { ...readDefs(), barrels: JSON.parse(readFileSync(`${CONTENT_DIR}barrels.json`, 'utf8')) as unknown };
}

describe('runtime rules loader', () => {
  it('round-trips the content files with the right counts', () => {
    const fromDisk = readContent();
    const rules = loadRules(fromDisk);
    const count = (key: keyof RawContent) => (fromDisk[key] as { abstract?: boolean }[]).filter((e) => e.abstract !== true).length;
    expect(rules.units).toHaveLength(count('units'));
    expect(rules.structures).toHaveLength(count('structures'));
    expect(rules.weapons).toHaveLength(count('weapons'));
    expect(rules.projectiles).toHaveLength(count('projectiles'));
    expect(rules.warheads).toHaveLength(count('warheads'));
    expect(rules.terrain).toHaveLength(count('terrain'));
    expect(rules.factions).toHaveLength(count('factions'));
    // The card 104 data set, so a lost row is noticed.
    expect([rules.units.length, rules.structures.length, rules.weapons.length]).toEqual([37, 44, 33]);
    expect([rules.projectiles.length, rules.warheads.length, rules.terrain.length, rules.factions.length]).toEqual([14, 8, 9, 2]);
    // Ids, order and indices survive.
    expect(rules.units.map((u) => u.id)).toEqual((fromDisk.units as { id: string }[]).map((u) => u.id));
    rules.units.forEach((u, i) => {
      expect(u.index).toBe(i);
      expect(rules.unitById[u.id]).toBe(u);
    });
  });

  it('the bundled (static import) content equals the files on disk', () => {
    expect(defaultRules()).toEqual(loadRules(readContent()));
    expect(BUNDLED_CONTENT.units).toEqual(readContent().units);
  });

  it('turns the barrel data into lepton muzzle offsets per barrel and facing (card 302)', () => {
    const r = defaultRules();
    const tank = r.barrels.light_tank!;
    expect(tank.dx).toHaveLength(64);
    // Facing north: mount (0, -3) px plus tip (0, -12) px is 15 px north, 160 leptons.
    expect(tank.dx[0]).toBe(0);
    expect(tank.dy[0]).toBe(-160);
    // One barrel: both rows match. The twin cannon's two barrels sit either side.
    expect(tank.dx.slice(32)).toEqual(tank.dx.slice(0, 32));
    const twin = r.barrels.heavy_tank!;
    expect(twin.dx[0]).toBeLessThan(0);
    expect(twin.dx[32]).toBeGreaterThan(0);
    expect(r.barrels.artillery).toBeUndefined();
  });

  it('refuses barrel data for a unit that does not exist', () => {
    const raw = { ...readContent(), barrels: { source: 'ours', units: { no_such_unit: { mount: [0, 0], tips: Array.from({ length: 32 }, () => [0, 0]) } } } };
    expect(() => loadRules(raw)).toThrow(RulesLoadError);
  });

  it('converts cells to leptons and speed to leptons per tick once', () => {
    const r = defaultRules();
    const tank = r.unitById.medium_tank!;
    expect(tank.speed).toBe(8);
    expect(tank.maxSpeed).toBe(20); // floor(8 x 256 / 100)
    expect(tank.sightLeptons).toBe(tank.sight * 256);
    expect(tank.turnRate).toBe(5);
    expect(tank.loco).toBe(LOCO.track);
    const rifle = r.unitById.rifle_infantry!;
    expect(rifle.turnRate).toBe(INSTANT_TURN);
    expect(rifle.loco).toBe(LOCO.foot);
    for (const w of r.weapons) {
      expect(w.rangeLeptons).toBe(Math.trunc(w.range * 256));
      expect(Number.isInteger(w.rangeLeptons)).toBe(true);
    }
    const fractional = r.weapons.find((w) => !Number.isInteger(w.range));
    expect(fractional).toBeDefined();
    expect(speedToLeptonsPerTick(100)).toBe(256);
    expect(minutesToTicks(1)).toBe(900);
    expect(r.constants.ticksPerSecond).toBe(15);
    expect(r.flags.defaultCredits).toBe(10000);
  });

  it('is deeply frozen', () => {
    const r = defaultRules();
    expect(Object.isFrozen(r)).toBe(true);
    expect(Object.isFrozen(r.units)).toBe(true);
    expect(Object.isFrozen(r.unitById.medium_tank)).toBe(true);
    expect(Object.isFrozen(r.unitById.medium_tank!.tags)).toBe(true);
    expect(() => {
      (r.unitById.medium_tank as { hp: number }).hp = 1;
    }).toThrow(TypeError);
  });

  it('throws with the validator errors on bad content', () => {
    const raw = JSON.parse(JSON.stringify(readContent())) as RawContent;
    (raw.units as Record<string, unknown>[])[0]!.primary = 'no_such_weapon';
    expect(() => loadRules(raw)).toThrow(RulesLoadError);
  });
});
