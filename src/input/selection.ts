/**
 * Selection and control groups (card 203, research/06 sections 4, 5 and 7).
 * UI state only: none of this is in the sim, nothing here is hashed or
 * saved with the world, and the sim only ever sees the commands it leads to.
 *
 * Mouse rules (the 1996 "left click does everything" scheme):
 * - left click on an own unit selects it (replaces the selection); the
 *   topmost one wins when several overlap,
 * - Shift + left click on an own unit toggles it in or out,
 * - a left drag of more than 4 px draws a box that replaces the selection
 *   with every own unit whose cell center is inside (Shift does not add),
 * - left click on the ground with units selected sends them one group move,
 *   and on an enemy, an attack (card 302),
 * - Ctrl + left click forces fire on whatever is under it, own units and
 *   bare ground included; Alt + left click forces a move there even over a
 *   unit; Ctrl + Alt + left click sets Area Guard around the cell (card 303).
 *   Cmd counts as Ctrl, since a Mac turns Ctrl + click into a right click,
 * - right click never orders; it leaves structure placement first (card
 *   401), else clears the selection (the full cancel chain is card 502),
 * - left click on the one selected unit when it can deploy (the MCV)
 *   deploys it (card 401); so does the D key.
 *
 * - card 501: an enemy in a cell the player has not revealed is neither
 *   clickable nor a force-fire target; the click falls through to the
 *   ground under it, as if nothing were there.
 *
 * Keys (card 303): S stops the selected units, X scatters them.
 *
 * Keys: Ctrl + digit assigns the selection to that group, the digit alone
 * selects the group, Alt + digit selects it and centers the view, and a
 * second press of the same digit within half a second also centers.
 */
import { CELL_PX, LEPTONS_PER_CELL } from '../core/fixed';
import type { ActorId, PlayerId } from '../core/ids';
import type { Command } from '../sim/commands';
import type { Actor, WorldState } from '../sim/types';
import { actorVisibleTo } from '../sim/map/visibility';
import { getActor } from '../sim/world';

/** A left drag shorter than this (logical px, either axis) is a click. */
export const DRAG_THRESHOLD_PX = 4;
/** Second press of the same group digit within this many ms centers the view. */
export const GROUP_DOUBLE_PRESS_MS = 500;
export const GROUP_COUNT = 10;

/** Half size of the click box around a unit, in world pixels. */
const VEHICLE_HALF = CELL_PX / 2;
const INFANTRY_HALF_W = 5;
const INFANTRY_HALF_H = 6;

const toPx = (l: number): number => (l * CELL_PX) / LEPTONS_PER_CELL;

/** The local player's selected units, in the order they were picked. */
export class Selection {
  ids: ActorId[] = [];

  set(ids: readonly ActorId[]): void {
    this.ids = [...ids];
  }

  clear(): void {
    this.ids = [];
  }

  has(id: ActorId): boolean {
    return this.ids.includes(id);
  }

  /** Adds the unit if absent, removes it if present. */
  toggle(id: ActorId): void {
    const i = this.ids.indexOf(id);
    if (i >= 0) this.ids.splice(i, 1);
    else this.ids.push(id);
  }

  /** Drops ids that no longer exist or are dying (card 304). */
  prune(state: WorldState): void {
    this.ids = this.ids.filter((id) => {
      const a = getActor(state, id);
      return a !== undefined && !a.dead;
    });
  }

  /** Drops one id (a `removed` event, card 304). */
  remove(id: ActorId): void {
    const i = this.ids.indexOf(id);
    if (i >= 0) this.ids.splice(i, 1);
  }
}

/** An own unit the player may select: it can move (buildings never box-select) and is not dying. */
function selectable(a: Actor, player: PlayerId): boolean {
  return a.owner === player && a.mobile !== undefined && a.pos !== undefined && !a.dead;
}

