/**
 * The command resolver (card 1201, research/09 sections 6 and 7, "What
 * this means" items 1, 2, 3 and 6): turns the symbolic references in a
 * parsed `Command` (src/shared/command-schema.ts) into unit ids and cells,
 * through the read-only queries (query.ts) and the landmarks
 * (landmarks.ts), and `dispatch` turns the resolved command into the sim
 * commands mouse input already issues (moveGroup, attack, queueBuild ...).
 * Parsers, the offline grammar now and an LLM later, never see an entity
 * id; everything they name is looked up here, so they cannot invent units.
 *
 * Every failure is a typed error with a code from the schema (noSubject,
 * noTarget, ambiguous, cannotAfford, notAvailable, cannotPlace) and a
 * short message for the toast. An empty subject is an error, never a
 * silent fallback (research/09 section 6.1).
 *
 * Commands the sim cannot carry out yet answer notAvailable with a note:
 * attackMove, rally, and setProduction with a keep count or repeat. A
 * retreat is a group move to my base (or where it says). setProduction
 * "off" holds the item being built.
 *
 * Determinism: lists come back in ascending id order and every tie is
 * broken by id or cell order, so the same state and command always
 * resolve the same way.
 */
import { idiv } from '../core/fixed';
import { NO_ACTOR, type ActorId, type PlayerId } from '../core/ids';
import type {
  CellXY,
  Command,
  Dir,
  EntityRef,
  LocationRef,
  NLErrorCode,
  ResolvedCommand,
  ResolvedPoint,
  SubjectRef,
} from '../shared/command-schema';
import type { Command as SimCommand } from './commands';
import { bearingScore, computeLandmarks, DIR_STEP, type Landmarks, type ResourceField } from './landmarks';
import { RES } from './map/types';
import type { StructureRules, UnitRules } from './rules/load';
import { PRODUCTION_CATEGORIES } from './rules/schema';
import { enterAction } from './systems/capture';
import { CATEGORY, holdings, productionDef } from './systems/techTree';
import { PRODUCTION_STATE, queueCapacity } from './systems/production';
import { STRUCTURE_STATE } from './systems/structures';
import {
  actorCell,
  buildableDefFor,
  canStartPaying,
  cellDistSq,
  defHasTag,
  findPlacement,
  getControlGroup,
  getKnownEnemyStructures,
  getOwnedUnits,
  getSelection,
  getStructures,
  getVisibleEnemyUnits,
  isUnitIdle,
  liveOwn,
  normalizeTag,
  productionCategory,
  type UiContext,
  type UnitFilter,
} from './query';
import type { Actor } from './types';
import type { World } from './world';
import { getActor } from './world';

/** "the tanks near the refinery": within this many cells. */
export const NEAR_RADIUS_CELLS = 8;
/** "north of my base": this many cells away. */
export const OFFSET_CELLS = 10;
/** "the ore": prefer the richest field within this many cells of my base. */
export const ORE_PREFER_RADIUS_CELLS = 30;
/** Attack on a place: the nearest visible enemy within this many cells of it. */
export const ATTACK_SEARCH_CELLS = 6;
/** Place a structure: look this many cells around the named spot. */
export const PLACE_RADIUS_CELLS = 12;
/** The grid reference ("Bravo 4"): the playable area cut into this many columns (A to H) and rows (1 to 8). */
export const GRID_DIVISIONS = 8;
/** Control groups are numbered 0 to 9. */
export const GROUP_LIMIT = 10;

/** What resolution needs besides the world. */
export interface ResolveContext {
  /** The player giving the order. */
  player: PlayerId;
  /** Selection, groups, cursor and camera (UI state). */
  ui?: UiContext;
  /** Landmarks to use (a LandmarkService's); worked out now when absent. */
  landmarks?: Landmarks;
}

/** A failed resolution: an NLResult error code and a message for the toast. */
export interface ResolveError {
  code: NLErrorCode;
  message: string;
}

/** A resolution's outcome; `note` carries a remark worth showing even on success. */
export type Resolved<T> = { ok: true; value: T; note?: string } | { ok: false; error: ResolveError };

const fail = <T>(code: NLErrorCode, message: string): Resolved<T> => ({ ok: false, error: { code, message } });
const ok = <T>(value: T, note?: string): Resolved<T> => (note ? { ok: true, value, note } : { ok: true, value });

// ---------------------------------------------------------------- words

/** A tag in words, plural: "war_factory" reads "war factories". */
function plural(tag: string): string {
  const words = normalizeTag(tag).replace(/_/g, ' ');
  if (/[^aeiou]y$/.test(words)) return `${words.slice(0, -1)}ies`;
  if (/(s|x|ch|sh)$/.test(words)) return `${words}es`;
  return `${words}s`;
}

function tagsWords(tags: readonly string[]): string {
  return tags.map(plural).join(' or ');
}

/** A def's display name for the player's faction. */
function nameOf(world: World, player: PlayerId, def: UnitRules | StructureRules | undefined): string {
  if (!def) return 'that';
  const faction = world.state.players[player]?.faction ?? '';
  const names = def.displayName as Readonly<Record<string, string>>;
  return names[faction] ?? Object.values(names)[0] ?? def.id;
}

// ---------------------------------------------------------------- places

function inMap(world: World, c: CellXY): boolean {
  const map = world.state.map;
  return Number.isInteger(c.x) && Number.isInteger(c.y) && c.x >= 0 && c.y >= 0 && c.x < map.w && c.y < map.h;
}

