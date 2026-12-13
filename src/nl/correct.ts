/**
 * Correction of dictation errors (card 1202, research/09 section 4.2), two
 * layers, cheapest and most precise first:
 *
 * 1. The known mishearings table (assets/src/nl/mishearings.json): exact
 *    word-for-word phrase replacement ("war factor" to "war factory").
 * 2. For each word still not in the lexicon: a two-word join ("gun boat"),
 *    a split ("warfactory"), then sound-alike plus edit-distance matching
 *    against the lexicon's words. The allowed distance scales with word
 *    length (none under 4 letters, 1 up to 5, 2 up to 8, 3 beyond); a
 *    matching sound key and first letter break ties; a tie that remains
 *    is left unknown, because a wrong command is worse than none.
 *
 * Fuzzy matching never produces a protected word (sell, cancel, all, the
 * army words), so a misheard word can never turn into a destructive order
 * or widen a selection. Digits are never corrected.
 *
 * Words that stay unknown are reported; `recordMiss` keeps a local list
 * (capped) that card 1203 persists, so the table grows from real play.
 */
import mishearingsJson from '../../assets/src/nl/mishearings.json';
import type { Lexicon } from './lexicon';
import { phraseOf } from './lexicon';
import { NUMBER_WORDS } from './normalize';

export interface Mishearing {
  heard: string;
  means: string;
  /** "quantity": only right after a number, a, all, every or my. */
  after?: 'quantity';
}

export interface Correction {
  from: string;
  to: string;
  kind: 'alias' | 'join' | 'split' | 'fuzzy';
}

export interface CorrectResult {
  tokens: string[];
  /** Per output token: it came from fuzzy matching (the parser drops the verb exactness bonus). */
  fuzzy: boolean[];
  corrections: Correction[];
  /** Words left unknown after both layers. */
  unknown: string[];
  /** Unknown words closest to a protected word: never assumed, offered as a suggestion ("sel" to "sell"). */
  guarded: { word: string; nearest: string }[];
}

/** The mishearings table, normalized to lexicon phrase form. */
export const MISHEARINGS: readonly Mishearing[] = (mishearingsJson.pairs as readonly Mishearing[]).map((m) => {
  const out: Mishearing = { heard: phraseOf(m.heard), means: phraseOf(m.means) };
  if (m.after) out.after = m.after;
  return out;
});

const QUANTITY_WORDS = new Set(['a', 'an', 'all', 'every', 'my', 'our', 'the', 'some']);

// ---------------------------------------------------------------- distance and sound

/** Optimal string alignment distance (edits, with a swap of two neighbours as one), or max + 1 once above `max`. */
export function editDistance(a: string, b: string, max = Number.MAX_SAFE_INTEGER): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const n = b.length;
  let prev2 = new Array<number>(n + 1).fill(0);
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  let cur = new Array<number>(n + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    let rowMin = cur[0];
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2]! + 1);
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    [prev2, prev, cur] = [prev, cur, prev2];
  }
  return prev[n]!;
}

const SOUND: Readonly<Record<string, string>> = {
  b: 'P',
  p: 'P',
  f: 'F',
  v: 'F',
  c: 'K',
  k: 'K',
  q: 'K',
  g: 'J',
  j: 'J',
  s: 'S',
  z: 'S',
  d: 'T',
  t: 'T',
  m: 'N',
  n: 'N',
  l: 'L',
  r: 'R',
  x: 'KS',
};

/**
 * A simple sound key: the first sound, then the consonant skeleton with
 * look-alike sounds merged (m and n, d and t, s and z, b and p ...) and
 * repeats collapsed. "rifel" and "rifle" both read RFL.
 */
export function soundKey(word: string): string {
  const s = word
    .toLowerCase()
    .replace(/[^a-z]/g, '')
    .replace(/ph/g, 'f')
    .replace(/ck/g, 'k')
    .replace(/c(?=[eiy])/g, 's')
    .replace(/^kn/, 'n')
    .replace(/^wr/, 'r');
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    const code = SOUND[ch] ?? (i === 0 ? 'A' : '');
    if (code && !out.endsWith(code)) out += code;
  }
  return out;
}

/** Edits allowed for a word of this length (a 3-letter word gets 1 only when it sounds the same). */
export function maxEditsFor(length: number): number {
  if (length < 3) return 0;
  if (length <= 5) return 1;
  if (length <= 8) return 2;
  return 3;
}

interface Candidate {
  word: string;
  key: string;
  core: boolean;
  /** Corrections land on a number word as its digits. */
  out: string;
}

const candidateCache = new WeakMap<Lexicon, { open: Candidate[]; guarded: Candidate[] }>();

