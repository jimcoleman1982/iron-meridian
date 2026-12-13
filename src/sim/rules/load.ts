/**
 * Runtime rules loader (deferred from card 103, built in card 201).
 *
 * Validates the content bundle with the same pure validator the build uses,
 * resolves `extends`, then adds the sim units every system needs so the
 * conversion happens once, here, and never in a hot loop:
 * - distances in cells (sight, ranges, radii) become integer leptons,
 * - unit speed 0..100 becomes leptons per tick at full terrain speed,
 * - locomotors become the map movement class codes (LOCO),
 * - global constants become plain numbers.
 * Every content time is already stored in ticks (15 per second), so no field
 * needs a minutes conversion today; `minutesToTicks` is here for any rule
 * added later in game minutes.
 *
 * The result is deeply frozen. `defaultRules()` imports the JSON statically
 * so Vite bundles it and the browser needs no fetch; tests and tools may
 * call `loadRules()` with any raw bundle.
 */
import barrelsJson from '../../content/barrels.json';
import factionsJson from '../../content/factions.json';
import projectilesJson from '../../content/projectiles.json';
import rulesJson from '../../content/rules.json';
import structuresJson from '../../content/structures.json';
import terrainJson from '../../content/terrain.json';
import unitsJson from '../../content/units.json';
import warheadsJson from '../../content/warheads.json';
import weaponsJson from '../../content/weapons.json';
import * as v from 'valibot';
import { cellsToLeptons, facingStep, idiv, LEPTONS_PER_CELL, pxToLepton } from '../../core/fixed';
import { fnvInit, fnvString } from '../../core/hash';
import { LOCO } from '../map/types';
import {
  BarrelsSchema,
  MISSION_NAMES,
  type MissionName,
  type BarrelDef,
  type FactionDef,
  type ProjectileDef,
  type RawContent,
  type Rules as RulesJson,
  type StructureDef,
  type TerrainDef,
  type UnitDef,
  type WarheadDef,
  type WeaponDef,
} from './schema';
import { validateContent } from './validate';

/** Ticks per game minute at the nominal 15 ticks per second (research/02 section 0). */
export const TICKS_PER_GAME_MINUTE = 900;

/** Rules speed (0..100) scale: leptons per tick = floor(speed x 256 / 100) (research/02 section 5.2). */
const SPEED_SCALE = 100;

/** Turn rate stored for units with no ROT (infantry, which turn at once). */
export const INSTANT_TURN = 255;

export function minutesToTicks(minutes: number): number {
  return Math.trunc(minutes * TICKS_PER_GAME_MINUTE);
}

/** Leptons per tick at 100% terrain speed for a rules speed of 0..100. */
export function speedToLeptonsPerTick(speed: number): number {
  return idiv(speed * LEPTONS_PER_CELL, SPEED_SCALE);
}

const LOCOMOTOR_CODE: Record<UnitDef['locomotor'], number> = {
  foot: LOCO.foot,
  wheel: LOCO.wheel,
  track: LOCO.track,
  float: LOCO.float,
  rotor: LOCO.wing,
  fixedwing: LOCO.wing,
};

export interface UnitRules extends UnitDef {
  /** Index in `Rules.units`; the type number mixed into the world hash. */
  readonly index: number;
  /** Map movement class (LOCO code). */
  readonly loco: number;
  /** Leptons per tick at 100% terrain speed. */
  readonly maxSpeed: number;
  /** Facing units per tick; INSTANT_TURN when the unit has no ROT. */
  readonly turnRate: number;
  readonly sightLeptons: number;
  /** -1 when absent (use the weapon range). */
  readonly guardRangeLeptons: number;
}

export interface StructureRules extends StructureDef {
  readonly index: number;
  readonly sightLeptons: number;
  /** 0 when absent. */
  readonly gapRadiusLeptons: number;
}

export interface WeaponRules extends WeaponDef {
  readonly index: number;
  readonly rangeLeptons: number;
  readonly minRangeLeptons: number;
  /** Projectile speed in leptons per tick (speed 100 is 256, a full cell). */
  readonly speedLeptons: number;
}

/** Drawn facings in the barrel tables. */
export const BARREL_FACINGS = 32;

/**
 * Turret geometry of one unit (src/content/barrels.json): the pixel data
 * for the renderer, and the muzzle offset from the body center in leptons
 * that the sim uses, per barrel and drawn facing (index barrel x 32 +
 * facing). Barrel 0 is the left one; a unit with one barrel uses 0 only.
 */
