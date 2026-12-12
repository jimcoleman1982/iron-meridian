/**
 * Every terrain tile sprite (card 603), for both theaters, registered in
 * `allSprites()` (tools/pack.ts). Sprite ids are
 * `terrain.<theater>.<family>.<index>`, sheet group `terrain_<theater>`,
 * so a game only loads the sheet for its map's theater. Families, counts
 * and how the renderer picks them are in src/render/tileset.ts.
 *
 * Frames: animated families (water, shore, river, ford) carry 4 frames,
 * ore and gem stages carry 3 look variants as frames, everything else 1.
 * Each sprite has one anim `idle` over all its frames.
 *
 * Generation is deterministic and takes about a second, so the result is
 * cached per process.
 */
import type { IndexedFrame, SpriteSource } from '../../../tools/pack';
import {
  BLOB_MASKS,
  BRIDGE_ORIENTATIONS,
  BRIDGE_PIECES,
  BRIDGE_STATES,
  TILE_COUNTS,
  tileFrames,
  tileId,
  type IndexedFamily,
} from '../../../src/render/tileset';
import { THEATERS, type Theater } from '../../../src/sim/map/types';
import { CELL, IndexedCanvas, PAINTS, type Paint } from './kit';
import { cliffTile, dirtPatchTile, fringeTile, groundAt, riverTile, roadTile, rockAt, roughTile, sandAt, sandEdgeTile, shoreTile, waterAt } from './ground';
import { TREE_CANVAS, TREE_PIVOT, bridgePiece, craterTile, gemTile, oreTile, scorchTile, treeSprite } from './props';

type PixelFn = (x: number, y: number) => number;

function frame(c: IndexedCanvas): IndexedFrame {
  return { w: c.w, h: c.h, pixels: c.pixels };
}

function cell(fn: PixelFn): IndexedCanvas {
  return new IndexedCanvas(CELL, CELL).fill(fn);
}

function source(theater: Theater, family: IndexedFamily | 'bridge' | 'treeshadow', index: number | string, frames: IndexedFrame[], canvas: [number, number] = [CELL, CELL], pivot: [number, number] = [0, 0]): SpriteSource {
  const animated = frames.length > 1 && family !== 'ore' && family !== 'gems';
  return {
    id: tileId(theater, family, index),
    sheet: `terrain_${theater}`,
    canvas,
    pivot,
    anims: { idle: { start: 0, length: frames.length, fps: animated ? 4 : 0, loop: true } },
    frames,
  };
}

/** Pixel function for one frame of an indexed family tile. */
function tileFn(p: Paint, family: IndexedFamily, i: number, f: number): IndexedCanvas {
  switch (family) {
    case 'grass':
      return cell((x, y) => groundAt(p, i, x, y));
    case 'dirt':
      return cell(dirtPatchTile(p, i));
    case 'rough':
      return cell(roughTile(p, i));
    case 'road':
      return cell(roadTile(p, i));
    case 'beach':
      return cell((x, y) => sandAt(p, i, x, y));
    case 'sand':
      return cell(sandEdgeTile(p, BLOB_MASKS[i]!));
    case 'water':
      return cell((x, y) => waterAt(p, i, f, x, y));
    case 'fringe':
      return cell(fringeTile(p, BLOB_MASKS[i]!));
    case 'shore':
      return cell(shoreTile(p, BLOB_MASKS[i]!, f));
    case 'river':
      return cell(riverTile(p, BLOB_MASKS[i]!, f, false));
    case 'ford':
      return cell(riverTile(p, BLOB_MASKS[i]!, f, true));
    case 'rock':
      return cell((x, y) => rockAt(p, i, x, y));
    case 'cliff':
      return cell(cliffTile(p, BLOB_MASKS[i]!));
    case 'ore':
      return oreTile(p, i, f);
    case 'gems':
      return gemTile(p, i, f);
    case 'crater':
      return craterTile(p, i);
    case 'scorch':
      return scorchTile(p, i);
    case 'tree':
      throw new Error('trees are built by treeSprite');
  }
}

/** All tile sprites of one theater. */
export function theaterTiles(theater: Theater): SpriteSource[] {
  const p = PAINTS[theater];
  const out: SpriteSource[] = [];
  for (const family of Object.keys(TILE_COUNTS) as IndexedFamily[]) {
    for (let i = 0; i < TILE_COUNTS[family]; i++) {
      if (family === 'tree') {
        // The shadow is its own sprite: `<id>.shadow` would exceed the four-part id limit.
        const t = treeSprite(p, i);
        out.push(source(theater, 'tree', i, [frame(t.body)], TREE_CANVAS, TREE_PIVOT));
        out.push(source(theater, 'treeshadow', i, [frame(t.shadow)], TREE_CANVAS, TREE_PIVOT));
        continue;
      }
      const n = tileFrames(family);
      const frames: IndexedFrame[] = [];
      for (let f = 0; f < n; f++) frames.push(frame(tileFn(p, family, i, f)));
      out.push(source(theater, family, i, frames));
    }
  }
  for (const o of BRIDGE_ORIENTATIONS) {
    for (const piece of BRIDGE_PIECES) {
      for (const state of BRIDGE_STATES) {
        const h = bridgePiece(p, piece, state);
        out.push(source(theater, 'bridge', `${o}_${piece}_${state}`, [frame(o === 'h' ? h : h.transposed())]));
      }
    }
  }
  return out;
}

let cache: SpriteSource[] | null = null;

/** Tile sprites for every theater. */
export function tileSprites(): SpriteSource[] {
  cache ??= THEATERS.flatMap((t) => theaterTiles(t));
  return cache;
}
