import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import { defaultLexicon } from '../../src/nl/lexicon';
import { parseUtterance } from '../../src/nl/parse';
import { GOLDEN, GOLDEN_CASES } from './golden.fixture';

const lex = defaultLexicon();

describe('the 40 golden utterances (research/09 section 10)', () => {
  it('has all 40 rows', () => {
    expect(GOLDEN.map((r) => r.row)).toEqual(Array.from({ length: 40 }, (_, i) => i + 1));
  });

  for (const row of GOLDEN) {
    for (const c of row.cases) {
      it(`row ${row.row}: "${c.text}"`, () => {
        const r = parseUtterance(c.text, lex, c.opts);
        expect(r.error).toBeUndefined();
        expect(r.commands).toStrictEqual(c.commands);
        expect(r.source).toBe('rules');
        expect(r.utterance).toBe(c.text);
        expect(r.understood).toBeTruthy();
        if (c.needsConfirm !== undefined) expect(r.needsConfirm === true).toBe(c.needsConfirm);
      });
    }
  }

  it('passes 40 of 40 rows', () => {
    const passed = GOLDEN.filter((row) => row.cases.every((c) => isDeepStrictEqual(parseUtterance(c.text, lex, c.opts).commands, c.commands)));
    expect(passed.length).toBe(40);
  });
});

describe('Wispr Flow style variants of every golden parse the same (research/09 section 12)', () => {
  const variants = (t: string): string[] => {
    const bare = t.replace(/[.!?]+$/, '');
    return [
      bare.toLowerCase(),
      `${bare.charAt(0).toUpperCase()}${bare.slice(1)}.`,
      `${bare}, please.`,
      `“${bare}.”`,
      `Okay, ${bare.charAt(0).toLowerCase()}${bare.slice(1)}`,
      `  ${bare.toUpperCase()}!  `,
    ];
  };
  for (const c of GOLDEN_CASES) {
    it(`"${c.text}"`, () => {
      for (const v of variants(c.text)) expect(parseUtterance(v, lex, c.opts).commands, v).toStrictEqual(c.commands);
    });
  }

  it('digits and number words read the same', () => {
    expect(parseUtterance('train 5 riflemen', lex).commands).toStrictEqual(parseUtterance('Train five riflemen.', lex).commands);
    expect(parseUtterance('make 2 harvesters', lex).commands).toStrictEqual(parseUtterance('Make two harvesters', lex).commands);
    expect(parseUtterance('group 1 attack the enemy base', lex).commands).toStrictEqual(parseUtterance('Group one attack the enemy base.', lex).commands);
  });
});

describe('readback', () => {
  it('reads commands back in plain words', () => {
    expect(parseUtterance('Train 3 medium tanks', lex).understood).toBe('Train 3 medium tanks');
    expect(parseUtterance('Build a power plant.', lex).understood).toBe('Build a power plant');
    expect(parseUtterance('Group one attack the enemy base.', lex).understood).toBe('Group 1: attack the enemy base');
    expect(parseUtterance('Sell all power plants', lex).understood).toBe('Sell all power plants');
    expect(parseUtterance('Build a barracks then train 3 engineers', lex).understood).toBe('Build a barracks, then Train 3 engineers');
  });
});
