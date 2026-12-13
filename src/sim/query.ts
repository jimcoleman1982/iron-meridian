/**
 * Read-only queries over the world for one player (card 1201, research/09
 * section 6 and "What this means" item 2). The command bar's resolver
 * (src/sim/resolve.ts) and the landmarks service (landmarks.ts) ask these;
 * nothing here changes state, and every list comes back in ascending id
 * order or in a documented, deterministic order.
 *
 * Places are cells `{ x, y }`; distances are in cells, compared squared.
 * Tags match a def's content `tags` or its id, so "tank" finds both
 * factions' tanks and "heavy_tank" finds the one def. A camelCase tag
 * ("heavyTank", as research/09 writes them) is read as snake_case.
 *
 * Selection and control groups are UI state (src/input/selection.ts), not
 * sim state, so they come in through the optional `UiContext`.
 */
import { idiv } from '../core/fixed';
import { NO_ACTOR, type ActorId, type PlayerId } from '../core/ids';
import type { CellXY } from '../shared/command-schema';
import { allRevealed, actorVisibleTo } from './map/visibility';
import { LOCO } from './map/types';
import { zoneOf } from './map/zones';
import type { Rules, StructureRules, UnitRules } from './rules/load';
import { MISSION } from './rules/schema';
import { HARVEST_STATE } from './systems/harvest';
import { isMoving } from './systems/missions';
import { availableFunds, headItem, stepCharge } from './systems/production';
import { rememberedStructures } from './systems/structureMemory';
import { canPlace, placeableDef } from './systems/structures';
import { buildCheck, categoryOf, holdings, productionDef, type BuildReason, type ProductionCategory } from './systems/techTree';
import type { Actor, WorldState } from './types';
import type { World } from './world';
import { getActor } from './world';

export type { CellXY };

/**
 * UI state the queries may need. All optional: a query that needs a
 * missing part answers as if it were empty.
 */
export interface UiContext {
  /** The local player's selected units. */
  selection?: readonly ActorId[];
  /** Control groups by digit 0 to 9 (ControlGroups members). */
  groups?: readonly (readonly ActorId[])[];
  /** The units the previous command bar order went to ("them", "they"). */
  lastSubject?: readonly ActorId[];
  /** The cell under the mouse when the bar opened ("here", "there"). */
  cursor?: CellXY;
  /** The cell at the center of the view. */
  camera?: CellXY;
  /**
   * Tick each unit left its factory, from unitProduced events, for "new X"
   * (produced in the last 60 seconds). The sim keeps no birth tick.
   */
  producedAt?: Readonly<Record<number, number>>;
}

/** What getOwnedUnits keeps. Every part is optional; an empty filter keeps every own unit. */
export interface UnitFilter {
  /** Keep units matching any of these tags (or def ids). */
  tags?: readonly string[];
  /** idle (no order), damaged (under half health), new (produced in the last 60 s, needs UiContext.producedAt). */
  state?: 'idle' | 'damaged' | 'new';
  /** Keep units within `radius` cells of the cell. */
  near?: { x: number; y: number; radius: number };
  /** Drop units matching any of these tags. */
  except?: readonly string[];
  /** Keep only combat units: the `combat` tag, not transports or scripted units (the "army"). */
  combat?: boolean;
}

/** Movement domain for nearestPathable. */
export type Domain = 'land' | 'water' | 'air';

/** A known enemy structure (getKnownEnemyStructures). */
export interface KnownStructure {
  id: ActorId;
  defId: string;
  owner: PlayerId;
  /** Footprint top-left cell. */
  origin: CellXY;
  /** Footprint center cell. */
  center: CellXY;
  /** Still standing as far as the sim knows. A structure lost out of the player's sight stays listed, not alive. */
  alive: boolean;
}

/** The answer of buildableDefFor: the def a tag builds for this player, or why none. */
export interface BuildOption {
  /** The first def (content order) matching the tag that the player can build, or the first matching def when none can. */
  defId: string | undefined;
  reason: BuildReason;
}

/** Percent at or below which a unit counts as damaged ("damaged tanks"): under half health. */
export const DAMAGED_PERCENT = 50;
/** "new X" means produced within this many seconds. */
export const NEW_UNIT_SECONDS = 60;

const PERCENT = 100;

