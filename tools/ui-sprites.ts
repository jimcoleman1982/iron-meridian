/**
 * Pixel drawing kit for cursors and HUD pieces (card 605): lines, rings,
 * filled polygons and discs at pixel centers, ASCII glyph rows, 90 degree
 * turns, a colored inner rim and the dark outer outline that 1990s RTS
 * cursors wore. Definitions live in assets/src/ui; this is machinery only.
 * Deterministic: integer loops and plain arithmetic.
 */
import paletteJson from '../assets/palette/palette.json';
import { IndexedCanvas, outline, ramp, toFrame } from './effects';
import type { IndexedFrame } from './pack';

export { IndexedCanvas, outline, ramp, toFrame };
export type { IndexedFrame };

/** The UI palette indices by name (2..15). */
export const C = {
  white: paletteJson.ui.white,
  black: paletteJson.ui.nearBlack,
  dark: paletteJson.ui.uiDark,
  mid: paletteJson.ui.uiMid,
  light: paletteJson.ui.uiLight,
  hi: paletteJson.ui.uiHighlight,
  green: paletteJson.ui.healthGreen,
  yellow: paletteJson.ui.healthYellow,
  red: paletteJson.ui.healthRed,
  radar: paletteJson.ui.radarGreen,
  radarDark: paletteJson.ui.radarDark,
  brass: paletteJson.ui.brass,
  pureRed: paletteJson.ui.pureRed,
  blue: paletteJson.ui.pureBlue,
} as const;

export type Pt = readonly [number, number];

/** Integer line (Bresenham) between pixel coordinates, inclusive. */
export function line(c: IndexedCanvas, x0: number, y0: number, x1: number, y1: number, color: number): void {
  let x = Math.round(x0);
  let y = Math.round(y0);
  const xe = Math.round(x1);
  const ye = Math.round(y1);
  const dx = Math.abs(xe - x);
  const dy = -Math.abs(ye - y);
  const sx = x < xe ? 1 : -1;
  const sy = y < ye ? 1 : -1;
  let err = dx + dy;
  for (;;) {
    c.set(x, y, color);
    if (x === xe && y === ye) return;
    const e2 = 2 * err;
    if (e2 >= dy) {
      err += dy;
      x += sx;
    }
    if (e2 <= dx) {
      err += dx;
      y += sy;
    }
  }
}

/** Fills a polygon (pixel-center test, even-odd), coordinates in pixels. */
export function fillPoly(c: IndexedCanvas, pts: readonly Pt[], color: number): void {
  for (let y = 0; y < c.h; y++) {
    for (let x = 0; x < c.w; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      let hit = false;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const [xi, yi] = pts[i]!;
        const [xj, yj] = pts[j]!;
        if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) hit = !hit;
      }
      if (hit) c.set(x, y, color);
    }
  }
}

/** Filled ellipse centered on (cx, cy) in pixel coordinates (pixel centers inside). */
export function disc(c: IndexedCanvas, cx: number, cy: number, rx: number, ry: number, color: number): void {
  for (let y = 0; y < c.h; y++) {
    for (let x = 0; x < c.w; x++) {
      const dx = (x + 0.5 - cx) / rx;
      const dy = (y + 0.5 - cy) / ry;
      if (dx * dx + dy * dy <= 1) c.set(x, y, color);
    }
  }
}

/** A ring of a thickness around (cx, cy). */
export function ring(c: IndexedCanvas, cx: number, cy: number, r: number, width: number, color: number, from = 0, to = 2 * Math.PI): void {
  for (let y = 0; y < c.h; y++) {
    for (let x = 0; x < c.w; x++) {
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (Math.abs(d - r) > width / 2) continue;
      let a = Math.atan2(dx, -dy); // 0 north, clockwise
      if (a < 0) a += 2 * Math.PI;
      if (from <= to ? a >= from && a <= to : a >= from || a <= to) c.set(x, y, color);
    }
  }
}

/** Rotates a point around (cx, cy) by `turns` clockwise (y down). */
export function rot(p: Pt, cx: number, cy: number, turns: number): [number, number] {
  const a = turns * 2 * Math.PI;
  const ca = Math.cos(a);
  const sa = Math.sin(a);
  const dx = p[0] - cx;
  const dy = p[1] - cy;
  return [cx + dx * ca - dy * sa, cy + dx * sa + dy * ca];
}

/** Paints ASCII rows at (x0, y0): each character looks up a palette index, `.` and space skip. */
export function rows(c: IndexedCanvas, x0: number, y0: number, art: readonly string[], key: Readonly<Record<string, number>>): void {
  art.forEach((row, y) => {
    [...row].forEach((ch, x) => {
      const idx = key[ch];
      if (idx) c.set(x0 + x, y0 + y, idx);
    });
  });
}

/** Turns a square canvas a quarter turn clockwise `n` times (exact pixels). */
export function quarterTurn(c: IndexedCanvas, n: number): IndexedCanvas {
  let cur = c;
  for (let k = 0; k < ((n % 4) + 4) % 4; k++) {
    const out = new IndexedCanvas(cur.h, cur.w);
    for (let y = 0; y < cur.h; y++) for (let x = 0; x < cur.w; x++) out.set(cur.h - 1 - y, x, cur.get(x, y));
    cur = out;
  }
  return cur;
}

/** Point (x, y) carried through `quarterTurn` of a w x h canvas. */
export function quarterTurnPoint(x: number, y: number, w: number, h: number, n: number): [number, number] {
  let px = x;
  let py = y;
  let cw = w;
  let ch = h;
  for (let k = 0; k < ((n % 4) + 4) % 4; k++) {
    [px, py] = [ch - 1 - py, px];
    [cw, ch] = [ch, cw];
  }
  return [px, py];
}

/** Recolors the opaque pixels of `c` that touch transparency (4-neighbor) to `color`: an inner rim. */
export function rim(c: IndexedCanvas, color: number, only?: number): IndexedCanvas {
  const out = new IndexedCanvas(c.w, c.h);
  out.pixels.set(c.pixels);
  for (let y = 0; y < c.h; y++) {
    for (let x = 0; x < c.w; x++) {
      const p = c.get(x, y);
      if (!p || (only !== undefined && p !== only)) continue;
      if (!c.get(x - 1, y) || !c.get(x + 1, y) || !c.get(x, y - 1) || !c.get(x, y + 1)) out.set(x, y, color);
    }
  }
  return out;
}

/** Copies non-zero pixels of `src` onto `dst`. */
export function over(dst: IndexedCanvas, src: IndexedCanvas, dx = 0, dy = 0): IndexedCanvas {
  for (let y = 0; y < src.h; y++) for (let x = 0; x < src.w; x++) if (src.get(x, y)) dst.set(x + dx, y + dy, src.get(x, y));
  return dst;
}

/** Replaces every opaque pixel with one color (a greyed-out copy). */
export function tint(c: IndexedCanvas, color: number): IndexedCanvas {
  const out = new IndexedCanvas(c.w, c.h);
  for (let i = 0; i < c.pixels.length; i++) if (c.pixels[i]) out.pixels[i] = color;
  return out;
}

/** A red diagonal slash through a canvas: the shared "not allowed" mark. */
export function slash(c: IndexedCanvas, x0: number, y0: number, x1: number, y1: number): void {
  line(c, x0, y0, x1, y1, C.pureRed);
  line(c, x0 + 1, y0, x1 + 1, y1, C.pureRed);
}

/** The cursor finish: a 1 px near-black outline on all eight sides. */
export function finish(c: IndexedCanvas): IndexedFrame {
  return toFrame(outline(c, C.black, true));
}
