import { describe, expect, it } from 'vitest';
import { buildLexicon, CONTENT_STRUCTURES, CONTENT_UNITS, defaultLexicon, HELP, phraseOf, pluralPhrase, tagWords, VERBS, type LexEntry } from '../../src/nl/lexicon';
import { parseUtterance } from '../../src/nl/parse';
import { COMMAND_OPS } from '../../src/shared/command-schema';
import { defHasTag } from '../../src/sim/query';
import { defaultRules } from '../../src/sim/rules/load';

const lex = defaultLexicon();

const isNoun = (e: LexEntry): boolean => e.cls === 'unit' || e.cls === 'struct';

describe('the lexicon is built from content', () => {
  it('covers every content id, alias and display name, singular and plural', () => {
    const missing: string[] = [];
    for (const d of [...CONTENT_UNITS, ...CONTENT_STRUCTURES]) {
      const names = [tagWords(d.id), ...(d.voiceAliases ?? []), ...Object.values(d.displayName).filter((n): n is string => typeof n === 'string')];
      for (const n of names) {
        const p = phraseOf(n);
        for (const form of /s$/.test(p) ? [p] : [p, pluralPhrase(p)]) {
          const entries = lex.phrases.get(form);
          if (!entries || !entries.some(isNoun)) missing.push(`${d.id}: ${form}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });

  it('every content tag word is in the lexicon', () => {
    for (const d of [...CONTENT_UNITS, ...CONTENT_STRUCTURES]) for (const t of d.tags) expect(lex.phrases.has(phraseOf(tagWords(t))), t).toBe(true);
  });

  it('every unit and structure tag it can emit names a content tag or id (so the resolver finds it)', () => {
    const rules = defaultRules();
    for (const tag of lex.unitTags) expect(rules.units.some((d) => defHasTag(d, tag)), tag).toBe(true);
    for (const tag of lex.structTags) expect(rules.structures.some((d) => defHasTag(d, tag)), tag).toBe(true);
  });

  it('builds the same from the loaded rules as from the bundled JSON', () => {
    const rules = defaultRules();
    const fromRules = buildLexicon(rules.units, rules.structures);
    expect([...fromRules.phrases.keys()].sort()).toEqual([...lex.phrases.keys()].sort());
  });

  it('names one tag per class phrase: generic "tanks", specific "heavy tanks", shared "barracks"', () => {
    const tagOf = (p: string): string | undefined => {
      const e = lex.phrases.get(p)?.find(isNoun);
      return e && isNoun(e) ? (e as { tag: string }).tag : undefined;
    };
    expect(tagOf('tanks')).toBe('tank');
    expect(tagOf('heavy tanks')).toBe('heavyTank');
    expect(tagOf('bulwark medium tank')).toBe('mediumTank');
    expect(tagOf('monoliths')).toBe('heavyTank');
    expect(tagOf('barracks')).toBe('barracks');
    expect(tagOf('levy hall')).toBe('barracksEast');
    expect(tagOf('furnace plant')).toBe('powerPlant');
    expect(tagOf('power station')).toBe('power');
    expect(tagOf('gunships')).toBe('gunship');
    expect(tagOf('lancer team')).toBe('rocket');
  });

  it('has verbs for every category the assignment lists', () => {
    const words = new Set(Object.values(VERBS).flat());
    for (const v of ['build', 'train', 'make', 'queue', 'send', 'move', 'go', 'attack', 'kill', 'hit', 'guard', 'hold', 'stop', 'halt', 'scatter', 'spread', 'deploy', 'unpack', 'sell', 'repair', 'fix', 'select', 'pick', 'retreat', 'fall back', 'show']) {
      expect(words.has(v), v).toBe(true);
    }
    for (const p of ['group', 'pause', 'resume', 'faster', 'slower', 'help', 'undo', 'repeat', 'center', 'rally', 'idle', 'damaged', 'hurt', 'new', 'near', 'next to', 'by', 'at', 'around', 'past', 'half', 'some', 'every', 'all']) {
      expect(lex.phrases.has(p), p).toBe(true);
    }
  });

  it('knows compass, landmark, quantity, group and ordinal words', () => {
    const cls = (p: string): string | undefined => lex.phrases.get(p)?.[0]?.cls;
    for (const p of ['north', 'up', 'top', 'south', 'down', 'bottom', 'east', 'right', 'west', 'left', 'north east', 'top left', 'lower right']) expect(cls(p), p).toBe('dir');
    for (const p of ['base', 'my base', 'home', 'enemy base', 'their base', 'ore', 'gems', 'field', 'water', 'sea', 'shore', 'beach', 'bridge', 'front', 'middle', 'center', 'cursor', 'here']) expect(cls(p), p).toBe('landmark');
    for (const p of ['team', 'squad', 'control group']) expect(cls(p), p).toBe('groupWord');
    for (const p of ['first', 'second', 'third']) expect(cls(p), p).toBe('ord');
    expect(cls('a')).toBe('art');
    expect(cls('the rest')).toBe('qty');
  });

  it('protects destructive and widening words from fuzzy matching', () => {
    for (const w of ['sell', 'cancel', 'all', 'every', 'everyone', 'everything', 'army']) {
      expect(lex.protectedWords.has(w), w).toBe(true);
      expect(lex.fuzzyWords.includes(w), w).toBe(false);
    }
  });
});

describe('the help overlay phrases (card 1203 reads HELP)', () => {
  it('covers all 22 command categories', () => {
    expect(HELP.length).toBe(22);
    expect(new Set(HELP.map((h) => h.op))).toEqual(new Set(COMMAND_OPS));
  });

  it('every example parses to its category', () => {
    for (const h of HELP) {
      for (const ex of h.examples) {
        const r = parseUtterance(ex, lex);
        expect(r.error, ex).toBeUndefined();
        expect(r.commands.map((c) => c.op), ex).toEqual([h.op]);
      }
    }
  });
});