export interface BarrelRules {
  readonly mountPx: readonly [number, number];
  readonly tipsPx: readonly (readonly [number, number])[];
  readonly lateralPx: number;
  readonly dx: readonly number[];
  readonly dy: readonly number[];
}

/** Lepton muzzle offsets for both barrels at all 32 drawn facings. */
function barrelRules(def: BarrelDef): BarrelRules {
  const dx: number[] = [];
  const dy: number[] = [];
  const lateral = pxToLepton(def.lateral);
  for (let b = 0; b < 2; b++) {
    const side = b === 0 ? -lateral : lateral;
    for (let f = 0; f < BARREL_FACINGS; f++) {
      const tip = def.tips[f]!;
      // Sideways is a quarter turn clockwise from the facing.
      const s = facingStep((f * 8 + 64) & 0xff, side);
      dx.push(pxToLepton(def.mount[0] + tip[0]) + s.dx);
      dy.push(pxToLepton(def.mount[1] + tip[1]) + s.dy);
    }
  }
  return { mountPx: def.mount, tipsPx: def.tips, lateralPx: def.lateral, dx, dy };
}

type Indexed<T> = T & { readonly index: number };

/** Flattened global constants: every rules.json constant by name, as a number. */
export type RuleConstants = { readonly [K in keyof RulesJson['constants']]: number };
export type RuleFlags = {
  readonly [K in keyof RulesJson['flags']]: RulesJson['flags'][K]['value'];
};

/** One mission's row of the mission table (card 303), indexed by mission code. */
export interface MissionRules {
  readonly name: MissionName;
  readonly scanTicks: number;
  readonly retaliate: boolean;
  readonly scatter: boolean;
}

/** Everything the sim reads from content, typed, converted and frozen. */
export interface Rules {
  readonly factions: readonly Indexed<FactionDef>[];
  readonly units: readonly UnitRules[];
  readonly structures: readonly StructureRules[];
  readonly weapons: readonly WeaponRules[];
  readonly projectiles: readonly Indexed<ProjectileDef>[];
  readonly warheads: readonly Indexed<WarheadDef>[];
  readonly terrain: readonly Indexed<TerrainDef>[];
  /** Lookup by id. Never iterate these; iterate the arrays, which keep file order. */
  readonly unitById: Readonly<Record<string, UnitRules>>;
  readonly structureById: Readonly<Record<string, StructureRules>>;
  readonly weaponById: Readonly<Record<string, WeaponRules>>;
  readonly warheadById: Readonly<Record<string, Indexed<WarheadDef>>>;
  readonly projectileById: Readonly<Record<string, Indexed<ProjectileDef>>>;
  /** Turret geometry by unit id (card 302). Units not listed fire from their center. */
  readonly barrels: Readonly<Record<string, BarrelRules>>;
  readonly constants: RuleConstants;
  readonly flags: RuleFlags;
  /** The mission table, indexed by mission code (MISSION in schema.ts). */
  readonly missions: readonly MissionRules[];
  /** The validated rules.json, with sources and notes, for reviewers and the UI. */
  readonly raw: Readonly<RulesJson>;
  /**
   * Content hash: FNV-1a of the raw bundle as canonical JSON (card 204). Saves and
   * replays carry it, and a save or replay made with other content is refused.
   */
  readonly hash: number;
}

/**
 * JSON with object keys sorted at every level, so the same data gives the
 * same text however it was loaded (static import or a file read).
 */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined);
    entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/**
 * The content hash stored in `Rules.hash`, for a raw bundle: FNV-1a of its
 * canonical JSON. The rules' `ui` section (card 503) is left out: it only
 * switches presentation, so it must not make a save or replay incompatible.
 */
export function contentHash(raw: RawContent): number {
  return fnvString(fnvInit(), canonicalJson(withoutUi(raw)));
}

/** The bundle without `rules.ui`, for hashing. */
function withoutUi(raw: RawContent): RawContent {
  const rules = raw.rules;
  if (rules === null || typeof rules !== 'object' || !('ui' in rules)) return raw;
  const { ui: _ui, ...rest } = rules as Record<string, unknown>;
  return { ...raw, rules: rest };
}

export class RulesLoadError extends Error {
  readonly errors: string[];
  constructor(errors: string[]) {
    super(`content failed validation with ${errors.length} error(s)\n  - ${errors.join('\n  - ')}`);
    this.name = 'RulesLoadError';
    this.errors = errors;
  }
}

