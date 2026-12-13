/**
 * The offline grammar's parser (card 1202, research/09 sections 3 to 5):
 * normalize, tokenize, correct, chunk and tag, split into clauses ("then",
 * "and then", and "and" when a verb follows), then score every pattern
 * that could fit each clause (patterns.ts) and keep the best. The result
 * is an `NLResult` with symbolic commands (src/shared/command-schema.ts);
 * src/sim/resolve.ts turns them into unit ids and cells.
 *
 * Pure: the same text, lexicon and options always give the same result,
 * with no clock, randomness or I/O.
 *
 * Slot rules worth knowing (research/09 sections 5.2 and 6):
 * - "make" or "build" with a structure is build, with a unit is train.
 * - A bare "3 heavy tanks" is train; a bare "all tanks" is select.
 * - Counts: "all tanks" and a bare plural "tanks" mean all of them; "the
 *   tanks" and "damaged tanks" carry no count; a singular "the MCV" is one.
 * - "go to X" with nothing selected and no subject is a camera jump.
 * - "new infantry go to X" is a rally for the factory that builds them;
 *   "send them" right after a train in the same utterance is a rally for
 *   that unit (research/09 example 40).
 * - An order with no subject takes the previous clause's subject, else the
 *   selection, else the last command's units, else fails "noSubject".
 * - Attack targets default to the enemy's things; every other entity
 *   reference defaults to the player's own.
 */
import type { Command, Dir, EntityRef, LocationRef, NLErrorCode, NLResult, SubjectRef } from '../shared/command-schema';
import { correct, editDistance, type Correction } from './correct';
import { HELP, labelOf, type LexEntry, type Lexicon, type VerbCat } from './lexicon';
import { normalize } from './normalize';
import { PATTERN_BY_ID, scorePattern, type PatternDef } from './patterns';
import { chunk, tokenize, type Chunk, type ChunkEntry } from './tokenize';

export interface ParseOptions {
  /** The player has units selected (default true). "go to X" with nothing selected moves the camera. */
  hasSelection?: boolean;
  /** The previous command's units are still known (default false): an order with no subject and no selection goes to them. */
  hasLastSubject?: boolean;
}

/** An NLResult plus what correction did, for the toast and the miss log. */
export interface NLParse extends NLResult {
  corrections: Correction[];
  /** Words neither the mishearings table nor fuzzy matching could place. */
  unknownWords: string[];
}

type NLError = NonNullable<NLResult['error']>;
type VerbEntry = Extract<LexEntry, { cls: 'verb' }>;

// ---------------------------------------------------------------- chunk helpers

const isCls = (c: Chunk | undefined, cls: ChunkEntry['cls']): boolean => c !== undefined && c.e.cls === cls;

function entryOf<K extends ChunkEntry['cls']>(c: Chunk | undefined, cls: K): Extract<ChunkEntry, { cls: K }> | undefined {
  if (!c) return undefined;
  if (c.e.cls === cls) return c.e as Extract<ChunkEntry, { cls: K }>;
  return c.alts.find((a) => a.cls === cls) as Extract<ChunkEntry, { cls: K }> | undefined;
}

/** Function words: unconsumed ones cost little. */
const FUNCTION_CLASSES = new Set<ChunkEntry['cls']>(['the', 'art', 'rel', 'of', 'and', 'as', 'except']);
/** Content words that may never be left over. */
const CONTENT_CLASSES = new Set<ChunkEntry['cls']>(['unit', 'struct', 'landmark']);

// ---------------------------------------------------------------- noun phrases

type Qty = number | 'all' | 'half' | 'some' | 'max';

interface Determiners {
  qty?: Qty;
  det?: 'the' | 'art' | 'owner';
  owner?: 'self' | 'enemy';
  state?: 'idle' | 'damaged' | 'new';
  ord?: number;
  next: number;
}

/** Reads "the", "a", "all", "3", "my", "enemy", "damaged", "second" before a head noun. */
function determiners(w: readonly Chunk[], i: number, end: number): Determiners {
  const d: Determiners = { next: i };
  let j = i;
  while (j < end) {
    const c = w[j]!;
    const e = c.e;
    if (e.cls === 'the') d.det ??= 'the';
    else if (e.cls === 'art') {
      d.det ??= 'art';
      d.qty ??= 1;
    } else if (e.cls === 'qty') d.qty = e.value;
    else if (e.cls === 'num' && (isCls(w[j + 1], 'unit') || isCls(w[j + 1], 'struct') || isCls(w[j + 1], 'state') || isCls(w[j + 1], 'owner'))) d.qty = e.value;
    else if (e.cls === 'owner') {
      d.owner = e.owner;
      d.det ??= 'owner';
    } else if (e.cls === 'state') d.state = e.state;
    else if (e.cls === 'ord') d.ord = e.n;
    else if (e.cls === 'of' && d.qty !== undefined) {
      /* "3 of the tanks" */
    } else break;
    j++;
  }
  d.next = j;
  return d;
}

interface ObjectNP {
  d: Determiners;
  kind: 'unit' | 'struct';
  tag: string;
  plural: boolean;
  from: number;
  to: number;
}

/** [determiners] UNIT|STRUCT */
function objectNP(w: readonly Chunk[], i: number, end: number): ObjectNP | null {
  const d = determiners(w, i, end);
  const head = w[d.next];
  if (d.next >= end || !head) return null;
  if (head.e.cls !== 'unit' && head.e.cls !== 'struct') return null;
  return { d, kind: head.e.cls, tag: head.e.tag, plural: head.e.plural, from: i, to: d.next + 1 };
}

interface Parsed<T> {
  value: T;
  to: number;
}

/** A place: landmark, edge, offset, entity, group, grid or between. */
function locationAt(w: readonly Chunk[], i: number, end: number, ownerDefault: 'self' | 'enemy'): Parsed<LocationRef> | null {
  let j = i;
  const rel = entryOf(w[j], 'rel');
  if (rel && w[j]!.e.cls === 'rel') {
    if (rel.rel === 'between') {
      const a = locationAt(w, j + 1, end, ownerDefault);
      if (!a || !isCls(w[a.to], 'and')) return null;
      const b = locationAt(w, a.to + 1, end, ownerDefault);
      if (!b) return null;
      return { value: { kind: 'between', a: a.value, b: b.value }, to: b.to };
    }
    j++;
    while (j < end && isCls(w[j], 'rel')) j++;
  }
  if (isCls(w[j], 'the')) j++;
  if (j >= end) return null;
  const c = w[j]!;
  // DIR: "north of X", "the north ore field", "the north".
  if (c.e.cls === 'dir') {
    const dir = c.e.dir;
    if (isCls(w[j + 1], 'of')) {
      // "north of X" where X does not parse is no place at all, not "the north".
      const from = locationAt(w, j + 2, end, ownerDefault);
      return from ? { value: { kind: 'offset', from: from.value, dir }, to: from.to } : null;
    }
    const lm = entryOf(w[j + 1], 'landmark');
    if (lm && j + 1 < end) return { value: { kind: 'landmark', name: lm.name, dir }, to: j + 2 };
    return { value: { kind: 'edge', dir }, to: j + 1 };
  }
  // Landmark, with a direction after it: "the ore field to the north", "the bridge north".
  const lm = entryOf(c, 'landmark');
  if (lm && (c.e.cls === 'landmark' || c.e.cls === 'verb')) {
    let k = j + 1;
    let dir: Dir | undefined;
    if (k < end && isCls(w[k], 'dir') && !isCls(w[k + 1], 'of')) {
      dir = (w[k]!.e as { dir: Dir }).dir;
      k++;
    } else if (k < end && isCls(w[k], 'rel')) {
      let m = k + 1;
      if (isCls(w[m], 'the')) m++;
      if (m < end && isCls(w[m], 'dir') && !isCls(w[m + 1], 'of')) {
        dir = (w[m]!.e as { dir: Dir }).dir;
        k = m + 1;
      }
    }
    const value: LocationRef = dir ? { kind: 'landmark', name: lm.name, dir } : { kind: 'landmark', name: lm.name };
    return { value, to: k };
  }
  // "the enemy" alone is their base.
  if (c.e.cls === 'owner' && c.e.owner === 'enemy' && !isCls(w[j + 1], 'unit') && !isCls(w[j + 1], 'struct') && !isCls(w[j + 1], 'ord')) {
    return { value: { kind: 'landmark', name: 'enemyBase' }, to: j + 1 };
  }
  // "group 2" as a place.
  if (c.e.cls === 'groupWord' && isCls(w[j + 1], 'num')) {
    return { value: { kind: 'group', id: (w[j + 1]!.e as { value: number }).value }, to: j + 2 };
  }
  // Grid: "bravo 4", "b 4", "a 4".
  const col = c.e.cls === 'nato' ? c.e.col : c.e.cls === 'letter' ? c.e.col : c.e.cls === 'art' && c.text === 'a' ? 'a' : undefined;
  const rowChunk = w[j + 1];
  if (col !== undefined && rowChunk && rowChunk.e.cls === 'num' && j + 1 < end && rowChunk.e.value >= 1 && rowChunk.e.value <= 8) {
    return { value: { kind: 'grid', col, row: rowChunk.e.value }, to: j + 2 };
  }
  const ent = entityAt(w, j, end, ownerDefault);
  if (ent) return { value: { kind: 'entity', ref: ent.value }, to: ent.to };
  return null;
}