/** Clamps a cell into the playable area. */
function toBounds(world: World, c: CellXY): CellXY {
  const b = world.state.map.bounds;
  const x = c.x < b.x ? b.x : c.x >= b.x + b.w ? b.x + b.w - 1 : c.x;
  const y = c.y < b.y ? b.y : c.y >= b.y + b.h ? b.y + b.h - 1 : c.y;
  return { x, y };
}

/** `cells` cells from `from` toward `dir` (a diagonal step counts about 0.7 per axis), kept on the map. */
function offsetBy(world: World, from: CellXY, dir: Dir, cells: number): CellXY {
  const u = DIR_STEP[dir];
  const per = u.x !== 0 && u.y !== 0 ? idiv(cells * 707, 1000) : cells;
  return toBounds(world, { x: from.x + u.x * per, y: from.y + u.y * per });
}

/** Average cell of some actors, or undefined when none has a position. */
function centroidOf(world: World, ids: readonly ActorId[]): CellXY | undefined {
  let sx = 0;
  let sy = 0;
  let n = 0;
  for (const id of ids) {
    const a = getActor(world.state, id);
    const c = a ? actorCell(world.state, a) : undefined;
    if (!c) continue;
    sx += c.x;
    sy += c.y;
    n++;
  }
  return n > 0 ? { x: idiv(sx, n), y: idiv(sy, n) } : undefined;
}

const toIndex = (world: World, c: CellXY): number => c.y * world.state.map.w + c.x;

/** The candidate whose bearing from `from` best matches `dir` (ties: nearer, then listed first); null when none lies that way. */
function byBearing<T extends CellXY>(list: readonly T[], from: CellXY, dir: Dir): T | null {
  let best: T | null = null;
  let bestScore = 0;
  let bestD = 0;
  for (const c of list) {
    const score = bearingScore(c.x - from.x, c.y - from.y, dir);
    if (score <= 0) continue;
    const d = cellDistSq(c, from);
    if (!best || score > bestScore || (score === bestScore && d < bestD)) {
      best = c;
      bestScore = score;
      bestD = d;
    }
  }
  return best;
}

/** "the ore": the richest field within ORE_PREFER_RADIUS_CELLS of my base, else the nearest (the list is nearest first). */
function defaultOre(fields: readonly ResourceField[]): ResourceField | undefined {
  const r2 = ORE_PREFER_RADIUS_CELLS * ORE_PREFER_RADIUS_CELLS;
  let best: ResourceField | undefined;
  for (const f of fields) if (f.distSq <= r2 && (!best || f.value > best.value)) best = f;
  return best ?? fields[0];
}

/** The NATO alphabet's first eight words, for grid columns. */
const NATO = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel'];

/** Column index 0..GRID_DIVISIONS-1 of a grid column word or letter, -1 when not one. */
function gridColumn(col: string): number {
  const c = col.trim().toLowerCase();
  const word = NATO.indexOf(c);
  if (word >= 0) return word;
  if (c.length !== 1) return -1;
  const i = c.charCodeAt(0) - 97;
  return i >= 0 && i < GRID_DIVISIONS ? i : -1;
}

// ---------------------------------------------------------------- resolver

/** A resolver for one player and one moment: holds the context and the landmarks. */
class Resolver {
  readonly player: PlayerId;
  readonly ui: UiContext | undefined;
  private lm: Landmarks | undefined;

  constructor(
    readonly world: World,
    ctx: ResolveContext,
  ) {
    this.player = ctx.player;
    this.ui = ctx.ui;
    this.lm = ctx.landmarks;
  }

  get landmarks(): Landmarks {
    this.lm ??= computeLandmarks(this.world, this.player);
    return this.lm;
  }

  /** Where "nearest" is measured from when nothing else says: the camera, else my base, else the map center. */
  anchor(): CellXY {
    return this.ui?.camera ?? this.landmarks.myBase ?? this.landmarks.center;
  }

  // ---- subjects

  subject(ref: SubjectRef, target?: CellXY): Resolved<ActorId[]> {
    const { world, player, ui } = this;
    switch (ref.kind) {
      case 'selection': {
        const ids = getSelection(world, player, ui).sort((a, b) => a - b);
        return ids.length > 0 ? ok(ids) : fail('noSubject', 'Nothing is selected.');
      }
      case 'lastSubject': {
        const ids = liveOwn(world, player, ui?.lastSubject ?? []).sort((a, b) => a - b);
        return ids.length > 0 ? ok(ids) : fail('noSubject', 'None of the last units are left.');
      }
      case 'group': {
        const out: ActorId[] = [];
        for (const n of ref.ids) {
          if (!Number.isInteger(n) || n < 0 || n >= GROUP_LIMIT) return fail('noSubject', 'Groups are numbered 0 to 9.');
          for (const id of getControlGroup(world, player, n, ui)) if (!out.includes(id)) out.push(id);
        }
        out.sort((a, b) => a - b);
        if (out.length > 0) return ok(out);
        return fail('noSubject', ref.ids.length === 1 ? `Group ${ref.ids[0]} is empty.` : 'Those groups are empty.');
      }
      case 'army': {
        const ids = getOwnedUnits(world, player, { combat: true }, ui);
        return ids.length > 0 ? ok(ids) : fail('noSubject', 'You have no combat units.');
      }
      case 'union': {
        const out: ActorId[] = [];
        let first: Resolved<ActorId[]> | undefined;
        for (const part of ref.parts) {
          const r = this.subject(part, target);
          if (!r.ok) {
            first ??= r;
            continue;
          }
          for (const id of r.value) if (!out.includes(id)) out.push(id);
        }
        out.sort((a, b) => a - b);
        if (out.length > 0) return ok(out);
        return first ?? fail('noSubject', 'No units match.');
      }
      case 'type':
        return this.typeSubject(ref, target);
    }
  }

