/**
 * Actors in the tactical view (card 201): a placeholder 32-facing arrow per
 * unit, drawn in code into a small strip texture per owner color, until the
 * real sprite sheets arrive (Phase 6).
 *
 * Smooth motion: before each sim tick the layer records every actor's
 * position, and each display frame draws at prev + (current - prev) x alpha,
 * where alpha comes from the fixed-step loop. The sim is never touched; this
 * file only reads state.
 */
import { Container, Graphics, Rectangle, Sprite, Texture } from 'pixi.js';
import { CELL_PX, LEPTONS_PER_CELL, facingTo32 } from '../core/fixed';
import type { ActorId } from '../core/ids';
import type { WorldState } from '../sim/types';

export const ARROW_FRAMES = 32;
export const ARROW_SIZE = CELL_PX;

/** Pixel classes in an arrow frame. */
export const PX_EMPTY = 0;
export const PX_OUTLINE = 1;
export const PX_BODY = 2;
export const PX_NOSE = 3;

/** Arrow outline pointing north, in pixels from the frame center (y down). */
const ARROW_SHAPE: readonly [number, number][] = [
  [0, -10],
  [8, 8],
  [0, 4],
  [-8, 8],
];

function insidePolygon(x: number, y: number, poly: readonly [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]!;
    const [xj, yj] = poly[j]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * Rasterizes one arrow frame (frame 0 points north, frames turn clockwise in
 * 32 steps) into pixel classes, row-major ARROW_SIZE x ARROW_SIZE. Hard
 * edged: a pixel is in when its center is inside the rotated shape.
 */
export function arrowFrame(frame: number): Uint8Array {
  const out = new Uint8Array(ARROW_SIZE * ARROW_SIZE);
  const angle = (frame / ARROW_FRAMES) * Math.PI * 2;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const half = ARROW_SIZE / 2;
  const inside = (px: number, py: number): boolean => {
    if (px < 0 || py < 0 || px >= ARROW_SIZE || py >= ARROW_SIZE) return false;
    const x = px + 0.5 - half;
    const y = py + 0.5 - half;
    // Rotate back into the north-pointing shape's space.
    return insidePolygon(x * c + y * s, -x * s + y * c, ARROW_SHAPE);
  };
  for (let py = 0; py < ARROW_SIZE; py++) {
    for (let px = 0; px < ARROW_SIZE; px++) {
      if (!inside(px, py)) continue;
      const edge = !inside(px - 1, py) || !inside(px + 1, py) || !inside(px, py - 1) || !inside(px, py + 1);
      const x = px + 0.5 - half;
      const y = py + 0.5 - half;
      const along = -x * s + y * c; // shape-space y: negative toward the nose
      out[py * ARROW_SIZE + px] = edge ? PX_OUTLINE : along < -3 ? PX_NOSE : PX_BODY;
    }
  }
  return out;
}

/** Placeholder owner colors until the house palette (card 601) is wired in. */
const OWNER_COLORS: readonly number[] = [0x4a8ad8, 0xc8402c, 0x48a848, 0xd8b030];
const OUTLINE = 0x101010;

function shade(rgb: number, pct: number): [number, number, number] {
  const ch = (v: number) => Math.max(0, Math.min(255, Math.round((v * pct) / 100)));
  return [ch((rgb >> 16) & 0xff), ch((rgb >> 8) & 0xff), ch(rgb & 0xff)];
}

/** One strip texture of 32 frames for a color, split into frame textures. */
function buildArrowFrames(color: number): Texture[] {
  const canvas = document.createElement('canvas');
  canvas.width = ARROW_SIZE * ARROW_FRAMES;
  canvas.height = ARROW_SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('no 2d canvas context for the unit placeholder');
  const img = ctx.createImageData(canvas.width, canvas.height);
  const palette: Record<number, [number, number, number]> = {
    [PX_OUTLINE]: shade(OUTLINE, 100),
    [PX_BODY]: shade(color, 100),
    [PX_NOSE]: shade(color, 140),
  };
  for (let f = 0; f < ARROW_FRAMES; f++) {
    const px = arrowFrame(f);
    for (let i = 0; i < px.length; i++) {
      const rgb = palette[px[i]!];
      if (!rgb) continue;
      const x = f * ARROW_SIZE + (i % ARROW_SIZE);
      const y = Math.floor(i / ARROW_SIZE);
      const o = (y * canvas.width + x) * 4;
      img.data[o] = rgb[0];
      img.data[o + 1] = rgb[1];
      img.data[o + 2] = rgb[2];
      img.data[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const base = Texture.from(canvas);
  base.source.scaleMode = 'nearest';
  const frames: Texture[] = [];
  for (let f = 0; f < ARROW_FRAMES; f++) {
    frames.push(new Texture({ source: base.source, frame: new Rectangle(f * ARROW_SIZE, 0, ARROW_SIZE, ARROW_SIZE) }));
  }
  return frames;
}

/** Leptons to world logical pixels (floats are fine on the render side). */
const toPx = (l: number): number => (l * CELL_PX) / LEPTONS_PER_CELL;

export interface SelectionView {
  readonly ids: readonly ActorId[];
}

export interface ActorLayerStats {
  actors: number;
  drawn: number;
}

export class ActorLayer {
  readonly container = new Container();
  private readonly units = new Container();
  private readonly marks = new Graphics();
  private readonly framesByOwner: Texture[][] = [];
  private readonly sprites = new Map<ActorId, Sprite>();
  private readonly prev = new Map<ActorId, { x: number; y: number }>();
  private alpha = 1;
  private drawn = 0;

  constructor(
    private readonly state: WorldState,
    private readonly selection: SelectionView,
  ) {
    this.container.addChild(this.units, this.marks);
  }

  /** Records every actor's position; call right before each sim tick. */
  capture(): void {
    const seen = new Set<ActorId>();
    for (const a of this.state.actors) {
      if (!a.pos) continue;
      seen.add(a.id);
      const p = this.prev.get(a.id);
      if (p) {
        p.x = a.pos.x;
        p.y = a.pos.y;
      } else this.prev.set(a.id, { x: a.pos.x, y: a.pos.y });
    }
    for (const id of [...this.prev.keys()]) if (!seen.has(id)) this.prev.delete(id);
  }

  /** Blend between the last two ticks, 0..1, from the loop. */
  setAlpha(alpha: number): void {
    this.alpha = Math.max(0, Math.min(1, alpha));
  }

  /** Interpolated world pixel position of an actor, or null. */
  drawPosition(id: ActorId, x: number, y: number): { x: number; y: number } {
    const p = this.prev.get(id);
    const t = this.alpha;
    const lx = p ? p.x + (x - p.x) * t : x;
    const ly = p ? p.y + (y - p.y) * t : y;
    return { x: toPx(lx), y: toPx(ly) };
  }

  private frames(owner: number): Texture[] {
    const key = owner >= 0 && owner < OWNER_COLORS.length ? owner : OWNER_COLORS.length - 1;
    let f = this.framesByOwner[key];
    if (!f) {
      f = buildArrowFrames(OWNER_COLORS[key]!);
      this.framesByOwner[key] = f;
    }
    return f;
  }

  /** Places, culls and marks every actor for a view rectangle in world pixels. */
  update(viewX: number, viewY: number, viewW: number, viewH: number): void {
    const margin = CELL_PX;
    const live = new Set<ActorId>();
    const selected = new Set(this.selection.ids);
    this.marks.clear();
    let drawn = 0;
    for (const a of this.state.actors) {
      if (!a.pos) continue;
      live.add(a.id);
      let sprite = this.sprites.get(a.id);
      if (!sprite) {
        sprite = new Sprite();
        sprite.anchor.set(0.5);
        this.units.addChild(sprite);
        this.sprites.set(a.id, sprite);
      }
      const at = this.drawPosition(a.id, a.pos.x, a.pos.y);
      const visible = at.x > viewX - margin && at.y > viewY - margin && at.x < viewX + viewW + margin && at.y < viewY + viewH + margin;
      sprite.visible = visible;
      if (!visible) continue;
      drawn++;
      sprite.texture = this.frames(a.owner)[facingTo32(a.facing ?? 0)]!;
      sprite.position.set(Math.round(at.x), Math.round(at.y));
      if (selected.has(a.id)) this.drawBrackets(Math.round(at.x) - CELL_PX / 2, Math.round(at.y) - CELL_PX / 2);
    }
    for (const [id, sprite] of this.sprites) {
      if (live.has(id)) continue;
      sprite.destroy();
      this.sprites.delete(id);
    }
    this.drawn = drawn;
  }

  /** White corner brackets around a selected unit's cell-sized box. */
  private drawBrackets(x: number, y: number): void {
    const g = this.marks;
    const s = CELL_PX;
    const l = 5;
    for (const [cx, cy, dx, dy] of [
      [x, y, 1, 1],
      [x + s - 1, y, -1, 1],
      [x, y + s - 1, 1, -1],
      [x + s - 1, y + s - 1, -1, -1],
    ] as const) {
      g.rect(dx > 0 ? cx : cx - l + 1, cy, l, 1);
      g.rect(cx, dy > 0 ? cy : cy - l + 1, 1, l);
    }
    g.fill(0xffffff);
  }

  stats(): ActorLayerStats {
    return { actors: this.state.actors.length, drawn: this.drawn };
  }

  destroy(): void {
    this.container.destroy({ children: true });
    for (const frames of this.framesByOwner) frames?.[0]?.source.destroy();
  }
}
