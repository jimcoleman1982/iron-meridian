import { describe, expect, it } from 'vitest';
import { normalize } from '../../src/nl/normalize';
import { tokenize } from '../../src/nl/tokenize';

describe('normalize (research/09 section 4.1)', () => {
  it('drops Wispr Flow formatting: capitals, end punctuation, smart quotes', () => {
    expect(normalize('Build a refinery.')).toBe('build a refinery');
    expect(normalize('“Build a refinery.”')).toBe('build a refinery');
    expect(normalize('Fall back!')).toBe('fall back');
    expect(normalize('Tanks, attack move to the enemy base')).toBe('tanks attack move to the enemy base');
    expect(normalize('What’s ready?')).toBe('whats ready');
  });

  it('collapses whitespace and reads hyphens as spaces', () => {
    expect(normalize('  attack-move   to\tthe   front  ')).toBe('attack move to the front');
    expect(normalize(`north${String.fromCharCode(0x2014)}east`)).toBe('north east');
  });

  it('turns number words into digits', () => {
    expect(normalize('Train five riflemen')).toBe('train 5 riflemen');
    expect(normalize('group one attack')).toBe('group 1 attack');
    expect(normalize('build twenty one walls')).toBe('build 21 walls');
    expect(normalize('a couple of tanks')).toBe('2 tanks');
    expect(normalize('a few engineers')).toBe('3 engineers');
    expect(normalize('a dozen dogs')).toBe('12 dogs');
    expect(normalize('sell the 2nd silo')).toBe('sell the second silo');
  });

  it('removes fillers', () => {
    expect(normalize('Please train five riflemen')).toBe('train 5 riflemen');
    expect(normalize('Can you build a power plant please')).toBe('build a power plant');
    expect(normalize('Okay, um, go ahead and build a barracks.')).toBe('build a barracks');
    expect(normalize('Vesper, scatter now')).toBe('scatter');
    expect(normalize("Let's pause the game")).toBe('pause the game');
    expect(normalize('uh retreat right now')).toBe('retreat');
  });

  it('reads possessives and contractions', () => {
    expect(normalize("attack the enemy's refinery")).toBe('attack the enemy refinery');
    expect(normalize("the refinery's")).toBe('the refinery');
  });

  it('splits glued letters and digits, and reads ; as then', () => {
    expect(normalize('group1 attack; group2 retreat')).toBe('group 1 attack then group 2 retreat');
    expect(normalize('move to b4')).toBe('move to b 4');
  });

  it('is idempotent and keeps an empty input empty', () => {
    for (const t of ['Build a refinery.', 'Please, can you train 5 riflemen?', '']) expect(normalize(normalize(t))).toBe(normalize(t));
    expect(normalize('')).toBe('');
    expect(normalize('...')).toBe('');
    expect(tokenize(normalize('  '))).toEqual([]);
  });
});