  private typeSubject(ref: Extract<SubjectRef, { kind: 'type' }>, target?: CellXY): Resolved<ActorId[]> {
    const { world, player, ui } = this;
    const filter: UnitFilter = { tags: ref.tags };
    if (ref.except) filter.except = ref.except;
    if (ref.state) filter.state = ref.state;
    let nearWords = '';
    if (ref.near) {
      const at = this.location(ref.near);
      if (!at.ok) return at;
      filter.near = { x: at.value.x, y: at.value.y, radius: NEAR_RADIUS_CELLS };
      nearWords = ' near there';
    }
    const ids = getOwnedUnits(world, player, filter, ui);
    const what = `${ref.state ? `${ref.state} ` : ''}${tagsWords(ref.tags)}`;
    if (ids.length === 0) return fail('noSubject', nearWords ? `No ${what}${nearWords}.` : `You have no ${what}.`);
    const count = ref.count;
    if (count === undefined || count === 'all') return ok(ids);
    const from = target ?? this.anchor();
    if (count === 'half') return ok(this.nearest(ids, idiv(ids.length + 1, 2), from, false));
    if (!Number.isInteger(count) || count < 1) return fail('noSubject', 'That is not a number of units I can pick.');
    const picked = this.nearest(ids, count, from, true);
    return ok(picked, picked.length < count ? `Only ${picked.length} available.` : undefined);
  }

  /** The `n` units nearest `from` (idle ones first when asked), returned ascending by id. */
  private nearest(ids: readonly ActorId[], n: number, from: CellXY, idleFirst: boolean): ActorId[] {
    const { world } = this;
    const scored = ids.map((id) => {
      const a = getActor(world.state, id)!;
      return { id, idle: idleFirst && isUnitIdle(world, id) ? 0 : 1, d: cellDistSq(actorCell(world.state, a)!, from) };
    });
    scored.sort((a, b) => a.idle - b.idle || a.d - b.d || a.id - b.id);
    return scored
      .slice(0, n)
      .map((s) => s.id)
      .sort((a, b) => a - b);
  }

  // ---- places

  location(ref: LocationRef, subject?: readonly ActorId[]): Resolved<ResolvedPoint> {
    const { world, player, ui } = this;
    switch (ref.kind) {
      case 'landmark':
        return this.landmark(ref, subject);
      case 'edge': {
        const c = this.landmarks.edges[ref.dir];
        return c ? ok({ x: c.x, y: c.y }) : fail('noTarget', 'That is not a direction I know.');
      }
      case 'entity': {
        const from = subject ? centroidOf(world, subject) : undefined;
        return this.entity(ref.ref, from);
      }
      case 'group': {
        if (!Number.isInteger(ref.id) || ref.id < 0 || ref.id >= GROUP_LIMIT) return fail('noTarget', 'Groups are numbered 0 to 9.');
        const c = centroidOf(world, getControlGroup(world, player, ref.id, ui));
        return c ? ok(c) : fail('noTarget', `Group ${ref.id} is empty.`);
      }
      case 'offset': {
        const from = this.location(ref.from, subject);
        if (!from.ok) return from;
        const cells = ref.cells ?? OFFSET_CELLS;
        if (!Number.isInteger(cells) || cells < 0) return fail('noTarget', 'That is not a distance I can use.');
        return ok(offsetBy(world, from.value, ref.dir, cells));
      }
      case 'between': {
        const a = this.location(ref.a, subject);
        if (!a.ok) return a;
        const b = this.location(ref.b, subject);
        if (!b.ok) return b;
        return ok({ x: (a.value.x + b.value.x) >> 1, y: (a.value.y + b.value.y) >> 1 });
      }
      case 'grid': {
        const col = gridColumn(ref.col);
        const row = ref.row - 1;
        if (col < 0 || !Number.isInteger(row) || row < 0 || row >= GRID_DIVISIONS) return fail('noTarget', 'The grid runs from A 1 to H 8.');
        const b = world.state.map.bounds;
        return ok({
          x: b.x + idiv(col * 2 * b.w + b.w, 2 * GRID_DIVISIONS),
          y: b.y + idiv(row * 2 * b.h + b.h, 2 * GRID_DIVISIONS),
        });
      }
      case 'point':
        return inMap(world, ref) ? ok({ x: ref.x, y: ref.y }) : fail('noTarget', 'That point is off the map.');
    }
  }

