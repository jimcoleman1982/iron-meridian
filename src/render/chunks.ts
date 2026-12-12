/**
 * Terrain chunk index math (research/04 section 9). The map is cut into
 * squares of 16 x 16 cells; each square is drawn once into its own render
 * texture and only redrawn when one of its cells changes. Pure functions so
 * the tests can run without a GPU.
 */
import { CELL_PX } from '../core/fixed';

export const CHUNK_CELLS = 16;
export const CHUNK_PX = CHUNK_CELLS * CELL_PX;

export interface ChunkGrid {
  cols: number;
  rows: number;
  count: number;
}

export interface CellRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function chunkGrid(mapW: number, mapH: number): ChunkGrid {
  const cols = Math.ceil(mapW / CHUNK_CELLS);
  const rows = Math.ceil(mapH / CHUNK_CELLS);
  return { cols, rows, count: cols * rows };
}

/** Chunk that holds cell (x, y), row-major. */
export function chunkOfCell(x: number, y: number, grid: ChunkGrid): number {
  return Math.floor(y / CHUNK_CELLS) * grid.cols + Math.floor(x / CHUNK_CELLS);
}

/** Cells a chunk covers; edge chunks are clipped to the map. */
export function chunkCells(index: number, grid: ChunkGrid, mapW: number, mapH: number): CellRect {
  const cx = index % grid.cols;
  const cy = Math.floor(index / grid.cols);
  const x = cx * CHUNK_CELLS;
  const y = cy * CHUNK_CELLS;
  return { x, y, w: Math.min(CHUNK_CELLS, mapW - x), h: Math.min(CHUNK_CELLS, mapH - y) };
}

/**
 * Chunks that a view rectangle in world pixels touches, as an inclusive
 * column and row range clamped to the grid. Empty (c1 < c0) when the view
 * misses the map.
 */
export function visibleChunks(
  viewX: number,
  viewY: number,
  viewW: number,
  viewH: number,
  grid: ChunkGrid,
): { c0: number; r0: number; c1: number; r1: number } {
  const c0 = Math.max(0, Math.floor(viewX / CHUNK_PX));
  const r0 = Math.max(0, Math.floor(viewY / CHUNK_PX));
  const c1 = Math.min(grid.cols - 1, Math.floor((viewX + viewW - 1) / CHUNK_PX));
  const r1 = Math.min(grid.rows - 1, Math.floor((viewY + viewH - 1) / CHUNK_PX));
  return { c0, r0, c1, r1 };
}