function deepFreeze<T>(o: T): T {
  if (o !== null && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const key of Object.keys(o)) deepFreeze((o as Record<string, unknown>)[key]);
  }
  return o;
}

function byId<T extends { id: string }>(list: readonly T[]): Record<string, T> {
  const out: Record<string, T> = Object.create(null) as Record<string, T>;
  for (const item of list) out[item.id] = item;
  return out;
}

/** Validates a raw content bundle and builds frozen Rules. Throws RulesLoadError. */
export function loadRules(raw: RawContent): Rules {
  // Hashed before validation, so the hash is of the bundle exactly as given.
  const hash = contentHash(raw);
  const result = validateContent(raw);
  if (!result.ok || !result.content) throw new RulesLoadError(result.errors);
  const c = result.content;

  const units: UnitRules[] = c.units.map((u, index) => ({
    ...u,
    index,
    loco: LOCOMOTOR_CODE[u.locomotor],
    maxSpeed: speedToLeptonsPerTick(u.speed),
    turnRate: u.rot ?? INSTANT_TURN,
    sightLeptons: cellsToLeptons(u.sight),
    guardRangeLeptons: u.guardRange === undefined ? -1 : cellsToLeptons(u.guardRange),
  }));
  const structures: StructureRules[] = c.structures.map((s, index) => ({
    ...s,
    index,
    sightLeptons: cellsToLeptons(s.sight),
    gapRadiusLeptons: s.gapRadius === undefined ? 0 : cellsToLeptons(s.gapRadius),
  }));
  const weapons: WeaponRules[] = c.weapons.map((w, index) => ({
    ...w,
    index,
    rangeLeptons: cellsToLeptons(w.range),
    minRangeLeptons: cellsToLeptons(w.minRange),
    speedLeptons: speedToLeptonsPerTick(w.speed),
  }));
  const indexed = <T>(list: readonly T[]): Indexed<T>[] => list.map((d, index) => ({ ...d, index }));
  const warheads = indexed(c.warheads);
  const projectiles = indexed(c.projectiles);

  const barrelResult = v.safeParse(BarrelsSchema, raw.barrels ?? { source: 'ours', units: {} });
  if (!barrelResult.success) throw new RulesLoadError([`barrels: ${barrelResult.issues.map((i) => i.message).join('; ')}`]);
  const barrels: Record<string, BarrelRules> = Object.create(null) as Record<string, BarrelRules>;
  const unitIds = new Set(units.map((u) => u.id));
  for (const [id, def] of Object.entries(barrelResult.output.units)) {
    if (!unitIds.has(id)) throw new RulesLoadError([`barrels: unknown unit ${id}`]);
    barrels[id] = barrelRules(def);
  }

  const constants = {} as Record<string, number>;
  for (const [key, entry] of Object.entries(c.rules.constants)) constants[key] = entry.value;
  const flags = {} as Record<string, unknown>;
  for (const [key, entry] of Object.entries(c.rules.flags)) flags[key] = entry.value;

  const missions: MissionRules[] = MISSION_NAMES.map((name) => {
    const m = c.rules.missions[name];
    return { name, scanTicks: m.scanTicks, retaliate: m.retaliate, scatter: m.scatter };
  });

  const rules: Rules = {
    factions: indexed(c.factions),
    units,
    structures,
    weapons,
    projectiles,
    warheads,
    terrain: indexed(c.terrain),
    unitById: byId(units),
    structureById: byId(structures),
    weaponById: byId(weapons),
    warheadById: byId(warheads),
    projectileById: byId(projectiles),
    barrels,
    constants: constants as RuleConstants,
    flags: flags as RuleFlags,
    missions,
    raw: c.rules,
    hash,
  };
  return deepFreeze(rules);
}

/** The content shipped in src/content, bundled at build time. */
export const BUNDLED_CONTENT: RawContent = {
  factions: factionsJson,
  units: unitsJson,
  structures: structuresJson,
  weapons: weaponsJson,
  projectiles: projectilesJson,
  warheads: warheadsJson,
  terrain: terrainJson,
  rules: rulesJson,
  barrels: barrelsJson,
};

let cached: Rules | null = null;

/** Rules from the bundled content, loaded once. */
export function defaultRules(): Rules {
  cached ??= loadRules(BUNDLED_CONTENT);
  return cached;
}