  private landmark(ref: Extract<LocationRef, { kind: 'landmark' }>, subject?: readonly ActorId[]): Resolved<ResolvedPoint> {
    const { world, ui } = this;
    const lm = this.landmarks;
    const base = lm.myBase;
    const single = (c: CellXY | null | undefined, missing: string): Resolved<ResolvedPoint> => {
      if (!c) return fail('noTarget', missing);
      const at = ref.dir ? offsetBy(world, c, ref.dir, OFFSET_CELLS) : { x: c.x, y: c.y };
      return ok(at);
    };
    const pickField = (fields: readonly ResourceField[], what: string, rich: boolean): Resolved<ResolvedPoint> => {
      if (fields.length === 0) return fail('noTarget', `There is no ${what} on this map.`);
      if (ref.dir) {
        const f = byBearing(fields, base ?? lm.center, ref.dir);
        return f ? ok({ x: f.x, y: f.y }) : fail('noTarget', `There is no ${what} to the ${dirWords(ref.dir)}.`);
      }
      const f = rich ? defaultOre(fields)! : fields[0]!;
      return ok({ x: f.x, y: f.y });
    };
    switch (ref.name) {
      case 'myBase':
        return single(base, 'You have no base.');
      case 'enemyBase':
        return single(lm.enemyBase, 'I do not know where the enemy is.');
      case 'front':
        return single(lm.front, 'There is no front line yet.');
      case 'center':
        return single(lm.center, 'There is no map center.');
      case 'water':
        return single(lm.water, 'There is no open water on this map.');
      case 'shore':
        return single(lm.shore, 'There is no shore on this map.');
      case 'cursor':
        return single(ui?.cursor ?? ui?.camera, 'I cannot tell where you are pointing.');
      case 'rally':
        // No rally points in the sim yet (card 1201): the rally point is my base.
        return single(base, 'You have no base.');
      case 'ore':
        return pickField(lm.ore, 'ore', true);
      case 'gems':
        return pickField(lm.gems, 'gems', false);
      case 'bridge': {
        if (lm.bridges.length === 0) return fail('noTarget', 'There is no bridge standing.');
        const from = (subject ? centroidOf(world, subject) : undefined) ?? this.anchor();
        if (ref.dir) {
          const b = byBearing(lm.bridges, base ?? lm.center, ref.dir);
          return b ? ok({ x: b.x, y: b.y }) : fail('noTarget', `There is no bridge to the ${dirWords(ref.dir)}.`);
        }
        let best = lm.bridges[0]!;
        for (const b of lm.bridges) if (cellDistSq(b, from) < cellDistSq(best, from)) best = b;
        return ok({ x: best.x, y: best.y });
      }
    }
  }

  // ---- entities

  /** One structure or unit, as a point with its id. `from` is the subject's centroid, when there is one. */
  entity(ref: EntityRef, from?: CellXY): Resolved<ResolvedPoint & { entityId: ActorId }> {
    const { world, player, ui } = this;
    const state = world.state;
    if (ref.id !== undefined) {
      const a = getActor(state, ref.id);
      const c = a && !a.dead ? actorCell(state, a) : undefined;
      return c ? ok({ ...c, entityId: ref.id }) : fail('noTarget', 'That one is gone.');
    }
    const tag = ref.structTag ?? ref.unitTag;
    if (tag === undefined) return fail('ambiguous', 'Which one do you mean?');
    const cands: (CellXY & { id: ActorId })[] = [];
    const add = (id: ActorId, c: CellXY | undefined): void => {
      if (c && !cands.some((k) => k.id === id)) cands.push({ ...c, id });
    };
    const self = ref.owner === 'self' || ref.owner === 'any';
    const enemy = ref.owner === 'enemy' || ref.owner === 'any';
    if (ref.structTag !== undefined) {
      if (self) for (const id of getStructures(world, player, ref.structTag)) add(id, actorCell(state, getActor(state, id)!));
      if (enemy) {
        for (const k of getKnownEnemyStructures(world, player)) {
          if (k.alive && defHasTag(world.rules.structureById[k.defId], ref.structTag)) add(k.id, k.center);
        }
      }
    } else if (ref.unitTag !== undefined) {
      if (self) for (const id of getOwnedUnits(world, player, { tags: [ref.unitTag] }, ui)) add(id, actorCell(state, getActor(state, id)!));
      if (enemy) for (const id of getVisibleEnemyUnits(world, player, ref.unitTag)) add(id, actorCell(state, getActor(state, id)!));
    }
    if (cands.length === 0) {
      return fail('noTarget', ref.owner === 'enemy' ? `No enemy ${plural(tag)} are known.` : `You have no ${plural(tag)}.`);
    }
    if (ref.ordinal !== undefined) {
      const byId = [...cands].sort((a, b) => a.id - b.id);
      const pick = Number.isInteger(ref.ordinal) && ref.ordinal >= 1 ? byId[ref.ordinal - 1] : undefined;
      if (!pick) return fail('noTarget', `There are only ${byId.length} ${plural(tag)}.`);
      return ok({ x: pick.x, y: pick.y, entityId: pick.id });
    }
    let anchor: CellXY;
    if (ref.near) {
      const at = this.location(ref.near);
      if (!at.ok) return at;
      anchor = at.value;
    } else {
      anchor = ref.owner === 'enemy' ? (from ?? this.anchor()) : this.anchor();
    }
    let best = cands[0]!;
    let bestD = cellDistSq(best, anchor);
    for (const c of cands) {
      const d = cellDistSq(c, anchor);
      if (d < bestD || (d === bestD && c.id < best.id)) {
        best = c;
        bestD = d;
      }
    }
    return ok({ x: best.x, y: best.y, entityId: best.id });
  }

  // ---- production

  /** The def a production tag builds, checked against the tech tree, the slot and the money. */
  private production(tag: string): Resolved<string> {
    const { world, player } = this;
    const state = world.state;
    const option = buildableDefFor(world, player, tag);
    const def = option.defId ? productionDef(world.rules, option.defId) : undefined;
    const name = nameOf(world, player, def);
    switch (option.reason) {
      case 'ok':
        break;
      case 'unknown':
        return fail('notAvailable', `There is nothing called ${normalizeTag(tag).replace(/_/g, ' ')} to build.`);
      case 'techLevel':
        return fail('notAvailable', `${name} is not available at this tech level.`);
      case 'faction':
        return fail('notAvailable', `Your side cannot build ${name}.`);
      case 'unsupported':
        return fail('notAvailable', `${name} cannot be built from the command bar yet.`);
      case 'factory':
        return fail('notAvailable', `You have no factory that builds ${name}.`);
      case 'prerequisite': {
        const h = holdings(state, world.rules, player);
        const missing = (def?.prerequisites ?? []).find((p) => !h.satisfied.has(p));
        const need = missing ? nameOf(world, player, world.rules.structureById[missing]) : 'more buildings';
        return fail('notAvailable', `${name} needs ${need} first.`);
      }
    }
    const defId = option.defId!;
    const category = productionCategory(world, defId)!;
    const p = state.players[player]!;
    const items = p.production[CATEGORY[category]]?.items ?? [];
    const head = items[0];
    const resumes = head !== undefined && head.defId === defId && head.state === PRODUCTION_STATE.held;
    if (!resumes && items.length >= queueCapacity(world.rules)) {
      return fail('notAvailable', `Already building ${nameOf(world, player, productionDef(world.rules, head!.defId))}.`);
    }
    if (!resumes && !canStartPaying(world, player, defId)) return fail('cannotAfford', `Not enough money for ${name} (${def!.cost} credits).`);
    return ok(defId);
  }

