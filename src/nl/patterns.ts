/**
 * The scored pattern table (card 1202, research/09 section 5.2). Each
 * pattern names the intent it yields, its required and optional slots and
 * a weight that breaks ties between patterns that fit equally well (a bare
 * "3 heavy tanks" fits both P3 train and P7 select; P3 wins).
 *
 * Score (research/09 section 5.2): 1.0 per required slot filled, 0.3 per
 * optional slot filled, a verb bonus (0.2 for the canonical verb, 0.1 for a
 * synonym, 0 for a fuzzy-corrected one), less 0.15 per unconsumed word
 * (0.05 for a leftover function word such as "the"). A parse is accepted
 * when it fills every required slot, scores at least 0.6 of the best score
 * possible for the slots it filled (so optional slots left empty cost
 * nothing: "fall back" is as good a retreat as "fall back to base") and
 * leaves no unit, structure or landmark unconsumed. Confidence is that
 * same ratio.
 *
 * The builders that fill the slots live in parse.ts, keyed by `id`.
 */
import type { Command } from '../shared/command-schema';

export type Slot =
  | 'verb'
  | 'struct'
  | 'unit'
  | 'item'
  | 'qty'
  | 'location'
  | 'from'
  | 'subject'
  | 'group'
  | 'target'
  | 'factory'
  | 'gameWord'
  | 'number'
  | 'queryWord'
  | 'metaWord';

export interface PatternDef {
  id: string;
  /** The research/09 section 5.2 notation. */
  shape: string;
  intent: Command['op'];
  required: readonly Slot[];
  optional: readonly Slot[];
  weight: number;
}

export const PATTERNS: readonly PatternDef[] = [
  { id: 'P1', shape: '{V_BUILD} [QTY] {STRUCT} [LOCPHRASE]', intent: 'build', required: ['verb', 'struct'], optional: ['qty', 'location'], weight: 1 },
  { id: 'P2', shape: '{V_TRAIN} [QTY] {UNIT}', intent: 'train', required: ['verb', 'unit'], optional: ['qty', 'from'], weight: 1 },
  { id: 'P3', shape: '{QTY} {UNIT}', intent: 'train', required: ['qty', 'unit'], optional: [], weight: 1 },
  { id: 'P4', shape: '{V_KEEP} [QTY] {UNIT}', intent: 'setProduction', required: ['verb', 'unit'], optional: ['qty'], weight: 1 },
  { id: 'P5', shape: '{V_CANCEL} [QTY] {UNIT|STRUCT}', intent: 'cancelProduction', required: ['verb', 'item'], optional: ['qty'], weight: 1 },
  { id: 'P6', shape: '{V_SELECT} {SUBJECT}', intent: 'select', required: ['verb', 'subject'], optional: [], weight: 1 },
  { id: 'P7', shape: '{SUBJECT}', intent: 'select', required: ['subject'], optional: [], weight: 0.9 },
  { id: 'P8', shape: '[SUBJECT] {V_GROUP} {DIGIT}', intent: 'assignGroup', required: ['verb', 'group'], optional: ['subject'], weight: 1.05 },
  { id: 'P9', shape: '[SUBJECT] {V_MOVE} {LOCPHRASE}', intent: 'move', required: ['verb', 'location'], optional: ['subject'], weight: 1 },
  { id: 'P10', shape: '[SUBJECT] {V_ATTACK} {ENTITY_REF|LOCPHRASE}', intent: 'attack', required: ['verb', 'target'], optional: ['subject'], weight: 1 },
  { id: 'P11', shape: '[SUBJECT] {V_AMOVE} {LOCPHRASE}', intent: 'attackMove', required: ['verb', 'location'], optional: ['subject'], weight: 1 },
  { id: 'P12', shape: '[SUBJECT] {V_GUARD} [ENTITY_REF|LOCPHRASE]', intent: 'guard', required: ['verb'], optional: ['subject', 'target'], weight: 1 },
  { id: 'P13', shape: '[SUBJECT] {V_RETREAT} [LOCPHRASE]', intent: 'retreat', required: ['verb'], optional: ['subject', 'location'], weight: 1 },
  { id: 'P14', shape: '[SUBJECT] {V_STOP}', intent: 'stop', required: ['verb'], optional: ['subject'], weight: 1 },
  { id: 'P15', shape: '[SUBJECT] {V_SCATTER}', intent: 'scatter', required: ['verb'], optional: ['subject'], weight: 1 },
  { id: 'P16', shape: '[SUBJECT] {V_DEPLOY} [LOCPHRASE]', intent: 'deploy', required: ['verb'], optional: ['subject', 'location'], weight: 1 },
  { id: 'P17', shape: '{V_SELL} {ENTITY_REF}', intent: 'sell', required: ['verb', 'target'], optional: ['qty'], weight: 1 },
  { id: 'P18', shape: '{V_REPAIR} {ENTITY_REF|"everything"|"base"}', intent: 'repair', required: ['verb', 'target'], optional: ['subject'], weight: 1 },
  { id: 'P19', shape: '{V_PLACE} [STRUCT|"it"] {LOCPHRASE}', intent: 'place', required: ['verb', 'location'], optional: ['struct'], weight: 1 },
  { id: 'P20', shape: '{V_RALLY} [STRUCT|UNIT] {LOCPHRASE}', intent: 'rally', required: ['verb', 'location'], optional: ['factory', 'unit'], weight: 1 },
  { id: 'P21', shape: '{GAME_WORD} [NUMBER]', intent: 'game', required: ['gameWord'], optional: ['number'], weight: 1 },
  { id: 'P22', shape: '{V_CAMERA} {LOCATION}', intent: 'camera', required: ['verb', 'location'], optional: [], weight: 1 },
  { id: 'P23', shape: '{Q_WORDS}', intent: 'query', required: ['queryWord'], optional: [], weight: 1 },
  { id: 'P24', shape: '{META_WORD}', intent: 'meta', required: ['metaWord'], optional: [], weight: 1 },
];

export const PATTERN_BY_ID: Readonly<Record<string, PatternDef>> = Object.fromEntries(PATTERNS.map((p) => [p.id, p]));

/** Score weights (research/09 section 5.2). */
export const SCORE = {
  required: 1,
  optional: 0.3,
  verbExact: 0.2,
  verbSynonym: 0.1,
  unconsumed: 0.15,
  unconsumedFunctionWord: 0.05,
  acceptFraction: 0.6,
} as const;

export interface SlotFill {
  required: number;
  optional: number;
  /** 0.2, 0.1 or 0. */
  verbBonus: number;
  /** Unconsumed content words and unknown words. */
  leftover: number;
  /** Unconsumed function words. */
  leftoverFunction: number;
}

/** The score of a filled pattern, and whether it is accepted. */
export function scorePattern(p: PatternDef, fill: SlotFill): { score: number; accepted: boolean; confidence: number } {
  const score =
    fill.required * SCORE.required +
    fill.optional * SCORE.optional +
    fill.verbBonus -
    fill.leftover * SCORE.unconsumed -
    fill.leftoverFunction * SCORE.unconsumedFunctionWord;
  const best = p.required.length * SCORE.required + fill.optional * SCORE.optional + SCORE.verbExact;
  const accepted = fill.required === p.required.length && score >= SCORE.acceptFraction * best;
  const confidence = Math.max(0, Math.min(1, score / best));
  return { score, accepted, confidence };
}
