/**
 * Contact sheets for builder review (research/11 section 3.6 step 5).
 * Reads `public/assets/atlas.json` and the packed sheet PNGs (so it shows
 * exactly what the game will load) and writes `build/preview/<sprite>.png`
 * per sprite: every anim, every facing and step, at 3x on a flat grass
 * background, with a label strip. Remappable art is shown in the Concord
 * ramp, plus a strip of the first frame in the raw key colors and every
 * player ramp. A sprite's `.shadow` sibling is composited under it at 45%.
 * Small ticks in the gaps mark the pivot column and row of each cell.
 *
 * Run: npm run preview:art   (also the last step of npm run atlas)
 */
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import * as v from 'valibot';
import paletteJson from '../assets/palette/palette.json';
import {
  AtlasSchema,
  PaletteSchema,
  animLength,
  hexToRgb,
  remapRgba,
  resolveFrameIndex,
  type AtlasDoc,
  type Palette,
  type SpriteDef,
} from '../src/render/atlasData';
import { reduceBlob } from '../src/render/tileset';

export const PREVIEW_DIR = fileURLToPath(new URL('../build/preview/', import.meta.url));
const ASSETS_DIR = fileURLToPath(new URL('../public/assets/', import.meta.url));

const SCALE = 3;
const GAP = 6;
const MARGIN = 6;
const FONT_SCALE = 2;
const SHADOW_ALPHA = 0.45;
const MAX_COLUMNS = 8;
const LABEL_COLOR = 0xfcfcfc;
const STRIP_COLOR = 0x202020;
const TICK_COLOR = 0xfcd800;

// 3 x 5 glyphs, rows top to bottom, 1 = ink.
const GLYPHS: Record<string, string> = {
  A: '010101111101101', B: '110101110101110', C: '011100100100011', D: '110101101101110', E: '111100110100111',
  F: '111100110100100', G: '011100101101011', H: '101101111101101', I: '111010010010111', J: '001001001101010',
  K: '101101110101101', L: '100100100100111', M: '101111111101101', N: '110101101101101', O: '010101101101010',
  P: '110101110100100', Q: '010101101110011', R: '110101110101101', S: '011100010001110', T: '111010010010010',
  U: '101101101101111', V: '101101101101010', W: '101101111111101', X: '101101010101101', Y: '101101010010010',
  Z: '111001010100111', '0': '111101101101111', '1': '010110010010111', '2': '110001010100111', '3': '110001010001110',
  '4': '101101111001001', '5': '111100110001110', '6': '011100111101111', '7': '111001010010010', '8': '111101111101111',
  '9': '111101111001110', '.': '000000000000010', _: '000000000000111', '-': '000000111000000', ':': '000010000010000',
  '(': '010100100100010', ')': '010001001001010', '/': '001001010100100', ' ': '000000000000000', '%': '101001010100101',
};
const GLYPH_W = 4 * FONT_SCALE;
const LINE_H = 7 * FONT_SCALE;

class Canvas {
  readonly data: Uint8Array;
  constructor(
    readonly w: number,
    readonly h: number,
    fill: number,
  ) {
    this.data = new Uint8Array(w * h * 4);
    this.rect(0, 0, w, h, fill);
  }
  set(x: number, y: number, rgb: number): void {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const i = (y * this.w + x) * 4;
    this.data[i] = (rgb >> 16) & 0xff;
    this.data[i + 1] = (rgb >> 8) & 0xff;
    this.data[i + 2] = rgb & 0xff;
    this.data[i + 3] = 255;
  }
  darken(x: number, y: number, alpha: number): void {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const i = (y * this.w + x) * 4;
    for (let c = 0; c < 3; c++) this.data[i + c] = Math.round(this.data[i + c]! * (1 - alpha));
  }
  rect(x: number, y: number, w: number, h: number, rgb: number): void {
    for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) this.set(xx, yy, rgb);
  }
  text(x: number, y: number, s: string, rgb: number): void {
    let cx = x;
    for (const ch of s.toUpperCase()) {
      const g = GLYPHS[ch] ?? GLYPHS[' ']!;
      for (let r = 0; r < 5; r++) {
        for (let c = 0; c < 3; c++) {
          if (g[r * 3 + c] === '1') this.rect(cx + c * FONT_SCALE, y + r * FONT_SCALE, FONT_SCALE, FONT_SCALE, rgb);
        }
      }
      cx += GLYPH_W;
    }
  }
}