function candidatesOf(lexicon: Lexicon): { open: Candidate[]; guarded: Candidate[] } {
  let c = candidateCache.get(lexicon);
  if (!c) {
    const make = (w: string, out = w): Candidate => ({ word: w, key: soundKey(w), core: lexicon.coreWords.has(w), out });
    const numbers = Object.entries(NUMBER_WORDS).map(([w, n]) => ({ ...make(w, String(n)), core: true }));
    c = { open: [...lexicon.fuzzyWords.map((w) => make(w)), ...numbers], guarded: [...lexicon.protectedWords].map((w) => make(w)) };
    candidateCache.set(lexicon, c);
  }
  return c;
}

/** Two words that read the same way ("rifleman" and "riflemen" are both the rifle class), so a tie between them is no tie. */
function sameMeaning(lexicon: Lexicon, a: string, b: string): boolean {
  if (a === b) return true;
  const ea = lexicon.phrases.get(a)?.[0];
  const eb = lexicon.phrases.get(b)?.[0];
  if (!ea || !eb || ea.cls !== eb.cls) return false;
  if ((ea.cls === 'unit' || ea.cls === 'struct') && (eb.cls === 'unit' || eb.cls === 'struct')) return ea.tag === eb.tag;
  return JSON.stringify(ea) === JSON.stringify(eb);
}

/** The outcome of fuzzy matching one word. */
export type FuzzyMatch = { word: string } | { guarded: string } | undefined;

/**
 * The lexicon word a misheard word most likely is. Lower score wins: the
 * edits, less half an edit for the same sound key, a quarter for the same
 * first letter, 0.15 for a word of the core command vocabulary, 0.1 for
 * the same length, 0.05 for the same letters swapped and 0.02 per letter
 * of shared start. A 3-letter word
 * needs the same sound key or to start the candidate ("sto" for stop). Returns `{ guarded }` when a protected word (sell,
 * cancel, all ...) is at least as close as the best open word: the word
 * stays unknown and the parser offers that word instead of assuming it.
 * Undefined when nothing is close enough or two words tie.
 */
export function fuzzyMatch(word: string, lexicon: Lexicon, maxEdits = maxEditsFor(word.length)): FuzzyMatch {
  if (maxEdits === 0 || /\d/.test(word)) return undefined;
  const key = soundKey(word);
  const { open, guarded } = candidatesOf(lexicon);
  const scoreOf = (c: Candidate): number | undefined => {
    if (c.word.length < 3 || Math.abs(c.word.length - word.length) > maxEdits) return undefined;
    const d = editDistance(word, c.word, maxEdits);
    if (d > maxEdits) return undefined;
    const sameSound = c.key === key;
    if (word.length === 3 && !sameSound && !c.word.startsWith(word)) return undefined;
    // A short word is never read as a number ("tem" is them, not ten).
    if (c.out !== c.word && word.length < 4) return undefined;
    let prefix = 0;
    while (prefix < word.length && word[prefix] === c.word[prefix]) prefix++;
    const swapped = c.word.length === word.length && [...c.word].sort().join('') === [...word].sort().join('');
    return (
      d -
      (sameSound ? 0.5 : 0) -
      (prefix > 0 ? 0.25 : 0) -
      (c.core ? 0.15 : 0) -
      (c.word.length === word.length ? 0.1 : 0) -
      (swapped ? 0.05 : 0) -
      prefix * 0.02
    );
  };
  let best: Candidate | undefined;
  let bestScore = Number.POSITIVE_INFINITY;
  let tied = false;
  for (const c of open) {
    const sc = scoreOf(c);
    if (sc === undefined) continue;
    if (sc < bestScore - 1e-9) {
      best = c;
      bestScore = sc;
      tied = false;
    } else if (Math.abs(sc - bestScore) < 1e-9 && best && !sameMeaning(lexicon, c.out, best.out)) tied = true;
  }
  for (const c of guarded) {
    const sc = scoreOf(c);
    if (sc !== undefined && sc <= bestScore + 1e-9) return { guarded: c.word };
  }
  if (!best || tied) return undefined;
  return { word: best.out };
}

/** The open lexicon word a misheard word most likely is (see fuzzyMatch), or undefined. */
export function fuzzyWord(word: string, lexicon: Lexicon): string | undefined {
  const m = fuzzyMatch(word, lexicon);
  return m && 'word' in m ? m.word : undefined;
}

// ---------------------------------------------------------------- the two layers

