import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { COMMAND_OPS, type Command, type NLResult } from '../../src/shared/command-schema';
import { buildCommandSchema, formatCommandSchema, SCHEMA_OUT, type JsonSchema } from '../../tools/gen-command-schema';

const schema = buildCommandSchema();

/**
 * A small JSON Schema checker for the keywords the generator emits:
 * $ref into $defs, type, const, enum, properties, required,
 * additionalProperties false, items and anyOf. Returns the first problem
 * found, or null.
 */
function check(value: unknown, s: JsonSchema, path = '$'): string | null {
  if (typeof s.$ref === 'string') {
    const name = s.$ref.replace('#/$defs/', '');
    const target = (schema.$defs as Record<string, JsonSchema>)[name];
    if (!target) return `${path}: unknown $ref ${s.$ref}`;
    return check(value, target, path);
  }
  if (Array.isArray(s.anyOf)) {
    const problems = (s.anyOf as JsonSchema[]).map((sub) => check(value, sub, path));
    return problems.includes(null) ? null : `${path}: matches no option (${problems.join('; ')})`;
  }
  if ('const' in s && value !== s.const) return `${path}: expected ${JSON.stringify(s.const)}`;
  if (Array.isArray(s.enum) && !s.enum.includes(value)) return `${path}: ${JSON.stringify(value)} is not one of ${s.enum.join(', ')}`;
  switch (s.type) {
    case 'string':
      if (typeof value !== 'string') return `${path}: expected a string`;
      break;
    case 'number':
      if (typeof value !== 'number') return `${path}: expected a number`;
      break;
    case 'boolean':
      if (typeof value !== 'boolean') return `${path}: expected a boolean`;
      break;
    case 'array': {
      if (!Array.isArray(value)) return `${path}: expected an array`;
      for (let i = 0; i < value.length; i++) {
        const p = check(value[i], s.items as JsonSchema, `${path}[${i}]`);
        if (p) return p;
      }
      break;
    }
    case 'object': {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) return `${path}: expected an object`;
      const obj = value as Record<string, unknown>;
      const props = s.properties as Record<string, JsonSchema>;
      for (const key of (s.required as string[] | undefined) ?? []) if (!(key in obj)) return `${path}: missing ${key}`;
      for (const [key, v] of Object.entries(obj)) {
        if (!props[key]) {
          if (s.additionalProperties === false) return `${path}: unexpected ${key}`;
          continue;
        }
        const p = check(v, props[key], `${path}.${key}`);
        if (p) return p;
      }
      break;
    }
  }
  return null;
}

const result = (commands: Command[]): NLResult => ({
  source: 'llm',
  utterance: 'send all tanks near the refinery to the ore field north',
  normalized: 'send all tanks near the refinery to the ore field north',
  commands,
  confidence: 0.9,
});

describe('the shared command JSON schema', () => {
  it('the committed src/shared/command-schema.json is current (run npm run schema)', () => {
    expect(readFileSync(SCHEMA_OUT, 'utf8')).toBe(formatCommandSchema(schema));
  });

  it('describes NLResult and every command op', () => {
    expect(schema.$ref).toBe('#/$defs/NLResult');
    const defs = schema.$defs as Record<string, JsonSchema>;
    expect(Object.keys(defs)).toEqual(['UnitTag', 'StructTag', 'Dir', 'SubjectRef', 'LocationRef', 'EntityRef', 'Command', 'NLResult']);
    const ops = (defs.Command!.anyOf as JsonSchema[]).map((o) => (o.properties as Record<string, JsonSchema>).op!.const);
    expect(ops).toEqual([...COMMAND_OPS]);
    expect(defs.Dir!.enum).toEqual(['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']);
  });

  it('accepts well-formed results', () => {
    const commands: Command[] = [
      {
        op: 'move',
        subject: { kind: 'type', tags: ['tank'], count: 'all', near: { kind: 'entity', ref: { owner: 'self', structTag: 'refinery' } } },
        to: { kind: 'landmark', name: 'ore', dir: 'n' },
      },
      { op: 'train', unit: 'heavy_tank', count: 3 },
      { op: 'attack', subject: { kind: 'army' }, target: { owner: 'enemy', structTag: 'war_factory', ordinal: 2 } },
      { op: 'attack', subject: { kind: 'union', parts: [{ kind: 'group', ids: [1, 2] }, { kind: 'selection' }] }, target: { kind: 'landmark', name: 'enemyBase' } },
      { op: 'repair', target: { all: true } },
      { op: 'place', at: { kind: 'offset', from: { kind: 'landmark', name: 'myBase' }, dir: 'ne', cells: 4 } },
      { op: 'camera', to: { kind: 'grid', col: 'B', row: 4 } },
      { op: 'game', action: 'setSpeed', value: 4 },
    ];
    expect(check(result(commands), schema)).toBeNull();
    expect(check({ ...result([]), needsConfirm: true, error: { code: 'noSubject', message: 'You have no tanks.', suggestions: ['select all'] } }, schema)).toBeNull();
  });

  it('rejects malformed results', () => {
    const bad = (value: unknown): string | null => check(value, schema);
    expect(bad({ ...result([]), source: 'guess' })).toMatch(/source/);
    expect(bad(result([{ op: 'fly' } as unknown as Command]))).toMatch(/no option/);
    expect(bad(result([{ op: 'move', subject: { kind: 'army' }, to: { kind: 'landmark', name: 'moon' } } as unknown as Command]))).toMatch(/no option/);
    // Parsers never send unit ids for subjects.
    expect(bad(result([{ op: 'stop', subject: { kind: 'army', ids: [4] } } as unknown as Command]))).toMatch(/no option/);
    expect(bad({ ...result([]), error: { code: 'oops', message: 'x' } })).toMatch(/error\.code/);
  });
});
