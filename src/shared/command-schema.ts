/**
 * The shared command schema (card 1201, research/09 section 7). Both the
 * offline grammar (card 1202) and the later Claude-backed interpreter
 * (card 1501, a Netlify Function) emit an `NLResult`. Parsers never return
 * entity ids or raw coordinates: they return symbolic references
 * (`SubjectRef`, `LocationRef`, `EntityRef`) that src/sim/resolve.ts turns
 * into unit ids and cells, so an interpreter cannot invent units.
 *
 * The first block below is the research schema, shape for shape. Run
 * `npm run schema` (also part of prebuild) after changing it:
 * tools/gen-command-schema.ts reads this file and writes the JSON Schema
 * the Netlify Function validates against, src/shared/command-schema.json,
 * and a test fails while that file is stale. The generator reads only the
 * types between the two markers, so keep to string, number and boolean
 * keywords, literals, arrays, object literals, unions and references to
 * other types in the block.
 *
 * The second block is the resolved form (TypeScript only): the same
 * commands with every `SubjectRef` replaced by `unitIds` and every
 * `LocationRef` or `EntityRef` by a cell `{ x, y }` with an optional
 * `entityId`. src/sim/resolve.ts produces it and `dispatch` turns it into
 * sim commands.
 */

// ---- schema:begin (the JSON Schema is generated from this block) ----

/** A unit tag or unit def id from the content lexicon, e.g. "tank", "heavy_tank", "harvester". */
export type UnitTag = string;
/** A structure tag or structure def id from the content lexicon, e.g. "war_factory", "refinery". */
export type StructTag = string;
/** Compass direction, always map-relative: north is the top of the map. */
export type Dir = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

/** Who an order is for. */
export type SubjectRef =
  | { kind: 'selection' }
  | { kind: 'lastSubject' }
  | {
      kind: 'group';
      /** Control group numbers 0 to 9, not unit ids. */
      ids: number[];
    }
  | {
      kind: 'type';
      tags: UnitTag[];
      count?: number | 'all' | 'half';
      state?: 'idle' | 'damaged' | 'new';
      near?: LocationRef;
      except?: UnitTag[];
    }
  | { kind: 'army' }
  | { kind: 'union'; parts: SubjectRef[] };

/** Where an order points. */
export type LocationRef =
  | {
      kind: 'landmark';
      name: 'myBase' | 'enemyBase' | 'ore' | 'gems' | 'water' | 'shore' | 'bridge' | 'front' | 'center' | 'cursor' | 'rally';
      dir?: Dir;
    }
  | {
      kind: 'edge';
      /** A map edge or corner region, e.g. "north" or "top left". */
      dir: Dir;
    }
  | { kind: 'entity'; ref: EntityRef }
  | { kind: 'group'; id: number }
  | { kind: 'offset'; from: LocationRef; dir: Dir; cells?: number }
  | { kind: 'between'; a: LocationRef; b: LocationRef }
  | { kind: 'grid'; col: string; row: number }
  | {
      kind: 'point';
      /** A map cell. Only produced by the mouse or the resolver. */
      x: number;
      y: number;
    };

/** One structure or unit, by owner and tag. */
export type EntityRef = {
  owner: 'self' | 'enemy' | 'any';
  structTag?: StructTag;
  unitTag?: UnitTag;
  near?: LocationRef;
  /** 1 based: "the second barracks" is 2. */
  ordinal?: number;
  /** Only filled by the resolver. */
  id?: number;
};

/** Every command the bar understands (research/09 section 3). */
export type Command =
  | { op: 'build'; struct: StructTag; count?: number; at?: LocationRef }
  | { op: 'train'; unit: UnitTag; count: number | 'max'; from?: EntityRef }
  | { op: 'setProduction'; unit: UnitTag; keep: number | 'repeat' | 'off' }
  | { op: 'cancelProduction'; item: UnitTag | StructTag; count?: number | 'all' }
  | { op: 'select'; subject: SubjectRef; additive?: boolean }
  | { op: 'assignGroup'; subject: SubjectRef; group: number }
  | { op: 'move'; subject: SubjectRef; to: LocationRef }
  | { op: 'attack'; subject: SubjectRef; target: EntityRef | LocationRef }
  | { op: 'attackMove'; subject: SubjectRef; to: LocationRef }
  | { op: 'guard'; subject: SubjectRef; at?: LocationRef | EntityRef }
  | { op: 'retreat'; subject: SubjectRef; to?: LocationRef }
  | { op: 'stop'; subject: SubjectRef }
  | { op: 'scatter'; subject: SubjectRef }
  | { op: 'deploy'; subject: SubjectRef; at?: LocationRef }
  | { op: 'sell'; target: EntityRef; count?: number | 'all' }
  | { op: 'repair'; target: EntityRef | { all: true }; subject?: SubjectRef }
  | { op: 'place'; struct?: StructTag; at: LocationRef }
  | { op: 'rally'; factory?: StructTag | EntityRef; unit?: UnitTag; to: LocationRef }
  | { op: 'game'; action: 'pause' | 'resume' | 'faster' | 'slower' | 'setSpeed'; value?: number }
  | { op: 'camera'; to: LocationRef }
  | { op: 'query'; what: 'credits' | 'power' | 'ready' | 'status' }
  | { op: 'meta'; action: 'help' | 'undo' | 'repeat' };