function applyMishearings(tokens: readonly string[], table: readonly Mishearing[], corrections: Correction[]): string[] {
  const byFirst = new Map<string, { parts: string[]; m: Mishearing }[]>();
  for (const m of table) {
    const parts = m.heard.split(' ');
    const list = byFirst.get(parts[0]!) ?? [];
    list.push({ parts, m });
    byFirst.set(parts[0]!, list);
  }
  for (const list of byFirst.values()) list.sort((a, b) => b.parts.length - a.parts.length);
  const out: string[] = [];
  let i = 0;
  while (i < tokens.length) {
    const hit = (byFirst.get(tokens[i]!) ?? []).find(({ parts, m }) => {
      if (!parts.every((w, k) => tokens[i + k] === w)) return false;
      // "speed to" is "speed 2", but "speed to 3" is speed 3: a pair that means a number skips a number after it.
      const after = tokens[i + parts.length];
      if (/\d$/.test(m.means) && after !== undefined && (/^\d+$/.test(after) || NUMBER_WORDS[after] !== undefined)) return false;
      if (m.after !== 'quantity') return true;
      const prev = out[out.length - 1];
      return prev !== undefined && (/^\d+$/.test(prev) || QUANTITY_WORDS.has(prev));
    });
    if (!hit) {
      out.push(tokens[i]!);
      i++;
      continue;
    }
    corrections.push({ from: hit.m.heard, to: hit.m.means, kind: 'alias' });
    out.push(...hit.m.means.split(' '));
    i += hit.parts.length;
  }
  return out;
}

const known = (w: string, lexicon: Lexicon): boolean => lexicon.words.has(w) || /^\d+$/.test(w) || /^[b-h]$/.test(w);

/** Runs both correction layers over normalized tokens. Pure. */
export function correct(tokens: readonly string[], lexicon: Lexicon, table: readonly Mishearing[] = MISHEARINGS): CorrectResult {
  const corrections: Correction[] = [];
  const aliased = applyMishearings(tokens, table, corrections).map((w) => (NUMBER_WORDS[w] !== undefined ? String(NUMBER_WORDS[w]) : w));
  const out: string[] = [];
  const fuzzy: boolean[] = [];
  const unknown: string[] = [];
  const guarded: { word: string; nearest: string }[] = [];
  for (let i = 0; i < aliased.length; i++) {
    const w = aliased[i]!;
    if (known(w, lexicon)) {
      out.push(w);
      fuzzy.push(false);
      continue;
    }
    const next = aliased[i + 1];
    // Two words heard for one ("gun boat").
    if (next !== undefined && lexicon.words.has(w + next) && !lexicon.protectedWords.has(w + next)) {
      corrections.push({ from: `${w} ${next}`, to: w + next, kind: 'join' });
      out.push(w + next);
      fuzzy.push(false);
      i++;
      continue;
    }
    // One word heard for two ("warfactory").
    let split: [string, string] | undefined;
    for (let k = 2; k <= w.length - 2 && !split; k++) {
      const a = w.slice(0, k);
      const b = w.slice(k);
      if (lexicon.phrases.has(`${a} ${b}`)) split = [a, b];
    }
    if (split) {
      corrections.push({ from: w, to: split.join(' '), kind: 'split' });
      out.push(...split);
      fuzzy.push(false, false);
      continue;
    }
    // Sound-alike plus edit distance, for the word alone, else joined with an unknown next word (one edit at most).
    const single = fuzzyMatch(w, lexicon);
    if (single && 'guarded' in single) {
      guarded.push({ word: w, nearest: single.guarded });
    } else if (single) {
      corrections.push({ from: w, to: single.word, kind: 'fuzzy' });
      out.push(single.word);
      fuzzy.push(true);
      continue;
    } else if (next !== undefined && !known(next, lexicon)) {
      const joined = fuzzyMatch(w + next, lexicon, 1);
      if (joined && 'word' in joined) {
        corrections.push({ from: `${w} ${next}`, to: joined.word, kind: 'fuzzy' });
        out.push(joined.word);
        fuzzy.push(true);
        i++;
        continue;
      }
    }
    unknown.push(w);
    out.push(w);
    fuzzy.push(false);
  }
  return { tokens: out, fuzzy, corrections, unknown, guarded };
}

// ---------------------------------------------------------------- the miss log

export interface MissEntry {
  utterance: string;
  /** Words neither layer could place, or empty when the whole utterance failed to parse. */
  words: string[];
}

/** The miss log holds at most this many entries (research/09 section 12). */
export const MISS_LOG_CAP = 500;

const missLog: MissEntry[] = [];

/** Notes an utterance with unknown words, or one that failed to parse. Oldest entries drop past the cap. */
export function recordMiss(utterance: string, words: readonly string[]): void {
  missLog.push({ utterance, words: [...words] });
  if (missLog.length > MISS_LOG_CAP) missLog.splice(0, missLog.length - MISS_LOG_CAP);
}

/** The miss log, oldest first (card 1203 persists and exports it). */
export function getMissLog(): readonly MissEntry[] {
  return missLog;
}

export function clearMissLog(): void {
  missLog.length = 0;
}
