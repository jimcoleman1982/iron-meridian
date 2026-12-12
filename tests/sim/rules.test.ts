import { describe, expect, it } from 'vitest';
import type { RawContent } from '../../src/sim/rules/schema';
import { validateContent } from '../../src/sim/rules/validate';
import { readContent, validateContentDir } from '../../tools/validate-rules';

/** Fresh deep copy of the real content files, safe to break. */
function content(): RawContent {
  return JSON.parse(JSON.stringify(readContent())) as RawContent;
}

type Entry = Record<string, unknown>;
const list = (raw: RawContent, key: keyof RawContent): Entry[] => raw[key] as Entry[];
const find = (raw: RawContent, key: keyof RawContent, id: string): Entry => {
  const e = list(raw, key).find((x) => x.id === id);
  if (!e) throw new Error(`fixture ${String(key)}.${id} missing`);
  return e;
};

function errorsFor(mutate: (raw: RawContent) => void): string[] {
  const raw = content();
  mutate(raw);
  const result = validateContent(raw);
  expect(result.ok).toBe(false);
  return result.errors;
}

describe('content validator', () => {
  it('passes on the committed content and applies defaults', () => {
    const result = validateContentDir();
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
    const c = result.content!;
    expect(c.factions.map((f) => f.displayName)).toEqual(['The Atlantic Concord', 'The Iron Directorate']);
    const rifle = c.units.find((u) => u.id === 'rifle_infantry')!;
    expect(rifle.secondary).toBeNull();
    expect(rifle.ammo).toBe(-1);
    expect(rifle.displayName.directorate).toBe('Levy Rifleman');
    expect(c.structures.find((s) => s.id === 'power_plant')!.placement.terrain).toBe('land');
    expect(c.rules.constants.ticksPerSecond.value).toBe(15);
    expect(c.rules.flags.transportHelicopterBuildable.value).toBe(true);
  });

  it('every definition carries a source tag', () => {
    const c = validateContentDir().content!;
    const all = [...c.factions, ...c.units, ...c.structures, ...c.weapons, ...c.projectiles, ...c.warheads, ...c.terrain];
    for (const d of all) expect(['ra1-rules', 'ra1-code', 'openra', 'ours']).toContain(d.source);
  });

  it('fails on a broken weapon reference', () => {
    const errors = errorsFor((raw) => {
      find(raw, 'units', 'rifle_infantry').primary = 'no_such_weapon';
    });
    expect(errors).toContain('units.rifle_infantry: primary references unknown weapon "no_such_weapon"');
  });

  it('fails on broken prerequisite, projectile and warhead references', () => {
    const errors = errorsFor((raw) => {
      find(raw, 'structures', 'power_plant').prerequisites = ['missing_yard'];
      find(raw, 'weapons', 'light_cannon').projectile = 'missing_shell';
      find(raw, 'weapons', 'rifle_carbine').warhead = 'missing_warhead';
    });
    expect(errors).toContain('structures.power_plant: prerequisites references unknown structure "missing_yard"');
    expect(errors).toContain('weapons.light_cannon: projectile references unknown projectile "missing_shell"');
    expect(errors).toContain('weapons.rifle_carbine: warhead references unknown warhead "missing_warhead"');
  });

  it('fails on duplicate ids and on unit and structure id collisions', () => {
    const errors = errorsFor((raw) => {
      list(raw, 'weapons').push({ ...find(raw, 'weapons', 'light_cannon') });
      find(raw, 'units', 'light_tank').id = 'power_plant';
    });
    expect(errors).toContain('weapons: duplicate id "light_cannon"');
    expect(errors).toContain('id "power_plant" is used by both a unit and a structure');
  });

  it('fails when a unit has no tags', () => {
    const errors = errorsFor((raw) => {
      find(raw, 'units', 'light_tank').tags = [];
    });
    expect(errors).toContain('units.light_tank: every unit needs at least one tag');
  });

  it('fails on unknown fields, bad enums, missing source and non-integer counts', () => {
    const errors = errorsFor((raw) => {
      find(raw, 'units', 'light_tank').armour = 'heavy';
      find(raw, 'warheads', 'small_arms').infantryDeath = 'melt';
      delete find(raw, 'projectiles', 'cannon_shell').source;
      find(raw, 'structures', 'construction_yard').cost = 2500.5;
    });
    expect(errors.some((e) => e.startsWith('units.light_tank:') && e.includes('armour'))).toBe(true);
    expect(errors.some((e) => e.startsWith('warheads.small_arms: infantryDeath'))).toBe(true);
    expect(errors.some((e) => e.startsWith('projectiles.cannon_shell: source'))).toBe(true);
    expect(errors.some((e) => e.startsWith('structures.construction_yard: cost'))).toBe(true);
  });

  it('fails on a footprint that does not match its size', () => {
    const errors = errorsFor((raw) => {
      (find(raw, 'structures', 'power_plant').footprint as Entry).cells = ['XX', 'X'];
    });
    expect(errors.some((e) => e.includes('footprint cells must have h rows of w characters'))).toBe(true);
  });

  it('fails on faction and display name mismatches', () => {
    const errors = errorsFor((raw) => {
      find(raw, 'units', 'light_tank').displayName = { directorate: 'Wrong Side' };
    });
    expect(errors).toContain('units.light_tank: missing displayName for faction "concord"');
    expect(errors).toContain('units.light_tank: displayName for "directorate", which is not in factions');
  });

  it('fails when rules.json is missing a constant', () => {
    const errors = errorsFor((raw) => {
      delete (raw.rules as { constants: Entry }).constants.ticksPerSecond;
    });
    expect(errors.some((e) => e.startsWith('rules:') && e.includes('ticksPerSecond'))).toBe(true);
  });
});