  /** The player's head production item with a def matching the tag, with its category. */
  private producingItem(tag: string): { def: string; category: string } | undefined {
    const p = this.world.state.players[this.player];
    if (!p) return undefined;
    for (const category of PRODUCTION_CATEGORIES) {
      const item = p.production[CATEGORY[category]]?.items[0];
      if (item && defHasTag(productionDef(this.world.rules, item.defId), tag)) return { def: item.defId, category };
    }
    return undefined;
  }

  // ---- commands

  command(cmd: Command): Resolved<ResolvedCommand> {
    const { world, player } = this;
    const state = world.state;
    switch (cmd.op) {
      case 'build': {
        const def = this.production(cmd.struct);
        if (!def.ok) return def;
        const count = cmd.count ?? 1;
        if (!Number.isInteger(count) || count < 1) return fail('noTarget', 'That is not a number I can build.');
        const out: ResolvedCommand = { op: 'build', def: def.value, count };
        if (cmd.at) {
          const at = this.location(cmd.at);
          if (!at.ok) return at;
          out.at = at.value;
        }
        return ok(out, count > 1 ? 'Structures are built one at a time.' : undefined);
      }
      case 'train': {
        const def = this.production(cmd.unit);
        if (!def.ok) return def;
        let count: number;
        if (cmd.count === 'max') {
          const cost = productionDef(world.rules, def.value)!.cost;
          const p = state.players[player]!;
          const n = cost > 0 ? idiv(p.credits + p.ore, cost) : 1;
          count = n > 0 ? n : 1;
        } else {
          count = cmd.count;
          if (!Number.isInteger(count) || count < 1) return fail('noTarget', 'That is not a number I can train.');
        }
        const out: ResolvedCommand = { op: 'train', def: def.value, count };
        if (cmd.from) {
          const f = this.entity({ ...cmd.from, owner: 'self' });
          if (!f.ok) return f;
          out.from = f.value.entityId;
        }
        return ok(out, count > 1 ? 'One is queued at a time; the rest wait for the queue.' : undefined);
      }
      case 'setProduction': {
        if (cmd.keep !== 'off') return fail('notAvailable', 'Repeat and keep production are not in the game yet.');
        const item = this.producingItem(cmd.unit);
        if (!item) return fail('noTarget', 'Nothing like that is being built.');
        return ok({ op: 'setProduction', def: item.def, category: item.category, keep: 'off' });
      }
      case 'cancelProduction': {
        const item = this.producingItem(cmd.item);
        if (!item) return fail('noTarget', 'Nothing like that is being built.');
        const out: ResolvedCommand = { op: 'cancelProduction', def: item.def, category: item.category };
        if (cmd.count !== undefined) out.count = cmd.count;
        return ok(out);
      }
      case 'select': {
        const s = this.subject(cmd.subject);
        if (!s.ok) return s;
        const out: ResolvedCommand = { op: 'select', unitIds: s.value };
        if (cmd.additive !== undefined) out.additive = cmd.additive;
        return ok(out, s.note);
      }
      case 'assignGroup': {
        if (!Number.isInteger(cmd.group) || cmd.group < 0 || cmd.group >= GROUP_LIMIT) return fail('noTarget', 'Groups are numbered 0 to 9.');
        const s = this.subject(cmd.subject);
        if (!s.ok) return s;
        return ok({ op: 'assignGroup', unitIds: s.value, group: cmd.group }, s.note);
      }
      case 'move':
      case 'attackMove':
      case 'retreat': {
        if (cmd.op === 'attackMove') return fail('notAvailable', 'Attack-move is not in the game yet.');
        const to: LocationRef = cmd.to ?? { kind: 'landmark', name: 'myBase' };
        const r = this.subjectAndPlace(cmd.subject, to);
        if (!r.ok) return r;
        return ok({ op: cmd.op, unitIds: r.value.ids, to: r.value.at }, r.note);
      }
      case 'attack':
        return this.attack(cmd);
      case 'guard': {
        if (!cmd.at) {
          const s = this.subject(cmd.subject);
          return s.ok ? ok({ op: 'guard', unitIds: s.value }, s.note) : s;
        }
        const to: LocationRef = 'kind' in cmd.at ? cmd.at : { kind: 'entity', ref: cmd.at };
        const r = this.subjectAndPlace(cmd.subject, to);
        if (!r.ok) return r;
        return ok({ op: 'guard', unitIds: r.value.ids, at: r.value.at }, r.note);
      }
      case 'stop':
      case 'scatter': {
        const s = this.subject(cmd.subject);
        if (!s.ok) return s;
        return ok({ op: cmd.op, unitIds: s.value }, s.note);
      }
      case 'deploy': {
        const s = this.subject(cmd.subject);
        if (!s.ok) return s;
        const ids = s.value.filter((id) => world.rules.unitById[getActor(state, id)!.defId]?.deploysTo !== undefined);
        if (ids.length === 0) return fail('noSubject', 'None of those can deploy.');
        if (cmd.at) return fail('notAvailable', 'Deploying somewhere else is not in the game yet. Move it there first.');
        return ok({ op: 'deploy', unitIds: ids });
      }
      case 'sell':
        return this.sell(cmd);
      case 'repair':
        return this.repair(cmd);
      case 'place':
        return this.place(cmd);
      case 'rally':
        return fail('notAvailable', 'Rally points are not in the game yet.');
      case 'game': {
        const out: ResolvedCommand = { op: 'game', action: cmd.action };
        if (cmd.value !== undefined) out.value = cmd.value;
        return ok(out);
      }
      case 'camera': {
        const at = this.location(cmd.to);
        return at.ok ? ok({ op: 'camera', to: at.value }) : at;
      }
      case 'query':
        return ok({ op: 'query', what: cmd.what });
      case 'meta':
        return ok({ op: 'meta', action: cmd.action });
    }
  }

