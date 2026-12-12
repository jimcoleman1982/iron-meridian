/**
 * Terrain drawn into chunk render textures of 16 x 16 cells (research/04
 * section 9). Each chunk is drawn once, then shown as a single sprite. A
 * change to a cell marks its chunk dirty through `invalidateCell`, and the
 * next `update` redraws only dirty chunks, visible ones first.
 *
 * Tiles (card 603). The layer starts with the flat placeholder tiles it is
 * given and, at the same time, loads the real terrain tiles for the map's
 * theater (`loadTerrainAtlas`); when they arrive every chunk is redrawn
 * with them through the autotiler in ./tileset.ts. If they never load the
 * placeholders stay. With real tiles:
 *
 * - A cell's tile depends on its 8 neighbors, so a changed cell dirties the
 *   chunks of its whole 3 x 3 neighborhood.
 * - Trees are taller than a cell (they overhang the cell to the north, and
 *   12 px east for shadows), so each chunk also draws the tall sprites of
 *   the ring of cells around it, clipped by its texture. Walls are not
 *   drawn here since card 607: the actor layer draws them from the sim's
 *   overlay layer, so damage and destruction show at once.
 * - Water, shore, river and ford tiles animate: every ANIM_FRAME_MS the
 *   visible chunks that hold one are redrawn with the next frame.
 */
import { Container, RenderTexture, Sprite, type Renderer } from 'pixi.js';
import { CELL_PX } from '../core/fixed';
import type { GameMap } from '../sim/map/types';
import { loadTerrainAtlas, type SpriteAtlas, type TileAtlas } from './atlas';
import { chunkCells, chunkGrid, chunkOfCell, visibleChunks, type ChunkGrid } from './chunks';
import { displayLand } from './placeholderTiles';
import { animFrameAt, cellTiles, tallAt, type TallRef, type TileRef } from './tileset';

/** Most off-screen dirty chunks redrawn in one frame. Visible ones always redraw. */
const OFFSCREEN_REDRAW_BUDGET = 2;
/** Shadows are opaque black in the sheets; drawn at this alpha. */
const SHADOW_ALPHA = 0.45;

interface Chunk {
  texture: RenderTexture;
  sprite: Sprite;
  dirty: boolean;
  /** Holds animated tiles (redrawn on every water frame while visible). */
  animated: boolean;
}

export interface TerrainStats {
  total: number;
  visible: number;
  /** Chunk redraws since the layer was built. */
  redraws: number;
  /** True once the real tiles replaced the placeholders. */
  tiled: boolean;
}

export class TerrainLayer {
  readonly container = new Container();
  readonly grid: ChunkGrid;
  private readonly chunks: Chunk[] = [];
  private readonly scratch = new Container();
  private readonly pool: Sprite[] = [];
  private used = 0;
  private redraws = 0;
  private visibleCount = 0;
  private tiles: SpriteAtlas | null = null;
  private animFrame = 0;
  private destroyed = false;

  constructor(
    private readonly renderer: Renderer,
    private readonly map: GameMap,
    private readonly atlas: TileAtlas,
    /** Where the real tiles come from; null keeps the placeholders (tests). */
    tiles: Promise<SpriteAtlas | null> | null = loadTerrainAtlas(map.theater, import.meta.env.BASE_URL),
  ) {
    this.grid = chunkGrid(map.w, map.h);
    for (let i = 0; i < this.grid.count; i++) {
      const cells = chunkCells(i, this.grid, map.w, map.h);
      const texture = RenderTexture.create({ width: cells.w * CELL_PX, height: cells.h * CELL_PX, scaleMode: 'nearest' });
      const sprite = new Sprite(texture);
      sprite.position.set(cells.x * CELL_PX, cells.y * CELL_PX);
      sprite.visible = false;
      this.container.addChild(sprite);
      this.chunks.push({ texture, sprite, dirty: true, animated: false });
    }
    void tiles?.then((t) => {
      if (t && !this.destroyed) this.useTiles(t);
    });
  }

  /** Switches to real tiles and redraws everything. */
  useTiles(tiles: SpriteAtlas): void {
    this.tiles = tiles;
    this.invalidateAll();
  }