describe('extends', () => {
  it('merges a child over its base, deep for objects, and drops abstract templates', () => {
    const raw = content();
    list(raw, 'warheads').push(
      { id: 'base_template', abstract: true, spread: 1, versus: { none: 1, wood: 2, light: 3, heavy: 4, concrete: 5 }, infantryDeath: 'instant', source: 'ours' },
      { id: 'child_warhead', extends: 'base_template', versus: { heavy: 40 }, tags: ['test'] },
      { id: 'grandchild_warhead', extends: 'child_warhead', spread: 2 },
    );
    const result = validateContent(raw);
    expect(result.errors).toEqual([]);
    const ids = result.content!.warheads.map((w) => w.id);
    expect(ids).not.toContain('base_template');
    const child = result.content!.warheads.find((w) => w.id === 'child_warhead')!;
    expect(child.versus).toEqual({ none: 1, wood: 2, light: 3, heavy: 40, concrete: 5 });
    const grandchild = result.content!.warheads.find((w) => w.id === 'grandchild_warhead')!;
    expect(grandchild.spread).toBe(2);
    expect(grandchild.versus.heavy).toBe(40);
    expect(grandchild.tags).toEqual(['test']);
  });

  it('a unit can extend another unit and override a reference', () => {
    const raw = content();
    list(raw, 'units').push({ id: 'light_tank_test', extends: 'light_tank', primary: 'rifle_carbine', voiceAliases: [] });
    const result = validateContent(raw);
    expect(result.errors).toEqual([]);
    const t = result.content!.units.find((u) => u.id === 'light_tank_test')!;
    expect(t.hp).toBe(300);
    expect(t.primary).toBe('rifle_carbine');
  });

  it('fails on an unknown base and on cycles', () => {
    const errors = errorsFor((raw) => {
      list(raw, 'projectiles').push(
        { id: 'orphan', extends: 'nowhere', source: 'ours' },
        { id: 'loop_a', extends: 'loop_b', source: 'ours' },
        { id: 'loop_b', extends: 'loop_a', source: 'ours' },
      );
    });
    expect(errors).toContain('projectiles.orphan: extends unknown id "nowhere"');
    expect(errors.some((e) => e.startsWith('projectiles: extends cycle'))).toBe(true);
  });
});