/** [the] [owner] [ordinal] UNIT|STRUCT [near PLACE] */
function entityAt(w: readonly Chunk[], i: number, end: number, ownerDefault: 'self' | 'enemy'): (Parsed<EntityRef> & { np: ObjectNP }) | null {
  const np = objectNP(w, i, end);
  if (!np) return null;
  const ref: EntityRef = { owner: np.d.owner ?? ownerDefault };
  if (np.kind === 'struct') ref.structTag = np.tag;
  else ref.unitTag = np.tag;
  if (np.d.ord !== undefined) ref.ordinal = np.d.ord;
  let to = np.to;
  const rel = w[to];
  if (rel && rel.e.cls === 'rel' && rel.e.rel === 'near' && to < end) {
    const near = locationAt(w, to + 1, end, 'self');
    if (near) {
      ref.near = near.value;
      to = near.to;
    }
  }
  return { value: ref, to, np };
}

/** Does a subject start here? `unitHeads` lets a bare unit start one (move, deploy, stop), not just them, army or a group. */
function subjectStarts(w: readonly Chunk[], i: number, unitHeads: boolean): boolean {
  const c = w[i];
  if (!c) return false;
  if (c.e.cls === 'them' || c.e.cls === 'army' || (c.e.cls === 'groupWord' && isCls(w[i + 1], 'num'))) return true;
  if (c.e.cls === 'qty' && isCls(w[i + 1], 'them')) return true;
  if (!unitHeads) return false;
  const d = determiners(w, i, w.length);
  return isCls(w[d.next], 'unit') && d.owner !== 'enemy';
}

interface SubjectOptions {
  allowNear: boolean;
}

/** One selector: them, army, group N [and M], or [determiners] UNIT [near PLACE]. */
function selectorAt(w: readonly Chunk[], i: number, end: number, o: SubjectOptions): Parsed<SubjectRef> | null {
  const c = w[i];
  if (!c || i >= end) return null;
  if (c.e.cls === 'them') return { value: { kind: 'selection' }, to: i + 1 };
  if (c.e.cls === 'qty' && c.e.value === 'all' && isCls(w[i + 1], 'them')) return { value: { kind: 'selection' }, to: i + 2 };
  if (c.e.cls === 'army') return { value: { kind: 'army' }, to: i + 1 };
  if (c.e.cls === 'groupWord') {
    const ids: number[] = [];
    let j = i + 1;
    while (j < end && isCls(w[j], 'num')) {
      ids.push((w[j]!.e as { value: number }).value);
      j++;
      if (isCls(w[j], 'and') && isCls(w[j + 1], 'num')) j++;
    }
    if (ids.length === 0) return null;
    return { value: { kind: 'group', ids }, to: j };
  }
  const d = determiners(w, i, end);
  const head = w[d.next];
  if (!head || d.next >= end || head.e.cls !== 'unit' || d.owner === 'enemy') return null;
  const tag = head.e.tag;
  const plural = head.e.plural;
  let to = d.next + 1;
  let near: LocationRef | undefined;
  const rel = w[to];
  if (o.allowNear && rel && rel.e.cls === 'rel' && rel.e.rel === 'near') {
    const at = locationAt(w, to + 1, end, 'self');
    if (at) {
      near = at.value;
      to = at.to;
    }
  }
  const ref: Extract<SubjectRef, { kind: 'type' }> = { kind: 'type', tags: [tag] };
  const count = subjectCount(d, plural, near !== undefined);
  if (count !== undefined) ref.count = count;
  if (d.state) ref.state = d.state;
  if (near) ref.near = near;
  return { value: ref, to };
}

/** The count a subject phrase carries (see the header). */
function subjectCount(d: Determiners, plural: boolean, hasNear: boolean): number | 'all' | 'half' | undefined {
  if (typeof d.qty === 'number') return d.qty;
  if (d.qty === 'all' || d.qty === 'max') return 'all';
  if (d.qty === 'half' || d.qty === 'some') return 'half';
  if (d.det === 'the') return plural ? undefined : 1;
  if (d.det === 'owner') return plural ? 'all' : 1;
  if (!plural) return 1;
  return d.state || hasNear ? undefined : 'all';
}

/** A subject: selectors joined by "and" or "plus", with an optional "except UNIT". */
function subjectAt(w: readonly Chunk[], i: number, end: number, o: SubjectOptions): Parsed<SubjectRef> | null {
  const parts: SubjectRef[] = [];
  let j = i;
  for (;;) {
    const s = selectorAt(w, j, end, o);
    if (!s) break;
    parts.push(s.value);
    j = s.to;
    if (isCls(w[j], 'and') && selectorAt(w, j + 1, end, o)) {
      j++;
      continue;
    }
    // "tanks and infantry" with no determiner on the second.
    break;
  }
  if (parts.length === 0) return null;
  let except: string[] | undefined;
  if (isCls(w[j], 'except')) {
    const tags: string[] = [];
    let k = j + 1;
    for (;;) {
      const np = objectNP(w, k, end);
      if (!np || np.kind !== 'unit') break;
      tags.push(np.tag);
      k = np.to;
      if (isCls(w[k], 'and') && objectNP(w, k + 1, end)) k++;
      else break;
    }
    if (tags.length > 0) {
      except = tags;
      j = k;
    }
  }
  let value = mergeSubjects(parts);
  if (except) {
    value = value.kind === 'type' ? { ...value, except } : { kind: 'type', tags: ['combat'], count: 'all', except };
  }
  return { value, to: j };
}

function mergeSubjects(parts: SubjectRef[]): SubjectRef {
  if (parts.length === 1) return parts[0]!;
  if (parts.every((p) => p.kind === 'group')) return { kind: 'group', ids: parts.flatMap((p) => (p.kind === 'group' ? p.ids : [])) };
  if (parts.every((p) => p.kind === 'type')) {
    const types = parts as Extract<SubjectRef, { kind: 'type' }>[];
    const same = (a: Extract<SubjectRef, { kind: 'type' }>, b: Extract<SubjectRef, { kind: 'type' }>): boolean =>
      a.count === b.count && a.state === b.state && JSON.stringify(a.near) === JSON.stringify(b.near);
    if (types.every((t) => same(t, types[0]!))) return { ...types[0]!, tags: types.flatMap((t) => t.tags) };
  }
  return { kind: 'union', parts };
}

