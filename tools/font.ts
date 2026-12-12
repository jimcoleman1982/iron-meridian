/**
 * TTF to glyph bitmaps (card 606, research/11 section 5). Pixel fonts are
 * drawn on a grid of font units, so at their native size every outline
 * edge falls on a pixel boundary: rasterizing at that size with a
 * pixel-center, nonzero-winding test reproduces the designer's pixels
 * exactly, with no anti-aliasing (canvas `fillText` would blur them).
 *
 * Parsing uses opentype.js (pure JS, pinned); the rasterizer is our own.
 * Curves are flattened into short lines, so a font with curves still
 * comes out, just without the guarantee of exactness.
 *
 * Atlas convention for a glyph sprite (the atlas schema has no extra
 * fields, so the metrics ride in the existing ones):
 * - `canvas` = [advance, lineHeight]: the pen moves `canvas[0]` pixels.
 * - `pivot` = [0, baseline]: the baseline row, counted from the line top.
 * - the frame's `ox` is the left bearing and `oy` places the ink in the line.
 * Draw a glyph at (penX, lineTop + baseline) like any sprite:
 * (x - pivot[0] + ox, y - pivot[1] + oy).
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type * as OpenType from 'opentype.js';
import type { PathCommand } from 'opentype.js';

// The package's ESM build has no default export and its CommonJS build has no
// named ones under Node's loader, so load the CommonJS build the same way in
// tsx and Vitest.
const { parse } = createRequire(import.meta.url)('opentype.js') as typeof OpenType;

export interface RasterGlyph {
  code: number;
  /** Ink box size; 0 x 0 for blank glyphs such as space. */
  w: number;
  h: number;
  /** 1 for ink, 0 for empty, row-major w * h. */
  ink: Uint8Array;
  /** Pixels from the pen position to the left edge of the ink. Never negative here. */
  bearing: number;
  /** Rows from the top of the ink box up to the baseline (ink above the baseline is positive). */
  top: number;
  /** Pen advance in pixels. */
  advance: number;
}

export interface RasterFont {
  name: string;
  /** Font units per pixel at the native size. */
  unitsPerPixel: number;
  /** Rows above the baseline (the tallest ink in the set). */
  ascent: number;
  /** Rows below the baseline (the deepest ink in the set). */
  descent: number;
  /** ascent + descent + gap. */
  lineHeight: number;
  glyphs: RasterGlyph[];
}

type Seg = [number, number, number, number];

/** Flattens path commands into closed line segments, in pixels (y down). */
function segments(cmds: readonly PathCommand[]): Seg[] {
  const out: Seg[] = [];
  let sx = 0;
  let sy = 0;
  let x = 0;
  let y = 0;
  const to = (nx: number, ny: number): void => {
    if (nx !== x || ny !== y) out.push([x, y, nx, ny]);
    x = nx;
    y = ny;
  };
  for (const c of cmds) {
    if (c.type === 'M') {
      if (x !== sx || y !== sy) to(sx, sy);
      x = sx = c.x!;
      y = sy = c.y!;
    } else if (c.type === 'L') to(c.x!, c.y!);
    else if (c.type === 'Q') {
      const [x0, y0] = [x, y];
      for (let i = 1; i <= 8; i++) {
        const t = i / 8;
        const u = 1 - t;
        to(u * u * x0 + 2 * u * t * c.x1! + t * t * c.x!, u * u * y0 + 2 * u * t * c.y1! + t * t * c.y!);
      }
    } else if (c.type === 'C') {
      const [x0, y0] = [x, y];
      for (let i = 1; i <= 12; i++) {
        const t = i / 12;
        const u = 1 - t;
        to(
          u * u * u * x0 + 3 * u * u * t * c.x1! + 3 * u * t * t * c.x2! + t * t * t * c.x!,
          u * u * u * y0 + 3 * u * u * t * c.y1! + 3 * u * t * t * c.y2! + t * t * t * c.y!,
        );
      }
    } else to(sx, sy);
  }
  if (x !== sx || y !== sy) to(sx, sy);
  return out;
}

