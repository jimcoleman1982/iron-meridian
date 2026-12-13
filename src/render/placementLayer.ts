/**
 * The placement ghost (card 401, research/06 section 3.2): while a
 * structure is being placed, every cell of its placement footprint (bib row
 * included) is drawn as a hatched cell, green where it may be built on and
 * red where it may not; every cell is red when the spot fails the base
 * check. No image of the building is drawn, as in the original. Render
 * side only: reads the placement verdict, changes nothing.
 *
 * Card 607: the hatch cells come from the HUD sprites (`ui.placement_ok`,
 * a white hatch, and `ui.placement_blocked`, a red one, card 605); the
 * code-drawn hatch below is used only if the atlas failed to load.
 */
import { Container, Sprite, Texture } from 'pixi.js';
import type { SpriteAtlas } from './atlas';
import { CELL_PX } from '../core/fixed';
import type { PlayerId } from '../core/ids';
import type { Rules } from '../sim/rules/load';
import type { PlaceCell } from '../sim/systems/structures';
import type { WorldState } from '../sim/types';

export const GHOST_OK = 0x30e040;
export const GHOST_BLOCKED = 0xe03020;
/** Pixels between hatch lines. */
export const HATCH_STEP = 4;

/** A placement verdict as the ghost reads it: the sim's PlaceResult, or the shroud-aware one of src/input/placement.ts (card 501). */
export interface GhostView {
  readonly near: boolean;
  readonly cells: readonly (Pick<PlaceCell, 'x' | 'y'> & { readonly verdict: string })[];
}

/** Where the ghost comes from: the placement mode in src/input/placement.ts fits. */
export interface GhostSource {
  readonly active: boolean;
  view(state: WorldState, rules: Rules, player: PlayerId): GhostView | null;
}

/** The cells to draw and their colors, from a placement verdict. */
export function ghostCells(result: GhostView): { x: number; y: number; color: number }[] {
  return result.cells.map((c) => ({ x: c.x, y: c.y, color: c.verdict === 'ok' && result.near ? GHOST_OK : GHOST_BLOCKED }));
}

/** Pixels lit in a hatched cell, relative to its top-left: diagonal lines every HATCH_STEP, plus the cell's outline. */
export function hatchPixels(): [number, number][] {
  const out: [number, number][] = [];
  for (let y = 0; y < CELL_PX; y++) {
    for (let x = 0; x < CELL_PX; x++) {
      const edge = x === 0 || y === 0 || x === CELL_PX - 1 || y === CELL_PX - 1;
      if (edge || (x + y) % HATCH_STEP === 0) out.push([x, y]);
    }
  }
  return out;
}

/** A hatched cell texture in one color, drawn once on a canvas (browser only). */
function hatchTexture(color: number): Texture {
  const canvas = document.createElement('canvas');
  canvas.width = CELL_PX;
  canvas.height = CELL_PX;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('no 2d canvas context for the placement ghost');
  ctx.fillStyle = `#${color.toString(16).padStart(6, '0')}`;
  for (const [x, y] of hatchPixels()) ctx.fillRect(x, y, 1, 1);
  const t = Texture.from(canvas);
  t.source.scaleMode = 'nearest';
  return t;
}

export class PlacementLayer {
  readonly container = new Container();
  source: GhostSource | null = null;
  private readonly pool: Sprite[] = [];
  private textures: { ok: Texture; blocked: Texture } | null = null;
  /** True when the textures are atlas frames (shared, never destroyed here). */
  private fromAtlas = false;

  constructor(
    private readonly state: WorldState,
    private readonly rules: Rules | null,
    private readonly player: PlayerId,
    private readonly art: SpriteAtlas | null = null,
  ) {}

  /** The hatch textures: the atlas pieces, else the code-drawn fallback. */
  private hatches(): { ok: Texture; blocked: Texture } {
    if (!this.textures) {
      const ok = this.art?.getFrame('ui.placement_ok', 'idle', 0, 0);
      const blocked = this.art?.getFrame('ui.placement_blocked', 'idle', 0, 0);
      this.fromAtlas = !!(ok && blocked);
      this.textures = ok && blocked ? { ok: ok.texture, blocked: blocked.texture } : { ok: hatchTexture(GHOST_OK), blocked: hatchTexture(GHOST_BLOCKED) };
    }
    return this.textures;
  }

  /** Sprites drawn in the last frame. */
  get spriteCount(): number {
    return this.pool.filter((s) => s.visible).length;
  }

  update(): void {
    let used = 0;
    const src = this.source;
    const result = src?.active && this.rules ? src.view(this.state, this.rules, this.player) : null;
    if (result) {
      const textures = this.hatches();
      for (const c of ghostCells(result)) {
        let s = this.pool[used];
        if (!s) {
          s = new Sprite();
          this.pool.push(s);
          this.container.addChild(s);
        }
        s.texture = c.color === GHOST_OK ? textures.ok : textures.blocked;
        s.position.set(c.x * CELL_PX, c.y * CELL_PX);
        s.visible = true;
        used++;
      }
    }
    for (let i = used; i < this.pool.length; i++) this.pool[i]!.visible = false;
  }

  destroy(): void {
    this.container.destroy({ children: true });
    if (!this.fromAtlas) {
      this.textures?.ok.destroy(true);
      this.textures?.blocked.destroy(true);
    }
  }
}
