/**
 * Placeholder tileset, generated in code at startup until the Phase 6 art
 * pipeline replaces it. One flat-color 24 x 24 tile per land code with a
 * 1 px darker edge, plus ore and gem overlays drawn as dots that grow with
 * the stage. Pure pixel math (RGBA bytes), so tests run without a GPU.
 */
import { CELL_PX } from '../core/fixed';
import { LAND, LAND_COUNT, LAND_IDS, MAX_STAGE, type LandId } from '../sim/map/types';

/** Flat color per land type, 0xRRGGBB. */
export const LAND_COLORS: Readonly<Record<LandId, number>> = {
  clear: 0x4f7a34,
  rough: 0x6b6a40,
  road: 0x8c7b58,
  ore: 0x5e7630,
  beach: 0xc9b57c,
  water: 0x23477f,
  rock: 0x58524c,
  wall: 0x8e8e88,
  river: 0x31599a,
  ford: 0x6a8cae,
  bridge: 0x7b5a36,
};

export const ORE_COLOR = 0xe2b236;
export const GEM_COLOR = 0x7fe3ff;

export interface Frame {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface TilesetImage {
  width: number;
  height: number;
  /** RGBA bytes, row-major, alpha 0 or 255 only (so straight and premultiplied agree). */
  pixels: Uint8Array;
  /** Indexed by land code. */
  land: Frame[];
  /** Indexed by stage. */
  ore: Frame[];
  gems: Frame[];
}

const COLUMNS = 8;

/** Edge shade: three quarters of each channel. */
export function darker(rgb: number): number {
  const r = (((rgb >> 16) & 0xff) * 3) >> 2;
  const g = (((rgb >> 8) & 0xff) * 3) >> 2;
  const b = ((rgb & 0xff) * 3) >> 2;
  return (r << 16) | (g << 8) | b;
}

/**
 * Dot spots inside a tile, in the order stages add them. Spread so a low
 * stage shows a few scattered dots and a full stage covers the tile.
 */
const DOT_SPOTS: readonly (readonly [number, number])[] = [
  [11, 11], [5, 5], [17, 16], [16, 5], [5, 17], [11, 3],
  [3, 11], [19, 10], [10, 19], [7, 12], [14, 8], [13, 14],
];

/** Dots shown for a stage: ore adds one per stage, gems add four. */
export function dotCount(kind: 'ore' | 'gems', stage: number): number {
  return Math.min(DOT_SPOTS.length, kind === 'ore' ? stage + 1 : 4 * (stage + 1));
}

/** Dot edge in pixels: 2 for the low half of the stages, 3 above. */
export function dotSize(kind: 'ore' | 'gems', stage: number): number {
  const max = kind === 'ore' ? MAX_STAGE.ore : MAX_STAGE.gems;
  return stage * 2 > max ? 3 : 2;
}

function frameAt(index: number): Frame {
  return { x: (index % COLUMNS) * CELL_PX, y: Math.floor(index / COLUMNS) * CELL_PX, w: CELL_PX, h: CELL_PX };
}

export function buildPlaceholderTileset(): TilesetImage {
  const landFrames: Frame[] = [];
  const oreFrames: Frame[] = [];
  const gemFrames: Frame[] = [];
  let next = 0;
  for (let code = 0; code < LAND_COUNT; code++) landFrames.push(frameAt(next++));
  for (let s = 0; s <= MAX_STAGE.ore; s++) oreFrames.push(frameAt(next++));
  for (let s = 0; s <= MAX_STAGE.gems; s++) gemFrames.push(frameAt(next++));

  const width = COLUMNS * CELL_PX;
  const height = Math.ceil(next / COLUMNS) * CELL_PX;
  const pixels = new Uint8Array(width * height * 4);
  const put = (x: number, y: number, rgb: number): void => {
    const i = (y * width + x) * 4;
    pixels[i] = (rgb >> 16) & 0xff;
    pixels[i + 1] = (rgb >> 8) & 0xff;
    pixels[i + 2] = rgb & 0xff;
    pixels[i + 3] = 255;
  };

  LAND_IDS.forEach((id, code) => {
    const f = landFrames[code]!;
    const fill = LAND_COLORS[id];
    const edge = darker(fill);
    for (let y = 0; y < f.h; y++) {
      for (let x = 0; x < f.w; x++) {
        const onEdge = x === 0 || y === 0 || x === f.w - 1 || y === f.h - 1;
        put(f.x + x, f.y + y, onEdge ? edge : fill);
      }
    }
  });

  const drawDots = (f: Frame, kind: 'ore' | 'gems', stage: number, rgb: number): void => {
    const size = dotSize(kind, stage);
    const n = dotCount(kind, stage);
    for (let d = 0; d < n; d++) {
      const [cx, cy] = DOT_SPOTS[d]!;
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) put(f.x + cx + x, f.y + cy + y, rgb);
    }
  };
  oreFrames.forEach((f, s) => drawDots(f, 'ore', s, ORE_COLOR));
  gemFrames.forEach((f, s) => drawDots(f, 'gems', s, GEM_COLOR));

  return { width, height, pixels, land: landFrames, ore: oreFrames, gems: gemFrames };
}

/** Land code whose tile a cell shows: ore cells show the ground under the ore. */
export function displayLand(land: number, baseLand: number): number {
  return land === LAND.ore ? baseLand : land;
}
