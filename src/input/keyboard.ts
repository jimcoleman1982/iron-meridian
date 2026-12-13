/**
 * Keyboard commands (card 503). Every key goes through the hotkey table in
 * src/ui/hotkeys.ts: the chord a key event presses is looked up there and
 * the row's action runs here. Rows with `handledBy` are left to their owner
 * (the renderer's F3 and F4, the scroll tracker's arrows, main.ts's F5, F6
 * and F9), so this handler lets those keys through untouched.
 *
 * Keys never act while a text field has focus (the command bar of card
 * 1203 types there): `isTextEntry` checks the event's target.
 *
 * UI only: nothing here touches the sim except through `issue`.
 */
import { CELL_PX, LEPTONS_PER_CELL } from '../core/fixed';
import type { ActorId, PlayerId } from '../core/ids';
import type { Command } from '../sim/commands';
import type { Rules } from '../sim/rules/load';
import type { Actor, WorldState } from '../sim/types';
import { getActor } from '../sim/world';
import { DEFAULT_HOTKEYS, eventChord, indexHotkeys, type Hotkey, type KeyChordEvent } from '../ui/hotkeys';
import { GROUP_DOUBLE_PRESS_MS, movers, type ControlGroups, type Selection } from './selection';

/** A key event as the handler reads it; a KeyboardEvent fits. */
export interface KeyLike extends KeyChordEvent {
  repeat: boolean;
  target?: EventTarget | null;
  preventDefault?(): void;
}

/** Element shape the focus check reads (duck typed so tests need no DOM). */
interface FocusLike {
  tagName?: unknown;
  type?: unknown;
  isContentEditable?: unknown;
  readOnly?: unknown;
  disabled?: unknown;
}

/** Input types that take typed text. Buttons, checkboxes and sliders do not. */
const TEXT_INPUT_TYPES = new Set(['', 'text', 'search', 'email', 'password', 'number', 'tel', 'url', 'date', 'time', 'datetime-local', 'month', 'week']);

/** True when keys should go to a text field rather than the game: a text input, a text area, a select or editable content. */
export function isTextEntry(target: EventTarget | FocusLike | null | undefined): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as FocusLike;
  if (el.isContentEditable === true) return true;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'TEXTAREA' || tag === 'SELECT') return el.disabled !== true;
  if (tag === 'INPUT') {
    const type = typeof el.type === 'string' ? el.type.toLowerCase() : '';
    return TEXT_INPUT_TYPES.has(type) && el.disabled !== true && el.readOnly !== true;
  }
  return false;
}

/** The sidebar as the keys drive it (src/ui/sidebarModel.ts fits). */
export interface KeyboardSidebar {
  toggle(button: 'repair' | 'sell' | 'map'): void;
  readonly strips: readonly { scrollBy(dir: 'up' | 'down'): boolean }[];
}

/** What the keyboard needs from the game and the UI. */
export interface KeyboardContext {
  state(): WorldState;
  rules(): Rules;
  readonly player: PlayerId;
  readonly selection: Selection;
  readonly groups: ControlGroups;
  issue(cmd: Command): void;
  /** Centers the tactical view on a world pixel. */
  center(x: number, y: number): void;
  /** The tactical view in world pixels, for Tab's "on screen". */
  view(): { x: number; y: number; w: number; h: number } | null;
  sidebar: KeyboardSidebar;
  /** Esc: the options screen (card 1302); a pause toggle until then. */
  options(): void;
  pause(): void;
  help(): void;
  /** Real milliseconds, for the double press of a group digit. */
  now(): number;
}

const toPx = (l: number): number => (l * CELL_PX) / LEPTONS_PER_CELL;

/** World pixel of an actor's middle: its position, or for a structure the middle of its cells. */
export function actorCenter(state: WorldState, a: Actor): { x: number; y: number } | null {
  if (a.structure) {
    const w = state.map.w;
    let sx = 0;
    let sy = 0;
    let n = 0;
    state.buildingAt.forEach((id, cell) => {
      if (id !== a.id) return;
      sx += (cell % w) * CELL_PX + CELL_PX / 2;
      sy += Math.floor(cell / w) * CELL_PX + CELL_PX / 2;
      n++;
    });
    if (n > 0) return { x: sx / n, y: sy / n };
  }
  return a.pos ? { x: toPx(a.pos.x), y: toPx(a.pos.y) } : null;
}

export class KeyboardInput {
  private readonly byChord: Map<string, Hotkey>;
  private lastDigit = -1;
  private lastDigitAt = Number.NEGATIVE_INFINITY;
  private yardTurn = 0;
  /** Called after an action ran (tests and the debug readout). */
  onAction: ((h: Hotkey) => void) | null = null;

  constructor(
    private readonly ctx: KeyboardContext,
    table: readonly Hotkey[] = DEFAULT_HOTKEYS,
  ) {
    this.byChord = indexHotkeys(table);
  }

  /** The table row a key event would run here, or undefined (unbound, owned elsewhere, or typing in a field). */
  lookup(e: KeyLike): Hotkey | undefined {
    if (isTextEntry(e.target)) return undefined;
    const chord = eventChord(e);
    const h = chord ? this.byChord.get(chord) : undefined;
    return h && !h.handledBy ? h : undefined;
  }

  /** Handles a key press. Returns true when it was ours (the caller then stops it going further). */
  handle(e: KeyLike): boolean {
    const h = this.lookup(e);
    if (!h) return false;
    e.preventDefault?.();
    if (e.repeat && !h.repeats) return true;
    this.run(h);
    this.onAction?.(h);
    return true;
  }

  private selected(): ActorId[] {
    const state = this.ctx.state();
    this.ctx.selection.prune(state);
    return movers(state, this.ctx.player, this.ctx.selection.ids);
  }

