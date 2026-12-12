/**
 * Bitmap fonts (card 606, research/11 section 5). Sheet group `font`.
 *
 * - `font.m5x7.<codepoint>`: m5x7 by Daniel Linssen (CC0), HUD, sidebar
 *   and tooltip text. Native size: 64 font units per pixel.
 * - `font.heading.<codepoint>`: Press Start 2P (SIL OFL 1.1), large
 *   titles and menu headings only. Native size: 125 font units per pixel.
 * - `font.led.<0..9|minus|dollar|blank>`: hand-authored 6 x 9 green LED
 *   glyphs for the credits counter, unlit segments shown dark.
 *
 * Code points are decimal (`font.m5x7.65` is "A"). Each font covers
 * printable ASCII 32..126 plus the symbols in `FONT_SYMBOLS` that the
 * font has. Glyphs are white (palette index 2) so the runtime can tint.
 *
 * Metrics ride in the atlas fields (see tools/font.ts): advance =
 * `canvas[0]`, line height = `canvas[1]`, baseline = `pivot[1]`, left
 * bearing = the frame's `ox`. `FONT_INFO` repeats the per-font numbers.
 */
import { fileURLToPath } from 'node:url';
import type { SpriteSource } from '../../../tools/pack';
import { rasterizeTtf, type RasterFont } from '../../../tools/font';
import { C, IndexedCanvas, rows, toFrame } from '../../../tools/ui-sprites';

export const FONT_SHEET = 'font';
export const FONT_DIR = fileURLToPath(new URL('../../fonts/', import.meta.url));

/** Printable ASCII. */
export const ASCII_CODES: readonly number[] = Array.from({ length: 95 }, (_, i) => 32 + i);
/** Extra symbols, kept where the font has them: copyright, degree, times, middle dot, arrows, triangles, bullet, cent, pound. */
export const FONT_SYMBOLS: readonly number[] = [0xa9, 0xb0, 0xd7, 0xb7, 0x2190, 0x2191, 0x2192, 0x2193, 0x25b2, 0x25bc, 0x2022, 0xa2, 0xa3];

export const FONT_FILES = {
  m5x7: { file: 'm5x7.ttf', unitsPerPixel: 64 },
  heading: { file: 'PressStart2P-Regular.ttf', unitsPerPixel: 125 },
} as const;
export type FontName = keyof typeof FONT_FILES;

const cache = new Map<FontName, RasterFont>();

/** The rasterized font (cached per process). */
export function rasterFont(name: FontName): RasterFont {
  let f = cache.get(name);
  if (!f) {
    const spec = FONT_FILES[name];
    f = rasterizeTtf(`${FONT_DIR}${spec.file}`, name, spec.unitsPerPixel, [...ASCII_CODES, ...FONT_SYMBOLS]);
    cache.set(name, f);
  }
  return f;
}

export interface FontInfo {
  lineHeight: number;
  baseline: number;
}

export function fontInfo(name: FontName): FontInfo {
  const f = rasterFont(name);
  return { lineHeight: f.lineHeight, baseline: f.ascent };
}

function glyphSprites(name: FontName): SpriteSource[] {
  const f = rasterFont(name);
  return f.glyphs.map((g) => {
    const pixels = new Uint8Array(g.w * g.h);
    for (let i = 0; i < pixels.length; i++) if (g.ink[i]) pixels[i] = C.white;
    return {
      id: `font.${name}.${g.code}`,
      sheet: FONT_SHEET,
      canvas: [g.advance, f.lineHeight],
      pivot: [0, f.ascent],
      anims: { idle: { start: 0, length: 1, fps: 0 } },
      frames: [g.w === 0 ? { w: 0, h: 0, pixels: new Uint8Array(0) } : { w: g.w, h: g.h, pixels, ox: g.bearing, oy: f.ascent - g.top }],
    };
  });
}

// ---------------------------------------------------------------- LED digits

export const LED_W = 6;
export const LED_H = 9;
/** Pen advance of an LED glyph: 6 px of glyph plus a 1 px gap. */
export const LED_ADVANCE = 7;

