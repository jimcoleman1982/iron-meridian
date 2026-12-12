/**
 * Packs indexed sprite frames into RGBA sheets and writes the atlas
 * (research/11 section 3.6).
 *
 * Input is a list of `SpriteSource`s whose frames are palette indices.
 * Each frame is trimmed to its opaque pixels (offsets recorded), identical
 * trimmed frames share one rectangle, and the rest are shelf-packed per
 * sheet group into sheets of at most 2048 x 2048 with 1 px padding. Group
 * `units` becomes sheets `units0`, `units1` and so on. Index 0 is written
 * transparent; every other index as its opaque palette color, so house
 * key colors stay in the sheet for the runtime swap. A sprite whose frames
 * carry shadow frames gets a sibling sprite `<id>.shadow` drawn in pure
 * black (index 1).
 *
 * Writes `public/assets/sheets/<sheet>.png` and `public/assets/atlas.json`.
 *
 * Run: npm run atlas   (palette, pack, then contact sheets)
 */
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import * as v from 'valibot';
import paletteJson from '../assets/palette/palette.json';
import { modelSprites } from '../assets/src/models';
import { infantrySpriteSources } from '../assets/src/models/infantry';
import { tileSprites } from '../assets/src/tiles';
import { arrowSprite } from '../assets/src/test/arrow';
import { fxSprites } from '../assets/src/effects/fx';
import { projectileSprites } from '../assets/src/effects/projectiles';
import { shroudSprites } from '../assets/src/effects/shroud';
import { cursorSprites } from '../assets/src/ui/cursors';
import { hudSprites } from '../assets/src/ui/hud';
import { chromeSprites } from '../assets/src/ui/chrome';
import { fontSprites } from '../assets/src/ui/font';
import { emblemAndScreenSprites } from '../assets/src/ui/emblems';
import { cameoSprites } from '../assets/src/ui/cameos';
import {
  AtlasSchema,
  MAX_SHEET,
  PaletteSchema,
  REMAP_LENGTH,
  REMAP_START,
  checkAtlas,
  type AnimDef,
  type AtlasDoc,
  type FrameRect,
  type Palette,
  type SpriteDef,
} from '../src/render/atlasData';

export const PUBLIC_ASSETS = fileURLToPath(new URL('../public/assets/', import.meta.url));

/** One frame of palette indices. `ox`, `oy` place it inside the sprite canvas (default 0, 0). */
export interface IndexedFrame {
  w: number;
  h: number;
  /** Palette indices, row-major, length w * h. 0 is transparent. */
  pixels: Uint8Array;
  ox?: number;
  oy?: number;
  /** Optional shadow on the same canvas: any non-zero pixel is shadow. */
  shadow?: IndexedFrame;
}

export interface SpriteSource {
  /** `<faction|shared>.<unit>.<part>` */
  id: string;
  /** Sheet group, such as `units`, `structs`, `inf`, `fx`. */
  sheet: string;
  canvas: [number, number];
  pivot: [number, number];
  facings?: 1 | 8 | 16 | 32;
  layers?: string[];
  mountOffset?: [number, number];
  barrelTip?: [number, number][];
  footprint?: [number, number];
  occupancy?: string[];
  anims: Record<string, AnimDef>;
  frames: IndexedFrame[];
}

export interface PackedSheet {
  id: string;
  w: number;
  h: number;
  remappable: boolean;
  /** Palette indices, row-major. */
  indices: Uint8Array;
}

export interface PackResult {
  atlas: AtlasDoc;
  sheets: PackedSheet[];
}

export interface PackOptions {
  maxSize?: number;
  padding?: number;
}

export function loadPalette(): Palette {
  return v.parse(PaletteSchema, paletteJson);
}

