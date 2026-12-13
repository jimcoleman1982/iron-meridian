/**
 * Structure placement mode (card 401, research/06 section 3.2). UI state
 * only. While a structure def is being placed, the cursor carries its
 * footprint snapped to cells; each cell is judged by the sim's own
 * `canPlace` (the same check the placeStructure command runs), and the
 * placement layer draws it as a green or red hatched cell, never an image
 * of the building. Every cell shows red when the spot fails the base check.
 *
 * Left click on a legal spot sends placeStructure and leaves the mode; on
 * an illegal one it stays in the mode ("cannot deploy here"). Right click
 * leaves the mode first, before anything else right click does (the rest
 * of the cancel chain is card 502). For now the B key starts placing a
 * power plant in the dev session; card 406's sidebar starts it from a
 * finished structure.
 *
 * Card 501: a cell the local player has not revealed shows red with the
 * verdict `shroud` whatever stands there (the shroud hides it), and a spot
 * with any such cell is refused, as the sim refuses it.
 */
import { CELL_PX } from '../core/fixed';
import type { PlayerId } from '../core/ids';
import type { Command } from '../sim/commands';
import type { Rules } from '../sim/rules/load';
import { isRevealed } from '../sim/map/visibility';
import { canPlace, type CellVerdict, type PlaceCell, type PlaceReason, type PlaceResult } from '../sim/systems/structures';
import type { WorldState } from '../sim/types';

/** A cell's verdict as the local player may know it: the sim's, or `shroud` where the cell is not revealed. */
export type SeenVerdict = CellVerdict | 'shroud';

/** canPlace's result with the shroud applied for the local player (card 501). */
export interface SeenPlaceResult {
  ok: boolean;
  reason: PlaceReason | 'shroud';
  near: boolean;
  cells: (Omit<PlaceCell, 'verdict'> & { verdict: SeenVerdict })[];
}

/**
 * Applies the player's shroud to a placement verdict: unrevealed cells
 * read `shroud` (hiding what is there), and the reason is the first
 * blocked cell's as the player sees it, else the base check's.
 */
export function withShroud(state: WorldState, player: PlayerId, result: PlaceResult): SeenPlaceResult {
  const cells = result.cells.map((c) => ({ ...c, verdict: (c.cell >= 0 && !isRevealed(state, player, c.cell) ? 'shroud' : c.verdict) as SeenVerdict }));
  const blocked = cells.find((c) => c.verdict !== 'ok');
  const reason: SeenPlaceResult['reason'] = blocked ? blocked.verdict : result.cells.length === 0 ? result.reason : result.near ? 'ok' : result.reason;
  return { ok: reason === 'ok', reason, near: result.near, cells };
}

/** Top-left cell of a footprint w x h held with the cursor over cell (cx, cy): the cursor sits on its middle cell (top-left of the middle for even sizes). */
export function placementOrigin(w: number, h: number, cx: number, cy: number): { x: number; y: number } {
  return { x: cx - ((w - 1) >> 1), y: cy - ((h - 1) >> 1) };
}

/** What a left click in placement mode does: the command to send, or why it stays. */
export type PlaceClick = { kind: 'place'; cmd: Command } | { kind: 'refused'; result: SeenPlaceResult } | { kind: 'none' };

export class Placement {
  /** The def being placed, or null when not placing. */
  defId: string | null = null;
  /** Cell under the cursor, or null when the cursor is off the map view. */
  private cursor: { x: number; y: number } | null = null;

  get active(): boolean {
    return this.defId !== null;
  }

  start(defId: string): void {
    this.defId = defId;
  }

  cancel(): void {
    this.defId = null;
  }

  /** The cursor moved to a world pixel (null: off the map view). */
  hover(world: { x: number; y: number } | null): void {
    this.cursor = world ? { x: Math.floor(world.x / CELL_PX), y: Math.floor(world.y / CELL_PX) } : null;
  }

  /** Footprint top-left cell for the current cursor, or -1 (not placing, cursor away, or off the map). */
  origin(state: WorldState, rules: Pick<Rules, 'structureById'>): number {
    const def = this.defId ? rules.structureById[this.defId] : undefined;
    if (!def || !this.cursor) return -1;
    const o = placementOrigin(def.footprint.w, def.footprint.h, this.cursor.x, this.cursor.y);
    const map = state.map;
    if (o.x < 0 || o.y < 0 || o.x >= map.w || o.y >= map.h) return -1;
    return o.y * map.w + o.x;
  }

  /** The canPlace verdict at the cursor with the player's shroud applied, or null when there is nothing to show. */
  view(state: WorldState, rules: Rules, player: PlayerId): SeenPlaceResult | null {
    const origin = this.origin(state, rules);
    if (origin < 0 || !this.defId) return null;
    return withShroud(state, player, canPlace(state, rules, this.defId, origin, player));
  }

  /** A left click at the cursor: place (and leave the mode) when every cell is ok, else stay. */
  click(state: WorldState, rules: Rules, player: PlayerId): PlaceClick {
    const defId = this.defId;
    const origin = this.origin(state, rules);
    if (!defId || origin < 0) return { kind: 'none' };
    const result = withShroud(state, player, canPlace(state, rules, defId, origin, player));
    if (!result.ok) return { kind: 'refused', result };
    this.cancel();
    return { kind: 'place', cmd: { t: 'placeStructure', def: defId, cell: origin } };
  }
}