  private run(h: Hotkey): void {
    const ctx = this.ctx;
    switch (h.action) {
      case 'stop':
      case 'scatter': {
        const ids = this.selected();
        if (ids.length > 0) ctx.issue({ t: h.action, ids });
        break;
      }
      case 'guard': {
        const ids = this.selected();
        if (ids.length > 0) ctx.issue({ t: 'mission', ids, mission: 'guard' });
        break;
      }
      case 'deploy': {
        const state = ctx.state();
        const rules = ctx.rules();
        for (const id of ctx.selection.ids) {
          const a = getActor(state, id);
          if (a && !a.dead && a.owner === ctx.player && rules.unitById[a.defId]?.deploysTo) ctx.issue({ t: 'deploy', id });
        }
        break;
      }
      case 'assignGroup':
        ctx.selection.prune(ctx.state());
        ctx.groups.assign(h.group ?? 0, ctx.selection.ids);
        this.lastDigit = -1;
        break;
      case 'selectGroup':
      case 'centerGroup':
        this.recallGroup(h.group ?? 0, h.action === 'centerGroup');
        break;
      case 'addGroup': {
        const members = ctx.groups.members(h.group ?? 0, ctx.state());
        const ids = [...ctx.selection.ids];
        for (const id of members) if (!ids.includes(id)) ids.push(id);
        if (members.length > 0) ctx.selection.set(ids);
        break;
      }
      case 'nextUnit':
      case 'prevUnit':
        this.cycle(h.action === 'nextUnit' ? 1 : -1);
        break;
      case 'centerYard':
        this.centerYard();
        break;
      case 'repairMode':
        ctx.sidebar.toggle('repair');
        break;
      case 'sellMode':
        ctx.sidebar.toggle('sell');
        break;
      case 'mapMode':
        ctx.sidebar.toggle('map');
        break;
      case 'stripUp':
      case 'stripDown':
        for (const s of ctx.sidebar.strips) s.scrollBy(h.action === 'stripUp' ? 'up' : 'down');
        break;
      case 'options':
        ctx.options();
        break;
      case 'pause':
        ctx.pause();
        break;
      case 'help':
        ctx.help();
        break;
      default:
        break;
    }
  }

  /** Digit: select the group; Alt or a second press within GROUP_DOUBLE_PRESS_MS also centers (card 203 behavior kept). */
  private recallGroup(n: number, center: boolean): void {
    const ctx = this.ctx;
    const t = ctx.now();
    const again = n === this.lastDigit && t - this.lastDigitAt <= GROUP_DOUBLE_PRESS_MS;
    this.lastDigit = n;
    this.lastDigitAt = t;
    const state = ctx.state();
    const members = ctx.groups.members(n, state);
    if (members.length === 0) return;
    ctx.selection.set(members);
    if (center || again) {
      const c = ctx.groups.centroid(n, state);
      if (c) ctx.center(c.x, c.y);
    }
  }

  /** Own selectable units inside the tactical view, in id order. */
  unitsOnScreen(): ActorId[] {
    const ctx = this.ctx;
    const state = ctx.state();
    const v = ctx.view();
    const out: ActorId[] = [];
    for (const a of state.actors) {
      if (a.owner !== ctx.player || a.dead || !a.mobile || !a.pos || a.projectile) continue;
      const x = toPx(a.pos.x);
      const y = toPx(a.pos.y);
      if (v && (x < v.x || y < v.y || x >= v.x + v.w || y >= v.y + v.h)) continue;
      out.push(a.id);
    }
    return out;
  }

  /** Tab and Shift + Tab: select the next (or previous) own unit on screen after the current one, wrapping. */
  private cycle(dir: 1 | -1): void {
    const list = this.unitsOnScreen();
    if (list.length === 0) return;
    const cur = this.ctx.selection.ids.length > 0 ? this.ctx.selection.ids[this.ctx.selection.ids.length - 1]! : -1;
    let pick: ActorId;
    if (dir > 0) pick = list.find((id) => id > cur) ?? list[0]!;
    else pick = [...list].reverse().find((id) => cur >= 0 && id < cur) ?? list[list.length - 1]!;
    this.ctx.selection.set([pick]);
  }

  /** H: center on the construction yard (cycling through several on repeated presses), else on an MCV. */
  private centerYard(): void {
    const ctx = this.ctx;
    const state = ctx.state();
    const rules = ctx.rules();
    const yardDefs = new Set(rules.units.map((u) => u.deploysTo).filter((d): d is string => typeof d === 'string'));
    const own = (a: Actor): boolean => a.owner === ctx.player && !a.dead;
    let list = state.actors.filter((a) => own(a) && a.structure !== undefined && yardDefs.has(a.defId));
    if (list.length === 0) list = state.actors.filter((a) => own(a) && a.mobile !== undefined && rules.unitById[a.defId]?.deploysTo !== undefined);
    if (list.length === 0) return;
    const a = list[this.yardTurn++ % list.length]!;
    const c = actorCenter(state, a);
    if (c) ctx.center(c.x, c.y);
  }
}

/**
 * Listens for keys on the window in the capture phase, so a key the table
 * gives this handler is acted on once and stopped before the older
 * listeners (the renderer's key hook) see it. Keys the handler does not
 * take go on as before. Returns the detach function.
 */
export function attachKeyboard(input: KeyboardInput, target: Pick<Window, 'addEventListener' | 'removeEventListener'> = window): () => void {
  const fn = (e: KeyboardEvent): void => {
    if (input.handle(e)) e.stopImmediatePropagation();
  };
  target.addEventListener('keydown', fn, { capture: true });
  return () => target.removeEventListener('keydown', fn, { capture: true });
}
