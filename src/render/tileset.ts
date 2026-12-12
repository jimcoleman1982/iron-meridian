/**
 * Terrain autotiler (card 603, research/07 section 8 and What this means
 * item 2). Gameplay terrain is one land code per cell; the art is derived
 * here. Pure and headless: it reads a map's typed arrays and answers which
 * atlas tiles a cell shows, so tests run it on ASCII maps without a GPU.
 *
 * Tile sprites are `terrain.<theater>.<family>.<index>` (tools/pack.ts
 * registers them from assets/src/tiles). Families and what picks the index:
 *
 * - Plain variants, picked by a hash of (map seed, x, y): grass, dirt
 *   (a dirt patch on grass, mixed into clear ground), rough, beach, water,
 *   rock.
 * - Blob transition families with 47 frames, picked by the 8-neighbor mask
 *   of "inside" cells reduced so a diagonal only counts when both cardinals
 *   beside it are inside: shore (water against land), river (banks), ford
 *   (river with stones), sand (beach against grass), cliff (rock against
 *   clear). The fully surrounded mask (index 46) shows a plain variant
 *   instead where the family has one (water, beach, rock).
 * - Fringe: a transparent overlay of ragged sand on land cells next to
 *   water or beach (blob mask of neighbors that are neither), so the sand
 *   lip never ends on a straight cell edge.
 * - Road: 16 frames by the 4-neighbor connection mask (N 1, E 2, S 4, W 8).
 * - Overlays: ore by stage (12) and gems by stage (3), each with 3 look
 *   variants as frames; bridge decks by orientation, piece and state.
 * - Tall objects drawn after the ground, sorted by row: trees (12 kinds,
 *   2 cells tall, trunk in the object cell, canopy over the cell to the
 *   north, shadow sprite `treeshadow.<kind>`) and walls (the card 602 wall sprites, frame = connection mask).
 *
 * Animated tiles (water, shore, river, ford) have 4 frames; every cell
 * shows the same frame so shores stay joined to open water.
 */
import { LAND, RES, type GameMap, type Theater } from '../sim/map/types';

/** The map fields the autotiler reads. GameMap satisfies it. */
export type TerrainView = Pick<GameMap, 'w' | 'h' | 'land' | 'baseLand' | 'resType' | 'resStage' | 'bridgeAt' | 'bridges' | 'objects' | 'objectAt' | 'theater' | 'seed'>;

// ---------------------------------------------------------------- masks

export const N = 1;
export const NE = 2;
export const E = 4;
export const SE = 8;
export const S = 16;
export const SW = 32;
export const W = 64;
export const NW = 128;

/** Neighbor offsets in mask bit order N, NE, E, SE, S, SW, W, NW. */
export const NEIGHBORS: readonly (readonly [number, number])[] = [
  [0, -1],
  [1, -1],
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [-1, -1],
];

/** Drops each diagonal bit unless both cardinals beside it are set. */
export function reduceBlob(mask: number): number {
  let r = mask & (N | E | S | W);
  if (mask & NE && mask & N && mask & E) r |= NE;
  if (mask & SE && mask & S && mask & E) r |= SE;
  if (mask & SW && mask & S && mask & W) r |= SW;
  if (mask & NW && mask & N && mask & W) r |= NW;
  return r;
}

/** The 47 reduced masks, ascending. Index in this list is the blob frame. */
export const BLOB_MASKS: readonly number[] = (() => {
  const set = new Set<number>();
  for (let m = 0; m < 256; m++) set.add(reduceBlob(m));
  return [...set].sort((a, b) => a - b);
})();
export const BLOB_COUNT = BLOB_MASKS.length;
/** Frame of the fully surrounded mask (255). */
export const BLOB_FULL = BLOB_COUNT - 1;

const BLOB_INDEX: Uint8Array = (() => {
  const t = new Uint8Array(256);
  for (let m = 0; m < 256; m++) t[m] = BLOB_MASKS.indexOf(reduceBlob(m));
  return t;
})();

