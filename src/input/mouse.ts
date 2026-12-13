/**
 * Mouse input for the tactical view (cards 201, 203, 303, 401, 405, 406,
 * 501 and 502). Turns pointer events into selection changes and commands.
 *
 * Card 502: every left click executes what the cursor action resolver
 * (orderResolver.ts) says a click there does, so the cursor shown and the
 * click always agree; `resolution()` is the same answer for the cursor
 * layer each frame. The pointer position and the modifier keys (Ctrl or
 * Cmd, Alt, Shift) are tracked here from pointer and key events. A left
 * drag of more than 4 px box-selects own units (never structures) and
 * always replaces the selection.
 *
 * While a structure is being placed (placement.ts) the pointer moves its
 * ghost and a left click places it, or stays and reports why. While repair
 * or sell mode is on, a left click on the map goes to `onModeClick`
 * (connectModeClicks in orderResolver.ts sends toggleRepair or
 * sellStructure). Presses over the sidebar go to the sidebar input and
 * never reach the tactical view; a press on the radar window goes to
 * `onRadar` (card 501), and dragging with the button held keeps sending
 * the pointer until it is released.
 *
 * Right click never orders: it runs the cancel chain in
 * `rightClickAction` (placement, the sidebar's own right click, repair
 * mode, sell mode, superweapon targeting, a drag, then the selection).
 */
import type { Command } from '../sim/commands';
import type { WorldState } from '../sim/types';
import type { Placement, SeenPlaceResult } from './placement';
import { LOGICAL_HEIGHT, LOGICAL_WIDTH, TACTICAL_HEIGHT, TACTICAL_WIDTH } from '../render/view';
import { routePointer, sidebarHit } from '../ui/layout';
import type { SidebarPointer } from './sidebarInput';
import { NO_MODS, resolvePointer, rightClickAction, type Mods, type Resolution, type ResolveContext, type SuperweaponTarget } from './orderResolver';
import { isDrag, normalizeRect, Selection, unitsInBox, type Rect } from './selection';

export { Selection };

export interface MouseTarget {
  /** World pixel under a logical screen point, or null when the point is not over the map view. */
  screenToWorld(lx: number, ly: number): { x: number; y: number } | null;
}

export interface OrderSink {
  readonly world: { readonly state: WorldState };
  readonly localPlayer: number;
  issue(cmd: Command): void;
}

/** The rubber band being dragged, in world pixels, for the selection layer to draw. */
export interface DragView {
  readonly dragRect: Rect | null;
}

/** The sticky sidebar modes the mouse reads and right click clears (src/ui/sidebarModel.ts SidebarModes fits). */
export interface MouseModes {
  repair: boolean;
  sell: boolean;
  target: SuperweaponTarget | null;
}

/** Modifier state from any pointer or key event. Cmd counts as Ctrl. */
function modsOf(e: { ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }): Mods {
  return { ctrl: e.ctrlKey || e.metaKey, alt: e.altKey, shift: e.shiftKey };
}

export class MouseOrders implements DragView {
  private readonly cleanup: (() => void)[] = [];
  /** Left press in progress: where it started, in logical screen and world pixels, with the modifiers held. */
  private press: { lx: number; ly: number; wx: number; wy: number; mods: Mods; dragging: boolean } | null = null;
  private last = { lx: 0, ly: 0 };
  /** The pointer in logical pixels while it is over the canvas, else null. */
  private pointer: { lx: number; ly: number } | null = null;
  /** Modifier keys held now. */
  mods: Mods = NO_MODS;
  dragRect: Rect | null = null;
  /** The UI state the cursor action resolver reads (main.ts sets it once the session is up). */
  context: (() => ResolveContext) | null = null;
  /** Called when a placement click lands on an illegal spot (the advisor's "cannot deploy here"). */
  onPlacementRefused: ((result: SeenPlaceResult) => void) | null = null;
  /** A left click on the map while repair or sell mode is on, at a world pixel (connectModeClicks wires it to the commands). */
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
    const on = <K extends keyof WindowEventMap>(target: Window | HTMLCanvasElement, type: K, fn: (e: WindowEventMap[K]) => void, capture = false): void => {
      target.addEventListener(type, fn as EventListener, capture);
      this.cleanup.push(() => target.removeEventListener(type, fn as EventListener, capture));
    };
    on(canvas, 'pointerdown', (e) => this.down(e));
    on(window, 'pointermove', (e) => this.move(e));
    on(window, 'pointerup', (e) => this.up(e));
    on(window, 'blur', () => {
      this.mods = NO_MODS;
      this.cancel();
    });
    // Modifier keys change the cursor without the mouse moving. Capture phase, so a key handler that stops a key cannot hide it.
    on(window, 'keydown', (e) => (this.mods = modsOf(e)), true);
    on(window, 'keyup', (e) => (this.mods = modsOf(e)), true);
    on(canvas, 'pointerleave', () => (this.pointer = null));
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