  /**
   * Marks cell (x, y) changed. Later cards call this on bridge falls,
   * craters, ore changes and tree deaths. Neighbors' tiles depend on the
   * cell too, so the chunks of the 3 x 3 neighborhood are marked.
   */
  invalidateCell(x: number, y: number): void {
    if (x < 0 || y < 0 || x >= this.map.w || y >= this.map.h) return;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= this.map.w || ny >= this.map.h) continue;
        const chunk = this.chunks[chunkOfCell(nx, ny, this.grid)];
        if (chunk) chunk.dirty = true;
      }
    }
  }

  invalidateAll(): void {
    for (const c of this.chunks) c.dirty = true;
  }

  /** Culls to the view (world pixels) and redraws dirty chunks. */
  update(viewX: number, viewY: number, viewW: number, viewH: number): void {
    const { c0, r0, c1, r1 } = visibleChunks(viewX, viewY, viewW, viewH, this.grid);
    const frame = animFrameAt(performance.now());
    const stepped = this.tiles !== null && frame !== this.animFrame;
    this.animFrame = frame;
    let visible = 0;
    let offscreenBudget = OFFSCREEN_REDRAW_BUDGET;
    for (let i = 0; i < this.chunks.length; i++) {
      const chunk = this.chunks[i]!;
      const cx = i % this.grid.cols;
      const cy = Math.floor(i / this.grid.cols);
      const inView = cx >= c0 && cx <= c1 && cy >= r0 && cy <= r1;
      chunk.sprite.visible = inView;
      if (inView) visible++;
      if (stepped && inView && chunk.animated) chunk.dirty = true;
      if (chunk.dirty && (inView || offscreenBudget > 0)) {
        if (!inView) offscreenBudget--;
        this.drawChunk(i);
      }
    }
    this.visibleCount = visible;
  }

  stats(): TerrainStats {
    return { total: this.chunks.length, visible: this.visibleCount, redraws: this.redraws, tiled: this.tiles !== null };
  }

  destroy(): void {
    this.destroyed = true;
    for (const c of this.chunks) c.texture.destroy(true);
    this.scratch.destroy({ children: true });
    this.container.destroy({ children: true });
  }

  /** Next pooled sprite, in draw order. */
  private take(): Sprite {
    let s = this.pool[this.used];
    if (!s) {
      s = new Sprite();
      this.pool.push(s);
      this.scratch.addChild(s);
    }
    s.visible = true;
    s.alpha = 1;
    this.used++;
    return s;
  }

  private drawChunk(index: number): void {
    const chunk = this.chunks[index]!;
    const cells = chunkCells(index, this.grid, this.map.w, this.map.h);
    this.used = 0;
    chunk.animated = this.tiles ? this.drawTiled(cells) : (this.drawPlaceholder(cells), false);
    for (let i = this.used; i < this.pool.length; i++) this.pool[i]!.visible = false;
    this.renderer.render({ container: this.scratch, target: chunk.texture, clear: true });
    chunk.dirty = false;
    this.redraws++;
  }

  private drawPlaceholder(cells: { x: number; y: number; w: number; h: number }): void {
    const { map, atlas } = this;
    for (let cy = 0; cy < cells.h; cy++) {
      for (let cx = 0; cx < cells.w; cx++) {
        const cell = (cells.y + cy) * map.w + cells.x + cx;
        const code = displayLand(map.land[cell] ?? 0, map.baseLand[cell] ?? 0);
        const base = this.take();
        base.texture = atlas.land[code] ?? atlas.land[0]!;
        base.position.set(cx * CELL_PX, cy * CELL_PX);
        const res = atlas.resource(map.resType[cell] ?? 0, map.resStage[cell] ?? 0);
        if (res) {
          const overlay = this.take();
          overlay.texture = res;
          overlay.position.set(cx * CELL_PX, cy * CELL_PX);
        }
      }
    }
  }

  /** Draws ground, overlays, then tall sprites; returns whether anything animates. */
  private drawTiled(cells: { x: number; y: number; w: number; h: number }): boolean {
    const tiles = this.tiles!;
    const { map } = this;
    let animated = false;
    const put = (id: string, step: number, px: number, py: number, alpha = 1): boolean => {
      const f = tiles.getFrame(id, 'idle', 0, step);
      if (!f) return false;
      const s = this.take();
      s.texture = f.texture;
      s.position.set(px + f.dx, py + f.dy);
      s.alpha = alpha;
      return true;
    };
    const tile = (t: TileRef, px: number, py: number): void => {
      if (t.animated) animated = true;
      put(t.id, t.animated ? this.animFrame : t.step, px, py);
    };
    for (let cy = 0; cy < cells.h; cy++) {
      for (let cx = 0; cx < cells.w; cx++) {
        const ct = cellTiles(map, cells.x + cx, cells.y + cy);
        tile(ct.base, cx * CELL_PX, cy * CELL_PX);
        for (const o of ct.overlays) tile(o, cx * CELL_PX, cy * CELL_PX);
      }
    }
    // Tall sprites from this chunk and the ring around it, by row, shadows first.
    const resolve = (ids: string[]): string | null => ids.find((id) => tiles.has(id)) ?? null;
    const tall: TallRef[] = [];
    const y0 = Math.max(0, cells.y - 1);
    const y1 = Math.min(map.h - 1, cells.y + cells.h);
    const x0 = Math.max(0, cells.x - 1);
    const x1 = Math.min(map.w - 1, cells.x + cells.w);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) for (const t of tallAt(map, x, y, resolve)) if (t.kind !== 'wall') tall.push(t);
    for (const t of tall) if (t.shadow) put(t.shadow, t.step, (t.x - cells.x) * CELL_PX, (t.y - cells.y) * CELL_PX, SHADOW_ALPHA);
    for (const t of tall) put(t.id, t.step, (t.x - cells.x) * CELL_PX, (t.y - cells.y) * CELL_PX);
    return animated;
  }
}