/** Blob frame 0..46 for any 8-neighbor mask. */
export function blobIndex(mask8: number): number {
  return BLOB_INDEX[mask8 & 255]!;
}

// ---------------------------------------------------------------- tile ids

/** Tiles per family and theater. Animated families have ANIM_FRAMES frames per tile. */
export const TILE_COUNTS = {
  grass: 8,
  dirt: 8,
  rough: 6,
  road: 16,
  beach: 4,
  sand: BLOB_COUNT,
  fringe: BLOB_COUNT,
  water: 4,
  shore: BLOB_COUNT,
  river: BLOB_COUNT,
  ford: BLOB_COUNT,
  rock: 8,
  cliff: BLOB_COUNT,
  tree: 12,
  ore: 12,
  gems: 3,
  crater: 4,
  scorch: 4,
} as const;
export type IndexedFamily = keyof typeof TILE_COUNTS;
export const ANIMATED_FAMILIES: readonly IndexedFamily[] = ['water', 'shore', 'river', 'ford'];
export const ANIM_FRAMES = 4;
/** Milliseconds per water frame. */
export const ANIM_FRAME_MS = 260;
/** Look variants stored as frames of each ore and gem stage tile. */
export const RESOURCE_VARIANTS = 3;

export const BRIDGE_ORIENTATIONS = ['h', 'v'] as const;
export const BRIDGE_PIECES = ['single', 'start', 'mid', 'end'] as const;
export const BRIDGE_STATES = ['intact', 'damaged', 'destroyed'] as const;
export type BridgeOrientation = (typeof BRIDGE_ORIENTATIONS)[number];
export type BridgePiece = (typeof BRIDGE_PIECES)[number];
export type BridgeState = (typeof BRIDGE_STATES)[number];
/** Bridge tile names, such as `h_start_damaged`. */
export const BRIDGE_TILES: readonly string[] = BRIDGE_ORIENTATIONS.flatMap((o) => BRIDGE_PIECES.flatMap((p) => BRIDGE_STATES.map((s) => `${o}_${p}_${s}`)));

export function tileId(theater: Theater, family: IndexedFamily | 'bridge' | 'treeshadow', index: number | string): string {
  return `terrain.${theater}.${family}.${index}`;
}

/** Every terrain sprite id a theater must provide. */
export function allTileIds(theater: Theater): string[] {
  const ids: string[] = [];
  for (const fam of Object.keys(TILE_COUNTS) as IndexedFamily[]) for (let i = 0; i < TILE_COUNTS[fam]; i++) ids.push(tileId(theater, fam, i));
  for (let i = 0; i < TILE_COUNTS.tree; i++) ids.push(tileId(theater, 'treeshadow', i));
  for (const b of BRIDGE_TILES) ids.push(tileId(theater, 'bridge', b));
  return ids;
}

/** Frames each tile sprite carries. */
export function tileFrames(family: IndexedFamily | 'bridge'): number {
  if ((ANIMATED_FAMILIES as readonly string[]).includes(family)) return ANIM_FRAMES;
  if (family === 'ore' || family === 'gems') return RESOURCE_VARIANTS;
  return 1;
}

// ---------------------------------------------------------------- hashing

/** 32-bit integer hash of a few integers (no Math.random; same everywhere). */
export function hash32(a: number, b = 0, c = 0, d = 0): number {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x7f4a7c15, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) ^ Math.imul(c + 0x165667b1, 0x27d4eb2f);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39) ^ Math.imul(d + 0x61c88647, 0x9e3779b1);
  h ^= h >>> 15;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  return h >>> 0;
}

const SALT = { ground: 1, dirt: 2, rough: 3, beach: 4, water: 5, rock: 6, ore: 7, tree: 8 } as const;

/** Variant pick for a cell: stable for (seed, x, y, salt). */
export function variantOf(seed: number, x: number, y: number, salt: number, count: number): number {
  return hash32(seed, x, y, salt) % count;
}

/** Share of clear cells (out of 100) that show a dirt patch instead of plain grass. */
export const DIRT_PERCENT = 5;

// ---------------------------------------------------------------- refs