export function textWidth(s: string): number {
  return s.length * GLYPH_W;
}

export interface SheetImage {
  w: number;
  h: number;
  data: Uint8Array;
}

/** Reads the atlas and decodes its sheets. */
export function loadPacked(dir: string = ASSETS_DIR): { atlas: AtlasDoc; images: Map<string, SheetImage> } {
  const atlas = v.parse(AtlasSchema, JSON.parse(readFileSync(join(dir, 'atlas.json'), 'utf8')));
  const images = new Map<string, SheetImage>();
  for (const s of atlas.sheets) {
    const png = PNG.sync.read(readFileSync(join(dir, s.file)));
    images.set(s.id, { w: png.width, h: png.height, data: new Uint8Array(png.data) });
  }
  return { atlas, images };
}

/** Copies a sheet and swaps its key colors for a ramp (null keeps the keys). */
function remapped(img: SheetImage, atlas: AtlasDoc, ramp: readonly string[] | null): SheetImage {
  const data = new Uint8Array(img.data);
  if (ramp) remapRgba(data, atlas.remapKey.keyColors.map(hexToRgb), ramp.map(hexToRgb));
  return { w: img.w, h: img.h, data };
}

function blitFrame(out: Canvas, img: SheetImage | undefined, shadowImg: SheetImage | undefined, sp: SpriteDef, shadow: SpriteDef | undefined, index: number, x0: number, y0: number): void {
  if (shadow && shadowImg) {
    const f = shadow.frames[index];
    if (f) {
      for (let y = 0; y < f.h; y++) {
        for (let x = 0; x < f.w; x++) {
          if (shadowImg.data[((f.y + y) * shadowImg.w + f.x + x) * 4 + 3] === 0) continue;
          for (let sy = 0; sy < SCALE; sy++) for (let sx = 0; sx < SCALE; sx++) out.darken(x0 + (f.ox + x) * SCALE + sx, y0 + (f.oy + y) * SCALE + sy, SHADOW_ALPHA);
        }
      }
    }
  }
  const f = sp.frames[index];
  if (!f || !img) return;
  for (let y = 0; y < f.h; y++) {
    for (let x = 0; x < f.w; x++) {
      const i = ((f.y + y) * img.w + f.x + x) * 4;
      if (img.data[i + 3] === 0) continue;
      const rgb = (img.data[i]! << 16) | (img.data[i + 1]! << 8) | img.data[i + 2]!;
      out.rect(x0 + (f.ox + x) * SCALE, y0 + (f.oy + y) * SCALE, SCALE, SCALE, rgb);
    }
  }
}

interface Row {
  label: string;
  cells: { index: number; caption: string; ramp: string | null }[];
}

/** Rows of frames for one sprite: one block per anim, then the remap strip. */
export function previewRows(sp: SpriteDef, remappable: boolean, palette: Palette, defaultRamp: string): Row[] {
  const rows: Row[] = [];
  const facings = sp.facings ?? 1;
  for (const name of Object.keys(sp.anims)) {
    const def = sp.anims[name]!;
    const steps = animLength(sp, name);
    const perFacing = 'ref' in def ? (sp.anims[def.ref] as { perFacing?: boolean } | undefined)?.perFacing === true : def.perFacing === true;
    const kind = 'ref' in def ? ` = ${def.ref}${def.reverse ? ' reversed' : ''}` : '';
    const title = `${name}${kind}: ${perFacing ? `${facings} facings x ` : ''}${steps} step${steps === 1 ? '' : 's'}`;
    const ramp = remappable ? defaultRamp : null;
    if (perFacing && steps === 1) {
      for (let f0 = 0; f0 < facings; f0 += MAX_COLUMNS) {
        const cells = [];
        for (let f = f0; f < Math.min(facings, f0 + MAX_COLUMNS); f++) cells.push({ index: resolveFrameIndex(sp, name, f, 0), caption: `F${f}`, ramp });
        rows.push({ label: f0 === 0 ? title : '', cells });
      }
    } else if (perFacing) {
      for (let f = 0; f < facings; f++) {
        for (let s0 = 0; s0 < steps; s0 += MAX_COLUMNS) {
          const cells = [];
          for (let s = s0; s < Math.min(steps, s0 + MAX_COLUMNS); s++) cells.push({ index: resolveFrameIndex(sp, name, f, s), caption: `F${f} S${s}`, ramp });
          rows.push({ label: f === 0 && s0 === 0 ? title : '', cells });
        }
      }
    } else {
      for (let s0 = 0; s0 < steps; s0 += MAX_COLUMNS) {
        const cells = [];
        for (let s = s0; s < Math.min(steps, s0 + MAX_COLUMNS); s++) cells.push({ index: resolveFrameIndex(sp, name, 0, s), caption: `S${s}`, ramp });
        rows.push({ label: s0 === 0 ? title : '', cells });
      }
    }
  }
  if (remappable) {
    const first = Object.keys(sp.anims)[0];
    const index = first ? resolveFrameIndex(sp, first, 0, 0) : 0;
    const names = [null, ...Object.keys(palette.remapRamps)];
    for (let n0 = 0; n0 < names.length; n0 += MAX_COLUMNS) {
      rows.push({
        label: n0 === 0 ? 'house colors: key band, then each player ramp' : '',
        cells: names.slice(n0, n0 + MAX_COLUMNS).map((r) => ({ index, caption: r === null ? 'KEY' : r.slice(0, 6), ramp: r })),
      });
    }
  }
  return rows;
}

