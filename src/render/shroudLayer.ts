/**
 * The shroud drawing routine (card 607, research/07 section 4), fed by the
 * sim's per-player revealed bits since card 501.
 *
 * The source is the sim's `revealed` layer and the local player's bit. The
 * sim already applies the auto-reveal (src/sim/map/visibility.ts), so every
 * pattern this layer meets has an edge sprite. Each revealed cell takes the
 * 8-neighbor mask of its revealed neighbors (N 1, NE 2, E 4, SE 8, S 16,
 * SW 32, W 64, NW 128; off the grid counts as revealed), reduced so a
 * diagonal counts only when both cardinals beside it are revealed
 * (`reduceBlob`). 255 draws nothing (`shroud.clear`), any other mask draws
 * `shroud.<mask>`; a shrouded cell draws `shroud.solid`. The 47 reduced
 * masks are exactly the 47 edge sprites of card 605.
 *
 * The per-cell sprite choice is cached. `invalidate()` recomputes it all
 * (a new world, a load); `invalidateCells()` recomputes only the cells a
 * cellRevealed or cellShrouded event lists and their eight neighbors. Each
 * frame draws the cached choice for the cells in view from a sprite pool.
 */
import { Container, Sprite } from 'pixi.js';
import { CELL_PX } from '../core/fixed';
import type { SpriteAtlas } from './atlas';
import { NEIGHBORS, reduceBlob } from './tileset';

/** Cached choice per cell: draw nothing. */
export const SHROUD_CLEAR = -1;
/** Cached choice per cell: the solid black cell. */
export const SHROUD_SOLID = -2;

/** Any set bit counts as revealed: for plain 0 and 1 layers. */
export const ANY_BIT = 0xff;

/**
 * 8-neighbor mask of revealed neighbors of (x, y), bits clockwise from
 * north. A cell is revealed when it has `bit` set (the local player's bit
 * of the sim's layer). Cells off the grid count as revealed so map edges
 * draw no border.
 */
export function revealedMask(revealed: ArrayLike<number>, w: number, h: number, x: number, y: number, bit = ANY_BIT): number {
  let m = 0;
  for (let i = 0; i < 8; i++) {
    const [dx, dy] = NEIGHBORS[i]!;
    const nx = x + dx;
    const ny = y + dy;
    if (nx < 0 || ny < 0 || nx >= w || ny >= h || (revealed[ny * w + nx]! & bit) !== 0) m |= 1 << i;
  }
  return m;
}

/** The reduced edge mask a revealed cell draws, 255 for no edge. */
export function shroudEdgeMask(revealed: ArrayLike<number>, w: number, h: number, x: number, y: number, bit = ANY_BIT): number {
  return reduceBlob(revealedMask(revealed, w, h, x, y, bit));
}

/** Atlas sprite id for a cached cell choice, or null for nothing to draw. */
export function shroudSpriteId(choice: number): string | null {
  if (choice === SHROUD_CLEAR || choice === 255) return null;
  if (choice === SHROUD_SOLID) return 'shroud.solid';
  return `shroud.${choice}`;
}

/** The cached choice for one cell of a revealed layer. */
export function shroudChoice(revealed: ArrayLike<number>, w: number, h: number, x: number, y: number, bit = ANY_BIT): number {
  if ((revealed[y * w + x]! & bit) === 0) return SHROUD_SOLID;
  const m = shroudEdgeMask(revealed, w, h, x, y, bit);
  return m === 255 ? SHROUD_CLEAR : m;
}

/**
 * Where the revealed layer comes from: the sim's `revealed` bytes and the
 * local player's bit. Null (or a null result) means everything is revealed.
 */
export type RevealSource = () => { readonly cells: ArrayLike<number>; readonly bit: number } | null;

export class ShroudLayer {
  readonly container = new Container();
  private readonly pool: Sprite[] = [];
  private choices: Int16Array | null = null;
  private used = 0;

  constructor(
    private readonly w: number,
    private readonly h: number,
    private readonly art: SpriteAtlas | null,
    private readonly source: RevealSource | null = null,
  ) {
    this.invalidate();
  }

  /** Recomputes every cached cell choice from the source (a new world or a load). */
  invalidate(): void {
    const src = this.source?.() ?? null;
    if (!src) {
      this.choices = null;
      return;
    }
    const choices = new Int16Array(this.w * this.h);
    for (let y = 0; y < this.h; y++) for (let x = 0; x < this.w; x++) choices[y * this.w + x] = shroudChoice(src.cells, this.w, this.h, x, y, src.bit);
    this.choices = choices;
  }

  /** Recomputes only the listed cells and their eight neighbors (a cellRevealed or cellShrouded batch). */
  invalidateCells(cells: readonly number[]): void {
    const src = this.source?.() ?? null;
    const choices = this.choices;
    if (!src || !choices) {
      this.invalidate();
      return;
    }
    const { w, h } = this;
    for (const c of cells) {
      const cx = c % w;
      const cy = (c - cx) / w;
      for (let y = cy - 1; y <= cy + 1; y++) {
        if (y < 0 || y >= h) continue;
        for (let x = cx - 1; x <= cx + 1; x++) {
          if (x < 0 || x >= w) continue;
          choices[y * w + x] = shroudChoice(src.cells, w, h, x, y, src.bit);
        }
      }
    }
  }

  /** The cached choice of a cell (tests), or SHROUD_CLEAR with no source. */
  choiceAt(x: number, y: number): number {
    return this.choices?.[y * this.w + x] ?? SHROUD_CLEAR;
  }

  /** Draws the shroud for the cells in a view rectangle (world pixels). */
  update(viewX: number, viewY: number, viewW: number, viewH: number): void {
    this.used = 0;
    const choices = this.choices;
    const art = this.art;
    if (choices && art) {
      const x0 = Math.max(0, Math.floor(viewX / CELL_PX));
      const y0 = Math.max(0, Math.floor(viewY / CELL_PX));
      const x1 = Math.min(this.w - 1, Math.floor((viewX + viewW) / CELL_PX));
      const y1 = Math.min(this.h - 1, Math.floor((viewY + viewH) / CELL_PX));
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const id = shroudSpriteId(choices[y * this.w + x]!);
          const f = id ? art.getFrame(id, 'idle', 0, 0) : null;
          if (!f) continue;
          let s = this.pool[this.used];
          if (!s) {
            s = new Sprite();
            this.pool.push(s);
            this.container.addChild(s);
          }
          s.texture = f.texture;
          s.position.set(x * CELL_PX + f.dx, y * CELL_PX + f.dy);
          s.visible = true;
          this.used++;
        }
      }
    }
    for (let i = this.used; i < this.pool.length; i++) this.pool[i]!.visible = false;
  }

  /** Sprites drawn in the last frame. */
  get spriteCount(): number {
    return this.used;
  }

  destroy(): void {
    this.container.destroy({ children: true });
  }
}
