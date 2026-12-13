/**
 * Normalization (card 1202, research/09 section 4.1), Wispr Flow aware:
 * dictation arrives as one finished burst with a capitalized first word,
 * end punctuation and smart quotes ("Build a refinery."), and typed text
 * arrives however the player types it. Both come out the same: lowercase,
 * no punctuation or quotes, one space between words, number words as
 * digits, fillers ("please", "can you", "go ahead and", "um") removed.
 *
 * Pure: a string in, a string out.
 */

/** Number words read as digits. */
export const NUMBER_WORDS: Readonly<Record<string, number>> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
};

/** Quantity phrases that stand for a number (research/09 section 4.1). */
const QUANTITY_PHRASES: readonly (readonly [RegExp, string])[] = [
  [/\ba couple of\b/g, '2'],
  [/\ba couple\b/g, '2'],
  [/\ba pair of\b/g, '2'],
  [/\ba few\b/g, '3'],
  [/\ba dozen\b/g, '12'],
  [/\bdozen\b/g, '12'],
];

const ORDINAL_DIGITS: Readonly<Record<string, string>> = {
  '1st': 'first',
  '2nd': 'second',
  '3rd': 'third',
  '4th': 'fourth',
  '5th': 'fifth',
  '6th': 'sixth',
  '7th': 'seventh',
  '8th': 'eighth',
  '9th': 'ninth',
  '10th': 'tenth',
};

/** Fillers dropped at the start (longest first, repeatedly). */
const LEADING_FILLERS: readonly string[] = [
  'go ahead and',
  'i want you to',
  'i would like you to',
  'i would like to',
  'id like you to',
  'id like to',
  'i want to',
  'can you please',
  'could you please',
  'would you please',
  'can you',
  'could you',
  'would you',
  'will you',
  'please',
  'lets',
  'let us',
  'okay',
  'ok',
  'alright',
  'right',
  'um',
  'uh',
  'er',
  'hmm',
  'hey',
  'vesper',
  'commander',
  'sir',
  'so',
  'just',
  'now',
  'and',
];

/** Fillers dropped at the end (longest first, repeatedly). */
const TRAILING_FILLERS: readonly string[] = ['right now', 'thank you', 'for me', 'please', 'now', 'asap', 'immediately', 'okay', 'ok', 'sir'];

/** Fillers dropped anywhere. */
const ANYWHERE_FILLERS = new Set(['please', 'um', 'uh', 'er', 'erm', 'hmm', 'uhm']);

/** Lowercase, plain quotes and dashes, `;` read as "then". */
function cleanCharacters(text: string): string {
  return text
    .replace(/[‘’‚‛′`´]/g, "'")
    .replace(/[“”„‟″]/g, '"')
    .replace(/[‐-―−]/g, ' ')
    .toLowerCase()
    .replace(/[;\n\r]+/g, ' then ')
    .replace(/&/g, ' and ')
    .replace(/#/g, ' number ')
    .replace(/%/g, ' ');
}

/** "what's" reads "whats", "enemy's" reads "enemy", other apostrophes go. */
function contractions(text: string): string {
  return text
    .replace(/\b(what|that|it|let|here|there|where|who)'s\b/g, '$1s')
    .replace(/\b([a-z]+)'s\b/g, '$1')
    .replace(/\b([a-z]+)s'(?=\s|$)/g, '$1s')
    .replace(/'/g, '');
}

function numberWords(words: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    const n = NUMBER_WORDS[w];
    if (n === undefined) {
      out.push(ORDINAL_DIGITS[w] ?? w);
      continue;
    }
    // "twenty one" reads 21.
    const next = words[i + 1];
    const unit = next !== undefined ? NUMBER_WORDS[next] : undefined;
    if (n >= 20 && n % 10 === 0 && unit !== undefined && unit > 0 && unit < 10) {
      out.push(String(n + unit));
      i++;
      continue;
    }
    out.push(String(n));
  }
  return out;
}

function dropPhrase(words: string[], phrases: readonly string[], atStart: boolean): boolean {
  for (const p of phrases) {
    const parts = p.split(' ');
    if (parts.length > words.length) continue;
    const at = atStart ? 0 : words.length - parts.length;
    if (parts.every((w, k) => words[at + k] === w)) {
      words.splice(at, parts.length);
      return true;
    }
  }
  return false;
}

/**
 * Normalizes one utterance. "Build a refinery." and "build a refinery"
 * give the same string; "Please train five riflemen" gives
 * "train 5 riflemen".
 */
export function normalize(text: string): string {
  let s = contractions(cleanCharacters(text));
  s = s
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\b(group|team|squad|speed)(\d+)\b/g, '$1 $2')
    .replace(/\b([a-z]+)(\d+)\b/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim();
  for (const [re, digits] of QUANTITY_PHRASES) s = s.replace(re, digits);
  let words = s.split(' ').filter((w) => w.length > 0 && !ANYWHERE_FILLERS.has(w));
  words = numberWords(words);
  // A filler alone ("okay", "now") stays: it may be the whole command ("now" is nothing, "right" is a direction).
  while (words.length > 1 && dropPhrase(words, LEADING_FILLERS, true));
  while (words.length > 1 && dropPhrase(words, TRAILING_FILLERS, false));
  return words.join(' ');
}
