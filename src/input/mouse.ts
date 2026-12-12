/**
 * Mouse input for the tactical view (cards 201 and 203). Turns pointer
 * events into selection changes and commands using the rules in
 * selection.ts: left click selects or orders a group move, a left drag of
 * more than 4 px box-selects, Shift + click toggles, Ctrl (or Cmd), Alt and
 * Ctrl + Alt clicks force fire, force move and area guard (card 303), right
 * click clears the selection and never orders. Card 401: while a structure
 * is being placed (placement.ts) the pointer moves its ghost, left click
 * places it and right click leaves placement before anything else; a click
 * on the selected MCV deploys it. The full cursor resolver is card 502.
 */
import type { PlayerId } from '../core/ids';
import type { Command } from '../sim/commands';
import type { Rules } from '../sim/rules/load';
import type { PlaceResult } from '../sim/systems/structures';
import type { WorldState } from '../sim/types';
import { getActor } from '../sim/world';
import type { Placement } from './placement';
import { LOGICAL_HEIGHT, LOGICAL_WIDTH, TACTICAL_HEIGHT, TACTICAL_WIDTH } from '../render/view';
import { isDrag, normalizeRect, resolveLeftClick, Selection, unitsInBox, type Rect } from './selection';

export { Selection };

export interface MouseTarget {
  /** World pixel under a logical screen point, or null when the point is not over the map view. */
  screenToWorld(lx: number, ly: number): { x: number; y: number } | null;
}

export interface OrderSink {
  readonly world: { readonly state: WorldState; readonly rules?: Rules };
  readonly localPlayer: PlayerId;
  issue(cmd: Command): void;
}

/** The rubber band being dragged, in world pixels, for the selection layer to draw. */
export interface DragView {
  readonly dragRect: Rect | null;
}

export class MouseOrders implements DragView {
  private readonly cleanup: (() => void)[] = [];
  /** Left press in progress: where it started, in logical screen and world pixels. */
  private press: { lx: number; ly: number; wx: number; wy: number; shift: boolean; ctrl: boolean; alt: boolean; dragging: boolean } | null = null;
  private last = { lx: 0, ly: 0 };
  dragRect: Rect | null = null;
  /** Called when a placement click lands on an illegal spot (the advisor's "cannot deploy here"). */
  onPlacementRefused: ((result: PlaceResult) => void) | null = null;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly view: MouseTarget,
    private readonly game: OrderSink,
    private readonly selection: Selection,
    private readonly placement: Placement | null = null,
  ) {
    const on = <K extends keyof WindowEventMap>(target: Window | HTMLCanvasElement, type: K, fn: (e: WindowEventMap[K]) => void): void => {
      target.addEventListener(type, fn as EventListener);
      this.cleanup.push(() => target.removeEventListener(type, fn as EventListener));
    };
    on(canvas, 'pointerdown', (e) => this.down(e));
    on(window, 'pointermove', (e) => this.move(e));
    on(window, 'pointerup', (e) => this.up(e));
    on(window, 'blur', () => this.cancel());
  }

  private logical(clientX: number, clientY: number): { lx: number; ly: number } | null {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    return {
      lx: Math.floor(((clientX - rect.left) * LOGICAL_WIDTH) / rect.width),
      ly: Math.floor(((clientY - rect.top) * LOGICAL_HEIGHT) / rect.height),
    };
  }

  /** World pixel for a logical point, clamped into the tactical view so a drag can run onto the sidebar. */
  private worldClamped(lx: number, ly: number): { x: number; y: number } | null {
    const cx = Math.max(0, Math.min(TACTICAL_WIDTH - 1, lx));
    const cy = Math.max(0, Math.min(TACTICAL_HEIGHT - 1, ly));
    return this.view.screenToWorld(cx, cy);
  }

  private down(e: PointerEvent): void {
    const p = this.logical(e.clientX, e.clientY);
    if (!p) return;
    if (e.button === 2) {
      // Right click: never an order. Leaves placement first (card 401), then cancels a drag, else clears the selection.
      if (this.placement?.active) this.placement.cancel();
      else if (this.press) this.cancel();
      else this.selection.clear();
      return;
    }
    if (e.button !== 0) return;
    const w = this.view.screenToWorld(p.lx, p.ly);
    if (!w) return;
    if (this.placement?.active) {
      this.placeAt(w);
      return;
    }
    this.press = { lx: p.lx, ly: p.ly, wx: w.x, wy: w.y, shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey, alt: e.altKey, dragging: false };
    this.last = p;
  }

  /** A left click while placing a structure: place it on a legal spot, else stay and report why. */
  private placeAt(w: { x: number; y: number }): void {
    const placement = this.placement!;
    const rules = this.game.world.rules;
    if (!rules) return;
    placement.hover(w);
    const r = placement.click(this.game.world.state, rules, this.game.localPlayer);
    if (r.kind === 'place') this.game.issue(r.cmd);
    else if (r.kind === 'refused') this.onPlacementRefused?.(r.result);
  }

  private move(e: PointerEvent): void {
    const p = this.logical(e.clientX, e.clientY);
    if (p && this.placement) this.placement.hover(this.view.screenToWorld(p.lx, p.ly));
    const press = this.press;
    if (!press) return;
    if (!p) return;
    this.last = p;
    if (!press.dragging && isDrag(press.lx, press.ly, p.lx, p.ly)) press.dragging = true;
    this.refreshDrag();
  }

  /** Recomputes the band from the press point and the last pointer position (the view may have scrolled). */
  refreshDrag(): void {
    const press = this.press;
    if (!press?.dragging) return;
    const w = this.worldClamped(this.last.lx, this.last.ly);
    if (w) this.dragRect = normalizeRect(press.wx, press.wy, w.x, w.y);
  }

  private up(e: PointerEvent): void {
    if (e.button !== 0) return;
    const press = this.press;
    if (!press) return;
    const state = this.game.world.state;
    this.selection.prune(state);
    if (press.dragging) {
      this.refreshDrag();
      if (this.dragRect) this.selection.set(unitsInBox(state, this.game.localPlayer, this.dragRect));
    } else {
      const rules = this.game.world.rules;
      const result = resolveLeftClick(state, this.game.localPlayer, this.selection.ids, press.wx, press.wy, press.shift, {
        ctrl: press.ctrl,
        alt: press.alt,
        deployable: (id) => {
          const a = getActor(state, id);
          return a !== undefined && rules?.unitById[a.defId]?.deploysTo !== undefined;
        },
      });
      if (result.kind === 'select') this.selection.set(result.ids);
      else if (result.kind === 'order') this.game.issue(result.cmd);
    }
    this.cancel();
  }

  private cancel(): void {
    this.press = null;
    this.dragRect = null;
  }

  destroy(): void {
    for (const fn of this.cleanup) fn();
  }
}