// ---------------------------------------------------------------- clause context

interface ClauseCtx {
  /** Working chunks: fillers and unknown words dropped. */
  w: Chunk[];
  /** Unknown words dropped from the clause. */
  unknown: number;
  /** Index in `w` of the verb, or -1. */
  verbAt: number;
  verb: VerbEntry | undefined;
  opts: Required<ParseOptions>;
  lexicon: Lexicon;
  /** The previous clause in the same utterance. */
  prev: { command: Command; subject: SubjectRef | undefined } | undefined;
}

interface Built {
  command: Command;
  /** The explicit subject, carried to a following clause with none. */
  subject?: SubjectRef;
  used: boolean[];
  required: number;
  optional: number;
  /** Verb bonus override (patterns with no verb). */
  verbBonus?: number;
}

type BuildResult = Built | { error: NLError } | null;

const err = (code: NLErrorCode, message: string): { error: NLError } => ({ error: { code, message } });

/** Marks [from, to) used. */
function mark(used: boolean[], from: number, to: number): void {
  for (let k = from; k < to; k++) used[k] = true;
}

/** Verb bonus for the clause's verb chunk. */
function verbBonus(ctx: ClauseCtx): number {
  const chunkAt = ctx.w[ctx.verbAt];
  if (!ctx.verb || !chunkAt) return 0;
  if (chunkAt.fuzzy) return 0;
  return ctx.verb.canonical ? 0.2 : 0.1;
}

/** A subject spanning exactly [from, to), or undefined when the range is empty; null when it does not parse. */
function wholeSubject(ctx: ClauseCtx, from: number, to: number, o: SubjectOptions): SubjectRef | undefined | null {
  if (from >= to) return undefined;
  const s = subjectAt(ctx.w, from, to, o);
  if (!s || s.to !== to) return null;
  return s.value;
}

/** The subject when none was spoken (header), or an error. */
function defaultSubject(ctx: ClauseCtx, verbWord: string): SubjectRef | { error: NLError } {
  if (ctx.prev?.subject) return ctx.prev.subject;
  if (ctx.opts.hasSelection) return { kind: 'selection' };
  if (ctx.opts.hasLastSubject) return { kind: 'lastSubject' };
  return err('noSubject', `Who should ${verbWord}? Try 'all tanks ${verbWord} the enemy base'.`);
}

const isError = (x: unknown): x is { error: NLError } => typeof x === 'object' && x !== null && 'error' in x;

/**
 * The parts of an order clause: a subject before the verb, or (when
 * `postSubject`) right after it, then a place or target in the rest.
 */
interface OrderParts {
  subject: SubjectRef | undefined;
  used: boolean[];
  /** Where the place or target starts. */
  restFrom: number;
}

function orderParts(ctx: ClauseCtx, postSubject: 'units' | 'refs' | 'none', allowNearAfter: boolean): OrderParts | null {
  const { w, verbAt } = ctx;
  const used = new Array<boolean>(w.length).fill(false);
  mark(used, verbAt, verbAt + 1);
  const pre = wholeSubject(ctx, 0, verbAt, { allowNear: true });
  if (pre === null) return null;
  if (pre) mark(used, 0, verbAt);
  let restFrom = verbAt + 1;
  let subject = pre;
  if (!subject && postSubject !== 'none' && subjectStarts(w, restFrom, postSubject === 'units')) {
    const s = subjectAt(w, restFrom, w.length, { allowNear: allowNearAfter });
    if (s) {
      subject = s.value;
      mark(used, restFrom, s.to);
      restFrom = s.to;
    }
  }
  return { subject, used, restFrom };
}

/** A place spanning [from, end) of the clause, marked used. */
function placeToEnd(ctx: ClauseCtx, from: number, used: boolean[], ownerDefault: 'self' | 'enemy'): LocationRef | undefined {
  if (from >= ctx.w.length) return undefined;
  const at = locationAt(ctx.w, from, ctx.w.length, ownerDefault);
  if (!at) return undefined;
  mark(used, from, at.to);
  return at.value;
}

// ---------------------------------------------------------------- pattern builders

const PRODUCTION_VERBS = new Set<VerbCat>(['build', 'train']);

function buildP1(ctx: ClauseCtx): BuildResult {
  if (!ctx.verb || !PRODUCTION_VERBS.has(ctx.verb.verb)) return null;
  const np = objectNP(ctx.w, ctx.verbAt + 1, ctx.w.length);
  if (!np || np.kind !== 'struct') return null;
  const used = new Array<boolean>(ctx.w.length).fill(false);
  mark(used, ctx.verbAt, np.to);
  const command: Extract<Command, { op: 'build' }> = { op: 'build', struct: np.tag };
  let optional = np.d.qty !== undefined ? 1 : 0;
  if (typeof np.d.qty === 'number' && np.d.qty > 1) command.count = np.d.qty;
  const at = placeToEnd(ctx, np.to, used, 'self');
  if (at) {
    command.at = at;
    optional++;
  }
  return { command, used, required: 2, optional };
}

function buildP2(ctx: ClauseCtx): BuildResult {
  if (!ctx.verb || !PRODUCTION_VERBS.has(ctx.verb.verb)) return null;
  const np = objectNP(ctx.w, ctx.verbAt + 1, ctx.w.length);
  if (!np || np.kind !== 'unit') return null;
  const used = new Array<boolean>(ctx.w.length).fill(false);
  mark(used, ctx.verbAt, np.to);
  const q = np.d.qty;
  const count: number | 'max' = typeof q === 'number' ? q : q === 'max' || q === 'all' ? 'max' : q === 'some' ? 3 : 1;
  const command: Extract<Command, { op: 'train' }> = { op: 'train', unit: np.tag, count };
  let optional = q !== undefined ? 1 : 0;
  const fromWord = ctx.w[np.to];
  if (fromWord && fromWord.e.cls === 'rel' && fromWord.e.rel === 'from') {
    const f = entityAt(ctx.w, np.to + 1, ctx.w.length, 'self');
    if (f && f.np.kind === 'struct') {
      command.from = f.value;
      mark(used, np.to, f.to);
      optional++;
    }
  }
  return { command, used, required: 2, optional };
}

function buildP3(ctx: ClauseCtx): BuildResult {
  if (ctx.verbAt >= 0 || ctx.unknown > 0) return null;
  const first = ctx.w[0];
  if (!first || (first.e.cls !== 'num' && !(first.e.cls === 'qty' && typeof first.e.value === 'number'))) return null;
  const n = first.e.cls === 'num' ? first.e.value : (first.e as { value: number }).value;
  const head = ctx.w[1];
  if (!head || head.e.cls !== 'unit' || n < 1) return null;
  const used = new Array<boolean>(ctx.w.length).fill(false);
  mark(used, 0, 2);
  return { command: { op: 'train', unit: head.e.tag, count: n }, used, required: 2, optional: 0, verbBonus: 0 };
}

function buildP4(ctx: ClauseCtx): BuildResult {
  if (ctx.verb?.verb !== 'setProduction') return null;
  const np = objectNP(ctx.w, ctx.verbAt + 1, ctx.w.length);
  if (!np || np.kind !== 'unit') return ctx.w.length === 1 ? null : err('noTarget', 'Keep making what? Try \'keep making harvesters\'.');
  const used = new Array<boolean>(ctx.w.length).fill(false);
  mark(used, ctx.verbAt, np.to);
  const keep: number | 'repeat' | 'off' = ctx.verb.off ? 'off' : typeof np.d.qty === 'number' ? np.d.qty : 'repeat';
  return { command: { op: 'setProduction', unit: np.tag, keep }, used, required: 2, optional: typeof np.d.qty === 'number' ? 1 : 0 };
}

