/**
 * Texture atlas for the terrain layer. Today it wraps the code-generated
 * placeholder tileset; Phase 6 (card 601) swaps in the packed atlas behind
 * the same interface.
 */
import { BufferImageSource, Rectangle, Texture } from 'pixi.js';
import { RES } from '../sim/map/types';
import { buildPlaceholderTileset, type Frame, type TilesetImage } from './placeholderTiles';

export interface TileAtlas {
  /** Base tile per land code. */
  land: Texture[];
  /** Overlay per stage. */
  ore: Texture[];
  gems: Texture[];
  /** The resource overlay for a cell, or null. */
  resource(resType: number, stage: number): Texture | null;
  /** Flat color per land code for the radar, 0xRRGGBB. */
  landColor: number[];
}

/** Center pixel of a frame as 0xRRGGBB. */
function centerColor(img: TilesetImage, f: Frame): number {
  const i = ((f.y + (f.h >> 1)) * img.width + f.x + (f.w >> 1)) * 4;
  return ((img.pixels[i] ?? 0) << 16) | ((img.pixels[i + 1] ?? 0) << 8) | (img.pixels[i + 2] ?? 0);
}

export function createPlaceholderAtlas(): TileAtlas {
  const img = buildPlaceholderTileset();
  const source = new BufferImageSource({
    resource: img.pixels,
    width: img.width,
    height: img.height,
    format: 'rgba8unorm',
    alphaMode: 'premultiplied-alpha',
    scaleMode: 'nearest',
  });
  const sub = (f: Frame): Texture => new Texture({ source, frame: new Rectangle(f.x, f.y, f.w, f.h) });
  const ore = img.ore.map(sub);
  const gems = img.gems.map(sub);
  return {
    land: img.land.map(sub),
    ore,
    gems,
    resource(resType, stage) {
      if (resType === RES.ore) return ore[Math.min(stage, ore.length - 1)] ?? null;
      if (resType === RES.gems) return gems[Math.min(stage, gems.length - 1)] ?? null;
      return null;
    },
    landColor: img.land.map((f) => centerColor(img, f)),
  };
}
