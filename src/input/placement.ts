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
 */
import { CELL_PX } from '../core/fixed';
import type { PlayerId } from '../core/ids';
import type { Command } from '../sim/commands';
import type { Rules } from '../sim/rules/load';
import { canPlace, type PlaceResult } from '../sim/systems/structures';
import type { WorldState } from '../sim/types';

/** Top-left cell of a footprint w x h held with the cursor over cell (cx, cy): the cursor sits on its middle cell (top-left of the middle for even sizes). */
export function placementOrigin(w: number, h: number, cx: number, cy: number): { x: number; y: number } {
  return { x: cx - ((w - 1) >> 1), y: cy - ((h - 1) >> 1) };
}

/** What a left click in placement mode does: the command to send, or why it stays. */
export type PlaceClick = { kind: 'place'; cmd: Command } | { kind: 'refused'; result: PlaceResult } | { kind: 'none' };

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

  /** The canPlace verdict at the cursor, or null when there is nothing to show. */
  view(state: WorldState, rules: Rules, player: PlayerId): PlaceResult | null {
    const origin = this.origin(state, rules);
    if (origin < 0 || !this.defId) return null;
    return canPlace(state, rules, this.defId, origin, player);
  }

  /** A left click at the cursor: place (and leave the mode) when every cell is ok, else stay. */
  click(state: WorldState, rules: Rules, player: PlayerId): PlaceClick {
    const defId = this.defId;
    const origin = this.origin(state, rules);
    if (!defId || origin < 0) return { kind: 'none' };
    const result = canPlace(state, rules, defId, origin, player);
    if (!result.ok) return { kind: 'refused', result };
    this.cancel();
    return { kind: 'place', cmd: { t: 'placeStructure', def: defId, cell: origin } };
  }
}