/** Renders one sprite's contact sheet as RGBA. */
export function renderPreview(atlas: AtlasDoc, images: Map<string, SheetImage>, id: string, palette: Palette): Canvas {
  const sp = atlas.sprites[id];
  if (!sp) throw new Error(`unknown sprite ${id}`);
  const sheet = atlas.sheets.find((s) => s.id === sp.sheet)!;
  const shadow = sp.shadow ? atlas.sprites[sp.shadow] : undefined;
  const shadowImg = shadow ? images.get(shadow.sheet) : undefined;
  const defaultRamp = palette.factionRamps.concord ?? Object.keys(palette.remapRamps)[0]!;
  const rows = previewRows(sp, sheet.remappable, palette, defaultRamp);

  const cellW = Math.max(sp.canvas[0] * SCALE, textWidth('F31 S15'));
  const cellH = sp.canvas[1] * SCALE;
  const pitchX = cellW + GAP;
  const rowH = cellH + GAP + LINE_H;
  const header = [
    id,
    `sheet ${sheet.id}${sheet.remappable ? ' (remap)' : ''}  canvas ${sp.canvas[0]}x${sp.canvas[1]}  pivot ${sp.pivot[0]} ${sp.pivot[1]}  frames ${sp.frames.length}${shadow ? '  shadow 45%' : ''}`,
  ];
  let height = MARGIN + header.length * LINE_H + MARGIN;
  for (const r of rows) height += (r.label ? LINE_H : 0) + rowH;
  const widest = Math.max(...rows.map((r) => r.cells.length), 1);
  const width = Math.max(MARGIN * 2 + widest * pitchX, MARGIN * 2 + Math.max(...header.map(textWidth)), MARGIN * 2 + Math.max(...rows.map((r) => textWidth(r.label))));

  const grassRamp = palette.ramps.grass!;
  const grass = hexToRgb(palette.colors[grassRamp.start + 7]!);
  const out = new Canvas(width, height + MARGIN, grass);
  out.rect(0, 0, width, MARGIN + header.length * LINE_H + MARGIN / 2, STRIP_COLOR);
  header.forEach((line, i) => out.text(MARGIN, MARGIN + i * LINE_H, line, LABEL_COLOR));

  const sheetCache = new Map<string | null, SheetImage>();
  const base = images.get(sp.sheet);
  const sheetFor = (ramp: string | null): SheetImage | undefined => {
    if (!base) return undefined;
    if (!sheet.remappable) return base;
    if (!sheetCache.has(ramp)) sheetCache.set(ramp, remapped(base, atlas, ramp === null ? null : palette.remapRamps[ramp]!));
    return sheetCache.get(ramp);
  };

  let y = MARGIN + header.length * LINE_H + MARGIN;
  for (const r of rows) {
    if (r.label) {
      out.rect(0, y - 2, width, LINE_H, STRIP_COLOR);
      out.text(MARGIN, y, r.label, LABEL_COLOR);
      y += LINE_H;
    }
    r.cells.forEach((c, col) => {
      const x0 = MARGIN + col * pitchX;
      const y0 = y + 2;
      const px = x0 + sp.pivot[0] * SCALE + 1;
      const py = y0 + sp.pivot[1] * SCALE + 1;
      out.rect(px, y0 - 2, 1, 2, TICK_COLOR);
      out.rect(px, y0 + cellH, 1, 2, TICK_COLOR);
      out.rect(x0 - 2, py, 2, 1, TICK_COLOR);
      out.rect(x0 + sp.canvas[0] * SCALE, py, 2, 1, TICK_COLOR);
      blitFrame(out, sheetFor(c.ramp), shadowImg, sp, shadow, c.index, x0, y0);
      out.text(x0, y0 + cellH + 3, c.caption, LABEL_COLOR);
    });
    y += rowH;
  }
  return out;
}

