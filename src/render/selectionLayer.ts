/**
 * Selection marks (card 203, research/06 section 7), drawn from the HUD
 * sprites since card 607:
 *
 * - corner brackets around every selected object, by class
 *   (`ui.bracket_infantry`, `_vehicle`, `_structure`, legs 3, 5 and 8 px),
 *   anims nw, ne, sw, se at the box corners;
 * - the health bar (card 304), only on selected objects: `ui.health_frame`
 *   left, mid stretched, right (5 px tall) just above the box, and
 *   `ui.health_fill` green, yellow or red stretched to the filled width
 *   inside it, by the rules' condition thresholds;
 * - the control group digit (`ui.group_digit` d0..d9) under the box;
 * - pips (`ui.pip`) along the box's bottom left: ammo for aircraft now,
 *   harvester load and passengers through the `PipSource` hook when cards
 *   404 and 902 store them;
 * - the rubber band while a box is dragged (a 1 px white outline, as in
 *   the original).
 *
 * Dead and dying actors get no marks. Render side only: reads sim state and
 * UI state, changes neither.
 */
import { Container, Graphics, Sprite } from 'pixi.js';
import { CELL_PX, LEPTONS_PER_CELL } from '../core/fixed';
import type { ActorId } from '../core/ids';
import type { Rules } from '../sim/rules/load';
import type { Actor, WorldState } from '../sim/types';
import { getActor } from '../sim/world';
import type { SpriteAtlas } from './atlas';

/** Selection box size in pixels: a whole cell for vehicles, a small box for infantry. */
const VEHICLE_BOX = { w: CELL_PX, h: CELL_PX };
const INFANTRY_BOX = { w: 10, h: 12 };
/** Infantry sprites stand on their spot (pivot at the feet): the box centers this far above it. */
export const INFANTRY_BOX_LIFT = 5;
const WHITE = 0xffffff;

/** Health bar fill names, as `ui.health_fill` anims. */
export type HealthFill = 'green' | 'yellow' | 'red';
/** Health bar height in pixels: the `ui.health_frame` pieces. */
export const HEALTH_BAR_PX = 5;
/** Bracket leg per class (assets/src/ui/hud.ts BRACKET_LEGS). */
export const BRACKET_LEGS = { infantry: 3, vehicle: 5, structure: 8 } as const;
export type BoxClass = keyof typeof BRACKET_LEGS;
/** Pip size and spacing in pixels. */
export const PIP_PX = 4;
export const PIP_STEP = 5;

/** Condition thresholds in percent of max HP (rules constants conditionYellowPercent and conditionRedPercent). */
export interface HealthThresholds {
  readonly conditionYellowPercent: number;
  readonly conditionRedPercent: number;
}
/** The original thresholds (research/06 section 7), used when no rules are given. */
export const DEFAULT_THRESHOLDS: HealthThresholds = { conditionYellowPercent: 50, conditionRedPercent: 25 };

/** Health bar fill: red at or below the red threshold, yellow at or below the yellow one, else green. */
export function healthColor(hp: number, max: number, t: HealthThresholds = DEFAULT_THRESHOLDS): HealthFill {
  if (max <= 0) return 'red';
  if (hp * 100 <= max * t.conditionRedPercent) return 'red';
  if (hp * 100 <= max * t.conditionYellowPercent) return 'yellow';
  return 'green';
}

/** Filled width in pixels of a health bar's inside (the bar minus its 1 px frame), at least 1 while alive. */
export function healthFill(hp: number, max: number, inner: number): number {
  if (hp <= 0 || max <= 0 || inner <= 0) return 0;
  const w = Math.floor((inner * hp) / max);
  return w < 1 ? 1 : w > inner ? inner : w;
}

/** What the box size depends on: a structure's footprint, else infantry or not. */
export type BoxRules = Pick<Rules, 'structureById' | 'unitById'>;

/** Selection box class of an actor. */
export function boxClass(rules: BoxRules | null, a: Actor): BoxClass {
  if (rules?.structureById[a.defId] && !rules.unitById[a.defId]) return 'structure';
  return a.pos?.spot === undefined ? 'vehicle' : 'infantry';
}