export interface TileRef {
  id: string;
  /** Frame for static tiles (ore and gem variants), 0 otherwise. Animated tiles use the shared water frame instead. */
  step: number;
  animated: boolean;
}

export interface TallRef {
  kind: 'tree' | 'wall';
  id: string;
  step: number;
  /** Cell the sprite's pivot sits on. */
  x: number;
  y: number;
  /** Shadow sprite drawn first at 45%, or null. */
  shadow: string | null;
}

export interface CellTiles {
  base: TileRef;
  overlays: TileRef[];
}

/** Sprite id for a wall type; the layer tries these in order and uses the first the atlas has. */
export function wallSpriteCandidates(type: string): string[] {
  return [`shared.${type}.body`, `concord.${type}.body`, `directorate.${type}.body`];
}

const stat = (id: string, step = 0): TileRef => ({ id, step, animated: false });
const anim = (id: string): TileRef => ({ id, step: 0, animated: true });

/** Land code a cell is tiled as: ore and walls show the ground under them. */
export function groundLand(map: TerrainView, cell: number): number {
  const l = map.land[cell]!;
  return l === LAND.ore || l === LAND.wall ? map.baseLand[cell]! : l;
}

/** Water, river, ford or a bridge deck (always over water or river). */
export function isWet(code: number): boolean {
  return code === LAND.water || code === LAND.river || code === LAND.ford || code === LAND.bridge;
}

type Inside = (code: number, cell: number) => boolean;

const WET: Inside = (code) => isWet(code);
const SANDY: Inside = (code) => code === LAND.beach || isWet(code);
const ROCKY: Inside = (code) => code === LAND.rock;
const NOT_SANDY: Inside = (code) => code !== LAND.beach && code !== LAND.water;
/** Land codes that take the sand fringe next to water or beach. */
const FRINGED: ReadonlySet<number> = new Set([LAND.clear, LAND.rough, LAND.road]);

/** 8-neighbor mask of inside cells. Cells off the grid count as inside so map edges draw no border. */
export function neighborMask(map: TerrainView, x: number, y: number, inside: Inside): number {
  let m = 0;
  for (let i = 0; i < 8; i++) {
    const [dx, dy] = NEIGHBORS[i]!;
    const nx = x + dx;
    const ny = y + dy;
    if (nx < 0 || ny < 0 || nx >= map.w || ny >= map.h) {
      m |= 1 << i;
      continue;
    }
    const c = ny * map.w + nx;
    if (inside(groundLand(map, c), c)) m |= 1 << i;
  }
  return m;
}

/** Road connection mask N 1, E 2, S 4, W 8: roads and bridge decks connect; off-grid connects. */
export function roadMask(map: TerrainView, x: number, y: number): number {
  let m = 0;
  const dirs: readonly (readonly [number, number, number])[] = [
    [0, -1, 1],
    [1, 0, 2],
    [0, 1, 4],
    [-1, 0, 8],
  ];
  for (const [dx, dy, bit] of dirs) {
    const nx = x + dx;
    const ny = y + dy;
    if (nx < 0 || ny < 0 || nx >= map.w || ny >= map.h) {
      m |= bit;
      continue;
    }
    const c = ny * map.w + nx;
    if (groundLand(map, c) === LAND.road || map.bridgeAt[c]! >= 0) m |= bit;
  }
  return m;
}

function blobTile(map: TerrainView, x: number, y: number, family: 'shore' | 'river' | 'ford' | 'sand' | 'cliff', inside: Inside): { index: number; ref: TileRef } {
  const index = blobIndex(neighborMask(map, x, y, inside));
  const id = tileId(map.theater, family, index);
  return { index, ref: family === 'sand' || family === 'cliff' ? stat(id) : anim(id) };
}