  /**
   * A subject and a place that may depend on each other: the place first
   * from the subject's centroid ("the bridge" nearest them), then, when the
   * subject picks the nearest N, the subject again measured from the place.
   */
  private subjectAndPlace(ref: SubjectRef, to: LocationRef): Resolved<{ ids: ActorId[]; at: ResolvedPoint }> {
    const first = this.subject(ref);
    if (!first.ok) return first;
    const at = this.location(to, first.value);
    if (!at.ok) return at;
    const picks = ref.kind === 'type' && ref.count !== undefined && ref.count !== 'all';
    const s = picks ? this.subject(ref, at.value) : first;
    if (!s.ok) return s;
    return ok({ ids: s.value, at: at.value }, s.note);
  }

  private attack(cmd: Extract<Command, { op: 'attack' }>): Resolved<ResolvedCommand> {
    const { world, player } = this;
    const state = world.state;
    const first = this.subject(cmd.subject);
    if (!first.ok) return first;
    let target: Resolved<ResolvedPoint>;
    if ('kind' in cmd.target) {
      target = this.location(cmd.target, first.value);
    } else {
      const c = centroidOf(world, first.value);
      target = this.entity(cmd.target, c);
    }
    if (!target.ok) return target;
    let at = target.value;
    if (at.entityId === undefined) {
      // A place: the nearest visible enemy within ATTACK_SEARCH_CELLS of it.
      const r2 = ATTACK_SEARCH_CELLS * ATTACK_SEARCH_CELLS;
      let best: { id: ActorId; c: CellXY; d: number } | undefined;
      const consider = (id: ActorId, c: CellXY | undefined): void => {
        if (!c) return;
        const d = cellDistSq(c, at);
        if (d <= r2 && (!best || d < best.d || (d === best.d && id < best.id))) best = { id, c, d };
      };
      for (const id of getVisibleEnemyUnits(world, player)) consider(id, actorCell(state, getActor(state, id)!));
      for (const k of getKnownEnemyStructures(world, player)) if (k.alive) consider(k.id, k.center);
      if (!best) return fail('notAvailable', 'No visible enemies there, and attack-move is not in the game yet.');
      const found: { id: ActorId; c: CellXY } = best;
      at = { x: found.c.x, y: found.c.y, entityId: found.id };
    }
    const targetActor = getActor(state, at.entityId!);
    const picks = cmd.subject.kind === 'type' && cmd.subject.count !== undefined && cmd.subject.count !== 'all';
    const s = picks ? this.subject(cmd.subject, at) : first;
    if (!s.ok) return s;
    const able = s.value.filter((id) => {
      const a = getActor(state, id)!;
      return a.weapon !== undefined || enterAction(world, a, targetActor) !== 'none';
    });
    if (able.length === 0) return fail('noSubject', 'None of those units can attack.');
    return ok({ op: 'attack', unitIds: able, target: at }, s.note);
  }

  private sell(cmd: Extract<Command, { op: 'sell' }>): Resolved<ResolvedCommand> {
    const { world, player } = this;
    if (cmd.target.owner === 'enemy') return fail('noTarget', 'You can only sell your own buildings.');
    const tag = cmd.target.structTag;
    if (cmd.count !== undefined && tag !== undefined && cmd.target.ordinal === undefined && cmd.target.id === undefined) {
      const all = getStructures(world, player, tag).filter((id) => getActor(world.state, id)!.structure!.state === STRUCTURE_STATE.idle);
      if (all.length === 0) return fail('noTarget', `You have no ${plural(tag)} to sell.`);
      if (cmd.count === 'all') return ok({ op: 'sell', entityIds: all });
      if (!Number.isInteger(cmd.count) || cmd.count < 1) return fail('noTarget', 'That is not a number I can sell.');
      const from = this.anchor();
      const picked = all
        .map((id) => ({ id, d: cellDistSq(actorCell(world.state, getActor(world.state, id)!)!, from) }))
        .sort((a, b) => a.d - b.d || a.id - b.id)
        .slice(0, cmd.count)
        .map((p) => p.id)
        .sort((a, b) => a - b);
      return ok({ op: 'sell', entityIds: picked }, picked.length < cmd.count ? `Only ${picked.length} to sell.` : undefined);
    }
    if (tag === undefined && cmd.target.id === undefined) return fail('ambiguous', 'Which building do you want to sell?');
    const e = this.entity({ ...cmd.target, owner: 'self', unitTag: undefined });
    if (!e.ok) return e;
    return ok({ op: 'sell', entityIds: [e.value.entityId] });
  }