function buildP5(ctx: ClauseCtx): BuildResult {
  if (ctx.verb?.verb !== 'cancelProduction') return null;
  const np = objectNP(ctx.w, ctx.verbAt + 1, ctx.w.length);
  if (!np) return err('noTarget', 'Cancel what? Try \'cancel the medium tanks\'.');
  const used = new Array<boolean>(ctx.w.length).fill(false);
  mark(used, ctx.verbAt, np.to);
  const command: Extract<Command, { op: 'cancelProduction' }> = { op: 'cancelProduction', item: np.tag };
  const q = np.d.qty;
  if (typeof q === 'number' && q > 1) command.count = q;
  else if (q === 'all' || q === 'max' || (np.plural && typeof q !== 'number')) command.count = 'all';
  return { command, used, required: 2, optional: q !== undefined ? 1 : 0 };
}

function buildP6(ctx: ClauseCtx): BuildResult {
  if (ctx.verb?.verb !== 'select') return null;
  const used = new Array<boolean>(ctx.w.length).fill(false);
  mark(used, ctx.verbAt, ctx.verbAt + 1);
  const s = subjectAt(ctx.w, ctx.verbAt + 1, ctx.w.length, { allowNear: true });
  if (!s) return err('noSubject', 'Select what? Try \'select all tanks\'.');
  mark(used, ctx.verbAt + 1, s.to);
  const command: Extract<Command, { op: 'select' }> = { op: 'select', subject: s.value };
  if (ctx.verb.additive) command.additive = true;
  return { command, subject: s.value, used, required: 2, optional: 0 };
}

function buildP7(ctx: ClauseCtx): BuildResult {
  // With no verb, an unknown word may have been the verb ("cancle the tanks"): reject rather than select.
  if (ctx.verbAt >= 0 || ctx.unknown > 0) return null;
  const s = subjectAt(ctx.w, 0, ctx.w.length, { allowNear: true });
  if (!s) return null;
  const used = new Array<boolean>(ctx.w.length).fill(false);
  mark(used, 0, s.to);
  return { command: { op: 'select', subject: s.value }, subject: s.value, used, required: 1, optional: 0, verbBonus: 0 };
}

function buildP8(ctx: ClauseCtx): BuildResult {
  const { w } = ctx;
  const n = w.length;
  const last = w[n - 1];
  if (!last || last.e.cls !== 'num') return null;
  const group = last.e.value;
  // The tail: [as | to] [group] NUMBER.
  let tail = n - 1;
  const hasGroupWord = isCls(w[tail - 1], 'groupWord');
  if (hasGroupWord) tail--;
  const linkWord = w[tail - 1];
  const hasLink = isCls(linkWord, 'as') || (linkWord?.e.cls === 'rel' && linkWord.text === 'to');
  if (hasLink) tail--;
  const v = ctx.verb?.verb;
  const groupVerb = v === 'assignGroup' || (v === 'build' && w[ctx.verbAt]?.text === 'make') || v === 'set';
  let verbAt: number;
  if (groupVerb) verbAt = ctx.verbAt;
  else if (ctx.verbAt < 0 && isCls(w[0], 'groupWord') && !isCls(w[1], 'num')) verbAt = 0;
  else return null;
  if (verbAt >= tail || !(hasGroupWord || hasLink || v === 'assignGroup')) return null;
  const used = new Array<boolean>(n).fill(false);
  mark(used, verbAt, verbAt + 1);
  mark(used, tail, n);
  let subject: SubjectRef | undefined;
  const pre = wholeSubject(ctx, 0, verbAt, { allowNear: true });
  if (pre === null) return null;
  if (pre) {
    subject = pre;
    mark(used, 0, verbAt);
  } else {
    const mid = wholeSubject(ctx, verbAt + 1, tail, { allowNear: true });
    if (mid === null) return null;
    if (mid) {
      subject = mid;
      mark(used, verbAt + 1, tail);
    }
  }
  return { command: { op: 'assignGroup', subject: subject ?? { kind: 'selection' }, group }, used, required: 2, optional: subject ? 1 : 0 };
}

/** Shared by move (P9) and attack-move (P11). */
function movement(ctx: ClauseCtx, op: 'move' | 'attackMove', word: string): BuildResult {
  const parts = orderParts(ctx, 'units', false);
  if (!parts) return null;
  let { subject, restFrom } = parts;
  const used = parts.used;
  let to = placeToEnd(ctx, restFrom, used, 'self');
  if (!to && subject && restFrom > ctx.verbAt + 1) {
    // The words after the verb were the place after all ("go to the refinery").
    used.fill(false, ctx.verbAt + 1);
    subject = undefined;
    restFrom = ctx.verbAt + 1;
    to = placeToEnd(ctx, restFrom, used, 'self');
  }
  if (!to) return err('noTarget', `${word === 'go' ? 'Go' : 'Move'} where? Try '${word} to the bridge'.`);
  if (op === 'move' && subject) {
    // "new infantry go to the bridge": a rally for the factory that builds them.
    if (subject.kind === 'type' && subject.state === 'new' && subject.tags.length === 1) {
      const unit = subject.tags[0]!;
      const command: Extract<Command, { op: 'rally' }> = { op: 'rally', unit, to };
      const factory = ctx.lexicon.factoryOf(unit);
      if (factory) command.factory = factory;
      return { command, used, required: 2, optional: 1 };
    }
    // "train 3 engineers and send them to the bridge": a one-shot rally for that batch.
    if (subject.kind === 'selection' && ctx.prev?.command.op === 'train') {
      return { command: { op: 'rally', unit: ctx.prev.command.unit, to }, used, required: 2, optional: 1 };
    }
  }
  const explicit = subject;
  let who: SubjectRef;
  if (subject) who = subject;
  else {
    const d = defaultSubject(ctx, word);
    if (isError(d)) return d;
    who = d;
  }
  return { command: { op, subject: who, to }, subject: explicit ?? ctx.prev?.subject, used, required: 2, optional: explicit ? 1 : 0 };
}

function buildP9(ctx: ClauseCtx): BuildResult {
  const v = ctx.verb?.verb;
  if (v !== 'move' && v !== 'goto') return null;
  if (v === 'goto' && !ctx.opts.hasSelection && !ctx.prev?.subject && !ctx.opts.hasLastSubject) {
    // No one to send: P22 takes it as a camera jump unless a subject was spoken.
    const parts = orderParts(ctx, 'units', false);
    if (!parts?.subject) return null;
  }
  return movement(ctx, 'move', v === 'goto' ? 'go' : 'move');
}

function buildP10(ctx: ClauseCtx): BuildResult {
  if (ctx.verb?.verb !== 'attack') return null;
  const parts = orderParts(ctx, 'refs', false);
  if (!parts) return null;
  const { used, restFrom } = parts;
  let target: EntityRef | LocationRef | undefined;
  const ent = entityAt(ctx.w, restFrom, ctx.w.length, 'enemy');
  if (ent && ent.to === ctx.w.length) {
    target = ent.value;
    mark(used, restFrom, ent.to);
  } else {
    target = placeToEnd(ctx, restFrom, used, 'enemy');
    // "attack the base" means theirs; "my base" or "home" stays mine.
    const word = ctx.w.slice(restFrom).find((c) => c.e.cls === 'landmark')?.text;
    if (target?.kind === 'landmark' && target.name === 'myBase' && (word === 'base' || word === 'the base')) target = { ...target, name: 'enemyBase' };
  }
  const d = parts.subject ?? defaultSubject(ctx, 'attack');
  if (isError(d)) return d;
  if (!target) return err('noTarget', "Attack what? Try 'attack the enemy base'.");
  return { command: { op: 'attack', subject: d, target }, subject: parts.subject ?? ctx.prev?.subject, used, required: 2, optional: parts.subject ? 1 : 0 };
}