/** Selection box of an actor by class: infantry small, a structure its footprint, everything else a cell. */
export function selectionBox(rules: BoxRules | null, a: Actor): { w: number; h: number } {
  const s = rules?.structureById[a.defId];
  if (s && !rules?.unitById[a.defId]) return { w: s.footprint.w * CELL_PX, h: s.footprint.h * CELL_PX };
  return a.pos?.spot === undefined ? VEHICLE_BOX : INFANTRY_BOX;
}

/** Top-left of each bracket corner piece for a box, in nw, ne, sw, se order. */
export function bracketCorners(x: number, y: number, w: number, h: number, leg: number): { anim: 'nw' | 'ne' | 'sw' | 'se'; x: number; y: number }[] {
  const r = x + w - leg;
  const b = y + h - leg;
  return [
    { anim: 'nw', x, y },
    { anim: 'ne', x: r, y },
    { anim: 'sw', x, y: b },
    { anim: 'se', x: r, y: b },
  ];
}

/** Pip kinds, as `ui.pip` anims (refs to the colors). */
export type PipKind = 'ammo' | 'ore' | 'gems' | 'cargo' | 'cargo_special';

/** One pip: its kind and whether it is filled (an empty pip draws `empty`). */
export interface Pip {
  readonly kind: PipKind;
  readonly filled: boolean;
}

/** The `ui.pip` anim for a pip. */
export function pipAnim(p: Pip): string {
  return p.filled ? p.kind : 'empty';
}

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
  return Array.from({ length: def.ammo }, (_, i) => ({ kind: 'ammo', filled: i < left }));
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
  private readonly marks = new Container();
  private readonly band = new Graphics();
  private readonly pool: Sprite[] = [];
  private used = 0;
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
    private readonly art: SpriteAtlas | null = null,
  ) {
    this.container.addChild(this.marks, this.band);
    this.thresholds = rules?.constants ?? DEFAULT_THRESHOLDS;
    this.pipSource = { pips: (a) => ammoPips(this.rules, a) };
  }

  /** Sprites drawn in the last frame. */
  get spriteCount(): number {
    return this.used;
  }

  /** One HUD piece at (x, y), optionally stretched to width `w`. */
  private put(id: string, anim: string, x: number, y: number, w = 0): void {
    const f = this.art?.getFrame(id, anim, 0, 0);
    if (!f) return;
    let s = this.pool[this.used];
    if (!s) {
      s = new Sprite();
      this.pool.push(s);
      this.marks.addChild(s);
    }
    this.used++;
    s.texture = f.texture;
    s.position.set(x + f.dx, y + f.dy);
    s.scale.set(w > 0 ? w / Math.max(1, f.texture.width) : 1, 1);
    s.visible = true;
  }

  update(): void {
    this.used = 0;
    for (const id of this.selection.ids) {
      const a = getActor(this.state, id);
      if (!a?.pos || a.dead) continue;
      const at = this.drawPosition(id, a.pos.x, a.pos.y);
      const box = selectionBox(this.rules, a);
      const cls = boxClass(this.rules, a);
      const lift = (a.pos.height * CELL_PX) / LEPTONS_PER_CELL + (cls === 'infantry' ? INFANTRY_BOX_LIFT : 0);
      const x = Math.round(at.x) - (box.w >> 1);
      const y = Math.round(at.y - lift) - (box.h >> 1);
      for (const c of bracketCorners(x, y, box.w, box.h, BRACKET_LEGS[cls])) this.put(`ui.bracket_${cls}`, c.anim, c.x, c.y);
      if (a.health) {
        const by = y - HEALTH_BAR_PX - 1;
        this.put('ui.health_frame', 'left', x, by);
        this.put('ui.health_frame', 'mid', x + 1, by, box.w - 2);
        this.put('ui.health_frame', 'right', x + box.w - 1, by);
        const fill = healthFill(a.health.hp, a.health.max, box.w - 2);
        if (fill > 0) this.put('ui.health_fill', healthColor(a.health.hp, a.health.max, this.thresholds), x + 1, by + 1, fill);
      }
      const group = this.groups.groupOf(id);
      if (group >= 0 && group <= 9) this.put('ui.group_digit', `d${group}`, x, y + box.h + 1);
      this.pipSource.pips(a).forEach((pip, i) => this.put('ui.pip', pipAnim(pip), x + 2 + i * PIP_STEP, y + box.h - PIP_PX - 2));
    }
    for (let i = this.used; i < this.pool.length; i++) this.pool[i]!.visible = false;
    const g = this.band;
    g.clear();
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
