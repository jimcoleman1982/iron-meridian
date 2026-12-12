/**
 * Runtime house colors (research/11 section 3.6 step 7). Remappable sheets
 * hold the 16 key colors of the palette's remap band. At load, for each
 * active player color, each remappable sheet is copied into an offscreen
 * canvas, the key colors are swapped for that player's ramp by exact RGB
 * match, and one texture source per sheet per color is cached. Made once,
 * never per frame.
 */
import { ImageSource, type TextureSource } from 'pixi.js';
import paletteJson from '../../assets/palette/palette.json';
import { hexToRgb, remapRgba, type AtlasDoc } from './atlasData';

type AnyCanvas = HTMLCanvasElement | OffscreenCanvas;
type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Player ramp names from the palette, such as `steelBlue` or `oxblood`. */
export const PLAYER_RAMPS: Readonly<Record<string, readonly string[]>> = paletteJson.remapRamps;
/** Default ramp per faction id. */
export const FACTION_RAMPS: Readonly<Record<string, string>> = paletteJson.factionRamps;

function makeCanvas(w: number, h: number): { canvas: AnyCanvas; ctx: Ctx2D } {
  const canvas: AnyCanvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h });
  const ctx = canvas.getContext('2d', { willReadFrequently: true }) as Ctx2D | null;
  if (!ctx) throw new Error('2D canvas is not available for house colors');
  ctx.imageSmoothingEnabled = false;
  return { canvas, ctx };
}

export class HouseColors {
  private readonly keys: number[];
  private readonly cache = new Map<string, TextureSource>();

  constructor(
    private readonly atlas: AtlasDoc,
    private readonly images: ReadonlyMap<string, ImageBitmap | HTMLImageElement>,
  ) {
    this.keys = atlas.remapKey.keyColors.map(hexToRgb);
  }

  /** Builds the remapped copies of every remappable sheet for one ramp. */
  prepare(ramp: string): void {
    const colors = PLAYER_RAMPS[ramp];
    if (!colors) throw new Error(`unknown player ramp ${ramp}`);
    const rgb = colors.map(hexToRgb);
    for (const sheet of this.atlas.sheets) {
      if (!sheet.remappable) continue;
      const key = `${sheet.id}|${ramp}`;
      if (this.cache.has(key)) continue;
      const img = this.images.get(sheet.id);
      if (!img) continue;
      const { canvas, ctx } = makeCanvas(sheet.w, sheet.h);
      ctx.drawImage(img, 0, 0);
      const data = ctx.getImageData(0, 0, sheet.w, sheet.h);
      remapRgba(data.data, this.keys, rgb);
      ctx.putImageData(data, 0, 0);
      this.cache.set(key, new ImageSource({ resource: canvas, scaleMode: 'nearest', label: key }));
    }
  }

  /** The remapped source of a sheet for a ramp, or null if the sheet is not remappable or not prepared. */
  source(sheetId: string, ramp: string): TextureSource | null {
    return this.cache.get(`${sheetId}|${ramp}`) ?? null;
  }

  destroy(): void {
    for (const s of this.cache.values()) s.destroy();
    this.cache.clear();
  }
}
