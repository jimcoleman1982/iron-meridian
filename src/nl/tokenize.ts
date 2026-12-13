/**
 * Tokenize, chunk and tag (card 1202, research/09 section 4): split the
 * normalized text into words, then group words into the longest lexicon
 * phrases ("war factory", "attack move", "north of") and tag each chunk
 * with its lexicon class. Digits become `num` chunks, single letters B to
 * H become grid `letter` chunks, and anything else is `unknown`.
 *
 * Pure: tokens and a lexicon in, chunks out.
 */
import type { LexEntry, Lexicon } from './lexicon';

/** A chunk's meaning: a lexicon entry, or one of the word shapes the lexicon does not list. */
export type ChunkEntry = LexEntry | { cls: 'num'; value: number } | { cls: 'letter'; col: string } | { cls: 'unknown' };

export interface Chunk {
  /** The main meaning. */
  e: ChunkEntry;
  /** Other meanings of the same phrase ("power" is also a question). */
  alts: readonly LexEntry[];
  /** The words. */
  text: string;
  /** Token range [start, end). */
  start: number;
  end: number;
  /** Some word in it came from fuzzy correction (not the mishearings table). */
  fuzzy: boolean;
}

/** Splits normalized text into words. */
export function tokenize(normalized: string): string[] {
  return normalized.split(' ').filter((w) => w.length > 0);
}

/** Production verbs after which "to", "too" and "for" are heard numbers ("train to tanks" is 2). */
const COUNTING_VERBS = new Set(['build', 'train', 'setProduction', 'cancelProduction', 'sell']);
const HOMOPHONE_NUMBERS: Readonly<Record<string, number>> = { to: 2, too: 2, for: 4 };

/**
 * Greedy longest-match chunking. `fuzzy[i]` marks token i as fuzzy
 * corrected, so the parser can drop the verb exactness bonus.
 */
export function chunk(tokens: readonly string[], lexicon: Lexicon, fuzzy: readonly boolean[] = []): Chunk[] {
  const out: Chunk[] = [];
  let i = 0;
  while (i < tokens.length) {
    let matched: Chunk | undefined;
    const longest = Math.min(lexicon.maxPhraseWords, tokens.length - i);
    for (let n = longest; n >= 1 && !matched; n--) {
      const text = tokens.slice(i, i + n).join(' ');
      const list = lexicon.phrases.get(text);
      if (!list || list.length === 0) continue;
      matched = { e: list[0]!, alts: list.slice(1), text, start: i, end: i + n, fuzzy: fuzzy.slice(i, i + n).some(Boolean) };
    }
    if (!matched) {
      const w = tokens[i]!;
      let e: ChunkEntry;
      if (/^\d+$/.test(w)) e = { cls: 'num', value: Number(w) };
      else if (/^[b-h]$/.test(w)) e = { cls: 'letter', col: w };
      else e = { cls: 'unknown' };
      matched = { e, alts: [], text: w, start: i, end: i + 1, fuzzy: fuzzy[i] === true };
    }
    out.push(matched);
    i = matched.end;
  }
  // "train to tanks": a homophone of two or four between a counting verb and a unit or structure.
  for (let k = 1; k + 1 < out.length; k++) {
    const c = out[k]!;
    const value = HOMOPHONE_NUMBERS[c.text];
    const prev = out[k - 1]!.e;
    const next = out[k + 1]!.e;
    if (value === undefined || prev.cls !== 'verb' || !COUNTING_VERBS.has(prev.verb)) continue;
    if (next.cls !== 'unit' && next.cls !== 'struct') continue;
    out[k] = { ...c, e: { cls: 'num', value }, alts: [] };
  }
  return out;
}
