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
 *
 * Card 406: presses over the sidebar go to the sidebar input and never
 * reach the tactical view. Right click cancels in this order: placement
 * (anywhere, before anything else), then the sidebar's own right click
 * (hold or cancel a build), then repair mode, sell mode, a drag, and last
 * the selection. While repair or sell mode is on, a left click on the map
 * goes to `onModeClick` (card 405) instead of selecting or ordering. The
 * full priority chain with superweapon targeting is card 502.
 *
 * Card 501: a left press on the radar window goes to `onRadar` with the
 * logical point (the session recenters the camera there when the radar is
 * online), and dragging with the button held keeps sending the pointer
 * until it is released, so the view scrolls with the drag.
 */
import type { PlayerId } from '../core/ids';
import type { Command } from '../sim/commands';
import type { Rules } from '../sim/rules/load';
import type { WorldState } from '../sim/types';
import { getActor } from '../sim/world';
import { isHarvestable } from '../sim/systems/harvest';
import type { Placement, SeenPlaceResult } from './placement';
import { LOGICAL_HEIGHT, LOGICAL_WIDTH, TACTICAL_HEIGHT, TACTICAL_WIDTH } from '../render/view';
import { routePointer, sidebarHit } from '../ui/layout';
import type { SidebarPointer } from './sidebarInput';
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

/** The sticky sidebar modes the mouse reads (src/ui/sidebarModel.ts SidebarModes fits). */
export interface MouseModes {
  repair: boolean;
  sell: boolean;
}

/** What a right click does, first match wins. */
export type RightClick = 'cancelPlacement' | 'sidebar' | 'cancelRepair' | 'cancelSell' | 'cancelDrag' | 'clearSelection';

/** The right click cancel order (card 406 part of research/06 section 4; card 502 adds superweapon targeting). */
export function rightClickAction(ctx: { placing: boolean; overSidebar: boolean; repair: boolean; sell: boolean; dragging: boolean }): RightClick {
  if (ctx.placing) return 'cancelPlacement';
  if (ctx.overSidebar) return 'sidebar';
  if (ctx.repair) return 'cancelRepair';
  if (ctx.sell) return 'cancelSell';
  if (ctx.dragging) return 'cancelDrag';
  return 'clearSelection';
}

/**
 * Card 404 harvest order: a plain left click on an ore or gem cell with own
 * harvesters among the selected units sends them `harvest` on that cell;
 * any other selected movers still get the group move. Returns the commands
 * to send in place of a moveGroup, or null when the click is not that.
 */
export function harvestOrders(state: WorldState, rules: Pick<Rules, 'unitById'>, player: PlayerId, move: Command): Command[] | null {
  if (move.t !== 'moveGroup' || !isHarvestable(state, move.cell)) return null;
  const harvesters: number[] = [];
  const others: number[] = [];
  for (const id of move.ids) {
    const a = getActor(state, id);
    if (a && a.owner === player && !a.dead && rules.unitById[a.defId]?.special?.harvester) harvesters.push(id);
    else others.push(id);
  }
  if (harvesters.length === 0) return null;
  const out: Command[] = [{ t: 'harvest', ids: harvesters, cell: move.cell }];
  if (others.length > 0) out.push({ t: 'moveGroup', ids: others, cell: move.cell });
  return out;
}

export class MouseOrders implements DragView {
  private readonly cleanup: (() => void)[] = [];
  /** Left press in progress: where it started, in logical screen and world pixels. */
  private press: { lx: number; ly: number; wx: number; wy: number; shift: boolean; ctrl: boolean; alt: boolean; dragging: boolean } | null = null;
  private last = { lx: 0, ly: 0 };
  dragRect: Rect | null = null;
  /** Called when a placement click lands on an illegal spot (the advisor's "cannot deploy here"). */
  onPlacementRefused: ((result: SeenPlaceResult) => void) | null = null;
  /** A left click on the map while repair or sell mode is on (card 405 acts on it), at a world pixel. */
  onModeClick: ((mode: 'repair' | 'sell', world: { x: number; y: number }) => void) | null = null;
  /**
   * Card 501: a left press, or a drag with the button held, on the radar
   * window, at a logical point (`drag` is true after the first). Returns
   * true when the radar took it (it is online), which starts a drag.
   */
  onRadar: ((lx: number, ly: number, drag: boolean) => boolean) | null = null;
  /** A radar drag is in progress (card 501). */
  private radarDrag = false;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly view: MouseTarget,
    private readonly game: OrderSink,
    private readonly selection: Selection,
    private readonly placement: Placement | null = null,
    private readonly sidebar: SidebarPointer | null = null,
    private readonly modes: MouseModes | null = null,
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
    const overSidebar = this.sidebar !== null && routePointer(p.lx, p.ly) === 'sidebar';
    if (!overSidebar) this.sidebar?.leave();
    if (e.button === 2) {
      // Right click: never an order (see the file header for the order).
      const action = rightClickAction({
        placing: this.placement?.active ?? false,
        overSidebar,
        repair: this.modes?.repair ?? false,
        sell: this.modes?.sell ?? false,
        dragging: this.press !== null,
      });
      if (action === 'cancelPlacement') this.placement?.cancel();
      else if (action === 'sidebar') this.sidebar?.down(p.lx, p.ly, 2);
      else if (action === 'cancelRepair') this.modes!.repair = false;
      else if (action === 'cancelSell') this.modes!.sell = false;
      else if (action === 'cancelDrag') this.cancel();
      else this.selection.clear();
      return;
    }
    if (e.button !== 0) return;
    if (overSidebar) {
      // Card 501: the radar window recenters the view; the rest of the sidebar takes its own clicks.
      if (sidebarHit(p.lx, p.ly)?.kind === 'radar' && this.onRadar) {
        this.radarDrag = this.onRadar(p.lx, p.ly, false);
        return;
      }
      this.sidebar?.down(p.lx, p.ly, 0);
      return;
    }
    const w = this.view.screenToWorld(p.lx, p.ly);
    if (!w) return;
    if (this.placement?.active) {
      this.placeAt(w);
      return;
    }
    const mode = this.modes?.repair ? 'repair' : this.modes?.sell ? 'sell' : null;
    if (mode) {
      this.onModeClick?.(mode, w);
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
    if (this.sidebar) {
      if (p && this.sidebar.contains(p.lx, p.ly)) this.sidebar.move(p.lx, p.ly);
      else this.sidebar.leave();
    }
    if (p && this.placement) this.placement.hover(this.view.screenToWorld(p.lx, p.ly));
    if (this.radarDrag && p) this.onRadar?.(p.lx, p.ly, true);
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
    this.sidebar?.up(e.button);
    if (e.button !== 0) return;
    this.radarDrag = false;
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
      else if (result.kind === 'order') {
        const harvest = rules ? harvestOrders(state, rules, this.game.localPlayer, result.cmd) : null;
        for (const cmd of harvest ?? [result.cmd]) this.game.issue(cmd);
      }
    }
    this.cancel();
  }

  private cancel(): void {
    this.sidebar?.up(0);
    this.radarDrag = false;
    this.press = null;
    this.dragRect = null;
  }

  destroy(): void {
    for (const fn of this.cleanup) fn();
  }
}