/** Click box of a unit in world pixels: a whole cell for vehicles, a small box for infantry on a spot. */
export function hitBox(a: Actor): { x0: number; y0: number; x1: number; y1: number } | null {
  if (!a.pos) return null;
  const x = toPx(a.pos.x);
  const y = toPx(a.pos.y);
  const hw = a.pos.spot === undefined ? VEHICLE_HALF : INFANTRY_HALF_W;
  const hh = a.pos.spot === undefined ? VEHICLE_HALF : INFANTRY_HALF_H;
  return { x0: x - hw, y0: y - hh, x1: x + hw, y1: y + hh };
}

/**
 * The topmost own unit under a world pixel, or undefined. Units draw in id
 * order, so the highest id under the point is the one on top.
 */
export function unitAt(state: WorldState, player: PlayerId, wx: number, wy: number): ActorId | undefined {
  let found: ActorId | undefined;
  for (const a of state.actors) {
    if (!selectable(a, player)) continue;
    const b = hitBox(a);
    if (b && wx >= b.x0 && wx < b.x1 && wy >= b.y0 && wy < b.y1) found = a.id;
  }
  return found;
}

/**
 * True when a world pixel is over an actor: inside its click box, or for a
 * structure (card 401) over one of its solid cells.
 */
function under(state: WorldState, a: Actor, wx: number, wy: number): boolean {
  if (a.structure) {
    const cx = Math.floor(wx / CELL_PX);
    const cy = Math.floor(wy / CELL_PX);
    const map = state.map;
    return cx >= 0 && cy >= 0 && cx < map.w && cy < map.h && state.buildingAt[cy * map.w + cx] === a.id;
  }
  const b = hitBox(a);
  return b !== null && wx >= b.x0 && wx < b.x1 && wy >= b.y0 && wy < b.y1;
}

/**
 * The topmost other player's unit or structure under a world pixel, or
 * undefined (card 302: a simple hover test until the cursor resolver, card
 * 502). Projectiles never count, nor (card 501) anything the player cannot
 * see under the shroud (`fog`: the fogRehides flag).
 */
export function enemyAt(state: WorldState, player: PlayerId, wx: number, wy: number, fog = false): ActorId | undefined {
  let found: ActorId | undefined;
  for (const a of state.actors) {
    if (a.owner === player || !a.health || a.projectile || a.dead) continue;
    if (!actorVisibleTo(state, player, a, fog)) continue;
    if (under(state, a, wx, wy)) found = a.id;
  }
  return found;
}

/**
 * The topmost unit or structure of any owner under a world pixel (force
 * fire may target anything), or undefined. Projectiles never count. With
 * a `player` (card 501), actors that player cannot see do not count.
 */
export function actorAt(state: WorldState, wx: number, wy: number, player?: PlayerId, fog = false): ActorId | undefined {
  let found: ActorId | undefined;
  for (const a of state.actors) {
    if (!a.health || a.projectile || a.dead) continue;
    if (player !== undefined && !actorVisibleTo(state, player, a, fog)) continue;
    if (under(state, a, wx, wy)) found = a.id;
  }
  return found;
}

/** Selected own units that carry a weapon. */
export function armedUnits(state: WorldState, player: PlayerId, ids: readonly ActorId[]): ActorId[] {
  return ids.filter((id) => {
    const a = getActor(state, id);
    return a !== undefined && !a.dead && a.owner === player && a.weapon !== undefined;
  });
}

export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** A rectangle from two corners in any order. */
export function normalizeRect(ax: number, ay: number, bx: number, by: number): Rect {
  return { x0: Math.min(ax, bx), y0: Math.min(ay, by), x1: Math.max(ax, bx), y1: Math.max(ay, by) };
}

/** True when a drag from (ax, ay) to (bx, by) in logical pixels is long enough to be a box. */
export function isDrag(ax: number, ay: number, bx: number, by: number): boolean {
  return Math.abs(bx - ax) > DRAG_THRESHOLD_PX || Math.abs(by - ay) > DRAG_THRESHOLD_PX;
}

/** Own units whose cell center lies inside a world-pixel box (edges included), in id order. */
export function unitsInBox(state: WorldState, player: PlayerId, r: Rect): ActorId[] {
  const w = state.map.w;
  const out: ActorId[] = [];
  for (const a of state.actors) {
    if (!selectable(a, player)) continue;
    const cell = a.pos!.cell;
    const cx = (cell % w) * CELL_PX + CELL_PX / 2;
    const cy = Math.floor(cell / w) * CELL_PX + CELL_PX / 2;
    if (cx >= r.x0 && cx <= r.x1 && cy >= r.y0 && cy <= r.y1) out.push(a.id);
  }
  return out;
}