/** Nonzero winding number of a point against closed segments. */
function winding(segs: readonly Seg[], px: number, py: number): number {
  let wn = 0;
  for (const [x0, y0, x1, y1] of segs) {
    if (y0 <= py) {
      if (y1 > py && (x1 - x0) * (py - y0) - (px - x0) * (y1 - y0) > 0) wn++;
    } else if (y1 <= py && (x1 - x0) * (py - y0) - (px - x0) * (y1 - y0) < 0) wn--;
  }
  return wn;
}

/** Rasterizes one glyph's outline at a size where `unitsPerPixel` font units make one pixel. */
function rasterGlyph(code: number, cmds: readonly PathCommand[], advanceUnits: number, unitsPerPixel: number): RasterGlyph {
  const segs = segments(cmds);
  const advance = Math.round(advanceUnits / unitsPerPixel);
  if (segs.length === 0) return { code, w: 0, h: 0, ink: new Uint8Array(0), bearing: 0, top: 0, advance };
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const s of segs) {
    x0 = Math.min(x0, s[0], s[2]);
    x1 = Math.max(x1, s[0], s[2]);
    y0 = Math.min(y0, s[1], s[3]);
    y1 = Math.max(y1, s[1], s[3]);
  }
  const gx0 = Math.floor(x0);
  const gy0 = Math.floor(y0);
  const gw = Math.ceil(x1) - gx0;
  const gh = Math.ceil(y1) - gy0;
  const full = new Uint8Array(gw * gh);
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) if (winding(segs, gx0 + x + 0.5, gy0 + y + 0.5) !== 0) full[y * gw + x] = 1;
  // Trim to the ink (outlines can carry empty margins).
  let tx0 = gw;
  let ty0 = gh;
  let tx1 = -1;
  let ty1 = -1;
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      if (!full[y * gw + x]) continue;
      tx0 = Math.min(tx0, x);
      tx1 = Math.max(tx1, x);
      ty0 = Math.min(ty0, y);
      ty1 = Math.max(ty1, y);
    }
  }
  if (tx1 < 0) return { code, w: 0, h: 0, ink: new Uint8Array(0), bearing: 0, top: 0, advance };
  const w = tx1 - tx0 + 1;
  const h = ty1 - ty0 + 1;
  const ink = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) ink[y * w + x] = full[(ty0 + y) * gw + tx0 + x]!;
  return { code, w, h, ink, bearing: gx0 + tx0, top: -(gy0 + ty0), advance };
}

/**
 * Reads a TTF and rasterizes the given code points (those the font has) at
 * the native pixel size. `gap` blank rows are added below each line.
 */
export function rasterizeTtf(file: string, name: string, unitsPerPixel: number, codes: readonly number[], gap = 1): RasterFont {
  const bytes = readFileSync(file);
  const font = parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  const size = font.unitsPerEm / unitsPerPixel;
  const glyphs: RasterGlyph[] = [];
  for (const code of codes) {
    const ch = String.fromCodePoint(code);
    if (!font.hasChar(ch)) continue;
    const g = font.charToGlyph(ch);
    glyphs.push(rasterGlyph(code, g.getPath(0, 0, size).commands, g.advanceWidth ?? 0, unitsPerPixel));
  }
  let ascent = 0;
  let descent = 0;
  for (const g of glyphs) {
    if (g.w === 0) continue;
    if (g.bearing < 0) throw new Error(`${name}: glyph ${g.code} has a negative bearing`);
    if (g.bearing + g.w > g.advance) throw new Error(`${name}: glyph ${g.code} overhangs its advance`);
    ascent = Math.max(ascent, g.top);
    descent = Math.max(descent, g.h - g.top);
  }
  return { name, unitsPerPixel, ascent, descent, lineHeight: ascent + descent + gap, glyphs };
}