function buildP11(ctx: ClauseCtx): BuildResult {
  if (ctx.verb?.verb !== 'attackMove') return null;
  return movement(ctx, 'attackMove', 'attack move');
}

function buildP12(ctx: ClauseCtx): BuildResult {
  const v = ctx.verb?.verb;
  if (v !== 'guard' && v !== 'hold') return null;
  const parts = orderParts(ctx, 'refs', false);
  if (!parts) return null;
  const { used, restFrom } = parts;
  let at: EntityRef | LocationRef | undefined;
  if (restFrom < ctx.w.length) {
    const ent = entityAt(ctx.w, restFrom, ctx.w.length, 'self');
    if (ent && ent.to === ctx.w.length) {
      at = ent.value;
      mark(used, restFrom, ent.to);
    } else {
      at = placeToEnd(ctx, restFrom, used, 'self');
    }
  }
  const d = parts.subject ?? defaultSubject(ctx, 'guard');
  if (isError(d)) return d;
  const command: Extract<Command, { op: 'guard' }> = { op: 'guard', subject: d };
  if (at) command.at = at;
  return { command, subject: parts.subject ?? ctx.prev?.subject, used, required: 1, optional: (parts.subject ? 1 : 0) + (at ? 1 : 0) };
}

function buildP13(ctx: ClauseCtx): BuildResult {
  if (ctx.verb?.verb !== 'retreat') return null;
  const parts = orderParts(ctx, 'units', false);
  if (!parts) return null;
  const { used, restFrom } = parts;
  const to = placeToEnd(ctx, restFrom, used, 'self');
  const d = parts.subject ?? defaultSubject(ctx, 'retreat');
  if (isError(d)) return d;
  const command: Extract<Command, { op: 'retreat' }> = { op: 'retreat', subject: d };
  if (to) command.to = to;
  return { command, subject: parts.subject ?? ctx.prev?.subject, used, required: 1, optional: (parts.subject ? 1 : 0) + (to ? 1 : 0) };
}

function simpleOrder(ctx: ClauseCtx, verb: VerbCat, op: 'stop' | 'scatter'): BuildResult {
  if (ctx.verb?.verb !== verb) return null;
  const parts = orderParts(ctx, 'units', true);
  if (!parts) return null;
  const d = parts.subject ?? defaultSubject(ctx, op);
  if (isError(d)) return d;
  return { command: { op, subject: d }, subject: parts.subject ?? ctx.prev?.subject, used: parts.used, required: 1, optional: parts.subject ? 1 : 0 };
}

const buildP14 = (ctx: ClauseCtx): BuildResult => simpleOrder(ctx, 'stop', 'stop');
const buildP15 = (ctx: ClauseCtx): BuildResult => simpleOrder(ctx, 'scatter', 'scatter');

function buildP16(ctx: ClauseCtx): BuildResult {
  if (ctx.verb?.verb !== 'deploy') return null;
  const parts = orderParts(ctx, 'units', false);
  if (!parts) return null;
  const { used, restFrom } = parts;
  const at = placeToEnd(ctx, restFrom, used, 'self');
  let who: SubjectRef;
  if (parts.subject) who = parts.subject;
  else if (ctx.prev?.subject) who = ctx.prev.subject;
  else if (ctx.opts.hasSelection) who = { kind: 'selection' };
  else who = { kind: 'type', tags: ['mcv'], count: 1 };
  const command: Extract<Command, { op: 'deploy' }> = { op: 'deploy', subject: who };
  if (at) command.at = at;
  return { command, subject: parts.subject, used, required: 1, optional: (parts.subject ? 1 : 0) + (at ? 1 : 0) };
}

function buildP17(ctx: ClauseCtx): BuildResult {
  if (ctx.verb?.verb !== 'sell') return null;
  const ent = entityAt(ctx.w, ctx.verbAt + 1, ctx.w.length, 'self');
  if (!ent || ent.np.kind !== 'struct') return err('noTarget', "Sell what? Try 'sell the silo'.");
  const used = new Array<boolean>(ctx.w.length).fill(false);
  mark(used, ctx.verbAt, ent.to);
  const q = ent.np.d.qty;
  const command: Extract<Command, { op: 'sell' }> = { op: 'sell', target: { ...ent.value, owner: 'self' } };
  if (typeof q === 'number' && q > 1) command.count = q;
  else if (q === 'all' || q === 'max' || (ent.np.plural && typeof q !== 'number')) command.count = 'all';
  return { command, used, required: 2, optional: q !== undefined ? 1 : 0 };
}

function buildP18(ctx: ClauseCtx): BuildResult {
  if (ctx.verb?.verb !== 'repair') return null;
  const { w, verbAt } = ctx;
  const used = new Array<boolean>(w.length).fill(false);
  mark(used, verbAt, verbAt + 1);
  const pre = wholeSubject(ctx, 0, verbAt, { allowNear: true });
  if (pre === null) return null;
  if (pre) mark(used, 0, verbAt);
  let target: EntityRef | { all: true } | undefined;
  const from = verbAt + 1;
  let k = from;
  if (isCls(w[k], 'the')) k++;
  const c = w[k];
  const allWord = c && (c.e.cls === 'army' || (c.e.cls === 'qty' && c.e.value === 'all' && k + 1 === w.length));
  const base = c && c.e.cls === 'landmark' && c.e.name === 'myBase';
  const everyBuilding = c && c.e.cls === 'qty' && c.e.value === 'all' && isCls(w[k + 1], 'struct') && (w[k + 1]!.e as { tag: string }).tag === 'structure';
  if (allWord || base) {
    target = { all: true };
    mark(used, from, k + 1);
  } else if (everyBuilding) {
    target = { all: true };
    mark(used, from, k + 2);
  } else if (from < w.length) {
    const ent = entityAt(w, from, w.length, 'self');
    if (ent) {
      target = ent.value;
      mark(used, from, ent.to);
    }
  }
  if (!target && pre) target = { owner: 'self', structTag: 'serviceDepot' };
  if (!target) return err('noTarget', "Repair what? Try 'repair the war factory'.");
  const command: Extract<Command, { op: 'repair' }> = { op: 'repair', target };
  if (pre) command.subject = pre;
  return { command, subject: pre, used, required: 2, optional: pre ? 1 : 0 };
}

function buildP19(ctx: ClauseCtx): BuildResult {
  if (ctx.verb?.verb !== 'place') return null;
  const { w, verbAt } = ctx;
  const used = new Array<boolean>(w.length).fill(false);
  mark(used, verbAt, verbAt + 1);
  let k = verbAt + 1;
  let struct: string | undefined;
  if (isCls(w[k], 'them')) {
    mark(used, k, k + 1);
    k++;
  } else {
    const np = objectNP(w, k, w.length);
    if (np && np.kind === 'struct') {
      struct = np.tag;
      mark(used, k, np.to);
      k = np.to;
    }
  }
  const at = placeToEnd(ctx, k, used, 'self');
  if (!at) return err('noTarget', "Place it where? Try 'place it east of the construction yard'.");
  const command: Extract<Command, { op: 'place' }> = { op: 'place', at };
  if (struct) command.struct = struct;
  return { command, used, required: 2, optional: struct ? 1 : 0 };
}

