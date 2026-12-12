/**
 * F4 pathfinding overlay (card 202): tints every visible cell by its
 * connectivity zone for the selected unit's locomotor (track when nothing
 * is selected; impassable cells dark red), and draws the selected unit's
 * remaining path, its claimed next cell and its goal. Render-side only; it
 * reads sim state and never changes it.
 */
import { Container, Graphics, Text } from 'pixi.js';
import { CELL_PX } from '../core/fixed';
import { LOCO, MAP_LOCOMOTORS } from '../sim/map/types';
import type { Actor, WorldState } from '../sim/types';
import { getActor } from '../sim/world';
import type { SelectionView } from './actorLayer';

/** Distinct tints for zone ids, picked by id modulo the list length. */
const ZONE_COLORS: readonly number[] = [0x3c78d8, 0x6aa84f, 0xe69138, 0x8e7cc3, 0x45c1c1, 0xd5a6bd, 0xf1c232, 0x93c47d];
const BLOCKED_COLOR = 0x5a0000;
const PATH_COLOR = 0xffff40;
const NEXT_COLOR = 0x40ff40;
const GOAL_COLOR = 0xff4040;

export class PathOverlay {
  readonly container = new Container();
  private readonly g = new Graphics();
  private readonly label: Text;

  constructor(
    private readonly state: WorldState,
    private readonly selection: SelectionView,
  ) {
    this.label = new Text({ text: '', style: { fontFamily: 'monospace', fontSize: 8, fill: 0xffffff, stroke: { color: 0x000000, width: 2 } } });
    this.container.addChild(this.g, this.label);
    this.container.visible = false;
  }

  toggle(): void {
    this.container.visible = !this.container.visible;
  }

  get visible(): boolean {
    return this.container.visible;
  }

  private selectedMover(): Actor | undefined {
    for (const id of this.selection.ids) {
      const a = getActor(this.state, id);
      if (a?.mobile && a.pos) return a;
    }
    return undefined;
  }

  /** Redraws for a view rectangle in world pixels. */
  update(viewX: number, viewY: number, viewW: number, viewH: number): void {
    if (!this.container.visible) return;
    const g = this.g;
    g.clear();
    const map = this.state.map;
    const unit = this.selectedMover();
    const kind = unit?.mobile?.loco ?? LOCO.track;
    const zones = map.zones.ids[kind];
    const x0 = Math.max(0, Math.floor(viewX / CELL_PX));
    const y0 = Math.max(0, Math.floor(viewY / CELL_PX));
    const x1 = Math.min(map.w - 1, Math.floor((viewX + viewW - 1) / CELL_PX));
    const y1 = Math.min(map.h - 1, Math.floor((viewY + viewH - 1) / CELL_PX));
    if (zones) {
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const z = zones[y * map.w + x] ?? 0;
          const color = z === 0 ? BLOCKED_COLOR : ZONE_COLORS[z % ZONE_COLORS.length]!;
          g.rect(x * CELL_PX, y * CELL_PX, CELL_PX, CELL_PX).fill({ color, alpha: z === 0 ? 0.45 : 0.22 });
        }
      }
    }
    const m = unit?.mobile;
    if (unit && m) {
      const box = (cell: number, inset: number, color: number, width: number): void => {
        const x = (cell % map.w) * CELL_PX;
        const y = Math.floor(cell / map.w) * CELL_PX;
        g.rect(x + inset, y + inset, CELL_PX - 2 * inset, CELL_PX - 2 * inset).stroke({ width, color, alignment: 0 });
      };
      for (const cell of m.path) box(cell, 8, PATH_COLOR, 2);
      if (m.nextCell >= 0) box(m.nextCell, 4, NEXT_COLOR, 2);
      if (m.dest >= 0) box(m.dest, 1, GOAL_COLOR, 2);
    }
    const name = MAP_LOCOMOTORS[kind] ?? String(kind);
    const zoneCount = map.zones.counts[kind] ?? 0;
    const status = m ? `  path ${m.path.length}${m.pathPending ? ' (queued)' : ''}${m.partial ? ' (partial)' : ''}` : '';
    this.label.text = `F4 zones: ${name} (${zoneCount})${status}`;
    this.label.position.set(Math.round(viewX) + 4, Math.round(viewY + viewH) - 14);
  }

  destroy(): void {
    this.container.destroy({ children: true });
  }
}