/** Opaque bounding box of a frame in its own coordinates, or null if empty. */
export function trimBox(f: IndexedFrame): { x: number; y: number; w: number; h: number } | null {
  let x0 = f.w;
  let y0 = f.h;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < f.h; y++) {
    for (let x = 0; x < f.w; x++) {
      if (f.pixels[y * f.w + x] === 0) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

export interface Placement {
  sheet: number;
  x: number;
  y: number;
}

export interface ShelfResult {
  placements: Placement[];
  sheets: { w: number; h: number }[];
}

/**
 * Shelf packer. Items go tallest first into rows of a fixed width (the
 * smallest power of two that roughly fits the total area, capped at
 * `maxSize`); a row too wide starts a new shelf, a shelf too low starts a
 * new sheet. Zero-size items are placed at 0, 0 on sheet 0 and take no space.
 */
export function shelfPack(sizes: readonly { w: number; h: number }[], maxSize = MAX_SHEET, padding = 1): ShelfResult {
  const placements: Placement[] = sizes.map(() => ({ sheet: 0, x: 0, y: 0 }));
  const order = sizes
    .map((s, i) => ({ ...s, i }))
    .filter((s) => s.w > 0 && s.h > 0)
    .sort((a, b) => b.h - a.h || b.w - a.w || a.i - b.i);
  if (order.length === 0) return { placements, sheets: [] };
  let area = 0;
  let widest = 0;
  for (const s of order) {
    if (s.w > maxSize || s.h > maxSize) throw new Error(`frame ${s.w}x${s.h} is larger than the ${maxSize} sheet limit`);
    area += (s.w + padding) * (s.h + padding);
    widest = Math.max(widest, s.w);
  }
  let width = 1;
  while (width * width < area * 1.15) width *= 2;
  width = Math.min(maxSize, Math.max(width, widest));

  const sheets: { w: number; h: number }[] = [{ w: 0, h: 0 }];
  let x = 0;
  let y = 0;
  let shelfH = 0;
  for (const s of order) {
    if (x > 0 && x + s.w > width) {
      y += shelfH + padding;
      x = 0;
      shelfH = 0;
    }
    if (y + s.h > maxSize) {
      sheets.push({ w: 0, h: 0 });
      x = 0;
      y = 0;
      shelfH = 0;
    }
    const sheet = sheets.length - 1;
    placements[s.i] = { sheet, x, y };
    const dims = sheets[sheet]!;
    dims.w = Math.max(dims.w, x + s.w);
    dims.h = Math.max(dims.h, y + s.h);
    x += s.w + padding;
    shelfH = Math.max(shelfH, s.h);
  }
  return { placements, sheets };
}

interface Trimmed {
  w: number;
  h: number;
  ox: number;
  oy: number;
  pixels: Uint8Array;
  key: string;
}

function trimmed(f: IndexedFrame, canvas: [number, number], label: string, forceIndex?: number): Trimmed {
  if (f.pixels.length !== f.w * f.h) throw new Error(`${label}: pixel buffer is ${f.pixels.length}, expected ${f.w * f.h}`);
  const fx = f.ox ?? 0;
  const fy = f.oy ?? 0;
  if (fx < 0 || fy < 0 || fx + f.w > canvas[0] || fy + f.h > canvas[1]) throw new Error(`${label}: frame does not fit its ${canvas[0]}x${canvas[1]} canvas`);
  const box = trimBox(f);
  if (!box) return { w: 0, h: 0, ox: 0, oy: 0, pixels: new Uint8Array(0), key: 'empty' };
  const pixels = new Uint8Array(box.w * box.h);
  for (let y = 0; y < box.h; y++) {
    for (let x = 0; x < box.w; x++) {
      const p = f.pixels[(box.y + y) * f.w + box.x + x]!;
      pixels[y * box.w + x] = forceIndex !== undefined && p !== 0 ? forceIndex : p;
    }
  }
  return { w: box.w, h: box.h, ox: fx + box.x, oy: fy + box.y, pixels, key: `${box.w}x${box.h}:${Buffer.from(pixels).toString('base64')}` };
}

function spriteDef(src: SpriteSource, frames: FrameRect[], sheetId: string, shadowId?: string): SpriteDef {
  const def: SpriteDef = { sheet: sheetId, canvas: src.canvas, pivot: src.pivot, anims: src.anims, frames };
  if (src.facings !== undefined) def.facings = src.facings;
  if (src.layers) def.layers = src.layers;
  if (shadowId) def.shadow = shadowId;
  if (src.mountOffset) def.mountOffset = src.mountOffset;
  if (src.barrelTip) def.barrelTip = src.barrelTip;
  if (src.footprint) def.footprint = src.footprint;
  if (src.occupancy) def.occupancy = src.occupancy;
  return def;
}

/** Packs sprites into sheets and builds the atlas document. Pure: nothing is written. */
export function packSprites(sources: readonly SpriteSource[], palette: Palette, opts: PackOptions = {}): PackResult {
  const maxSize = opts.maxSize ?? MAX_SHEET;
  const padding = opts.padding ?? 1;
  const ids = new Set<string>();

  // Expand shadows into sibling sprites, then group by sheet.
  interface Job {
    id: string;
    src: SpriteSource;
    frames: Trimmed[];
    shadowId?: string;
  }
  const groups = new Map<string, Job[]>();
  for (const src of [...sources].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    if (ids.has(src.id)) throw new Error(`duplicate sprite id ${src.id}`);
    ids.add(src.id);
    const jobs = groups.get(src.sheet) ?? [];
    groups.set(src.sheet, jobs);
    const hasShadow = src.frames.some((f) => f.shadow);
    const shadowId = hasShadow ? `${src.id}.shadow` : undefined;
    jobs.push({ id: src.id, src, frames: src.frames.map((f, i) => trimmed(f, src.canvas, `${src.id} frame ${i}`)), shadowId });
    if (shadowId) {
      if (ids.has(shadowId)) throw new Error(`duplicate sprite id ${shadowId}`);
      ids.add(shadowId);
      const empty: IndexedFrame = { w: 0, h: 0, pixels: new Uint8Array(0) };
      const shadowFrames = src.frames.map((f, i) => trimmed(f.shadow ?? empty, src.canvas, `${shadowId} frame ${i}`, palette.shadow));
      jobs.push({ id: shadowId, src, frames: shadowFrames });
    }
  }

  const atlas: AtlasDoc = {
    version: 1,
    cell: 24,
    palette: 'assets/palette/palette.json',
    remapKey: { start: REMAP_START, length: REMAP_LENGTH, keyColors: palette.colors.slice(REMAP_START, REMAP_START + REMAP_LENGTH) },
    sheets: [],
    sprites: {},
  };
  const sheets: PackedSheet[] = [];

  for (const group of [...groups.keys()].sort()) {
    const jobs = groups.get(group)!;
    // Unique bitmaps in first-seen order.
    const unique: Trimmed[] = [];
    const slot = new Map<string, number>();
    for (const job of jobs) {
      for (const t of job.frames) {
        if (t.w === 0 || slot.has(t.key)) continue;
        slot.set(t.key, unique.length);
        unique.push(t);
      }
    }
    const packed = shelfPack(unique, maxSize, padding);
    const sheetCount = Math.max(1, packed.sheets.length);
    const base = sheets.length;
    for (let s = 0; s < sheetCount; s++) {
      const dims = packed.sheets[s] ?? { w: 1, h: 1 };
      sheets.push({ id: `${group}${s}`, w: Math.max(1, dims.w), h: Math.max(1, dims.h), remappable: false, indices: new Uint8Array(Math.max(1, dims.w) * Math.max(1, dims.h)) });
    }
    unique.forEach((t, u) => {
      const p = packed.placements[u]!;
      const sheet = sheets[base + p.sheet]!;
      for (let y = 0; y < t.h; y++) {
        for (let x = 0; x < t.w; x++) {
          const idx = t.pixels[y * t.w + x]!;
          sheet.indices[(p.y + y) * sheet.w + p.x + x] = idx;
          if (idx >= REMAP_START && idx < REMAP_START + REMAP_LENGTH) sheet.remappable = true;
        }
      }
    });
    for (const job of jobs) {
      // A sprite lives on one sheet: the sheet of its first non-empty frame.
      let sheetIndex = -1;
      const rects: FrameRect[] = job.frames.map((t) => {
        if (t.w === 0) return { x: 0, y: 0, w: 0, h: 0, ox: 0, oy: 0 };
        const p = packed.placements[slot.get(t.key)!]!;
        if (sheetIndex < 0) sheetIndex = p.sheet;
        else if (sheetIndex !== p.sheet) throw new Error(`${job.id}: frames spilled over two sheets; split the sprite into its own sheet group`);
        return { x: p.x, y: p.y, w: t.w, h: t.h, ox: t.ox, oy: t.oy };
      });
      atlas.sprites[job.id] = spriteDef(job.src, rects, sheets[base + Math.max(0, sheetIndex)]!.id, job.shadowId);
    }
  }
  atlas.sheets = sheets.map((s) => ({ id: s.id, file: `sheets/${s.id}.png`, w: s.w, h: s.h, remappable: s.remappable }));
  const checked = v.parse(AtlasSchema, atlas);
  const problems = checkAtlas(checked);
  if (problems.length > 0) throw new Error(`atlas check failed:\n  ${problems.join('\n  ')}`);
  return { atlas: checked, sheets };
}

/** Palette indices to RGBA bytes: 0 transparent, everything else opaque. */
export function indicesToRgba(indices: Uint8Array, palette: Palette): Uint8Array {
  const rgb = palette.colors.map((h) => Number.parseInt(h.slice(1), 16));
  const out = new Uint8Array(indices.length * 4);
  for (let i = 0; i < indices.length; i++) {
    const idx = indices[i]!;
    if (idx === 0) continue;
    const c = rgb[idx]!;
    out[i * 4] = (c >> 16) & 0xff;
    out[i * 4 + 1] = (c >> 8) & 0xff;
    out[i * 4 + 2] = c & 0xff;
    out[i * 4 + 3] = 255;
  }
  return out;
}

export function encodePng(w: number, h: number, rgba: Uint8Array): Buffer {
  const png = new PNG({ width: w, height: h });
  png.data = Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength);
  return PNG.sync.write(png, { colorType: 6 });
}

/**
 * Writes sheets and atlas.json under `outDir` (default public/assets/),
 * removing sheet PNGs no longer produced.
 */
export function writePack(result: PackResult, palette: Palette, outDir: string = PUBLIC_ASSETS): string[] {
  const sheetDir = join(outDir, 'sheets');
  mkdirSync(sheetDir, { recursive: true });
  const keep = new Set(result.sheets.map((s) => `${s.id}.png`));
  for (const f of readdirSync(sheetDir)) if (f.endsWith('.png') && !keep.has(f)) rmSync(join(sheetDir, f));
  const written: string[] = [];
  for (const s of result.sheets) {
    const file = join(sheetDir, `${s.id}.png`);
    writeFileSync(file, encodePng(s.w, s.h, indicesToRgba(s.indices, palette)));
    written.push(file);
  }
  const atlasFile = join(outDir, 'atlas.json');
  writeFileSync(atlasFile, `${JSON.stringify(result.atlas, null, 1)}\n`);
  written.push(atlasFile);
  return written;
}

/**
 * Every sprite the game ships: the pipeline test arrow, the rendered models
 * (card 602), the terrain tiles (card 603), the infantry (card 604), and the
 * effects, projectiles, shroud edges, cursors and HUD pieces (card 605),
 * and the UI chrome, fonts, emblems, screens and cameos (card 606).
 */
export function allSprites(): SpriteSource[] {
  return [arrowSprite(), ...modelSprites(), ...tileSprites(), ...infantrySpriteSources(), ...card605Sprites(), ...card606Sprites()];
}

/** The card 606 sprites alone, on sheet groups of their own (chrome, font, emblems, screens, cameos). */
export function card606Sprites(): SpriteSource[] {
  return [...chromeSprites(), ...fontSprites(), ...emblemAndScreenSprites(), ...cameoSprites()];
}

/** The card 605 sprites alone, each group on sheets of its own (fx, proj, shroud, cursors, hud). */
export function card605Sprites(): SpriteSource[] {
  return [...fxSprites(), ...projectileSprites(), ...shroudSprites(), ...cursorSprites(), ...hudSprites()];
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const palette = loadPalette();
  const result = packSprites(allSprites(), palette);
  writePack(result, palette);
  const frames = Object.values(result.atlas.sprites).reduce((n, s) => n + s.frames.length, 0);
  console.log(
    `Atlas written: ${Object.keys(result.atlas.sprites).length} sprites, ${frames} frames, ` +
      `${result.sheets.length} sheet(s): ${result.sheets.map((s) => `${s.id} ${s.w}x${s.h}${s.remappable ? ' remap' : ''}`).join(', ')}.`,
  );
}