function buildP20(ctx: ClauseCtx): BuildResult {
  const { w } = ctx;
  const r = w.findIndex((c) => c.e.cls === 'verb' && c.e.verb === 'rally');
  if (r < 0 || (ctx.verbAt !== r && ctx.verb?.verb !== 'set')) return null;
  const used = new Array<boolean>(w.length).fill(false);
  mark(used, ctx.verbAt, ctx.verbAt + 1);
  mark(used, r, r + 1);
  let factory: string | undefined;
  let unit: string | undefined;
  const takeNP = (from: number, to: number): number => {
    const np = objectNP(w, from, to);
    if (!np) return from;
    if (np.kind === 'struct') factory = np.tag;
    else unit = np.tag;
    mark(used, from, np.to);
    return np.to;
  };
  if (ctx.verbAt < r) takeNP(ctx.verbAt + 1, r);
  let k = takeNP(r + 1, w.length);
  if (isCls(w[k], 'rel') && w[k]!.text === 'for') k++;
  const at = placeToEnd(ctx, k, used, 'self');
  if (!at) return err('noTarget', "Rally where? Try 'set the war factory rally point to the front'.");
  const command: Extract<Command, { op: 'rally' }> = { op: 'rally', to: at };
  if (factory) command.factory = factory;
  if (unit) command.unit = unit;
  return { command, used, required: 2, optional: (factory ? 1 : 0) + (unit ? 1 : 0), verbBonus: w[r]!.fuzzy ? 0 : 0.2 };
}

function buildP21(ctx: ClauseCtx): BuildResult {
  const { w } = ctx;
  const g = w.findIndex((c) => c.e.cls === 'game' || c.e.cls === 'speed');
  if (g < 0 || (ctx.verbAt >= 0 && ctx.verb?.verb !== 'set')) return null;
  const used = new Array<boolean>(w.length).fill(false);
  if (ctx.verbAt >= 0) mark(used, ctx.verbAt, ctx.verbAt + 1);
  mark(used, g, g + 1);
  const c = w[g]!;
  if (c.e.cls === 'game') return { command: { op: 'game', action: c.e.action }, used, required: 1, optional: 0, verbBonus: 0.2 };
  let k = g + 1;
  if (isCls(w[k], 'rel')) k++;
  const num = w[k];
  if (!num || num.e.cls !== 'num') return err('noTarget', "Which speed? Try 'speed 4'.");
  mark(used, g, k + 1);
  return { command: { op: 'game', action: 'setSpeed', value: num.e.value }, used, required: 1, optional: 1, verbBonus: 0.2 };
}

function buildP22(ctx: ClauseCtx): BuildResult {
  const v = ctx.verb?.verb;
  if (v !== 'camera' && v !== 'goto') return null;
  if (v === 'goto') {
    if (ctx.opts.hasSelection || ctx.prev?.subject || ctx.opts.hasLastSubject || ctx.verbAt > 0) return null;
  }
  const used = new Array<boolean>(ctx.w.length).fill(false);
  mark(used, ctx.verbAt, ctx.verbAt + 1);
  const pre = wholeSubject(ctx, 0, ctx.verbAt, { allowNear: false });
  if (pre === null) return null;
  let to = placeToEnd(ctx, ctx.verbAt + 1, used, 'self');
  if (!to && v === 'camera') {
    // "show me group 2" is a group place; "show me the tanks" is where they are (the first one).
    const s = subjectAt(ctx.w, ctx.verbAt + 1, ctx.w.length, { allowNear: false });
    if (s && s.value.kind === 'type') {
      to = { kind: 'entity', ref: { owner: 'self', unitTag: s.value.tags[0]! } };
      mark(used, ctx.verbAt + 1, s.to);
    }
  }
  if (!to) return err('noTarget', "Show where? Try 'show me my base'.");
  return { command: { op: 'camera', to }, used, required: 2, optional: 0 };
}

function buildP23(ctx: ClauseCtx): BuildResult {
  if (ctx.w.length === 0 || ctx.verbAt >= 0) return null;
  const qs = ctx.w.map((c) => entryOf(c, 'query'));
  if (qs.some((q) => !q)) return null;
  const used = new Array<boolean>(ctx.w.length).fill(true);
  return { command: { op: 'query', what: qs[0]!.what }, used, required: 1, optional: 0, verbBonus: 0.2 };
}

function buildP24(ctx: ClauseCtx): BuildResult {
  if (ctx.w.length !== 1) return null;
  const m = entryOf(ctx.w[0], 'meta');
  if (!m) return null;
  return { command: { op: 'meta', action: m.action }, used: [true], required: 1, optional: 0, verbBonus: 0.2 };
}

const BUILDERS: readonly (readonly [string, (ctx: ClauseCtx) => BuildResult])[] = [
  ['P1', buildP1],
  ['P2', buildP2],
  ['P3', buildP3],
  ['P4', buildP4],
  ['P5', buildP5],
  ['P6', buildP6],
  ['P7', buildP7],
  ['P8', buildP8],
  ['P9', buildP9],
  ['P10', buildP10],
  ['P11', buildP11],
  ['P12', buildP12],
  ['P13', buildP13],
  ['P14', buildP14],
  ['P15', buildP15],
  ['P16', buildP16],
  ['P17', buildP17],
  ['P18', buildP18],
  ['P19', buildP19],
  ['P20', buildP20],
  ['P21', buildP21],
  ['P22', buildP22],
  ['P23', buildP23],
  ['P24', buildP24],
];

// ---------------------------------------------------------------- clauses

/** Splits on "then", and on "and" when an order follows. */
function splitClauses(chunks: readonly Chunk[]): Chunk[][] {
  const clauses: Chunk[][] = [];
  let cur: Chunk[] = [];
  const meaningful = (c: Chunk): boolean => c.e.cls !== 'filler' && c.e.cls !== 'unknown';
  for (let k = 0; k < chunks.length; k++) {
    const c = chunks[k]!;
    if (c.e.cls === 'then') {
      if (cur.length > 0) clauses.push(cur);
      cur = [];
      continue;
    }
    if (c.e.cls === 'and') {
      const rest = chunks.slice(k + 1).filter(meaningful);
      const next = rest[0];
      const restUntilAnd: Chunk[] = [];
      for (const r of rest) {
        if (r.e.cls === 'and' || r.e.cls === 'then') break;
        restUntilAnd.push(r);
      }
      const verbAhead = restUntilAnd.some((r) => r.e.cls === 'verb');
      const startsOrder = next !== undefined && (next.e.cls === 'verb' || next.e.cls === 'game' || next.e.cls === 'meta');
      const startsSubject = next !== undefined && (next.e.cls === 'groupWord' || next.e.cls === 'army') && verbAhead;
      const curHasVerb = cur.some((x) => x.e.cls === 'verb');
      if (startsOrder || (startsSubject && curHasVerb)) {
        if (cur.length > 0) clauses.push(cur);
        cur = [];
        continue;
      }
    }
    cur.push(c);
  }
  if (cur.length > 0) clauses.push(cur);
  return clauses;
}

interface ClauseOutcome {
  built?: Built;
  def?: PatternDef;
  confidence: number;
  error?: NLError;
}

/** Confidence cap for a build or train with an unknown word in it. */
const UNKNOWN_SPEND_CONFIDENCE = 0.7;