/**
 * Sprite ids that get their own preview (shadow siblings are drawn under
 * their owner). Terrain tiles are reviewed as composites by tools/tiles.ts,
 * shroud edges as the composite `shroud.ring.png` below.
 */
export function previewIds(atlas: AtlasDoc): string[] {
  const shadows = new Set(Object.values(atlas.sprites).flatMap((s) => (s.shadow ? [s.shadow] : [])));
  return Object.keys(atlas.sprites)
    .filter((id) => !shadows.has(id) && !id.startsWith('terrain.') && !id.startsWith('shroud.'))
    .sort();
}

/** Draws frame `index` of a sprite with its pivot at (px, py) in logical pixels, at `scale`. */
function blitAt(out: Canvas, img: SheetImage, sp: SpriteDef, index: number, px: number, py: number, scale: number): void {
  const f = sp.frames[index];
  if (!f) return;
  for (let y = 0; y < f.h; y++) {
    for (let x = 0; x < f.w; x++) {
      const i = ((f.y + y) * img.w + f.x + x) * 4;
      if (img.data[i + 3] === 0) continue;
      const rgb = (img.data[i]! << 16) | (img.data[i + 1]! << 8) | img.data[i + 2]!;
      out.rect((px - sp.pivot[0] + f.ox + x) * scale, (py - sp.pivot[1] + f.oy + y) * scale, scale, scale, rgb);
    }
  }
}

/**
 * Shroud review (card 605): a small map with a revealed disc, a ragged
 * reveal, a one-cell hole and lone diagonal cells, drawn through the
 * `shroud.<mask>` tiles over grass at 2x, so the soft ring and every
 * join can be checked by eye.
 */
export function shroudRing(atlas: AtlasDoc, images: Map<string, SheetImage>, palette: Palette): Canvas | null {
  if (!atlas.sprites['shroud.solid']) return null;
  const W = 22;
  const H = 14;
  const mapped = (x: number, y: number): boolean => {
    if (x < 0 || y < 0 || x >= W || y >= H) return false;
    const dx = x - 6;
    const dy = y - 6.5;
    if (dx * dx + dy * dy <= 4.6 * 4.6) return true; // disc
    if (x >= 13 && x <= 19 && y >= 2 && y <= 10 && !(x === 16 && y === 6) && (x + y * 3) % 7 !== 0) return true; // ragged block with a hole
    return (x === 11 && y === 12) || (x === 12 && y === 11) || (x === 20 && y === 12);
  };
  const scale = 2;
  const grassRamp = palette.ramps.grass!;
  const out = new Canvas(W * 24 * scale, H * 24 * scale, hexToRgb(palette.colors[grassRamp.start + 7]!));
  // A faint 24 px grid on the ground so cell borders can be judged.
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) out.rect(x * 24 * scale, y * 24 * scale, scale, scale, hexToRgb(palette.colors[grassRamp.start + 10]!));
  const bits: [number, number][] = [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let id = 'shroud.solid';
      if (mapped(x, y)) {
        let m = 0;
        bits.forEach(([ox, oy], b) => {
          if (mapped(x + ox, y + oy)) m |= 1 << b;
        });
        const r = reduceBlob(m);
        id = r === 255 ? 'shroud.clear' : `shroud.${r}`;
      }
      const sp = atlas.sprites[id];
      if (!sp) throw new Error(`shroud ring needs missing sprite ${id}`);
      blitAt(out, images.get(sp.sheet)!, sp, 0, x * 24, y * 24, scale);
    }
  }
  return out;
}

