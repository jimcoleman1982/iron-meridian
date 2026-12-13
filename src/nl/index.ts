/**
 * The offline grammar's entry points (card 1202). Card 1203's command bar
 * calls these; nothing here touches the DOM.
 *
 * - `parseUtterance(text, lexicon, opts?)`: pure parse to an `NLResult`
 *   (symbolic commands, confidence, readback, needsConfirm, error with up
 *   to three suggestions).
 * - `runUtterance(world, ctx, text, opts?)`: parses, resolves each command
 *   with card 1201's resolver (src/sim/resolve.ts), dispatches it, and
 *   returns what happened plus the readback and the acknowledgement line
 *   to play. Commands that need confirmation are not sent until the
 *   caller passes `confirmed: true`. Unknown words and failed parses go
 *   to the miss log (correct.ts) for the alias table to grow.
 * - `defaultLexicon()`, `HELP`, `VERBS`: the lexicon and help phrases for
 *   the help overlay.
 */
import type { AdvisorLineId } from '../audio/lines';
import type { Command, NLResult, ResolvedCommand } from '../shared/command-schema';
import type { Command as SimCommand } from '../sim/commands';
import { dispatch, resolveCommand, type DispatchResult, type ResolveContext, type ResolveError } from '../sim/resolve';
import type { World } from '../sim/world';
import { recordMiss } from './correct';
import { defaultLexicon, type Lexicon } from './lexicon';
import { parseUtterance, type NLParse } from './parse';

export { clearMissLog, getMissLog, MISHEARINGS, MISS_LOG_CAP, recordMiss, type Correction, type MissEntry } from './correct';
export { buildLexicon, defaultLexicon, HELP, VERBS, type HelpCategory, type Lexicon } from './lexicon';
export { normalize } from './normalize';
export { CONFIRM_CONFIDENCE, describeCommand, parseUtterance, type NLParse, type ParseOptions } from './parse';
export { PATTERNS } from './patterns';

/** What to play after a command: an advisor line, or a unit's order bark (as a mouse order would). */
export type Acknowledgement = { kind: 'advisor'; line: AdvisorLineId } | { kind: 'unit'; category: 'order' };

export interface RunStep {
  command: Command;
  ok: boolean;
  resolved?: ResolvedCommand;
  dispatch?: DispatchResult;
  error?: ResolveError;
  /** A remark for the toast ("Only 2 available."). */
  note?: string;
}

export interface RunResult {
  parse: NLParse;
  /** Every command parsed, resolved and sent. */
  ok: boolean;
  /** One per command tried, in order; the run stops at the first failure. */
  steps: RunStep[];
  /** The plain readback for the toast. */
  readback: string;
  /** The parse needs a yes first and nothing was sent; run again with `confirmed: true`. */
  pendingConfirm: boolean;
  /** The parse error, or the first resolve or dispatch error. */
  error?: NLResult['error'];
  /** Units the last order went to: the UI keeps them as `UiContext.lastSubject` ("them" next time). */
  subjectIds?: number[];
  ack?: Acknowledgement;
}

export interface RunOptions {
  lexicon?: Lexicon;
  /** The player said yes to a command that needed confirmation. */
  confirmed?: boolean;
  /** Sends one sim command (default: `world.enqueue` for the next tick). */
  issue?: (cmd: SimCommand) => void;
}

const ORDER_OPS = new Set<Command['op']>(['move', 'attack', 'attackMove', 'guard', 'retreat', 'stop', 'scatter', 'deploy']);

function ackFor(cmd: ResolvedCommand): Acknowledgement | undefined {
  switch (cmd.op) {
    case 'build':
      return { kind: 'advisor', line: 'building' };
    case 'train':
      return { kind: 'advisor', line: 'training' };
    case 'cancelProduction':
      return { kind: 'advisor', line: 'productionCancelled' };
    case 'setProduction':
      return { kind: 'advisor', line: 'productionHeld' };
    case 'repair':
      return cmd.unitIds && cmd.unitIds.length > 0 ? { kind: 'unit', category: 'order' } : { kind: 'advisor', line: 'repairing' };
    default:
      return ORDER_OPS.has(cmd.op) ? { kind: 'unit', category: 'order' } : undefined;
  }
}