/** Base tile for a land code at a cell. Bridges show the water or river under them. */
function baseTile(map: TerrainView, x: number, y: number, code: number): TileRef {
  const { theater, seed } = map;
  const cell = y * map.w + x;
  switch (code) {
    case LAND.rough:
      return stat(tileId(theater, 'rough', variantOf(seed, x, y, SALT.rough, TILE_COUNTS.rough)));
    case LAND.road:
      return stat(tileId(theater, 'road', roadMask(map, x, y)));
    case LAND.beach: {
      const b = blobTile(map, x, y, 'sand', SANDY);
      return b.index === BLOB_FULL ? stat(tileId(theater, 'beach', variantOf(seed, x, y, SALT.beach, TILE_COUNTS.beach))) : b.ref;
    }
    case LAND.water: {
      const b = blobTile(map, x, y, 'shore', WET);
      return b.index === BLOB_FULL ? anim(tileId(theater, 'water', variantOf(seed, x, y, SALT.water, TILE_COUNTS.water))) : b.ref;
    }
    case LAND.river:
      return blobTile(map, x, y, 'river', WET).ref;
    case LAND.ford:
      return blobTile(map, x, y, 'ford', WET).ref;
    case LAND.rock: {
      const b = blobTile(map, x, y, 'cliff', ROCKY);
      return b.index === BLOB_FULL ? stat(tileId(theater, 'rock', variantOf(seed, x, y, SALT.rock, TILE_COUNTS.rock))) : b.ref;
    }
    case LAND.bridge: {
      const b = map.bridges[map.bridgeAt[cell]!];
      return baseTile(map, x, y, b?.under === LAND.water ? LAND.water : LAND.river);
    }
    default: {
      // Clear (and anything unexpected): grass, sometimes a dirt patch.
      if (hash32(seed, x, y, SALT.dirt) % 100 < DIRT_PERCENT) return stat(tileId(theater, 'dirt', variantOf(seed, x, y, SALT.ground, TILE_COUNTS.dirt)));
      return stat(tileId(theater, 'grass', variantOf(seed, x, y, SALT.ground, TILE_COUNTS.grass)));
    }
  }
}

/** Orientation, piece and state of a bridge deck cell, or null when the cell is not a deck. */
export function bridgeTile(map: TerrainView, x: number, y: number): { orientation: BridgeOrientation; piece: BridgePiece; state: BridgeState } | null {
  const cell = y * map.w + x;
  const bi = map.bridgeAt[cell]!;
  if (bi < 0) return null;
  const bridge = map.bridges[bi];
  if (!bridge) return null;
  const same = (nx: number, ny: number): boolean => nx >= 0 && ny >= 0 && nx < map.w && ny < map.h && map.bridgeAt[ny * map.w + nx] === bi;
  const cols = new Set<number>();
  const rows = new Set<number>();
  for (const c of bridge.cells) {
    cols.add(c % map.w);
    rows.add(Math.floor(c / map.w));
  }
  let orientation: BridgeOrientation;
  if (cols.size !== rows.size) orientation = cols.size > rows.size ? 'h' : 'v';
  else {
    // A square deck (one cell): run along the side with dry land.
    const dry = (nx: number, ny: number): boolean => nx >= 0 && ny >= 0 && nx < map.w && ny < map.h && !isWet(groundLand(map, ny * map.w + nx));
    const ew = (dry(x - 1, y) ? 1 : 0) + (dry(x + 1, y) ? 1 : 0);
    const ns = (dry(x, y - 1) ? 1 : 0) + (dry(x, y + 1) ? 1 : 0);
    orientation = ns > ew ? 'v' : 'h';
  }
  const before = orientation === 'h' ? same(x - 1, y) : same(x, y - 1);
  const after = orientation === 'h' ? same(x + 1, y) : same(x, y + 1);
  const piece: BridgePiece = before && after ? 'mid' : before ? 'end' : after ? 'start' : 'single';
  let state: BridgeState;
  if (map.land[cell] !== LAND.bridge || bridge.hp <= 0) state = 'destroyed';
  else state = bridge.hp * 2 > bridge.maxHp ? 'intact' : 'damaged';
  return { orientation, piece, state };
}

