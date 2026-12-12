/**
 * Texture atlases.
 *
 * `TileAtlas` is the code-generated placeholder tileset (card 107). The
 * terrain layer draws with it until the real terrain tiles (card 603) are
 * loaded, and keeps it if they never load.
 *
 * `SpriteAtlas` loads `assets/atlas.json` and its sheets (written by
 * tools/pack.ts, schema in ./atlasData.ts) into nearest-sampled textures,
 * builds house-color copies of remappable sheets per active player ramp,
 * and answers `getFrame(spriteId, anim, facing, step, ramp)`. Both the
 * atlas and the sheets resolve through the content-hashed asset manifest
 * (card 109), so a rebuilt atlas is never served stale.
 *
 * `loadTerrainAtlas(theater)` is the shared, cached load the terrain layer
 * uses: only that theater's terrain sheet and the wall sheet.
 * `loadGameAtlas` (card 607) loads every sheet the game view draws from
 * (units, infantry, aircraft, structures, walls, effects, projectiles, HUD
 * marks, shroud edges, glyphs); it replaced the card 401 structure-only load.
 */
import { BufferImageSource, ImageSource, Rectangle, Texture, type TextureSource } from 'pixi.js';
import * as v from 'valibot';
import { resolveAssetUrl } from '../game/assetUrls';
import { RES, type Theater } from '../sim/map/types';
import { AtlasSchema, checkAtlas, facingIndex, resolveFrameIndex, type AtlasDoc, type SheetDef, type SpriteDef } from './atlasData';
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
  /** Sheets to load (default all). Sprites on other sheets answer `getFrame` with null. */
  sheets?: (sheet: SheetDef) => boolean;
  /** Decodes a fetched sheet; tests replace it (default createImageBitmap). */
  decode?: (blob: Blob) => Promise<ImageBitmap>;
}

// No color management or premultiply, so key colors survive byte for byte.
const decodeBitmap = (blob: Blob): Promise<ImageBitmap> => createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });

async function loadImage(url: string, fetcher: typeof fetch, decode: (blob: Blob) => Promise<ImageBitmap>): Promise<ImageBitmap> {
  const res = await fetcher(url);
  if (!res.ok) throw new Error(`could not fetch sheet ${url} (HTTP ${res.status})`);
  return decode(await res.blob());
}

export class SpriteAtlas {
  private readonly frameCache = new Map<string, Texture>();

  private constructor(
    readonly doc: AtlasDoc,
    private readonly sources: ReadonlyMap<string, TextureSource>,
    private readonly house: HouseColors,
  ) {}

  /**
   * Loads `atlas.json` and the sheets it names from under `<baseUrl>assets/`,
   * each through the content-hashed asset manifest when there is one.
   */
  static async load(baseUrl: string, opts: SpriteAtlasOptions = {}): Promise<SpriteAtlas> {
    const fetcher = opts.fetcher ?? fetch.bind(globalThis);
    const resolve = (path: string): Promise<string> => resolveAssetUrl(path, baseUrl, fetcher);
    const atlasUrl = await resolve('atlas.json');
    // A hashed name may be cached for ever; the plain fallback must revalidate.
    const res = await fetcher(atlasUrl, atlasUrl.endsWith('/assets/atlas.json') ? { cache: 'no-cache' } : {});
    if (!res.ok) throw new Error(`could not fetch atlas (HTTP ${res.status})`);
    const doc = v.parse(AtlasSchema, await res.json());
    const problems = checkAtlas(doc);
    if (problems.length > 0) throw new Error(`atlas.json is inconsistent: ${problems.slice(0, 5).join('; ')}`);
    const images = new Map<string, ImageBitmap>();
    const wanted = doc.sheets.filter((s) => opts.sheets?.(s) ?? true);
    const decode = opts.decode ?? decodeBitmap;
    await Promise.all(wanted.map(async (s) => images.set(s.id, await loadImage(await resolve(s.file), fetcher, decode))));
    const sources = new Map<string, TextureSource>();
    for (const [id, img] of images) sources.set(id, new ImageSource({ resource: img, scaleMode: 'nearest', label: id }));
    const house = new HouseColors(doc, images);
    for (const ramp of opts.ramps ?? []) house.prepare(ramp);
    return new SpriteAtlas(doc, sources, house);
  }

  /** True when the atlas lists the sprite and its sheet was loaded. */
  has(spriteId: string): boolean {
    const sp = this.doc.sprites[spriteId];
    return sp !== undefined && this.sources.has(sp.sheet);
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

// ---------------------------------------------------------------- terrain

const terrainLoads = new Map<string, Promise<SpriteAtlas | null>>();

/** Sheets the terrain layer draws from: the theater's tiles and the walls. */
export function terrainSheet(theater: Theater): (sheet: SheetDef) => boolean {
  return (sheet) => sheet.id.startsWith(`terrain_${theater}`) || sheet.id.startsWith('walls');
}

/**
 * The terrain tiles for a theater, loaded once per base URL and theater and
 * shared. Resolves to null (and logs a warning) when loading fails, so the
 * caller keeps its placeholder tiles.
 */
export function loadTerrainAtlas(theater: Theater, baseUrl: string): Promise<SpriteAtlas | null> {
  const key = `${baseUrl}|${theater}`;
  let pending = terrainLoads.get(key);
  if (!pending) {
    pending = SpriteAtlas.load(baseUrl, { sheets: terrainSheet(theater) }).catch((e: unknown) => {
      console.warn('Terrain tiles did not load; keeping placeholder tiles.', e);
      return null;
    });
    terrainLoads.set(key, pending);
  }
  return pending;
}

// ---------------------------------------------------------------- game sprites

const gameLoads = new Map<string, Promise<SpriteAtlas | null>>();

/** Sheet groups the game view draws from (card 607): units, infantry, aircraft, structures, walls, effects, projectiles, HUD marks, shroud edges and the glyph sheet. */
export const GAME_SHEET_GROUPS: readonly string[] = ['units', 'inf', 'air', 'structs', 'walls', 'fx', 'proj', 'hud', 'shroud', 'font'];

/** True for a sheet of one of the game view's groups (the id is the group plus a page number). */
export function gameSheet(sheet: SheetDef): boolean {
  const group = sheet.id.replace(/(_[a-z])?\d+$/, '');
  return GAME_SHEET_GROUPS.includes(group);
}

/**
 * The game view's sprites (card 607), loaded once per base URL and shared.
 * House-color copies are made per player ramp with `prepareRamp` when a
 * world is attached (one copy per remappable sheet per color, never per
 * frame). Resolves to null (and logs a warning) when loading fails.
 */
export function loadGameAtlas(baseUrl: string): Promise<SpriteAtlas | null> {
  let pending = gameLoads.get(baseUrl);
  if (!pending) {
    pending = SpriteAtlas.load(baseUrl, { sheets: gameSheet }).catch((e: unknown) => {
      console.warn('Game sprites did not load.', e);
      return null;
    });
    gameLoads.set(baseUrl, pending);
  }
  return pending;
}
