/**
 * The shroud drawing routine (card 607, research/07 section 4). The sim's
 * per-player `revealed` bit layer arrives with card 501; until then the
 * layer is given no source and treats every cell as revealed, so it draws
 * nothing. The routine is ready for the real layer:
 *
 * 1. Auto-reveal (research/07, "How the shroud edge is drawn"): a display
 *    copy of the revealed layer is fixed up so no cell needs an edge shape
 *    the art cannot show well. A shrouded cell with revealed cells on two
 *    opposite sides (north and south, or east and west) is opened, and a
 *    revealed cell with shroud on two opposite sides opens those two
 *    neighbors, repeated until nothing changes (at most AUTO_REVEAL_PASSES).
 *    Off the grid counts like the cell itself, so map edges never trigger it.
 *    This only changes what is drawn; the sim's layer is never written.
 * 2. Each display-revealed cell takes the 8-neighbor mask of its revealed
 *    neighbors (N 1, NE 2, E 4, SE 8, S 16, SW 32, W 64, NW 128; off the
 *    grid counts as revealed), reduced so a diagonal counts only when both
 *    cardinals beside it are revealed (`reduceBlob`). 255 draws nothing
 *    (`shroud.clear`), any other mask draws `shroud.<mask>`; a shrouded
 *    cell draws `shroud.solid`. The 47 reduced masks are exactly the 47
 *    edge sprites of card 605.
 *
 * The per-cell sprite choice is cached and recomputed only when
 * `invalidate()` is called (card 501 calls it when reveal changes); each
 * frame draws the cached choice for the cells in view from a sprite pool.
 */
import { Container, Sprite } from 'pixi.js';
import { CELL_PX } from '../core/fixed';
import type { SpriteAtlas } from './atlas';
import { NEIGHBORS, reduceBlob } from './tileset';

/** Most fix-up passes over the grid; real reveals (unions of sight discs) settle in one or two. */
export const AUTO_REVEAL_PASSES = 4;

/** Cached choice per cell: draw nothing. */
export const SHROUD_CLEAR = -1;
/** Cached choice per cell: the solid black cell. */
export const SHROUD_SOLID = -2;

/**
 * 8-neighbor mask of revealed neighbors of (x, y), bits clockwise from
 * north. Cells off the grid count as revealed so map edges draw no border.
 */
export function revealedMask(revealed: ArrayLike<number>, w: number, h: number, x: number, y: number): number {
  let m = 0;
  for (let i = 0; i < 8; i++) {
    const [dx, dy] = NEIGHBORS[i]!;
    const nx = x + dx;
    const ny = y + dy;
    if (nx < 0 || ny < 0 || nx >= w || ny >= h || revealed[ny * w + nx]) m |= 1 << i;
  }
  return m;
}

/** The reduced edge mask a revealed cell draws, 255 for no edge. */
export function shroudEdgeMask(revealed: ArrayLike<number>, w: number, h: number, x: number, y: number): number {
  return reduceBlob(revealedMask(revealed, w, h, x, y));
}

/** Atlas sprite id for a cached cell choice, or null for nothing to draw. */
export function shroudSpriteId(choice: number): string | null {
  if (choice === SHROUD_CLEAR || choice === 255) return null;
  if (choice === SHROUD_SOLID) return 'shroud.solid';
  return `shroud.${choice}`;
}

/** The cached choice for one cell of a display layer. */
export function shroudChoice(display: ArrayLike<number>, w: number, h: number, x: number, y: number): number {
  if (!display[y * w + x]) return SHROUD_SOLID;
  const m = shroudEdgeMask(display, w, h, x, y);
  return m === 255 ? SHROUD_CLEAR : m;
}

/**
 * The display copy of a revealed layer with the auto-reveal fix-ups applied
 * (see the file header). Pure: `revealed` is not changed.
 */
export function autoReveal(revealed: ArrayLike<number>, w: number, h: number, passes = AUTO_REVEAL_PASSES): Uint8Array {
  const out = new Uint8Array(w * h);
  for (let i = 0; i < out.length; i++) out[i] = revealed[i] ? 1 : 0;
  // Off the grid counts like the cell itself, so the map edge never makes a shape illegal.
  const open = (x: number, y: number, self: boolean): boolean => (x < 0 || y < 0 || x >= w || y >= h ? self : out[y * w + x] === 1);
  const reveal = (x: number, y: number): boolean => {
    if (x < 0 || y < 0 || x >= w || y >= h || out[y * w + x] === 1) return false;
    out[y * w + x] = 1;
    return true;
  };
  for (let pass = 0; pass < passes; pass++) {
    let changed = false;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const self = out[y * w + x] === 1;
        const n = open(x, y - 1, self);
        const s = open(x, y + 1, self);
        const e = open(x + 1, y, self);
        const wv = open(x - 1, y, self);
        if (!self) {
          // A one-cell sliver or hole of shroud between revealed cells.
          if ((n && s) || (e && wv)) changed = reveal(x, y) || changed;
          continue;
        }
        // A revealed cell pinched between shroud on opposite sides.
        if (!n && !s) {
          const a = reveal(x, y - 1);
          const b = reveal(x, y + 1);
          changed = a || b || changed;
        }
        if (!e && !wv) {
          const a = reveal(x + 1, y);
          const b = reveal(x - 1, y);
          changed = a || b || changed;
        }
      }
    }
    if (!changed) break;
  }
  return out;
}

/** True when some display-revealed cell is pinched between shroud on opposite cardinal sides, or some shroud cell between revealed ones. */
export function hasIllegalShapes(display: ArrayLike<number>, w: number, h: number): boolean {
  const open = (x: number, y: number, self: boolean): boolean => (x < 0 || y < 0 || x >= w || y >= h ? self : display[y * w + x] === 1);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const self = display[y * w + x] === 1;
      const n = open(x, y - 1, self);
      const s = open(x, y + 1, self);
      const e = open(x + 1, y, self);
      const wv = open(x - 1, y, self);
      if (self) {
        if ((!n && !s) || (!e && !wv)) return true;
      } else if ((n && s) || (e && wv)) return true;
    }
  }
  return false;
}

/** Where the revealed layer comes from: null (or a null result) means everything is revealed. */
export type RevealSource = () => ArrayLike<number> | null;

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

  /** Recomputes the cached cell choices from the source (call when the revealed layer changes). */
  invalidate(): void {
    const revealed = this.source?.() ?? null;
    if (!revealed) {
      this.choices = null;
      return;
    }
    const display = autoReveal(revealed, this.w, this.h);
    const choices = new Int16Array(this.w * this.h);
    for (let y = 0; y < this.h; y++) for (let x = 0; x < this.w; x++) choices[y * this.w + x] = shroudChoice(display, this.w, this.h, x, y);
    this.choices = choices;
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