function ackForError(code: ResolveError['code']): Acknowledgement {
  if (code === 'cannotAfford') return { kind: 'advisor', line: 'fundsDepleted' };
  if (code === 'cannotPlace') return { kind: 'advisor', line: 'cannotPlace' };
  return { kind: 'advisor', line: 'unavailable' };
}

const unitIdsOf = (r: ResolvedCommand): number[] | undefined => ('unitIds' in r && r.unitIds ? [...r.unitIds] : undefined);

/**
 * Parses, resolves and dispatches one utterance for `ctx.player`. A
 * select earlier in the utterance becomes the selection for the commands
 * after it ("select group one and move north").
 */
export function runUtterance(world: World, ctx: ResolveContext, text: string, opts: RunOptions = {}): RunResult {
  const lexicon = opts.lexicon ?? defaultLexicon();
  const ui = ctx.ui;
  const parse = parseUtterance(text, lexicon, {
    hasSelection: (ui?.selection?.length ?? 0) > 0,
    hasLastSubject: (ui?.lastSubject?.length ?? 0) > 0,
  });
  if (parse.unknownWords.length > 0 || parse.error) recordMiss(text, parse.unknownWords);
  const readback = parse.understood ?? '';
  if (parse.error) {
    return { parse, ok: false, steps: [], readback, pendingConfirm: false, error: parse.error, ack: { kind: 'advisor', line: 'unavailable' } };
  }
  if (parse.needsConfirm && !opts.confirmed) return { parse, ok: false, steps: [], readback, pendingConfirm: true };
  const steps: RunStep[] = [];
  let local: ResolveContext = { ...ctx };
  let subjectIds: number[] | undefined;
  let ack: Acknowledgement | undefined;
  for (const command of parse.commands) {
    const r = resolveCommand(world, local, command);
    if (!r.ok) {
      steps.push({ command, ok: false, error: r.error });
      const out: RunResult = { parse, ok: false, steps, readback, pendingConfirm: false, error: r.error, ack: ackForError(r.error.code) };
      if (subjectIds) out.subjectIds = subjectIds;
      return out;
    }
    const d = dispatch(world, r.value, opts.issue ? { player: ctx.player, issue: opts.issue } : { player: ctx.player });
    const step: RunStep = { command, ok: d.ok, resolved: r.value, dispatch: d };
    const note = d.note ?? r.note;
    if (note) step.note = note;
    if (d.error) step.error = d.error;
    steps.push(step);
    if (!d.ok) {
      const error = d.error ?? { code: 'parseFail' as const, message: 'That could not be sent.' };
      const out: RunResult = { parse, ok: false, steps, readback, pendingConfirm: false, error, ack: ackForError(error.code) };
      if (subjectIds) out.subjectIds = subjectIds;
      return out;
    }
    for (const a of d.ui) {
      if (a.kind === 'select') {
        const selection = a.additive ? [...new Set([...(local.ui?.selection ?? []), ...a.ids])].sort((x, y) => x - y) : a.ids;
        local = { ...local, ui: { ...local.ui, selection } };
      }
    }
    const ids = unitIdsOf(r.value);
    if (ids && command.op !== 'select') {
      subjectIds = ids;
      local = { ...local, ui: { ...local.ui, lastSubject: ids } };
    }
    ack = ackFor(r.value) ?? ack;
  }
  const out: RunResult = { parse, ok: true, steps, readback, pendingConfirm: false };
  if (subjectIds) out.subjectIds = subjectIds;
  if (ack) out.ack = ack;
  return out;
}