/** Selected units that can take a move order now. */
export function movers(state: WorldState, player: PlayerId, ids: readonly ActorId[]): ActorId[] {
  return ids.filter((id) => {
    const a = getActor(state, id);
    return a !== undefined && !a.dead && a.owner === player && a.mobile !== undefined;
  });
}

export type ClickResult = { kind: 'select'; ids: ActorId[] } | { kind: 'order'; cmd: Command } | { kind: 'none' };

/** Modifier keys held for a click (card 303). `ctrl` is Ctrl or Cmd. */
export interface ClickMods {
  ctrl?: boolean;
  alt?: boolean;
  /** True for a unit that deploys when clicked while it is the only one selected (the MCV, card 401). */
  deployable?: (id: ActorId) => boolean;
}

/** Ctrl, Alt and Ctrl + Alt clicks: force fire, force move, area guard. Null for a plain click. */
function modifiedClick(state: WorldState, player: PlayerId, selected: readonly ActorId[], wx: number, wy: number, cell: number, mods: ClickMods): ClickResult | null {
  if (mods.ctrl && mods.alt) {
    const ids = movers(state, player, selected);
    return ids.length === 0 ? { kind: 'none' } : { kind: 'order', cmd: { t: 'mission', ids, mission: 'areaGuard', cell } };
  }
  if (mods.ctrl) {
    const armed = armedUnits(state, player, selected);
    if (armed.length === 0) return { kind: 'none' };
    const target = actorAt(state, wx, wy, player);
    return { kind: 'order', cmd: target !== undefined ? { t: 'attack', ids: armed, target } : { t: 'attack', ids: armed, cell } };
  }
  if (mods.alt) {
    const ids = movers(state, player, selected);
    return ids.length === 0 ? { kind: 'none' } : { kind: 'order', cmd: { t: 'moveGroup', ids, cell } };
  }
  return null;
}

/**
 * What a left click at a world pixel means for the local player. Selection
 * changes are returned as the new id list; orders as the command to issue.
 */
export function resolveLeftClick(
  state: WorldState,
  player: PlayerId,
  selected: readonly ActorId[],
  wx: number,
  wy: number,
  shift = false,
  mods: ClickMods = {},
): ClickResult {
  const map = state.map;
  const cx = Math.floor(wx / CELL_PX);
  const cy = Math.floor(wy / CELL_PX);
  if (cx < 0 || cy < 0 || cx >= map.w || cy >= map.h) return { kind: 'none' };
  if (selected.length > 0) {
    const forced = modifiedClick(state, player, selected, wx, wy, cy * map.w + cx, mods);
    if (forced) return forced;
  }
  const unit = unitAt(state, player, wx, wy);
  if (unit !== undefined) {
    // Card 401: a click on the selected MCV itself deploys it.
    if (!shift && selected.length === 1 && selected[0] === unit && mods.deployable?.(unit)) return { kind: 'order', cmd: { t: 'deploy', id: unit } };
    if (!shift) return { kind: 'select', ids: [unit] };
    return { kind: 'select', ids: selected.includes(unit) ? selected.filter((id) => id !== unit) : [...selected, unit] };
  }
  const enemy = enemyAt(state, player, wx, wy);
  if (enemy !== undefined) {
    // Card 302: selected armed units attack the clicked enemy.
    const armed = armedUnits(state, player, selected);
    if (armed.length > 0) return { kind: 'order', cmd: { t: 'attack', ids: armed, target: enemy } };
  }
  const ids = movers(state, player, selected);
  if (ids.length === 0) return { kind: 'none' };
  return { kind: 'order', cmd: { t: 'moveGroup', ids, cell: cy * map.w + cx } };
}

/**
 * Ten control groups. A unit belongs to at most one group, as in the
 * original: assigning it to a new group takes it out of the old one.
 */
