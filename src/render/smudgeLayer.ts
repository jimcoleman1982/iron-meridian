/**
 * The smudge layer (card 401): what lies on the ground over the terrain and
 * under the actors, read every frame from the sim's smudge layer for the
 * cells in view. Render side only.
 *
 * - Bib (SMUDGE.bib): the concrete apron in front of a building. No bib art
 *   exists in the atlas yet, so it is drawn in code: a gray slab with a dark
 *   rim, the rim left open toward a neighboring bib cell so a row of bibs
 *   reads as one apron, and a seam between cells.
 * - Crater and scorch (card 304): the theater's crater and scorch tiles
 *   from the terrain sheet (`terrain.<theater>.crater.<n>`), the variant
 *   from smudgeLevel. Until the tiles load, dark code-drawn marks.
 */
import { Container, Graphics, Sprite } from 'pixi.js';
import { CELL_PX } from '../core/fixed';
import { SMUDGE } from '../sim/map/cells';
import type { WorldState } from '../sim/types';
import { loadTerrainAtlas, type SpriteAtlas } from './atlas';

const BIB_FILL = 0x7c7a72;
const BIB_RIM = 0x4a4842;
const BIB_SEAM = 0x6a6862;
const CRATER_FILL = 0x2a241c;
const SCORCH_FILL = 0x141210;

/** Sprite id for a crater or scorch smudge, or null for anything else. */
export function smudgeSpriteId(theater: string, code: number, level: number, variants = 4): string | null {
  if (code === SMUDGE.crater) return `terrain.${theater}.crater.${level % variants}`;
  if (code === SMUDGE.scorch) return `terrain.${theater}.scorch.${level % variants}`;
  return null;
}

/** Which rim edges of a bib cell to draw: open toward a neighboring bib cell. */
export function bibEdges(state: Pick<WorldState, 'smudge' | 'map'>, x: number, y: number): { left: boolean; right: boolean; top: boolean; bottom: boolean } {
  const { w, h } = state.map;
  const bibAt = (cx: number, cy: number): boolean => cx >= 0 && cy >= 0 && cx < w && cy < h && state.smudge[cy * w + cx] === SMUDGE.bib;
  return { left: !bibAt(x - 1, y), right: !bibAt(x + 1, y), top: !bibAt(x, y - 1), bottom: !bibAt(x, y + 1) };
}

export class SmudgeLayer {
  readonly container = new Container();
  private readonly g = new Graphics();
  private readonly marks = new Container();
  private readonly pool: Sprite[] = [];
  private tiles: SpriteAtlas | null = null;
  private destroyed = false;
  private shown = 0;

  /** Crater and scorch sprites drawn in the last frame. */
  get spriteCount(): number {
    return this.shown;
  }

  constructor(
    private readonly state: WorldState,
    /** Where the crater and scorch tiles come from; null keeps the code marks (tests). */
    tiles: Promise<SpriteAtlas | null> | null = loadTerrainAtlas(state.map.theater, import.meta.env.BASE_URL),
  ) {
    this.container.addChild(this.g, this.marks);
    void tiles?.then((t) => {
      if (!this.destroyed) this.tiles = t;
    });
  }

  /** Redraws the smudges of the cells in a view rectangle (world pixels). */
  update(viewX: number, viewY: number, viewW: number, viewH: number): void {
    const { state } = this;
    const map = state.map;
    const g = this.g;
    g.clear();
    let used = 0;
    const x0 = Math.max(0, Math.floor(viewX / CELL_PX));
    const y0 = Math.max(0, Math.floor(viewY / CELL_PX));
    const x1 = Math.min(map.w - 1, Math.floor((viewX + viewW) / CELL_PX));
    const y1 = Math.min(map.h - 1, Math.floor((viewY + viewH) / CELL_PX));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const c = y * map.w + x;
        const code = state.smudge[c] ?? SMUDGE.none;
        if (code === SMUDGE.none) continue;
        const px = x * CELL_PX;
        const py = y * CELL_PX;
        if (code === SMUDGE.bib) {
          this.drawBib(px, py, bibEdges(state, x, y));
          continue;
        }
        const id = smudgeSpriteId(map.theater, code, state.smudgeLevel[c] ?? 0);
        const frame = id && this.tiles?.has(id) ? this.tiles.getFrame(id, 'idle', 0, 0) : null;
        if (frame) {
          let s = this.pool[used];
          if (!s) {
            s = new Sprite();
            this.pool.push(s);
            this.marks.addChild(s);
          }
          s.texture = frame.texture;
          s.position.set(px + frame.dx, py + frame.dy);
          s.visible = true;
          used++;
        } else {
          const r = code === SMUDGE.crater ? 7 : 9;
          g.circle(px + CELL_PX / 2, py + CELL_PX / 2, r).fill({ color: code === SMUDGE.crater ? CRATER_FILL : SCORCH_FILL, alpha: 0.7 });
        }
      }
    }
    for (let i = used; i < this.pool.length; i++) this.pool[i]!.visible = false;
    this.shown = used;
  }

  private drawBib(px: number, py: number, e: { left: boolean; right: boolean; top: boolean; bottom: boolean }): void {
    const g = this.g;
    g.rect(px, py, CELL_PX, CELL_PX).fill(BIB_FILL);
    // Slab seams: a line down the right of each cell and across its middle.
    g.rect(px + CELL_PX - 1, py + 2, 1, CELL_PX - 4).fill(BIB_SEAM);
    g.rect(px + 2, py + (CELL_PX >> 1), CELL_PX - 4, 1).fill(BIB_SEAM);
    if (e.top) g.rect(px, py, CELL_PX, 1).fill(BIB_RIM);
    if (e.bottom) g.rect(px, py + CELL_PX - 2, CELL_PX, 2).fill(BIB_RIM);
    if (e.left) g.rect(px, py, 2, CELL_PX).fill(BIB_RIM);
    if (e.right) g.rect(px + CELL_PX - 2, py, 2, CELL_PX).fill(BIB_RIM);
  }

  destroy(): void {
    this.destroyed = true;
    this.container.destroy({ children: true });
  }
}