  private repair(cmd: Extract<Command, { op: 'repair' }>): Resolved<ResolvedCommand> {
    const { world, player } = this;
    const state = world.state;
    const damaged = (a: Actor | undefined): boolean => !!a && !!a.health && a.health.hp < a.health.max && a.structure?.state === STRUCTURE_STATE.idle;
    let ids: ActorId[];
    if ('all' in cmd.target) {
      ids = getStructures(world, player).filter((id) => {
        const a = getActor(state, id);
        return damaged(a) && !a!.structure!.repairing;
      });
      if (ids.length === 0) return fail('noTarget', 'Nothing needs repair.');
    } else {
      if (cmd.target.owner === 'enemy') return fail('noTarget', 'You can only repair your own buildings.');
      const e = this.entity({ ...cmd.target, owner: 'self' });
      if (!e.ok) return e;
      const a = getActor(state, e.value.entityId);
      if (!a?.structure && !cmd.subject) return fail('noTarget', 'Only buildings can be repaired that way.');
      if (!damaged(a)) return fail('noTarget', `${nameOf(world, player, a ? world.rules.structureById[a.defId] : undefined)} is not damaged.`);
      ids = [e.value.entityId];
    }
    if (!cmd.subject) return ok({ op: 'repair', entityIds: ids });
    const s = this.subject(cmd.subject);
    if (!s.ok) return s;
    const target = getActor(state, ids[0]!);
    const able = s.value.filter((id) => enterAction(world, getActor(state, id)!, target) !== 'none');
    if (able.length === 0) return fail('noSubject', 'None of those units can repair it.');
    return ok({ op: 'repair', entityIds: [ids[0]!], unitIds: able });
  }

  private place(cmd: Extract<Command, { op: 'place' }>): Resolved<ResolvedCommand> {
    const { world, player } = this;
    const p = world.state.players[player];
    const item = p?.production[CATEGORY.structure]?.items[0];
    const ready = item && item.state === PRODUCTION_STATE.ready ? item.defId : undefined;
    const readyDef = ready ? world.rules.structureById[ready] : undefined;
    if (!ready || (cmd.struct !== undefined && !defHasTag(readyDef, cmd.struct))) {
      return fail('notAvailable', cmd.struct !== undefined ? `No ${normalizeTag(cmd.struct).replace(/_/g, ' ')} is ready to place.` : 'Nothing is ready to place.');
    }
    const at = this.location(cmd.at);
    if (!at.ok) return at;
    const spot = findPlacement(world, player, ready, at.value, PLACE_RADIUS_CELLS);
    if (!spot) return fail('cannotPlace', `Cannot place the ${nameOf(world, player, readyDef)} there.`);
    return ok({ op: 'place', def: ready, at: spot.origin });
  }
}

function dirWords(dir: Dir): string {
  const words: Record<Dir, string> = { n: 'north', s: 'south', e: 'east', w: 'west', ne: 'north east', nw: 'north west', se: 'south east', sw: 'south west' };
  return words[dir];
}

// ---------------------------------------------------------------- public API

/** Resolves a subject to the ids of the player's units, ascending. `target` is where "the nearest N" are measured from. */
export function resolveSubject(world: World, ctx: ResolveContext, ref: SubjectRef, target?: CellXY): Resolved<ActorId[]> {
  return new Resolver(world, ctx).subject(ref, target);
}

/** Resolves a place to a cell (and the entity, when it named one). `subject` helps "the bridge" pick the one nearest them. */
export function resolveLocation(world: World, ctx: ResolveContext, ref: LocationRef, subject?: readonly ActorId[]): Resolved<ResolvedPoint> {
  return new Resolver(world, ctx).location(ref, subject);
}

/** Resolves an entity reference to an id and its cell. `from` is the subject's centroid, for "the enemy X" nearest them. */
export function resolveEntity(world: World, ctx: ResolveContext, ref: EntityRef, from?: CellXY): Resolved<ResolvedPoint & { entityId: ActorId }> {
  return new Resolver(world, ctx).entity(ref, from);
}

/** Resolves one parsed command into its resolved form, or a typed error. */
export function resolveCommand(world: World, ctx: ResolveContext, cmd: Command): Resolved<ResolvedCommand> {
  return new Resolver(world, ctx).command(cmd);
}

// ---------------------------------------------------------------- dispatch

/** What a resolved command asks of the UI rather than the sim. */
export type UiAction =
  | { kind: 'select'; ids: ActorId[]; additive: boolean }
  | { kind: 'assignGroup'; ids: ActorId[]; group: number }
  | { kind: 'camera'; to: CellXY }
  | { kind: 'game'; action: Extract<ResolvedCommand, { op: 'game' }>['action']; value?: number }
  | { kind: 'query'; what: Extract<ResolvedCommand, { op: 'query' }>['what'] }
  | { kind: 'meta'; action: Extract<ResolvedCommand, { op: 'meta' }>['action'] }
  /** Build at a place: the UI places the structure there once it is ready (card 1203). */
  | { kind: 'placeWhenReady'; def: string; at: CellXY };

export interface DispatchOptions {
  /** The player the commands are for. */
  player: PlayerId;
  /**
   * Sends one sim command. Default: `world.enqueue` for the next tick
   * (input applies one tick after it is issued, as the session's issue does).
   */
  issue?: (cmd: SimCommand) => void;
}

export interface DispatchResult {
  ok: boolean;
  /** The sim commands sent, in order. */
  commands: SimCommand[];
  /** What the UI should do itself (selection, groups, camera, game speed, queries, help). */
  ui: UiAction[];
  /** Set when the command could not be sent. */
  error?: ResolveError;
  /** A remark for the toast. */
  note?: string;
}