/** What a parser (rules or LLM) returns for one utterance. */
export interface NLResult {
  source: 'rules' | 'llm';
  /** The raw text. */
  utterance: string;
  /** After normalization and correction. */
  normalized: string;
  /** In execution order; empty when the parse failed. */
  commands: Command[];
  /** 0 to 1. */
  confidence: number;
  /** Destructive or low confidence. */
  needsConfirm?: boolean;
  /** Human-readable echo, e.g. "Train 3 heavy tanks". */
  understood?: string;
  error?: {
    code: 'noVerb' | 'unknownWord' | 'noSubject' | 'noTarget' | 'ambiguous' | 'cannotAfford' | 'notAvailable' | 'cannotPlace' | 'parseFail';
    message: string;
    /** Up to 3 closest valid phrasings. */
    suggestions?: string[];
  };
}

// ---- schema:end ----

/** Every error code an NLResult may carry. */
export type NLErrorCode = NonNullable<NLResult['error']>['code'];

/** Every command op, in schema order. */
export const COMMAND_OPS = [
  'build',
  'train',
  'setProduction',
  'cancelProduction',
  'select',
  'assignGroup',
  'move',
  'attack',
  'attackMove',
  'guard',
  'retreat',
  'stop',
  'scatter',
  'deploy',
  'sell',
  'repair',
  'place',
  'rally',
  'game',
  'camera',
  'query',
  'meta',
] as const satisfies readonly Command['op'][];

/** The eight compass directions, clockwise from north. */
export const DIRS = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'] as const satisfies readonly Dir[];

// ---- The resolved form ----

/** A map cell. */
export interface CellXY {
  x: number;
  y: number;
}

/** A resolved location: a cell, and the entity it came from when it named one. */
export interface ResolvedPoint extends CellXY {
  entityId?: number;
}

/**
 * A command after resolution: unit ids for subjects, cells for places.
 * Production commands carry the def id the tag resolved to (the player's
 * faction picks it), and the cancel its production category.
 */
export type ResolvedCommand =
  | { op: 'build'; def: string; count: number; at?: ResolvedPoint }
  | { op: 'train'; def: string; count: number; from?: number }
  | { op: 'setProduction'; def: string; category: string; keep: number | 'repeat' | 'off' }
  | { op: 'cancelProduction'; def: string; category: string; count?: number | 'all' }
  | { op: 'select'; unitIds: number[]; additive?: boolean }
  | { op: 'assignGroup'; unitIds: number[]; group: number }
  | { op: 'move'; unitIds: number[]; to: ResolvedPoint }
  | { op: 'attack'; unitIds: number[]; target: ResolvedPoint }
  | { op: 'attackMove'; unitIds: number[]; to: ResolvedPoint }
  | { op: 'guard'; unitIds: number[]; at?: ResolvedPoint }
  | { op: 'retreat'; unitIds: number[]; to: ResolvedPoint }
  | { op: 'stop'; unitIds: number[] }
  | { op: 'scatter'; unitIds: number[] }
  | { op: 'deploy'; unitIds: number[]; at?: ResolvedPoint }
  | { op: 'sell'; entityIds: number[] }
  | { op: 'repair'; entityIds: number[]; unitIds?: number[] }
  | { op: 'place'; def: string; at: ResolvedPoint }
  | { op: 'rally'; factory?: number; unit?: string; to: ResolvedPoint }
  | { op: 'game'; action: 'pause' | 'resume' | 'faster' | 'slower' | 'setSpeed'; value?: number }
  | { op: 'camera'; to: ResolvedPoint }
  | { op: 'query'; what: 'credits' | 'power' | 'ready' | 'status' }
  | { op: 'meta'; action: 'help' | 'undo' | 'repeat' };
