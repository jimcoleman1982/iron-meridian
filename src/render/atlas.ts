/**
 * Texture atlases.
 *
 * `TileAtlas` feeds the terrain layer. Today it wraps the code-generated
 * placeholder tileset; card 603 swaps in packed terrain behind the same
 * interface.
 *
 * `SpriteAtlas` loads `assets/atlas.json` and its sheets (written by
 * tools/pack.ts, schema in ./atlasData.ts) into nearest-sampled textures,
 * builds house-color copies of remappable sheets per active player ramp,
 * and answers `getFrame(spriteId, anim, facing, step, ramp)`.
 */
import { BufferImageSource, ImageSource, Rectangle, Texture, type TextureSource } from 'pixi.js';
import * as v from 'valibot';
import { RES } from '../sim/map/types';
import { AtlasSchema, checkAtlas, facingIndex, resolveFrameIndex, type AtlasDoc, type SpriteDef } from './atlasData';
import { HouseColors } from './houseColors';
import { buildPlaceholderTileset, type Frame, type TilesetImage } from './placeholderTiles';

export { facingIndex };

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

// ---------------------------------------------------------------- sprites

export interface SpriteFrame {
  /** Empty frames get Texture.EMPTY. */
  texture: Texture;
  /** Add to the actor's world pixel position to get the texture's top-left. */
  dx: number;
  dy: number;
  pivotX: number;
  pivotY: number;
  /** Trim offsets of the frame inside the sprite canvas. */
  ox: number;
  oy: number;
  /** Index into the sprite's frames. */
  index: number;
}

export interface SpriteAtlasOptions {
  /** Player ramps to prepare, such as `steelBlue` and `oxblood`. */
  ramps?: readonly string[];
  fetcher?: typeof fetch;
}

async function loadImage(url: string, fetcher: typeof fetch): Promise<ImageBitmap> {
  const res = await fetcher(url);
  if (!res.ok) throw new Error(`could not fetch sheet ${url} (HTTP ${res.status})`);
  // No color management or premultiply, so key colors survive byte for byte.
  return createImageBitmap(await res.blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
}

export class SpriteAtlas {
  private readonly frameCache = new Map<string, Texture>();

  private constructor(
    readonly doc: AtlasDoc,
    private readonly sources: ReadonlyMap<string, TextureSource>,
    private readonly house: HouseColors,
  ) {}

  /** Loads atlas.json under `<baseUrl>assets/` and every sheet it names. */
  static async load(baseUrl: string, opts: SpriteAtlasOptions = {}): Promise<SpriteAtlas> {
    const fetcher = opts.fetcher ?? fetch.bind(globalThis);
    const root = `${baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`}assets/`;
    const res = await fetcher(`${root}atlas.json`, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`could not fetch atlas (HTTP ${res.status})`);
    const doc = v.parse(AtlasSchema, await res.json());
    const problems = checkAtlas(doc);
    if (problems.length > 0) throw new Error(`atlas.json is inconsistent: ${problems.slice(0, 5).join('; ')}`);
    const images = new Map<string, ImageBitmap>();
    await Promise.all(doc.sheets.map(async (s) => images.set(s.id, await loadImage(`${root}${s.file}`, fetcher))));
    const sources = new Map<string, TextureSource>();
    for (const [id, img] of images) sources.set(id, new ImageSource({ resource: img, scaleMode: 'nearest', label: id }));
    const house = new HouseColors(doc, images);
    for (const ramp of opts.ramps ?? []) house.prepare(ramp);
    return new SpriteAtlas(doc, sources, house);
  }

  has(spriteId: string): boolean {
    return spriteId in this.doc.sprites;
  }

  sprite(spriteId: string): SpriteDef | undefined {
    return this.doc.sprites[spriteId];
  }

  /** Prepares house-color copies for a ramp joining after load. */
  prepareRamp(ramp: string): void {
    this.house.prepare(ramp);
  }

  /**
   * The frame to draw. `facing` is a drawn facing (0..facings-1, see
   * `facingIndex` for 0..255 game facings); `step` wraps or holds per the
   * anim. `ramp` picks the house colors on remappable sheets (prepared
   * first); without it the key colors show. Null for an unknown sprite or
   * anim.
   */
  getFrame(spriteId: string, anim: string, facing: number, step: number, ramp?: string): SpriteFrame | null {
    const sp = this.doc.sprites[spriteId];
    if (!sp) return null;
    const index = resolveFrameIndex(sp, anim, facing, step);
    const f = sp.frames[index];
    if (!f) return null;
    const base = { dx: f.ox - sp.pivot[0], dy: f.oy - sp.pivot[1], pivotX: sp.pivot[0], pivotY: sp.pivot[1], ox: f.ox, oy: f.oy, index };
    if (f.w === 0 || f.h === 0) return { texture: Texture.EMPTY, ...base };
    const remapped = ramp ? this.house.source(sp.sheet, ramp) : null;
    const source = remapped ?? this.sources.get(sp.sheet);
    if (!source) return null;
    const key = `${spriteId}|${remapped ? ramp : ''}|${index}`;
    let texture = this.frameCache.get(key);
    if (!texture) {
      texture = new Texture({ source, frame: new Rectangle(f.x, f.y, f.w, f.h) });
      this.frameCache.set(key, texture);
    }
    return { texture, ...base };
  }

  destroy(): void {
    for (const t of this.frameCache.values()) t.destroy(false);
    this.frameCache.clear();
    this.house.destroy();
    for (const s of this.sources.values()) s.destroy();
  }
}
