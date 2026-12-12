/**
 * Selection marks (card 203, research/06 section 7): four white corner
 * brackets around every selected unit, each a fifth of the box's width and
 * height, the unit's control group digit under the box, and the rubber
 * band while a box is dragged. Plain white shapes in code until the real
 * selection sprites arrive (card 605). Render side only: reads sim state
 * and UI state, changes neither.
 */
import { Container, Graphics } from 'pixi.js';
import { CELL_PX } from '../core/fixed';
import type { ActorId } from '../core/ids';
import type { WorldState } from '../sim/types';
import { getActor } from '../sim/world';

/** Selection box size in pixels: a whole cell for vehicles, a small box for infantry. */
const VEHICLE_BOX = { w: CELL_PX, h: CELL_PX };
const INFANTRY_BOX = { w: 10, h: 12 };
const WHITE = 0xffffff;

/** 3 x 5 pixel digits, rows top to bottom, bit 2 is the left column. */
const DIGITS: readonly (readonly number[])[] = [
  [7, 5, 5, 5, 7],
  [2, 6, 2, 2, 7],
  [7, 1, 7, 4, 7],
  [7, 1, 3, 1, 7],
  [5, 5, 7, 1, 1],
  [7, 4, 7, 1, 7],
  [7, 4, 7, 5, 7],
  [7, 1, 1, 2, 2],
  [7, 5, 7, 5, 7],
  [7, 5, 7, 1, 7],
];

/** Pixels (x, y) lit for a digit, for tests and drawing. */
export function digitPixels(d: number): [number, number][] {
  const rows = DIGITS[d] ?? [];
  const out: [number, number][] = [];
  rows.forEach((bits, y) => {
    for (let x = 0; x < 3; x++) if (bits & (4 >> x)) out.push([x, y]);
  });
  return out;
}

/** Corner bracket rectangles [x, y, w, h] for a box, each arm a fifth of the side (at least 2 px). */
export function bracketRects(x: number, y: number, w: number, h: number): [number, number, number, number][] {
  const lx = Math.max(2, Math.round(w / 5));
  const ly = Math.max(2, Math.round(h / 5));
  const r = x + w - 1;
  const b = y + h - 1;
  return [
    [x, y, lx, 1],
    [x, y, 1, ly],
    [r - lx + 1, y, lx, 1],
    [r, y, 1, ly],
    [x, b, lx, 1],
    [x, b - ly + 1, 1, ly],
    [r - lx + 1, b, lx, 1],
    [r, b - ly + 1, 1, ly],
  ];
}

export interface SelectionSource {
  readonly ids: readonly ActorId[];
}

export interface GroupSource {
  groupOf(id: ActorId): number;
}

export interface DragSource {
  readonly dragRect: { x0: number; y0: number; x1: number; y1: number } | null;
}

/** Where the actor layer draws a unit this frame (interpolated), in world pixels. */
export type DrawPosition = (id: ActorId, x: number, y: number) => { x: number; y: number };

export class SelectionLayer {
  readonly container = new Container();
  private readonly g = new Graphics();
  drag: DragSource | null = null;

  constructor(
    private readonly state: WorldState,
    private readonly selection: SelectionSource,
    private readonly groups: GroupSource,
    private readonly drawPosition: DrawPosition,
  ) {
    this.container.addChild(this.g);
  }

  update(): void {
    const g = this.g;
    g.clear();
    let any = false;
    for (const id of this.selection.ids) {
      const a = getActor(this.state, id);
      if (!a?.pos) continue;
      const at = this.drawPosition(id, a.pos.x, a.pos.y);
      const box = a.pos.spot === undefined ? VEHICLE_BOX : INFANTRY_BOX;
      const x = Math.round(at.x) - (box.w >> 1);
      const y = Math.round(at.y) - (box.h >> 1);
      for (const [rx, ry, rw, rh] of bracketRects(x, y, box.w, box.h)) g.rect(rx, ry, rw, rh);
      const group = this.groups.groupOf(id);
      if (group >= 0) for (const [px, py] of digitPixels(group)) g.rect(x + 1 + px, y + box.h + 1 + py, 1, 1);
      any = true;
    }
    if (any) g.fill(WHITE);
    const r = this.drag?.dragRect;
    if (r) {
      g.rect(Math.round(r.x0), Math.round(r.y0), Math.max(1, Math.round(r.x1 - r.x0)), Math.max(1, Math.round(r.y1 - r.y0)));
      g.stroke({ width: 1, color: WHITE, alignment: 0 });
    }
  }

  destroy(): void {
    this.container.destroy({ children: true });
  }
}