  /**
   * What a left click at the pointer would do now (card 502), for the
   * cursor layer: null while the pointer is off the canvas or before the
   * session is up.
   */
  resolution(): Resolution | null {
    const p = this.pointer;
    if (!p || !this.context) return null;
    return resolvePointer(this.context(), { lx: p.lx, ly: p.ly, world: this.view.screenToWorld(p.lx, p.ly) }, this.mods);
  }

  private down(e: PointerEvent): void {
    const p = this.logical(e.clientX, e.clientY);
    if (!p) return;
    this.pointer = p;
    this.mods = modsOf(e);
    const overSidebar = this.sidebar !== null && routePointer(p.lx, p.ly) === 'sidebar';
    if (!overSidebar) this.sidebar?.leave();
    if (e.button === 2) {
      this.rightClick(p, overSidebar);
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
    this.press = { lx: p.lx, ly: p.ly, wx: w.x, wy: w.y, mods: this.mods, dragging: false };
    this.last = p;
  }

  /** Right click: never an order (see rightClickAction for the chain). */
  private rightClick(p: { lx: number; ly: number }, overSidebar: boolean): void {
    const modes = this.modes;
    const action = rightClickAction({
      placing: this.placement?.active ?? false,
      overSidebar,
      repair: modes?.repair ?? false,
      sell: modes?.sell ?? false,
      targeting: (modes?.target ?? null) !== null,
      dragging: this.press !== null,
    });
    switch (action) {
      case 'cancelPlacement':
        this.placement?.cancel();
        break;
      case 'sidebar':
        this.sidebar?.down(p.lx, p.ly, 2);
        break;
      case 'cancelRepair':
        modes!.repair = false;
        break;
      case 'cancelSell':
        modes!.sell = false;
        break;
      case 'cancelTargeting':
        modes!.target = null;
        break;
      case 'cancelDrag':
        this.cancel();
        break;
      case 'clearSelection':
        this.selection.clear();
        break;
    }
  }

  /** A left click while placing a structure: place it on a legal spot, else stay and report why. */
  private placeAt(w: { x: number; y: number }): void {
    const placement = this.placement!;
    const ctx = this.context?.();
    if (!ctx) return;
    placement.hover(w);
    const r = placement.click(ctx.world.state, ctx.world.rules, this.game.localPlayer);
    if (r.kind === 'place') this.game.issue(r.cmd);
    else if (r.kind === 'refused') this.onPlacementRefused?.(r.result);
  }

  private move(e: PointerEvent): void {
    const p = this.logical(e.clientX, e.clientY);
    this.mods = modsOf(e);
    this.pointer = p && routePointer(p.lx, p.ly) !== 'none' ? p : null;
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
    } else if (this.context) {
      // The click does what the cursor showed at the press point (the world point is kept in case the view scrolled since).
      const r = resolvePointer(this.context(), { lx: press.lx, ly: press.ly, world: { x: press.wx, y: press.wy } }, press.mods);
      this.execute(r);
    }
    this.cancel();
  }

  /** Carries out a resolved click. */
  private execute(r: Resolution): void {
    if (r.exec.kind === 'select') this.selection.set(r.exec.ids);
    else if (r.exec.kind === 'commands') for (const cmd of r.exec.cmds) this.game.issue(cmd);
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
