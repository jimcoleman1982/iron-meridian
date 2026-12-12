/**
 * Terrain drawn into chunk render textures of 16 x 16 cells (research/04
 * section 9). Each chunk is drawn once, then shown as a single sprite. A
 * change to a cell marks its chunk dirty through `invalidateCell`, and the
 * next `update` redraws only dirty chunks, visible ones first.
 */
import { Container, RenderTexture, Sprite, type Renderer } from 'pixi.js';
import { CELL_PX } from '../core/fixed';
import type { GameMap } from '../sim/map/types';
import type { TileAtlas } from './atlas';
import { CHUNK_CELLS, chunkCells, chunkGrid, chunkOfCell, visibleChunks, type ChunkGrid } from './chunks';
import { displayLand } from './placeholderTiles';

/** Most off-screen dirty chunks redrawn in one frame. Visible ones always redraw. */
const OFFSCREEN_REDRAW_BUDGET = 2;

interface Chunk {
  texture: RenderTexture;
  sprite: Sprite;
  dirty: boolean;
}

export interface TerrainStats {
  total: number;
  visible: number;
  /** Chunk redraws since the layer was built. */
  redraws: number;
}

export class TerrainLayer {
  readonly container = new Container();
  readonly grid: ChunkGrid;
  private readonly chunks: Chunk[] = [];
  private readonly scratch = new Container();
  private readonly baseSprites: Sprite[] = [];
  private readonly overlaySprites: Sprite[] = [];
  private redraws = 0;
  private visibleCount = 0;

  constructor(
    private readonly renderer: Renderer,
    private readonly map: GameMap,
    private readonly atlas: TileAtlas,
  ) {
    this.grid = chunkGrid(map.w, map.h);
    for (let i = 0; i < this.grid.count; i++) {
      const cells = chunkCells(i, this.grid, map.w, map.h);
      const texture = RenderTexture.create({ width: cells.w * CELL_PX, height: cells.h * CELL_PX, scaleMode: 'nearest' });
      const sprite = new Sprite(texture);
      sprite.position.set(cells.x * CELL_PX, cells.y * CELL_PX);
      sprite.visible = false;
      this.container.addChild(sprite);
      this.chunks.push({ texture, sprite, dirty: true });
    }
    const perChunk = CHUNK_CELLS * CHUNK_CELLS;
    for (let i = 0; i < perChunk; i++) {
      const base = new Sprite();
      const overlay = new Sprite();
      this.baseSprites.push(base);
      this.overlaySprites.push(overlay);
      this.scratch.addChild(base);
    }
    for (const o of this.overlaySprites) this.scratch.addChild(o);
  }

  /** Marks the chunk holding cell (x, y) for redraw. Later cards call this on bridge falls, craters and ore changes. */
  invalidateCell(x: number, y: number): void {
    if (x < 0 || y < 0 || x >= this.map.w || y >= this.map.h) return;
    const chunk = this.chunks[chunkOfCell(x, y, this.grid)];
    if (chunk) chunk.dirty = true;
  }

  invalidateAll(): void {
    for (const c of this.chunks) c.dirty = true;
  }

  /** Culls to the view (world pixels) and redraws dirty chunks. */
  update(viewX: number, viewY: number, viewW: number, viewH: number): void {
    const { c0, r0, c1, r1 } = visibleChunks(viewX, viewY, viewW, viewH, this.grid);
    let visible = 0;
    let offscreenBudget = OFFSCREEN_REDRAW_BUDGET;
    for (let i = 0; i < this.chunks.length; i++) {
      const chunk = this.chunks[i]!;
      const cx = i % this.grid.cols;
      const cy = Math.floor(i / this.grid.cols);
      const inView = cx >= c0 && cx <= c1 && cy >= r0 && cy <= r1;
      chunk.sprite.visible = inView;
      if (inView) visible++;
      if (chunk.dirty && (inView || offscreenBudget > 0)) {
        if (!inView) offscreenBudget--;
        this.drawChunk(i);
      }
    }
    this.visibleCount = visible;
  }

  stats(): TerrainStats {
    return { total: this.chunks.length, visible: this.visibleCount, redraws: this.redraws };
  }

  destroy(): void {
    for (const c of this.chunks) c.texture.destroy(true);
    this.scratch.destroy({ children: true });
    this.container.destroy({ children: true });
  }

  private drawChunk(index: number): void {
    const chunk = this.chunks[index]!;
    const cells = chunkCells(index, this.grid, this.map.w, this.map.h);
    const { map, atlas } = this;
    let used = 0;
    for (let cy = 0; cy < cells.h; cy++) {
      for (let cx = 0; cx < cells.w; cx++) {
        const cell = (cells.y + cy) * map.w + cells.x + cx;
        const code = displayLand(map.land[cell] ?? 0, map.baseLand[cell] ?? 0);
        const base = this.baseSprites[used]!;
        const overlay = this.overlaySprites[used]!;
        used++;
        base.texture = atlas.land[code] ?? atlas.land[0]!;
        base.position.set(cx * CELL_PX, cy * CELL_PX);
        base.visible = true;
        const res = atlas.resource(map.resType[cell] ?? 0, map.resStage[cell] ?? 0);
        overlay.visible = res !== null;
        if (res) {
          overlay.texture = res;
          overlay.position.set(cx * CELL_PX, cy * CELL_PX);
        }
      }
    }
    for (let i = used; i < this.baseSprites.length; i++) {
      this.baseSprites[i]!.visible = false;
      this.overlaySprites[i]!.visible = false;
    }
    this.renderer.render({ container: this.scratch, target: chunk.texture, clear: true });
    chunk.dirty = false;
    this.redraws++;
  }
}