function parseClause(chunks: readonly Chunk[], lexicon: Lexicon, opts: Required<ParseOptions>, prev: ClauseCtx['prev']): ClauseOutcome {
  const w = chunks.filter((c) => c.e.cls !== 'filler' && c.e.cls !== 'unknown');
  const unknown = chunks.filter((c) => c.e.cls === 'unknown').length;
  // The verb: the first verb chunk, passing over a leading "set" when a rally or speed word follows.
  let verbAt = w.findIndex((c) => c.e.cls === 'verb');
  if (verbAt >= 0 && (w[verbAt]!.e as VerbEntry).verb === 'set') {
    const later = w.findIndex((c, k) => k > verbAt && c.e.cls === 'verb');
    const speed = w.some((c) => c.e.cls === 'speed' || c.e.cls === 'game');
    if (later >= 0 && !speed && (w[later]!.e as VerbEntry).verb !== 'rally') verbAt = later;
  }
  const verb = verbAt >= 0 ? (w[verbAt]!.e as VerbEntry) : undefined;
  const ctx: ClauseCtx = { w, unknown, verbAt, verb, opts, lexicon, prev };
  let best: { built: Built; def: PatternDef; rank: number; confidence: number } | undefined;
  let firstError: NLError | undefined;
  for (const [id, build] of BUILDERS) {
    const r = build(ctx);
    if (!r) continue;
    if ('error' in r) {
      firstError ??= r.error;
      continue;
    }
    const def = PATTERN_BY_ID[id]!;
    let leftover = unknown;
    let leftoverFunction = 0;
    let contentLeft = false;
    w.forEach((c, k) => {
      if (r.used[k]) return;
      if (CONTENT_CLASSES.has(c.e.cls)) contentLeft = true;
      if (FUNCTION_CLASSES.has(c.e.cls)) leftoverFunction++;
      else leftover++;
    });
    if (contentLeft) continue;
    const s = scorePattern(def, {
      required: r.required,
      optional: r.optional,
      verbBonus: r.verbBonus ?? verbBonus(ctx),
      leftover,
      leftoverFunction,
    });
    if (!s.accepted) continue;
    const rank = s.score * def.weight;
    if (!best || rank > best.rank) best = { built: r, def, rank, confidence: s.confidence };
  }
  if (best) {
    // An unknown word in a spend may have been its count ("make wo harvesters"): low confidence, so it asks first.
    const spend = best.def.intent === 'build' || best.def.intent === 'train';
    const confidence = spend && unknown > 0 ? Math.min(best.confidence, UNKNOWN_SPEND_CONFIDENCE) : best.confidence;
    return { built: best.built, def: best.def, confidence };
  }
  if (firstError) return { confidence: 0, error: firstError };
  if (!verb) return { confidence: 0, error: { code: 'noVerb', message: 'I did not catch an order in that.' } };
  return { confidence: 0, error: { code: 'parseFail', message: `I understood "${w[verbAt]!.text}" but not the rest.` } };
}

// ---------------------------------------------------------------- readback

const LANDMARK_WORDS: Readonly<Record<Extract<LocationRef, { kind: 'landmark' }>['name'], string>> = {
  myBase: 'my base',
  enemyBase: 'the enemy base',
  ore: 'the ore field',
  gems: 'the gems',
  water: 'the water',
  shore: 'the shore',
  bridge: 'the bridge',
  front: 'the front',
  center: 'the map center',
  cursor: 'the cursor',
  rally: 'the rally point',
};

const DIR_WORDS: Readonly<Record<Dir, string>> = {
  n: 'north',
  s: 'south',
  e: 'east',
  w: 'west',
  ne: 'north east',
  nw: 'north west',
  se: 'south east',
  sw: 'south west',
};

const ORDINAL_WORDS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'];

function entityWords(lex: Lexicon, e: EntityRef): string {
  const tag = e.structTag ?? e.unitTag ?? 'target';
  const ord = e.ordinal !== undefined ? `${ORDINAL_WORDS[e.ordinal - 1] ?? `number ${e.ordinal}`} ` : '';
  const owner = e.owner === 'enemy' ? 'enemy ' : '';
  const near = e.near ? ` near ${placeWords(lex, e.near)}` : '';
  return `the ${ord}${owner}${labelOf(lex, tag, false)}${near}`;
}

function placeWords(lex: Lexicon, l: LocationRef): string {
  switch (l.kind) {
    case 'landmark': {
      const base = LANDMARK_WORDS[l.name];
      return l.dir ? `${base} (${DIR_WORDS[l.dir]})` : base;
    }
    case 'edge':
      return `the ${DIR_WORDS[l.dir]}`;
    case 'entity':
      return entityWords(lex, l.ref);
    case 'group':
      return `group ${l.id}`;
    case 'offset':
      return `${DIR_WORDS[l.dir]} of ${placeWords(lex, l.from)}`;
    case 'between':
      return `between ${placeWords(lex, l.a)} and ${placeWords(lex, l.b)}`;
    case 'grid':
      return `grid ${l.col.toUpperCase()} ${l.row}`;
    case 'point':
      return `cell ${l.x}, ${l.y}`;
  }
}

function subjectWords(lex: Lexicon, s: SubjectRef): string {
  switch (s.kind) {
    case 'selection':
      return 'selected units';
    case 'lastSubject':
      return 'the same units';
    case 'army':
      return 'the whole army';
    case 'group':
      return s.ids.length === 1 ? `group ${s.ids[0]}` : `groups ${s.ids.join(' and ')}`;
    case 'union':
      return s.parts.map((p) => subjectWords(lex, p)).join(' and ');
    case 'type': {
      const one = s.count === 1;
      const names = s.tags.map((t) => labelOf(lex, t, !one)).join(' and ');
      const count = typeof s.count === 'number' ? (s.count === 1 ? 'one ' : `${s.count} `) : s.count === 'all' ? 'all ' : s.count === 'half' ? 'half the ' : '';
      const state = s.state ? `${s.state} ` : '';
      const near = s.near ? ` near ${placeWords(lex, s.near)}` : '';
      const except = s.except ? ` except ${s.except.map((t) => labelOf(lex, t, true)).join(' and ')}` : '';
      return `${count}${state}${names}${near}${except}`;
    }
  }
}

function counted(lex: Lexicon, tag: string, n: number): string {
  return n === 1 ? `a ${labelOf(lex, tag, false)}` : `${n} ${labelOf(lex, tag, true)}`;
}

/** A plain readback of one command, e.g. "Train 3 heavy tanks". */
export function describeCommand(lex: Lexicon, c: Command): string {
  const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
  switch (c.op) {
    case 'build':
      return `Build ${counted(lex, c.struct, c.count ?? 1)}${c.at ? ` at ${placeWords(lex, c.at)}` : ''}`;
    case 'train':
      return `Train ${c.count === 'max' ? `as many ${labelOf(lex, c.unit, true)} as you can afford` : counted(lex, c.unit, c.count)}${c.from ? ` at ${entityWords(lex, c.from)}` : ''}`;
    case 'setProduction':
      if (c.keep === 'off') return `Stop repeating ${labelOf(lex, c.unit, true)}`;
      return c.keep === 'repeat' ? `Keep making ${labelOf(lex, c.unit, true)}` : `Keep ${counted(lex, c.unit, c.keep)}`;
    case 'cancelProduction':
      return `Cancel ${c.count === 'all' ? `all ${labelOf(lex, c.item, true)}` : counted(lex, c.item, c.count ?? 1)}`;
    case 'select':
      return `${c.additive ? 'Add' : 'Select'} ${subjectWords(lex, c.subject)}`;
    case 'assignGroup':
      return `Make ${subjectWords(lex, c.subject)} group ${c.group}`;
    case 'move':
      return `${cap(subjectWords(lex, c.subject))}: move to ${placeWords(lex, c.to)}`;
    case 'attack':
      return `${cap(subjectWords(lex, c.subject))}: attack ${'kind' in c.target ? placeWords(lex, c.target) : entityWords(lex, c.target)}`;
    case 'attackMove':
      return `${cap(subjectWords(lex, c.subject))}: attack-move to ${placeWords(lex, c.to)}`;
    case 'guard':
      return `${cap(subjectWords(lex, c.subject))}: guard ${c.at ? ('kind' in c.at ? placeWords(lex, c.at) : entityWords(lex, c.at)) : 'your position'}`;
    case 'retreat':
      return `${cap(subjectWords(lex, c.subject))}: retreat to ${c.to ? placeWords(lex, c.to) : 'base'}`;
    case 'stop':
      return `${cap(subjectWords(lex, c.subject))}: stop`;
    case 'scatter':
      return `${cap(subjectWords(lex, c.subject))}: scatter`;
    case 'deploy':
      return `Deploy ${subjectWords(lex, c.subject)}${c.at ? ` at ${placeWords(lex, c.at)}` : ''}`;
    case 'sell':
      return `Sell ${c.count === 'all' ? `all ${labelOf(lex, c.target.structTag ?? 'structure', true)}` : typeof c.count === 'number' ? counted(lex, c.target.structTag ?? 'structure', c.count) : entityWords(lex, c.target)}`;
    case 'repair': {
      const what = 'all' in c.target ? 'every damaged building' : entityWords(lex, c.target);
      return c.subject ? `${cap(subjectWords(lex, c.subject))}: get repaired at ${what}` : `Repair ${what}`;
    }
    case 'place':
      return `Place ${c.struct ? `the ${labelOf(lex, c.struct, false)}` : 'it'} at ${placeWords(lex, c.at)}`;
    case 'rally': {
      const who = c.unit ? `new ${labelOf(lex, c.unit, true)}` : 'new units';
      const factory = c.factory ? ` from the ${typeof c.factory === 'string' ? labelOf(lex, c.factory, false) : entityWords(lex, c.factory)}` : '';
      return `Send ${who}${factory} to ${placeWords(lex, c.to)}`;
    }
    case 'game':
      return c.action === 'setSpeed' ? `Game speed ${c.value}` : cap(c.action === 'resume' ? 'resume the game' : c.action === 'pause' ? 'pause the game' : `game speed ${c.action}`);
    case 'camera':
      return `Show ${placeWords(lex, c.to)}`;
    case 'query':
      return c.what === 'credits' ? 'How much money' : c.what === 'ready' ? 'What is ready' : c.what === 'power' ? 'Power status' : 'Status report';
    case 'meta':
      return c.action === 'help' ? 'Help' : c.action === 'undo' ? 'Undo the last command' : 'Do that again';
  }
}