export class ControlGroups {
  private readonly groups: ActorId[][] = Array.from({ length: GROUP_COUNT }, () => []);

  /** Puts these units (and only these) in group `n`. */
  assign(n: number, ids: readonly ActorId[]): void {
    if (n < 0 || n >= GROUP_COUNT) return;
    const set = new Set(ids);
    for (let g = 0; g < GROUP_COUNT; g++) this.groups[g] = this.groups[g]!.filter((id) => !set.has(id));
    this.groups[n] = [...set].sort((a, b) => a - b);
  }

  /** Live members of group `n`, in id order; dead and dying ones are dropped. */
  members(n: number, state: WorldState): ActorId[] {
    const g = this.groups[n];
    if (!g) return [];
    const live = g.filter((id) => {
      const a = getActor(state, id);
      return a !== undefined && !a.dead;
    });
    this.groups[n] = live;
    return [...live];
  }

  /** Takes a unit out of its group (a `removed` event, card 304). */
  remove(id: ActorId): void {
    for (let g = 0; g < GROUP_COUNT; g++) {
      const list = this.groups[g]!;
      const i = list.indexOf(id);
      if (i >= 0) list.splice(i, 1);
    }
  }

  /** Group digit of a unit, or -1. */
  groupOf(id: ActorId): number {
    for (let g = 0; g < GROUP_COUNT; g++) if (this.groups[g]!.includes(id)) return g;
    return -1;
  }

  /** Average world-pixel position of the group's live members, or null when empty. */
  centroid(n: number, state: WorldState): { x: number; y: number } | null {
    let sx = 0;
    let sy = 0;
    let count = 0;
    for (const id of this.members(n, state)) {
      const p = getActor(state, id)?.pos;
      if (!p) continue;
      sx += toPx(p.x);
      sy += toPx(p.y);
      count++;
    }
    return count === 0 ? null : { x: sx / count, y: sy / count };
  }
}

/** Key state the group handler reads; a KeyboardEvent fits. */
export interface GroupKeyEvent {
  code: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}

/** Group digit for a key code (Digit0..Digit9 and the numpad), or -1. */
export function groupDigit(code: string): number {
  const m = /^(?:Digit|Numpad)([0-9])$/.exec(code);
  return m ? Number(m[1]) : -1;
}

/**
 * Applies group keys to a selection. `center` moves the view; `now` is the
 * clock in milliseconds (injected so tests can drive it).
 */
export class GroupKeys {
  private lastDigit = -1;
  private lastTime = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly groups: ControlGroups,
    private readonly selection: Selection,
    private readonly state: () => WorldState,
    private readonly center: (x: number, y: number) => void,
    private readonly now: () => number,
  ) {}

  /** Handles a key press; returns true when it was a group key (the caller then prevents the default). */
  handle(e: GroupKeyEvent): boolean {
    const n = groupDigit(e.code);
    if (n < 0 || e.metaKey) return false;
    const state = this.state();
    if (e.ctrlKey) {
      this.selection.prune(state);
      this.groups.assign(n, this.selection.ids);
      this.lastDigit = -1;
      return true;
    }
    const t = this.now();
    const again = n === this.lastDigit && t - this.lastTime <= GROUP_DOUBLE_PRESS_MS;
    this.lastDigit = n;
    this.lastTime = t;
    const members = this.groups.members(n, state);
    if (members.length === 0) return true;
    this.selection.set(members);
    if (e.altKey || again) {
      const c = this.groups.centroid(n, state);
      if (c) this.center(c.x, c.y);
    }
    return true;
  }
}

/**
 * Card 304: wires the sim's `removed` events to the selection and the
 * control groups, so a unit whose death has played out leaves both.
 * Returns the unsubscribe function.
 */
export function dropRemovedUnits(
  bus: { on(kind: 'removed', fn: (e: { id: ActorId }) => void): () => void },
  selection: Pick<Selection, 'remove'>,
  groups: Pick<ControlGroups, 'remove'>,
): () => void {
  return bus.on('removed', (e) => {
    selection.remove(e.id);
    groups.remove(e.id);
  });
}