/** Segment masks a..g (top, top right, bottom right, bottom, bottom left, top left, middle). */
const SEGMENTS: Record<string, string> = {
  '0': 'abcdef',
  '1': 'bc',
  '2': 'abged',
  '3': 'abgcd',
  '4': 'fgbc',
  '5': 'afgcd',
  '6': 'afgedc',
  '7': 'abc',
  '8': 'abcdefg',
  '9': 'abcdfg',
  minus: 'g',
  blank: '',
};

function segmentPixels(seg: string): [number, number][] {
  const span = (x0: number, x1: number, y: number): [number, number][] => Array.from({ length: x1 - x0 + 1 }, (_, i) => [x0 + i, y]);
  const col = (x: number, y0: number, y1: number): [number, number][] => Array.from({ length: y1 - y0 + 1 }, (_, i) => [x, y0 + i]);
  switch (seg) {
    case 'a':
      return span(1, 4, 0);
    case 'b':
      return col(5, 1, 3);
    case 'c':
      return col(5, 5, 7);
    case 'd':
      return span(1, 4, 8);
    case 'e':
      return col(0, 5, 7);
    case 'f':
      return col(0, 1, 3);
    default:
      return span(1, 4, 4);
  }
}

function ledGlyph(lit: string): IndexedCanvas {
  const c = new IndexedCanvas(LED_W, LED_H);
  for (const s of 'abcdefg') {
    const on = lit.includes(s);
    for (const [x, y] of segmentPixels(s)) c.set(x, y, on ? C.radar : C.radarDark);
  }
  // Lit segments get a slightly darker tip pixel so they read as bars, not lines.
  for (const s of lit) {
    const px = segmentPixels(s);
    const [x, y] = px[px.length - 1]!;
    if (px.length > 3) c.set(x, y, C.green);
  }
  return c;
}

const DOLLAR = ['..#...', '.####.', '#.#...', '#.#...', '.###..', '..#.#.', '..#.#.', '####..', '..#...'];

function ledSprites(): SpriteSource[] {
  const make = (name: string, c: IndexedCanvas): SpriteSource => ({
    id: `font.led.${name}`,
    sheet: FONT_SHEET,
    canvas: [LED_ADVANCE, LED_H],
    pivot: [0, LED_H],
    anims: { idle: { start: 0, length: 1, fps: 0 } },
    frames: [toFrame(c)],
  });
  const out = Object.entries(SEGMENTS).map(([name, lit]) => make(name, ledGlyph(lit)));
  const dollar = new IndexedCanvas(LED_W, LED_H);
  rows(dollar, 0, 0, DOLLAR, { '#': C.radar });
  out.push(make('dollar', dollar));
  return out;
}

let all: SpriteSource[] | null = null;

export function fontSprites(): SpriteSource[] {
  all ??= [...glyphSprites('m5x7'), ...glyphSprites('heading'), ...ledSprites()];
  return all;
}

// ---------------------------------------------------------------- baking text into art

/** Width in pixels of a string set in a font (sum of advances; unknown characters count as "?"). */
export function measureText(name: FontName, text: string): number {
  const f = rasterFont(name);
  let w = 0;
  for (const ch of text) w += (f.glyphs.find((g) => g.code === ch.codePointAt(0)) ?? f.glyphs.find((g) => g.code === 63)!).advance;
  return w;
}

/**
 * Bakes text into an indexed canvas at build time (overlays, title plate).
 * (x, y) is the pen position on the baseline; `scale` blows each pixel up.
 */
export function drawText(c: IndexedCanvas, name: FontName, x: number, y: number, text: string, color: number, scale = 1): void {
  const f = rasterFont(name);
  let pen = x;
  for (const ch of text) {
    const g = f.glyphs.find((gl) => gl.code === ch.codePointAt(0)) ?? f.glyphs.find((gl) => gl.code === 63)!;
    for (let gy = 0; gy < g.h; gy++) {
      for (let gx = 0; gx < g.w; gx++) {
        if (!g.ink[gy * g.w + gx]) continue;
        for (let sy = 0; sy < scale; sy++) for (let sx = 0; sx < scale; sx++) c.set(pen + (g.bearing + gx) * scale + sx, y + (gy - g.top) * scale + sy, color);
      }
    }
    pen += g.advance * scale;
  }
}