/** A tag as the content writes it: snake_case. */
export function normalizeTag(tag: string): string {
  return tag.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`).replace(/^_/, '');
}

/** Does the def carry the tag (or have it as its id)? */
export function defHasTag(def: Pick<UnitRules | StructureRules, 'id' | 'tags'> | undefined, tag: string): boolean {
  if (!def) return false;
  const t = normalizeTag(tag);
  return def.id === t || def.tags.includes(t);
}

/** The def of an actor: its structure def or its unit def. */
export function defOfActor(rules: Rules, a: Actor): UnitRules | StructureRules | undefined {
  return a.structure ? rules.structureById[a.defId] : rules.unitById[a.defId];
}

/** Cell coordinates of a cell index. */
export function cellXY(state: WorldState, cell: number): CellXY {
  const w = state.map.w;
  const x = cell % w;
  return { x, y: (cell - x) / w };
}

/** The cell an actor stands in (a structure: its center cell). */
export function actorCell(state: WorldState, a: Actor): CellXY | undefined {
  return a.pos ? cellXY(state, a.pos.cell) : undefined;
}

/** Squared distance between two cells, in cells. */
export function cellDistSq(a: CellXY, b: CellXY): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy;
}

/** A unit the player owns and could order: alive, mobile, on the map. */
function ownUnit(a: Actor, player: PlayerId): boolean {
  return a.owner === player && !a.dead && a.mobile !== undefined && a.pos !== undefined && !a.projectile && !a.structure;
}

/** Is the unit in the army: tagged combat, not a transport, not scripted? */
export function isCombatUnit(rules: Rules, a: Actor): boolean {
  const def = rules.unitById[a.defId];
  return def !== undefined && def.tags.includes('combat') && !def.tags.includes('transport') && !def.tags.includes('scripted');
}

/**
 * Has the unit no order of its own? Not driving or waiting for a path, and
 * on a standing mission (guard, area guard, sticky or sleep) with no
 * target, or a harvester sitting idle on its Harvest mission.
 */
export function isUnitIdle(world: World, id: ActorId): boolean {
  const a = getActor(world.state, id);
  if (!a || a.dead || !a.mobile || !a.mission) return false;
  if (isMoving(a)) return false;
  const m = a.mission;
  if (m.kind === MISSION.harvest) return a.harvester?.state === HARVEST_STATE.idle;
  const standing = m.kind === MISSION.guard || m.kind === MISSION.areaGuard || m.kind === MISSION.sticky || m.kind === MISSION.sleep;
  return standing && m.target === NO_ACTOR && m.cell < 0;
}

/** Hit points of an actor, with the whole percent left, or undefined for an unknown or dead one. */
export function health(world: World, id: ActorId): { hp: number; max: number; percent: number } | undefined {
  const a = getActor(world.state, id);
  if (!a || a.dead || !a.health) return undefined;
  const { hp, max } = a.health;
  return { hp, max, percent: max > 0 ? idiv(hp * PERCENT, max) : 0 };
}

function isDamaged(a: Actor): boolean {
  const h = a.health;
  return h !== undefined && h.hp * PERCENT < h.max * DAMAGED_PERCENT;
}

/** The player's units that pass the filter, ascending by id. */
export function getOwnedUnits(world: World, player: PlayerId, filter: UnitFilter = {}, ui?: UiContext): ActorId[] {
  const { state, rules } = world;
  const out: ActorId[] = [];
  const near = filter.near;
  const r2 = near ? near.radius * near.radius : 0;
  const since = state.tick - NEW_UNIT_SECONDS * rules.constants.ticksPerSecond;
  for (const a of state.actors) {
    if (!ownUnit(a, player)) continue;
    const def = rules.unitById[a.defId];
    if (filter.tags && filter.tags.length > 0 && !filter.tags.some((t) => defHasTag(def, t))) continue;
    if (filter.except && filter.except.some((t) => defHasTag(def, t))) continue;
    if (filter.combat && !isCombatUnit(rules, a)) continue;
    if (near && cellDistSq(cellXY(state, a.pos!.cell), near) > r2) continue;
    if (filter.state === 'idle' && !isUnitIdle(world, a.id)) continue;
    if (filter.state === 'damaged' && !isDamaged(a)) continue;
    if (filter.state === 'new') {
      const t = ui?.producedAt?.[a.id];
      if (t === undefined || t < since) continue;
    }
    out.push(a.id);
  }
  return out;
}

/** Live structures of `owner` (any state: building, idle, selling) matching the tag, or all of them; ascending by id. */
export function getStructures(world: World, owner: PlayerId, tag?: string): ActorId[] {
  const out: ActorId[] = [];
  for (const a of world.state.actors) {
    if (a.owner !== owner || a.dead || !a.structure) continue;
    if (tag !== undefined && !defHasTag(world.rules.structureById[a.defId], tag)) continue;
    out.push(a.id);
  }
  return out;
}

/** The selected units that are still alive and the player's, in selection order. */
export function getSelection(world: World, player: PlayerId, ui?: UiContext): ActorId[] {
  return liveOwn(world, player, ui?.selection ?? []);
}

/** The live members of control group `n` that the player owns, ascending by id. */
export function getControlGroup(world: World, player: PlayerId, n: number, ui?: UiContext): ActorId[] {
  const g = ui?.groups?.[n] ?? [];
  return liveOwn(world, player, g).sort((a, b) => a - b);
}

/** Keeps the ids of live units the player owns, without repeats, in the given order. */
export function liveOwn(world: World, player: PlayerId, ids: readonly ActorId[]): ActorId[] {
  const out: ActorId[] = [];
  for (const id of ids) {
    if (out.includes(id)) continue;
    const a = getActor(world.state, id);
    if (a && ownUnit(a, player)) out.push(id);
  }
  return out;
}

/**
 * Enemy structures the player has seen at least once (its last-known
 * memory, src/sim/systems/structureMemory.ts), ascending by id. Enemies
 * are everyone not the player and not allied, judged now.
 */
export function getKnownEnemyStructures(world: World, player: PlayerId): KnownStructure[] {
  const { state, rules } = world;
  const out: KnownStructure[] = [];
  for (const m of rememberedStructures(state.players[player])) {
    const def = rules.structures[m.typeIndex];
    if (!def) continue;
    const a = getActor(state, m.id);
    const alive = a !== undefined && !a.dead && a.structure !== undefined;
    const origin = cellXY(state, m.origin);
    out.push({
      id: m.id,
      defId: def.id,
      owner: m.owner,
      origin,
      center: { x: origin.x + (def.footprint.w >> 1), y: origin.y + (def.footprint.h >> 1) },
      alive,
    });
  }
  return out;
}

/** Enemy units the player can see now (actorVisibleTo), ascending by id. */
export function getVisibleEnemyUnits(world: World, player: PlayerId, tag?: string): ActorId[] {
  const { state, rules } = world;
  const fog = rules.flags.fogRehides === true;
  const allies = state.players[player]?.alliedWith ?? [];
  const out: ActorId[] = [];
  for (const a of state.actors) {
    if (a.dead || !a.mobile || !a.pos || a.projectile || a.owner === player || allies.includes(a.owner)) continue;
    if (tag !== undefined && !defHasTag(rules.unitById[a.defId], tag)) continue;
    if (actorVisibleTo(state, player, a, fog)) out.push(a.id);
  }
  return out;
}

/**
 * The def a tag builds for the player: the first production def (content
 * order, structures then units) matching the tag that the tech tree lets
 * the player build now. When none can be built, the first matching def
 * and the reason it cannot (techTree.ts BuildReason), or `unknown` when no
 * def has the tag.
 */
export function buildableDefFor(world: World, player: PlayerId, tag: string): BuildOption {
  const { state, rules } = world;
  const p = state.players[player];
  if (!p) return { defId: undefined, reason: 'unknown' };
  const h = holdings(state, rules, player);
  let first: BuildOption | undefined;
  for (const def of [...rules.structures, ...rules.units]) {
    if (!defHasTag(def, tag) || !productionDef(rules, def.id)) continue;
    const reason = buildCheck(state, rules, p, def.id, h);
    if (reason === 'ok') return { defId: def.id, reason };
    // Prefer the player's own faction's def for the explanation.
    if (!first || (first.reason === 'faction' && reason !== 'faction')) first = { defId: def.id, reason };
  }
  return first ?? { defId: undefined, reason: 'unknown' };
}

/** Can the player build something with this tag now (tech tree, faction, factory)? */
export function canBuild(world: World, player: PlayerId, tag: string): boolean {
  return buildableDefFor(world, player, tag).reason === 'ok';
}

/**
 * Can the player pay the whole price of the def the tag builds, from
 * credits and stored ore? (Production is pay as you go, so a build can
 * start on less: see canStartPaying.)
 */
export function canAfford(world: World, player: PlayerId, tag: string): boolean {
  const p = world.state.players[player];
  const id = buildableDefFor(world, player, tag).defId;
  const def = id ? productionDef(world.rules, id) : undefined;
  return p !== undefined && def !== undefined && availableFunds(p) >= def.cost;
}

/** Can the player pay the first pay-as-you-go step of the def (what the sim asks before a build starts)? */
export function canStartPaying(world: World, player: PlayerId, defId: string): boolean {
  const p = world.state.players[player];
  const def = productionDef(world.rules, defId);
  if (!p || !def) return false;
  const first = stepCharge(world.rules, { defId, state: 0, step: 0, spent: 0, cost: def.cost, ticks: 0, clock: 0, waiting: false });
  return availableFunds(p) >= first;
}

/** The production category of a def id, or undefined. */
export function productionCategory(world: World, defId: string): ProductionCategory | undefined {
  return categoryOf(world.rules, defId);
}

/** The head item of the player's queue for a category (what is building, held or ready), or undefined. */
export function producing(world: World, player: PlayerId, category: ProductionCategory): { defId: string; state: number } | undefined {
  const p = world.state.players[player];
  const item = p ? headItem(p, category) : undefined;
  return item ? { defId: item.defId, state: item.state } : undefined;
}

/**
 * Cells in rings around (x, y) out to `radius` (Chebyshev), ring by ring,
 * each ring clockwise from its top-left corner. Deterministic.
 */
export function* spiral(x: number, y: number, radius: number): Generator<CellXY> {
  yield { x, y };
  for (let r = 1; r <= radius; r++) {
    for (let i = -r; i < r; i++) yield { x: x + i, y: y - r };
    for (let i = -r; i < r; i++) yield { x: x + r, y: y + i };
    for (let i = r; i > -r; i--) yield { x: x + i, y: y + r };
    for (let i = r; i > -r; i--) yield { x: x - r, y: y + i };
  }
}

/**
 * The cell nearest (x, y) by straight-line distance, out to `radius`
 * cells (Chebyshev), that passes `ok`; ties go to the earlier cell in
 * spiral order. Rings are walked outward and the walk stops once a ring
 * can hold nothing nearer than the best found. Null when none passes.
 */
export function nearestInRings(x: number, y: number, radius: number, ok: (c: CellXY) => boolean): CellXY | null {
  let best: CellXY | null = null;
  let bestD = 0;
  let ring = 0;
  for (const c of spiral(x, y, radius)) {
    const dx = c.x - x;
    const dy = c.y - y;
    const r = Math.max(dx < 0 ? -dx : dx, dy < 0 ? -dy : dy);
    if (r !== ring) {
      ring = r;
      if (best && ring * ring > bestD) break;
    }
    const d = dx * dx + dy * dy;
    if (best && d >= bestD) continue;
    if (!ok(c)) continue;
    best = c;
    bestD = d;
  }
  return best;
}

/** Where findPlacement would put a structure: the def and the footprint's top-left cell. */
export interface Placement {
  defId: string;
  origin: CellXY;
}

/**
 * The nearest legal spot for a structure of the tag (research/09 section
 * 6.3): the footprint centered on the cell nearest `near` (out to
 * `radius` cells, nearestInRings) where card 401's canPlace passes
 * (terrain, units, ore, bibs, the base adjacency) with every cell revealed
 * for the player (card 501), as the placeStructure command checks. The def
 * is the one the tag builds for the player (buildableDefFor), or the tag
 * as a def id. Null when nothing fits.
 */
export function findPlacement(world: World, player: PlayerId, tag: string, near: CellXY, radius: number): Placement | null {
  const { state, rules } = world;
  const id = buildableDefFor(world, player, tag).defId ?? normalizeTag(tag);
  const def = placeableDef(rules, id);
  if (!def) return null;
  const map = state.map;
  const cx = def.footprint.w >> 1;
  const cy = def.footprint.h >> 1;
  const at = nearestInRings(near.x, near.y, radius, (c) => {
    const ox = c.x - cx;
    const oy = c.y - cy;
    if (ox < 0 || oy < 0 || ox >= map.w || oy >= map.h) return false;
    const result = canPlace(state, rules, def.id, oy * map.w + ox, player);
    return result.ok && allRevealed(state, player, result.cells.map((p) => p.cell));
  });
  return at ? { defId: def.id, origin: { x: at.x - cx, y: at.y - cy } } : null;
}

/** Is the cell usable by the domain: land a foot soldier can stand on, water a ship floats on, or any cell in bounds for air? */
export function pathableIn(state: WorldState, cell: CellXY, domain: Domain): boolean {
  const map = state.map;
  const b = map.bounds;
  if (cell.x < b.x || cell.y < b.y || cell.x >= b.x + b.w || cell.y >= b.y + b.h) return false;
  const c = cell.y * map.w + cell.x;
  if (domain === 'air') return true;
  return zoneOf(map.zones, domain === 'water' ? LOCO.float : LOCO.foot, c) !== 0;
}

/**
 * The cell nearest `point` (straight-line, nearestInRings) that the domain
 * can use: land a foot soldier can stand on (structures excluded),
 * navigable water, or any in-bounds cell for air. Null when there is none.
 */
export function nearestPathable(world: World, point: CellXY, domain: Domain): CellXY | null {
  const map = world.state.map;
  const radius = map.w > map.h ? map.w : map.h;
  return nearestInRings(point.x, point.y, radius, (c) => pathableIn(world.state, c, domain));
}