/**
 * Sends a resolved command: the matching sim commands through `issue`,
 * the rest back as UI actions. The sim checks every command again itself
 * (ownership, terrain, money), as it does for the mouse.
 */
export function dispatch(world: World, resolved: ResolvedCommand, opts: DispatchOptions): DispatchResult {
  const state = world.state;
  const player = opts.player;
  const commands: SimCommand[] = [];
  const ui: UiAction[] = [];
  let note: string | undefined;
  const send = (cmd: SimCommand): void => {
    commands.push(cmd);
  };
  const cell = (c: CellXY): number => toIndex(world, c);
  switch (resolved.op) {
    case 'build':
      send({ t: 'queueBuild', def: resolved.def });
      if (resolved.at) ui.push({ kind: 'placeWhenReady', def: resolved.def, at: { x: resolved.at.x, y: resolved.at.y } });
      if (resolved.count > 1) note = 'Structures are built one at a time.';
      break;
    case 'train':
      if (resolved.from !== undefined) send({ t: 'setPrimary', id: resolved.from });
      send({ t: 'queueBuild', def: resolved.def });
      if (resolved.count > 1) note = 'One is queued at a time; the rest wait for the queue.';
      break;
    case 'setProduction':
      if (resolved.keep !== 'off') return { ok: false, commands, ui, error: { code: 'notAvailable', message: 'Repeat and keep production are not in the game yet.' } };
      send({ t: 'holdBuild', category: resolved.category });
      break;
    case 'cancelProduction':
      send({ t: 'cancelBuild', category: resolved.category, now: true });
      break;
    case 'select':
      ui.push({ kind: 'select', ids: [...resolved.unitIds], additive: resolved.additive === true });
      break;
    case 'assignGroup':
      ui.push({ kind: 'assignGroup', ids: [...resolved.unitIds], group: resolved.group });
      break;
    case 'move':
    case 'retreat': {
      // Harvesters sent onto ore or gems go harvesting there; everyone else moves as a group.
      const to = cell(resolved.to);
      const onOre = state.map.resType[to] !== RES.none;
      const harvesters = onOre ? resolved.unitIds.filter((id) => getActor(state, id)?.harvester !== undefined) : [];
      const movers = resolved.unitIds.filter((id) => !harvesters.includes(id));
      if (harvesters.length > 0) send({ t: 'harvest', ids: harvesters, cell: to });
      if (movers.length > 0) send({ t: 'moveGroup', ids: movers, cell: to });
      break;
    }
    case 'attack': {
      const target = resolved.target.entityId ?? NO_ACTOR;
      const t = getActor(state, target);
      if (!t) return { ok: false, commands, ui, error: { code: 'noTarget', message: 'That target is gone.' } };
      const armed = resolved.unitIds.filter((id) => getActor(state, id)?.weapon !== undefined);
      const enterers = resolved.unitIds.filter((id) => {
        const a = getActor(state, id);
        return a !== undefined && a.weapon === undefined && enterAction(world, a, t) !== 'none';
      });
      if (armed.length > 0) send({ t: 'attack', ids: armed, target });
      if (enterers.length > 0) send({ t: 'enter', ids: enterers, target });
      break;
    }
    case 'guard':
      if (resolved.at) send({ t: 'mission', ids: [...resolved.unitIds], mission: 'areaGuard', cell: cell(resolved.at) });
      else send({ t: 'mission', ids: [...resolved.unitIds], mission: 'guard' });
      break;
    case 'stop':
      send({ t: 'stop', ids: [...resolved.unitIds] });
      break;
    case 'scatter':
      send({ t: 'scatter', ids: [...resolved.unitIds] });
      break;
    case 'deploy':
      if (resolved.at) return { ok: false, commands, ui, error: { code: 'notAvailable', message: 'Deploying somewhere else is not in the game yet.' } };
      for (const id of resolved.unitIds) send({ t: 'deploy', id });
      break;
    case 'sell':
      for (const id of resolved.entityIds) send({ t: 'sellStructure', id });
      break;
    case 'repair':
      if (resolved.unitIds && resolved.unitIds.length > 0) send({ t: 'enter', ids: [...resolved.unitIds], target: resolved.entityIds[0]! });
      else for (const id of resolved.entityIds) send({ t: 'toggleRepair', id });
      break;
    case 'place':
      send({ t: 'placeStructure', def: resolved.def, cell: cell(resolved.at) });
      break;
    case 'attackMove':
      return { ok: false, commands, ui, error: { code: 'notAvailable', message: 'Attack-move is not in the game yet.' } };
    case 'rally':
      return { ok: false, commands, ui, error: { code: 'notAvailable', message: 'Rally points are not in the game yet.' } };
    case 'game': {
      const action: UiAction = { kind: 'game', action: resolved.action };
      if (resolved.value !== undefined) action.value = resolved.value;
      ui.push(action);
      break;
    }
    case 'camera':
      ui.push({ kind: 'camera', to: { x: resolved.to.x, y: resolved.to.y } });
      break;
    case 'query':
      ui.push({ kind: 'query', what: resolved.what });
      break;
    case 'meta':
      ui.push({ kind: 'meta', action: resolved.action });
      break;
  }
  const issue = opts.issue ?? ((cmd: SimCommand) => void world.enqueue({ tick: state.tick + 1, player, cmd }));
  for (const c of commands) issue(c);
  const out: DispatchResult = { ok: true, commands, ui };
  if (note) out.note = note;
  return out;
}
