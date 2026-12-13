/**
 * Dictation errors (card 1202, research/09 sections 4.2 and 12): the
 * mishearings table and random single-letter edits applied to the 40
 * goldens still parse to the same commands at least 90% of the time
 * (seeded, so the run is the same every time).
 *
 * Edits land on words of four letters or more, the words dictation gets
 * wrong; one- to three-letter function words ("a", "to", "the") are too
 * short for edit distance to recover, by design. Edits never land on a
 * protected word (sell, cancel, all, everyone, everything ...): the
 * destructive-verb rule forbids recovering those, and a separate test
 * below checks that a misheard protected word is refused, never guessed.
 */
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import { correct, editDistance, fuzzyMatch, fuzzyWord, MISHEARINGS } from '../../src/nl/correct';
import { defaultLexicon } from '../../src/nl/lexicon';
import { parseUtterance } from '../../src/nl/parse';
import { tokenize } from '../../src/nl/tokenize';
import { GOLDEN_CASES } from './golden.fixture';

const lex = defaultLexicon();

/** A small seeded generator (tests only). */
function rng(seed: number): (n: number) => number {
  let s = seed >>> 0;
  return (n: number) => {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    return (s >>> 8) % n;
  };
}

const LETTERS = 'abcdefghijklmnopqrstuvwxyz';

/** One random edit (substitute, delete, insert or swap with the next letter) inside a word of 4+ letters that is not protected. */
function editOnce(text: string, rand: (n: number) => number): string {
  const spots: number[] = [];
  for (const m of text.matchAll(/[a-z]{4,}/gi)) {
    if (lex.protectedWords.has(m[0].toLowerCase())) continue;
    for (let k = 0; k < m[0].length; k++) spots.push(m.index! + k);
  }
  if (spots.length === 0) return text;
  const i = spots[rand(spots.length)]!;
  const letter = LETTERS[rand(LETTERS.length)]!;
  switch (rand(4)) {
    case 0:
      return text.slice(0, i) + letter + text.slice(i + 1);
    case 1:
      return text.slice(0, i) + text.slice(i + 1);
    case 2:
      return text.slice(0, i) + letter + text.slice(i);
    default:
      return text.slice(0, i) + (text[i + 1] ?? letter) + text[i] + text.slice(i + 2);
  }
}

/** Every golden with each mishearing applied in reverse (the meant phrase replaced by the heard one). */
function misheardVariants(text: string): string[] {
  const out: string[] = [];
  for (const m of MISHEARINGS) {
    if (m.after) continue;
    const re = new RegExp(`\\b${m.means}\\b`, 'i');
    if (re.test(text)) out.push(text.replace(re, m.heard));
  }
  return out;
}

describe('fuzzed goldens', () => {
  it('the mishearings table plus random single-letter edits still parse at least 90% of the time', () => {
    const rand = rng(0x1996);
    let total = 0;
    let passed = 0;
    let misheard = 0;
    for (const c of GOLDEN_CASES) {
      const variants = misheardVariants(c.text);
      misheard += variants.length;
      for (let k = 0; k < 10; k++) variants.push(editOnce(c.text, rand));
      for (const v of variants) {
        total++;
        if (isDeepStrictEqual(parseUtterance(v, lex, c.opts).commands, c.commands)) passed++;
      }
    }
    expect(misheard).toBeGreaterThan(0);
    expect(total).toBeGreaterThan(400);
    expect(passed / total).toBeGreaterThanOrEqual(0.9);
  });

  it('every misheard variant of a golden parses exactly (the table is exact)', () => {
    for (const c of GOLDEN_CASES) {
      for (const v of misheardVariants(c.text)) expect(parseUtterance(v, lex, c.opts).commands, v).toStrictEqual(c.commands);
    }
  });
});

describe('the mishearings table', () => {
  it('holds at least 40 pairs, and every pair corrects to its meaning', () => {
    expect(MISHEARINGS.length).toBeGreaterThanOrEqual(40);
    for (const m of MISHEARINGS) {
      const before = m.after ? ['3', ...tokenize(m.heard)] : tokenize(m.heard);
      const r = correct(before, lex);
      expect(r.tokens.join(' '), m.heard).toBe(m.after ? `3 ${m.means}` : m.means);
    }
  });

  it('never produces a destructive or widening word', () => {
    for (const m of MISHEARINGS) for (const w of m.means.split(' ')) expect(lex.protectedWords.has(w), m.means).toBe(false);
  });

  it('applies a quantity-only pair only after a quantity', () => {
    expect(correct(tokenize('train 3 thanks'), lex).tokens.join(' ')).toBe('train 3 tanks');
    expect(correct(tokenize('thanks'), lex).tokens.join(' ')).toBe('thanks');
  });
});

