/**
 * Minimal mouse orders (card 201). Left click on one of your units selects
 * it; left click elsewhere on the map with a unit selected orders a move
 * there. Selection is by cell. Box select, control groups and the full
 * cursor resolver come in cards 203 and 502.
 */
import { CELL_PX } from '../core/fixed';
import type { ActorId, PlayerId } from '../core/ids';
import type { Command } from '../sim/commands';
import type { WorldState } from '../sim/types';
import { getActor, vehicleAtCell } from '../sim/world';
import { LOGICAL_HEIGHT, LOGICAL_WIDTH } from '../render/view';

/** The local player's selected units. */
export class Selection {
  ids: ActorId[] = [];

  set(ids: readonly ActorId[]): void {
    this.ids = [...ids];
  }

  clear(): void {
    this.ids = [];
  }

  /** Drops ids that no longer exist. */
  prune(state: WorldState): void {
    this.ids = this.ids.filter((id) => getActor(state, id) !== undefined);
  }
}

export type ClickResult = { kind: 'select'; id: ActorId } | { kind: 'order'; cmd: Command } | { kind: 'none' };

/** What a left click on a map cell means for the local player. */
export function resolveLeftClick(state: WorldState, player: PlayerId, selected: readonly ActorId[], cell: number): ClickResult {
  const at = vehicleAtCell(state, cell);
  if (at && at.owner === player) return { kind: 'select', id: at.id };
  const movers = selected.filter((id) => {
    const a = getActor(state, id);
    return a !== undefined && a.owner === player && a.mobile !== undefined;
  });
  if (movers.length === 0) return { kind: 'none' };
  return { kind: 'order', cmd: { t: 'move', ids: movers, cell } };
}

export interface MouseTarget {
  /** World pixel under a logical screen point, or null when the point is not over the map view. */
  screenToWorld(lx: number, ly: number): { x: number; y: number } | null;
}

export interface OrderSink {
  readonly world: { readonly state: WorldState };
  readonly localPlayer: PlayerId;
  issue(cmd: Command): void;
}

export class MouseOrders {
  private readonly cleanup: (() => void)[] = [];

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly view: MouseTarget,
    private readonly game: OrderSink,
    private readonly selection: Selection,
  ) {
    const down = (e: PointerEvent): void => {
      if (e.button !== 0) return;
      this.click(e.clientX, e.clientY);
    };
    canvas.addEventListener('pointerdown', down);
    this.cleanup.push(() => canvas.removeEventListener('pointerdown', down));
  }

  private click(clientX: number, clientY: number): void {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    const lx = Math.floor(((clientX - rect.left) * LOGICAL_WIDTH) / rect.width);
    const ly = Math.floor(((clientY - rect.top) * LOGICAL_HEIGHT) / rect.height);
    const world = this.view.screenToWorld(lx, ly);
    if (!world) return;
    const state = this.game.world.state;
    const cx = Math.floor(world.x / CELL_PX);
    const cy = Math.floor(world.y / CELL_PX);
    if (cx < 0 || cy < 0 || cx >= state.map.w || cy >= state.map.h) return;
    this.selection.prune(state);
    const result = resolveLeftClick(state, this.game.localPlayer, this.selection.ids, cy * state.map.w + cx);
    if (result.kind === 'select') this.selection.set([result.id]);
    else if (result.kind === 'order') this.game.issue(result.cmd);
  }

  destroy(): void {
    for (const fn of this.cleanup) fn();
  }
}