// ---------------------------------------------------------------- suggestions

const STOP_WORDS = new Set(['the', 'a', 'an', 'to', 'of', 'my', 'and', 'at', 'it', 'them']);

/** Up to three valid phrasings close to what was said. */
export function suggest(tokens: readonly string[], unknown: readonly string[], op?: Command['op']): string[] {
  const out: string[] = [];
  // A near miss of a destructive verb is offered, never assumed ("sel the silo").
  for (const u of unknown) {
    for (const v of ['sell', 'cancel']) {
      if (editDistance(u, v, 2) <= (v.length > 4 ? 2 : 1)) out.push(tokens.map((t) => (t === u ? v : t)).join(' '));
    }
  }
  if (op) for (const h of HELP) if (h.op === op) out.push(...h.examples);
  const words = new Set(tokens.filter((t) => !STOP_WORDS.has(t)));
  const ranked = HELP.flatMap((h) => h.examples)
    .map((ex, k) => ({ ex, k, score: ex.split(' ').filter((t) => words.has(t)).length }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score || a.k - b.k);
  for (const r of ranked) out.push(r.ex);
  // Nothing close: the first phrase of the most used categories.
  if (out.length === 0) for (const h of HELP.slice(0, 3)) out.push(h.examples[0]!);
  return [...new Set(out)].slice(0, 3);
}

// ---------------------------------------------------------------- the entry point

/** Confidence under which a spend asks first (research/09 section 8.2). */
export const CONFIRM_CONFIDENCE = 0.75;

function needsConfirm(commands: readonly Command[], confidence: number): boolean {
  return commands.some((c) => {
    if (c.op === 'sell') return c.count === 'all' || (typeof c.count === 'number' && c.count > 1) || c.target.structTag === 'constructionYard' || c.target.structTag === 'structure';
    if (c.op === 'cancelProduction') return c.count === 'all';
    if (c.op === 'build' || c.op === 'train') return confidence < CONFIRM_CONFIDENCE;
    return false;
  });
}

const round2 = (x: number): number => Math.round(x * 100) / 100;

/**
 * Parses one utterance into symbolic commands. Pure. `opts.hasSelection`
 * (default true) and `opts.hasLastSubject` (default false) describe the
 * UI so "go to X" and subjectless orders read right.
 */
export function parseUtterance(text: string, lexicon: Lexicon, opts: ParseOptions = {}): NLParse {
  const o: Required<ParseOptions> = { hasSelection: opts.hasSelection ?? true, hasLastSubject: opts.hasLastSubject ?? false };
  const norm = normalize(text);
  const tokens = tokenize(norm);
  const fixed = correct(tokens, lexicon);
  const normalized = fixed.tokens.join(' ');
  const base = { source: 'rules' as const, utterance: text, normalized, corrections: fixed.corrections, unknownWords: fixed.unknown };
  if (fixed.tokens.length === 0) {
    return { ...base, commands: [], confidence: 0, error: { code: 'parseFail', message: 'Say a command.', suggestions: suggest([], []) } };
  }
  if (fixed.guarded.length > 0) {
    // A word nearest a destructive or widening word is offered, never assumed.
    const g = fixed.guarded[0]!;
    const fixedText = fixed.tokens.map((t) => (t === g.word ? g.nearest : t)).join(' ');
    const isVerb = lexicon.phrases.get(g.nearest)?.some((e) => e.cls === 'verb') ?? false;
    const error: NLError = {
      code: isVerb ? 'noVerb' : 'unknownWord',
      message: `I did not catch "${g.word}". Did you mean "${fixedText}"?`,
      suggestions: [...new Set([fixedText, ...suggest(fixed.tokens, fixed.unknown)])].slice(0, 3),
    };
    return { ...base, commands: [], confidence: 0, error };
  }
  const chunks = chunk(fixed.tokens, lexicon, fixed.fuzzy);
  const clauses = splitClauses(chunks);
  const commands: Command[] = [];
  const understood: string[] = [];
  let confidence = 1;
  let prev: ClauseCtx['prev'];
  for (const clause of clauses) {
    const out = parseClause(clause, lexicon, o, prev);
    if (!out.built) {
      const e = out.error ?? { code: 'parseFail' as const, message: 'I did not understand that.' };
      const verb = clause.find((c) => c.e.cls === 'verb')?.e as VerbEntry | undefined;
      const op = verb ? OP_OF_VERB[verb.verb] : undefined;
      const unknownNote = fixed.unknown.length > 0 ? ` I did not recognize "${fixed.unknown.join(' ')}".` : '';
      const code: NLErrorCode = e.code === 'noVerb' && fixed.unknown.length > 0 && clause.every((c) => c.e.cls === 'unknown' || c.e.cls === 'filler') ? 'unknownWord' : e.code;
      const error: NLError = { code, message: `${e.message}${unknownNote}`.trim(), suggestions: suggest(fixed.tokens, fixed.unknown, op) };
      const result: NLParse = { ...base, commands: [], confidence: 0, error };
      if (understood.length > 0) result.understood = understood.join(', then ');
      return result;
    }
    commands.push(out.built.command);
    understood.push(describeCommand(lexicon, out.built.command));
    confidence = Math.min(confidence, out.confidence);
    prev = { command: out.built.command, subject: out.built.subject };
  }
  for (const c of fixed.corrections) confidence *= c.kind === 'fuzzy' ? 0.9 : 0.97;
  confidence = round2(confidence);
  const result: NLParse = { ...base, commands, confidence, understood: understood.join(', then ') };
  if (needsConfirm(commands, confidence)) result.needsConfirm = true;
  return result;
}

/** The op a verb category most often yields, for suggestions after a failure. */
const OP_OF_VERB: Readonly<Record<VerbCat, Command['op']>> = {
  build: 'build',
  train: 'train',
  setProduction: 'setProduction',
  cancelProduction: 'cancelProduction',
  select: 'select',
  assignGroup: 'assignGroup',
  move: 'move',
  goto: 'move',
  attack: 'attack',
  attackMove: 'attackMove',
  guard: 'guard',
  hold: 'guard',
  retreat: 'retreat',
  stop: 'stop',
  scatter: 'scatter',
  deploy: 'deploy',
  sell: 'sell',
  repair: 'repair',
  place: 'place',
  rally: 'rally',
  camera: 'camera',
  set: 'rally',
};