describe('fuzzy correction', () => {
  it('fixes common slips by sound and edit distance', () => {
    expect(fuzzyWord('rifel', lex)).toBe('rifle');
    expect(fuzzyWord('atack', lex)).toBe('attack');
    expect(fuzzyWord('harvestr', lex)).toBe('harvester');
    expect(fuzzyWord('refinary', lex)).toBe('refinery');
    expect(fuzzyWord('tansk', lex)).toBe('tanks');
    expect(parseUtterance('train rifel men', lex).commands).toStrictEqual([{ op: 'train', unit: 'rifle', count: 1 }]);
  });

  it('scales the allowed distance with word length and leaves short words alone', () => {
    expect(fuzzyWord('xq', lex)).toBeUndefined();
    expect(fuzzyWord('qqqqq', lex)).toBeUndefined();
    expect(editDistance('tansk', 'tanks')).toBe(1);
  });

  it('never fuzzy-matches into a protected word: random edits of every lexicon word', () => {
    const rand = rng(7);
    for (const w of lex.fuzzyWords.filter((x) => x.length >= 3)) {
      const edited = editOnce(w.length >= 4 ? w : `${w}x`, rand);
      const m = fuzzyMatch(edited, lex);
      if (m && 'word' in m) expect(lex.protectedWords.has(m.word), `${w} -> ${edited} -> ${m.word}`).toBe(false);
    }
  });
});

describe('the destructive-verb rule (research/09 section 4.2 rule 3)', () => {
  it('a misheard sell is refused with "sell ..." offered, never assumed', () => {
    for (const heard of ['sel the silo', 'sels the silo', 'sesl the silo', 'cell the silo', 'zell the silo', 'seel the silo']) {
      const r = parseUtterance(heard, lex);
      expect(r.commands.some((c) => c.op === 'sell'), heard).toBe(false);
    }
    const r = parseUtterance('sel the silo', lex);
    expect(r.commands).toEqual([]);
    expect(r.error?.code).toBe('noVerb');
    expect(r.error?.suggestions?.[0]).toBe('sell the silo');
  });

  it('a misheard cancel is refused with "cancel ..." offered', () => {
    for (const heard of ['cancle the medium tanks', 'cancil the medium tanks', 'cancal the tanks', 'ancel the tanks']) {
      const r = parseUtterance(heard, lex);
      expect(r.commands, heard).toEqual([]);
    }
    expect(parseUtterance('cancle the medium tanks', lex).error?.suggestions?.[0]).toBe('cancel the medium tanks');
  });

  it('a misheard all, everyone or everything never widens a selection', () => {
    for (const heard of ['al tanks', 'alll tanks', 'evryone retreat to base', 'everyon attack the enemy base', 'repair evrything']) {
      const r = parseUtterance(heard, lex);
      const widened = r.commands.some((c) => 'subject' in c && c.subject !== undefined && (c.subject.kind === 'army' || (c.subject.kind === 'type' && c.subject.count === 'all')));
      const repairAll = r.commands.some((c) => c.op === 'repair' && 'all' in c.target);
      expect(widened || repairAll, heard).toBe(false);
    }
  });

  it('sell more than one, or the construction yard, needs confirmation; one silo does not', () => {
    expect(parseUtterance('sell all power plants', lex).needsConfirm).toBe(true);
    expect(parseUtterance('sell 2 silos', lex).needsConfirm).toBe(true);
    expect(parseUtterance('sell the construction yard', lex).needsConfirm).toBe(true);
    expect(parseUtterance('sell the silo', lex).needsConfirm).toBeUndefined();
    expect(parseUtterance('cancel all the medium tanks', lex).needsConfirm).toBe(true);
  });

  it('a low-confidence spend needs confirmation', () => {
    const r = parseUtterance('make wo harvesters', lex);
    expect(r.commands).toStrictEqual([{ op: 'train', unit: 'harvester', count: 1 }]);
    expect(r.confidence).toBeLessThan(0.75);
    expect(r.needsConfirm).toBe(true);
  });
});