/** Ground and overlay tiles for one cell. */
export function cellTiles(map: TerrainView, x: number, y: number): CellTiles {
  const cell = y * map.w + x;
  const overlays: TileRef[] = [];
  const b = bridgeTile(map, x, y);
  // A fallen deck is water or river in `land`; the base follows it.
  const base = baseTile(map, x, y, b ? (map.land[cell] === LAND.bridge ? LAND.bridge : groundLand(map, cell)) : groundLand(map, cell));
  if (FRINGED.has(groundLand(map, cell))) {
    const f = blobIndex(neighborMask(map, x, y, NOT_SANDY));
    if (f !== BLOB_FULL) overlays.push(stat(tileId(map.theater, 'fringe', f)));
  }
  if (b) overlays.push(stat(tileId(map.theater, 'bridge', `${b.orientation}_${b.piece}_${b.state}`)));
  const res = map.resType[cell]!;
  if (res === RES.ore || res === RES.gems) {
    const family = res === RES.ore ? 'ore' : 'gems';
    const stage = Math.min(map.resStage[cell]!, TILE_COUNTS[family] - 1);
    overlays.push(stat(tileId(map.theater, family, stage), variantOf(map.seed, x, y, SALT.ore, RESOURCE_VARIANTS)));
  }
  return { base, overlays };
}

/** Tree kind 0..11 for a tree object type: `tree_1`..`tree_12` pick one, anything else is hashed per cell. */
export function treeKind(type: string, seed: number, x: number, y: number): number {
  const m = /^tree_(\d{1,2})$/.exec(type);
  if (m) {
    const k = Number(m[1]) - 1;
    if (k >= 0 && k < TILE_COUNTS.tree) return k;
  }
  return variantOf(seed, x, y, SALT.tree, TILE_COUNTS.tree);
}

/**
 * Tall sprites whose pivot sits on cell (x, y): one tree per cell of a tree
 * object (a 2 x 2 clump is four trees), and a wall piece on a wall cell.
 * `resolve` picks the first sprite id the atlas has (walls); without it the
 * first candidate is used.
 */
export function tallAt(map: TerrainView, x: number, y: number, resolve?: (candidates: string[]) => string | null): TallRef[] {
  const cell = y * map.w + x;
  const oi = map.objectAt[cell]!;
  const o = oi >= 0 ? map.objects[oi] : undefined;
  const out: TallRef[] = [];
  if (o?.kind === 'tree') {
    const kind = treeKind(o.type, map.seed, x, y);
    out.push({ kind: 'tree', id: tileId(map.theater, 'tree', kind), step: 0, x, y, shadow: tileId(map.theater, 'treeshadow', kind) });
  } else if (o?.kind === 'wall' && map.land[cell] === LAND.wall) {
    const isWall = (nx: number, ny: number): boolean => nx >= 0 && ny >= 0 && nx < map.w && ny < map.h && map.land[ny * map.w + nx] === LAND.wall;
    const mask = (isWall(x, y - 1) ? 1 : 0) | (isWall(x + 1, y) ? 2 : 0) | (isWall(x, y + 1) ? 4 : 0) | (isWall(x - 1, y) ? 8 : 0);
    const candidates = wallSpriteCandidates(o.type);
    const id = resolve ? resolve(candidates) : candidates[0]!;
    if (id) out.push({ kind: 'wall', id, step: mask, x, y, shadow: `${id}.shadow` });
  }
  return out;
}

/** Whole-map plan, row-major: what tests and the preview tool use. */
export function autotile(map: TerrainView, resolve?: (candidates: string[]) => string | null): { cells: CellTiles[]; tall: TallRef[] } {
  const cells: CellTiles[] = [];
  const tall: TallRef[] = [];
  for (let y = 0; y < map.h; y++) {
    for (let x = 0; x < map.w; x++) {
      cells.push(cellTiles(map, x, y));
      tall.push(...tallAt(map, x, y, resolve));
    }
  }
  return { cells, tall };
}

/** Water frame for a clock in milliseconds. */
export function animFrameAt(ms: number): number {
  return Math.floor(ms / ANIM_FRAME_MS) % ANIM_FRAMES;
}
