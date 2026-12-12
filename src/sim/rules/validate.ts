/**
 * Resolves `extends`, validates every entry against its schema, and checks
 * cross references. Pure: no file access, so the build tool, the tests and
 * the runtime loader all share it.
 *
 * Extends rules: an entry inherits every field of the entry it names in the
 * same file, then its own fields win. Plain objects merge key by key (so a
 * child can change one armor percentage), arrays and other values replace.
 * Chains are allowed, cycles are errors. Entries marked `"abstract": true`
 * are templates: they are merged into children and then dropped.
 */
import * as v from 'valibot';
import {
  DEF_CATEGORIES,
  DEF_SCHEMAS,
  RawEntrySchema,
  RulesSchema,
  type Content,
  type DefCategory,
  type RawContent,
  type RawEntry,
} from './schema';

export interface ValidationResult {
  ok: boolean;
  errors: string[];
  /** Present only when ok. */
  content?: Content;
}

type Plain = Record<string, unknown>;

function isPlainObject(x: unknown): x is Plain {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

function deepMerge(base: Plain, over: Plain): Plain {
  const out: Plain = { ...base };
  for (const key of Object.keys(over)) {
    const b = base[key];
    const o = over[key];
    out[key] = isPlainObject(b) && isPlainObject(o) ? deepMerge(b, o) : o;
  }
  return out;
}

function issueText(issues: readonly v.BaseIssue<unknown>[]): string {
  return issues
    .map((issue) => {
      const path = v.getDotPath(issue);
      return path ? `${path}: ${issue.message}` : issue.message;
    })
    .join('; ');
}

/** Resolves extends within one category. Returns concrete (non-abstract) merged entries in file order. */
export function resolveExtends(category: string, raw: unknown, errors: string[]): Plain[] {
  if (!Array.isArray(raw)) {
    errors.push(`${category}: expected an array of definitions`);
    return [];
  }
  const entries: RawEntry[] = [];
  raw.forEach((item, index) => {
    const parsed = v.safeParse(RawEntrySchema, item);
    if (!parsed.success) errors.push(`${category}[${index}]: ${issueText(parsed.issues)}`);
    else entries.push(parsed.output);
  });

  const byId = new Map<string, RawEntry>();
  for (const e of entries) {
    if (byId.has(e.id)) errors.push(`${category}: duplicate id "${e.id}"`);
    else byId.set(e.id, e);
  }

  const resolved = new Map<string, Plain>();
  const resolve = (entry: RawEntry, chain: string[]): Plain | null => {
    const done = resolved.get(entry.id);
    if (done) return done;
    if (chain.includes(entry.id)) {
      errors.push(`${category}: extends cycle ${[...chain, entry.id].join(' -> ')}`);
      return null;
    }
    const own: Plain = { ...entry };
    delete own.extends;
    delete own.abstract;
    let merged = own;
    if (entry.extends !== undefined) {
      const base = byId.get(entry.extends);
      if (!base) {
        errors.push(`${category}.${entry.id}: extends unknown id "${entry.extends}"`);
        return null;
      }
      const baseMerged = resolve(base, [...chain, entry.id]);
      if (!baseMerged) return null;
      merged = deepMerge(baseMerged, own);
    }
    resolved.set(entry.id, merged);
    return merged;
  };

  const out: Plain[] = [];
  const emitted = new Set<string>();
  for (const e of entries) {
    if (emitted.has(e.id)) continue;
    emitted.add(e.id);
    const merged = resolve(e, []);
    if (merged && e.abstract !== true) out.push(merged);
  }
  return out;
}

/** Validates a full content bundle and checks references between files. */
export function validateContent(raw: RawContent): ValidationResult {
  const errors: string[] = [];
  const parsed: Partial<Record<DefCategory, { id: string }[]>> = {};

  for (const category of DEF_CATEGORIES) {
    const schema = DEF_SCHEMAS[category];
    const list: { id: string }[] = [];
    for (const entry of resolveExtends(category, raw[category], errors)) {
      const result = v.safeParse(schema, entry);
      if (!result.success) errors.push(`${category}.${String(entry.id)}: ${issueText(result.issues)}`);
      else list.push(result.output);
    }
    parsed[category] = list;
  }

  const rulesResult = v.safeParse(RulesSchema, raw.rules);
  if (!rulesResult.success) errors.push(`rules: ${issueText(rulesResult.issues)}`);

  const content = {
    factions: parsed.factions ?? [],
    units: parsed.units ?? [],
    structures: parsed.structures ?? [],
    weapons: parsed.weapons ?? [],
    projectiles: parsed.projectiles ?? [],
    warheads: parsed.warheads ?? [],
    terrain: parsed.terrain ?? [],
  } as Omit<Content, 'rules'>;

  checkReferences(content, errors);

  if (errors.length > 0 || !rulesResult.success) return { ok: false, errors };
  return { ok: true, errors, content: { ...content, rules: rulesResult.output } };
}

function checkReferences(c: Omit<Content, 'rules'>, errors: string[]): void {
  const ids = (list: { id: string }[]) => new Set(list.map((d) => d.id));
  const factions = ids(c.factions);
  const units = ids(c.units);
  const structures = ids(c.structures);
  const weapons = ids(c.weapons);
  const projectiles = ids(c.projectiles);
  const warheads = ids(c.warheads);

  const need = (where: string, field: string, id: string | null | undefined, pool: Set<string>, kind: string) => {
    if (id !== null && id !== undefined && !pool.has(id)) {
      errors.push(`${where}: ${field} references unknown ${kind} "${id}"`);
    }
  };

  // Units and structures share the command bar lexicon, so their ids must not collide.
  for (const id of units) {
    if (structures.has(id)) errors.push(`id "${id}" is used by both a unit and a structure`);
  }

  const checkOwned = (where: string, owners: string[], names: Record<string, string>) => {
    for (const f of owners) {
      need(where, 'factions', f, factions, 'faction');
      if (!(f in names)) errors.push(`${where}: missing displayName for faction "${f}"`);
    }
    for (const f of Object.keys(names)) {
      if (!owners.includes(f)) errors.push(`${where}: displayName for "${f}", which is not in factions`);
    }
  };

  const structureById = new Map(c.structures.map((s) => [s.id, s]));
  const projectileById = new Map(c.projectiles.map((p) => [p.id, p]));

  for (const u of c.units) {
    const where = `units.${u.id}`;
    if (u.tags.length === 0) errors.push(`${where}: every unit needs at least one tag`);
    checkOwned(where, u.factions, u.displayName);
    for (const p of u.prerequisites) need(where, 'prerequisites', p, structures, 'structure');
    for (const b of u.builtAt) {
      need(where, 'builtAt', b, structures, 'structure');
      const factory = structureById.get(b);
      if (factory && factory.produces !== u.kind) {
        errors.push(`${where}: builtAt "${b}" produces ${String(factory.produces)}, not ${u.kind}`);
      }
    }
    if (u.techLevel >= 0 && u.builtAt.length === 0) errors.push(`${where}: buildable unit has no builtAt structure`);
    need(where, 'primary', u.primary, weapons, 'weapon');
    need(where, 'secondary', u.secondary, weapons, 'weapon');
    need(where, 'deploysTo', u.deploysTo, structures, 'structure');
    for (const s of u.rearmAt) need(where, 'rearmAt', s, structures, 'structure');
    need(where, 'air.padType', u.air?.padType, structures, 'structure');
    need(where, 'air.crewSurvivor.unit', u.air?.crewSurvivor?.unit, units, 'unit');
    for (const s of u.naval?.repairAt ?? []) need(where, 'naval.repairAt', s, structures, 'structure');
    for (const [f, s] of Object.entries(u.special?.mineLayer?.minesByFaction ?? {})) {
      need(where, 'special.mineLayer', f, factions, 'faction');
      need(where, 'special.mineLayer', s, structures, 'structure');
    }
  }

  for (const s of c.structures) {
    const where = `structures.${s.id}`;
    if (s.tags.length === 0) errors.push(`${where}: every structure needs at least one tag`);
    checkOwned(where, s.factions, s.displayName);
    for (const p of s.prerequisites) need(where, 'prerequisites', p, structures, 'structure');
    for (const [f, u] of Object.entries(s.bundledUnit ?? {})) {
      need(where, 'bundledUnit', f, factions, 'faction');
      need(where, 'bundledUnit', u, units, 'unit');
    }
    need(where, 'crewType', s.crewType, units, 'unit');
    for (const w of s.weapons) need(where, 'weapons', w, weapons, 'weapon');
    for (const a of s.alsoSatisfies) need(where, 'alsoSatisfies', a, structures, 'structure');
    need(where, 'fakeOf', s.fakeOf, structures, 'structure');
    need(where, 'mine.warhead', s.mine?.warhead, warheads, 'warhead');
    for (const sp of s.supportPowers) {
      const at = `supportPowers.${sp.power}`;
      need(where, `${at}.warhead`, sp.warhead, warheads, 'warhead');
      need(where, `${at}.aircraft`, sp.aircraft, units, 'unit');
      need(where, `${at}.payloadUnit`, sp.payloadUnit, units, 'unit');
    }
    if (s.valueForRefund !== undefined && s.valueForRefund > s.cost) {
      errors.push(`${where}: valueForRefund ${s.valueForRefund} is above cost ${s.cost}`);
    }
  }

  for (const w of c.weapons) {
    const where = `weapons.${w.id}`;
    need(where, 'projectile', w.projectile, projectiles, 'projectile');
    need(where, 'warhead', w.warhead, warheads, 'warhead');
    if (w.targets !== undefined) {
      const air = w.targets.includes('air');
      const sub = w.targets.includes('submerged');
      if (w.antiAir !== air) errors.push(`${where}: antiAir is ${w.antiAir} but targets ${air ? 'include' : 'omit'} air`);
      if (w.antiSub !== sub) errors.push(`${where}: antiSub is ${w.antiSub} but targets ${sub ? 'include' : 'omit'} submerged`);
      const proj = projectileById.get(w.projectile);
      if (proj && air && !proj.antiAir) errors.push(`${where}: targets air but projectile "${proj.id}" is not anti-air`);
      if (proj && sub && !proj.antiSub) errors.push(`${where}: targets submerged but projectile "${proj.id}" is not anti-sub`);
    } else if (w.antiAir || w.antiSub) {
      errors.push(`${where}: antiAir or antiSub set without targets`);
    }
  }
}