/**
 * Cursor review (card 605): frame 0 of every `cursor.*` sprite at 3x on
 * grass in a grid, with its name and a red tick at the hotspot (the pivot).
 */
export function cursorSet(atlas: AtlasDoc, images: Map<string, SheetImage>, palette: Palette): Canvas | null {
  const ids = Object.keys(atlas.sprites).filter((id) => id.startsWith('cursor.')).sort();
  if (ids.length === 0) return null;
  const cols = 8;
  const scale = 3;
  const cellW = 40 * scale;
  const cellH = 36 * scale + LINE_H;
  const rows = Math.ceil(ids.length / cols);
  const grassRamp = palette.ramps.grass!;
  const out = new Canvas(cols * cellW + MARGIN * 2, rows * cellH + MARGIN * 2, hexToRgb(palette.colors[grassRamp.start + 7]!));
  ids.forEach((id, i) => {
    const sp = atlas.sprites[id]!;
    const x0 = MARGIN + (i % cols) * cellW;
    const y0 = MARGIN + Math.floor(i / cols) * cellH;
    const ox = Math.floor((40 - sp.canvas[0]) / 2);
    const oy = Math.floor((34 - sp.canvas[1]) / 2);
    out.rect(x0 + ox * scale - 1, y0 + oy * scale - 1, sp.canvas[0] * scale + 2, sp.canvas[1] * scale + 2, hexToRgb(palette.colors[grassRamp.start + 5]!));
    out.rect(x0 + ox * scale, y0 + oy * scale, sp.canvas[0] * scale, sp.canvas[1] * scale, hexToRgb(palette.colors[grassRamp.start + 7]!));
    const first = Object.keys(sp.anims)[0]!;
    const sub = new Canvas(sp.canvas[0] * scale, sp.canvas[1] * scale, 0);
    sub.data.fill(0);
    blitAt(sub, images.get(sp.sheet)!, sp, resolveFrameIndex(sp, first, 0, 0), sp.pivot[0], sp.pivot[1], scale);
    for (let y = 0; y < sub.h; y++) {
      for (let x = 0; x < sub.w; x++) {
        const k = (y * sub.w + x) * 4;
        if (sub.data[k + 3] === 0) continue;
        out.set(x0 + ox * scale + x, y0 + oy * scale + y, (sub.data[k]! << 16) | (sub.data[k + 1]! << 8) | sub.data[k + 2]!);
      }
    }
    const hx = x0 + (ox + sp.pivot[0]) * scale + 1;
    const hy = y0 + (oy + sp.pivot[1]) * scale + 1;
    out.rect(hx - 4, hy, 3, 1, 0xff2020);
    out.rect(hx + 2, hy, 3, 1, 0xff2020);
    out.rect(hx, hy - 4, 1, 3, 0xff2020);
    out.rect(hx, hy + 2, 1, 3, 0xff2020);
    out.text(x0, y0 + 34 * scale + 2, id.slice('cursor.'.length), LABEL_COLOR);
  });
  return out;
}

export function writePreviews(dir: string = ASSETS_DIR, outDir: string = PREVIEW_DIR): string[] {
  const palette = v.parse(PaletteSchema, paletteJson);
  const { atlas, images } = loadPacked(dir);
  mkdirSync(outDir, { recursive: true });
  for (const f of readdirSync(outDir)) if (f.endsWith('.png')) rmSync(join(outDir, f));
  const written: string[] = [];
  const save = (name: string, c: Canvas): void => {
    const png = new PNG({ width: c.w, height: c.h });
    png.data = Buffer.from(c.data);
    const file = join(outDir, `${name}.png`);
    writeFileSync(file, PNG.sync.write(png));
    written.push(file);
  };
  for (const id of previewIds(atlas)) save(id, renderPreview(atlas, images, id, palette));
  const ring = shroudRing(atlas, images, palette);
  if (ring) save('shroud.ring', ring);
  const cursors = cursorSet(atlas, images, palette);
  if (cursors) save('cursor.set', cursors);
  return written;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const files = writePreviews();
  console.log(`Contact sheets written: ${files.length} in build/preview/.`);
}
