/**
 * Selection marks (card 203, research/06 section 7): four white corner
 * brackets around every selected unit, each a fifth of the box's width and
 * height, the unit's control group digit under the box, and the rubber
 * band while a box is dragged. Plain white shapes in code until the real
 * selection sprites arrive (card 605). Render side only: reads sim state
 * and UI state, changes neither.
 *
 * Card 304 adds the health bar, drawn only on selected objects (never on
 * hover): a 3 px bar the width of the box just above it, green above half
 * health, yellow at half or below, red at a quarter or below (the rules'
 * condition thresholds). The box is sized by actor class (infantry,
 * vehicle, a structure's footprint), and pips sit at its bottom left:
 * ammo for aircraft now, harvester load and passengers through the
 * `PipSource` hook when cards 404 and 902 store them. Dead and dying
 * actors get no marks. Card 607 swaps these shapes for sprites.
 */
import { Container, Graphics } from 'pixi.js';
import { CELL_PX } from '../core/fixed';
import type { ActorId } from '../core/ids';
import type { Rules } from '../sim/rules/load';
import type { Actor, WorldState } from '../sim/types';
import { getActor } from '../sim/world';

/** Selection box size in pixels: a whole cell for vehicles, a small box for infantry. */
const VEHICLE_BOX = { w: CELL_PX, h: CELL_PX };
const INFANTRY_BOX = { w: 10, h: 12 };
const WHITE = 0xffffff;

/** Health bar colors (placeholders until card 607's sprites). */
export const HEALTH_GREEN = 0x30d030;
export const HEALTH_YELLOW = 0xf0d020;
export const HEALTH_RED = 0xe02020;
const BAR_FRAME = 0x000000;
/** Health bar height in pixels (research/06 section 7). */
export const HEALTH_BAR_PX = 3;

/** Condition thresholds in percent of max HP (rules constants conditionYellowPercent and conditionRedPercent). */
export interface HealthThresholds {
  readonly conditionYellowPercent: number;
  readonly conditionRedPercent: number;
}
/** The original thresholds (research/06 section 7), used when no rules are given. */
export const DEFAULT_THRESHOLDS: HealthThresholds = { conditionYellowPercent: 50, conditionRedPercent: 25 };

/** Health bar color: red at or below the red threshold, yellow at or below the yellow one, else green. */
export function healthColor(hp: number, max: number, t: HealthThresholds = DEFAULT_THRESHOLDS): number {
  if (max <= 0) return HEALTH_RED;
  if (hp * 100 <= max * t.conditionRedPercent) return HEALTH_RED;
  if (hp * 100 <= max * t.conditionYellowPercent) return HEALTH_YELLOW;
  return HEALTH_GREEN;
}

/** Filled width in pixels of a health bar's inside (the bar minus its 1 px frame), at least 1 while alive. */
export function healthFill(hp: number, max: number, inner: number): number {
  if (hp <= 0 || max <= 0 || inner <= 0) return 0;
  const w = Math.floor((inner * hp) / max);
  return w < 1 ? 1 : w > inner ? inner : w;
}

/** What the box size depends on: a structure's footprint, else infantry or not. */
export type BoxRules = Pick<Rules, 'structureById' | 'unitById'>;

/** Selection box of an actor by class: infantry small, a structure its footprint, everything else a cell. */
export function selectionBox(rules: BoxRules | null, a: Actor): { w: number; h: number } {
  const s = rules?.structureById[a.defId];
  if (s && !rules?.unitById[a.defId]) return { w: s.footprint.w * CELL_PX, h: s.footprint.h * CELL_PX };
  return a.pos?.spot === undefined ? VEHICLE_BOX : INFANTRY_BOX;
}

/** One pip: filled or empty, and its color when filled. */
export interface Pip {
  readonly color: number;
  readonly filled: boolean;
}
/** Pip colors: ammo, ore and gems (research/06 section 7). Passenger colors come with card 902. */
export const PIP_AMMO = 0xf0f0f0;
export const PIP_ORE = 0x30d030;
export const PIP_GEMS = 0x40c0f0;
const PIP_EMPTY = 0x404040;
const PIP_PX = 2;
const PIP_STEP = 3;

/**
 * Data hook for the pips under a selected unit. The default shows an
 * aircraft's ammo; card 404 adds the harvester load (ore green, gems
 * blue) and card 902 the passengers by type, by passing their own source.
 */
export interface PipSource {
  pips(a: Actor): readonly Pip[];
}

/** Ammo pips for aircraft (one per round of the def's ammo, filled for rounds left). */
export function ammoPips(rules: Pick<Rules, 'unitById'> | null, a: Actor): Pip[] {
  const def = rules?.unitById[a.defId];
  if (!def || def.kind !== 'aircraft' || def.ammo <= 0 || !a.weapon) return [];
  const left = a.weapon.ammo < 0 ? def.ammo : a.weapon.ammo;
  return Array.from({ length: def.ammo }, (_, i) => ({ color: PIP_AMMO, filled: i < left }));
}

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
  private readonly thresholds: HealthThresholds;
  /** Pips under selected units; ammo only until cards 404 and 902 pass a richer source. */
  pipSource: PipSource;

  constructor(
    private readonly state: WorldState,
    private readonly selection: SelectionSource,
    private readonly groups: GroupSource,
    private readonly drawPosition: DrawPosition,
    private readonly rules: (BoxRules & Pick<Rules, 'constants'>) | null = null,
  ) {
    this.container.addChild(this.g);
    this.thresholds = rules?.constants ?? DEFAULT_THRESHOLDS;
    this.pipSource = { pips: (a) => ammoPips(this.rules, a) };
  }

  update(): void {
    const g = this.g;
    g.clear();
    const bars: { x: number; y: number; w: number; hp: number; max: number }[] = [];
    const pips: { x: number; y: number; pip: Pip }[] = [];
    let any = false;
    for (const id of this.selection.ids) {
      const a = getActor(this.state, id);
      if (!a?.pos || a.dead) continue;
      const at = this.drawPosition(id, a.pos.x, a.pos.y);
      const box = selectionBox(this.rules, a);
      const x = Math.round(at.x) - (box.w >> 1);
      const y = Math.round(at.y) - (box.h >> 1);
      for (const [rx, ry, rw, rh] of bracketRects(x, y, box.w, box.h)) g.rect(rx, ry, rw, rh);
      const group = this.groups.groupOf(id);
      if (group >= 0) for (const [px, py] of digitPixels(group)) g.rect(x + 1 + px, y + box.h + 1 + py, 1, 1);
      if (a.health) bars.push({ x, y: y - HEALTH_BAR_PX - 1, w: box.w, hp: a.health.hp, max: a.health.max });
      this.pipSource.pips(a).forEach((pip, i) => pips.push({ x: x + 2 + i * PIP_STEP, y: y + box.h - PIP_PX - 2, pip }));
      any = true;
    }
    if (any) g.fill(WHITE);
    for (const b of bars) {
      g.rect(b.x, b.y, b.w, HEALTH_BAR_PX).fill(BAR_FRAME);
      const fill = healthFill(b.hp, b.max, b.w - 2);
      if (fill > 0) g.rect(b.x + 1, b.y + 1, fill, HEALTH_BAR_PX - 2).fill(healthColor(b.hp, b.max, this.thresholds));
    }
    for (const p of pips) g.rect(p.x, p.y, PIP_PX, PIP_PX).fill(p.pip.filled ? p.pip.color : PIP_EMPTY);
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
