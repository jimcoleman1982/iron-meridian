/**
 * Sidebar and menu chrome (card 606, research/06 sections 2 and 3,
 * research/11 section 2.2). Sheet group `chrome`. All shapes are ours.
 *
 * Two skins, `concord` (clean concrete, off-white, brass lines) and
 * `directorate` (ribbed red-brown metal, rivets, ochre markings), with ids
 * `ui.chrome.<skin>.<piece>`, plus `ui.chrome.shared.<piece>` for pieces
 * both skins use. Every piece has pivot [0, 0] (draw at its top-left)
 * unless noted. State anims are one frame each.
 *
 * Per skin:
 * - `tab` 160 x 16: `normal`, `pressed`, `flash` (money short). Text is
 *   drawn by the runtime. `tab_bar` 16 x 16 tiles the bar between tabs.
 * - `radar_frame` 160 x 138 with a see-through 146 x 130 window at (7, 4).
 * - `radar_doors` 146 x 130 over the window: `on` (4 frames, closed to
 *   nearly open, then draw nothing) and `off` (the same reversed).
 * - `panel_top` 160 x 26 (button row), `panel_strip` 160 x 192 (behind the
 *   two build columns, with dark slot wells), `panel_bottom` 160 x 28
 *   (scroll arrow row).
 * - `repair`, `sell`, `map` 46 x 22: `normal`, `pressed`, `disabled`.
 *   Repair and sell are sticky toggles: show `pressed` while the mode is on.
 * - `arrow_up`, `arrow_down` 32 x 24: `normal`, `pressed`, `disabled`.
 * - `power_frame` 16 wide: anims `top` (16 x 4), `mid` (16 x 1, stretch
 *   it), `bottom` (16 x 4). The fill goes inside at x 4..11.
 * - `panel` menu 9-slice, 8 x 8 pieces: anims `nw n ne w c e sw s se`;
 *   tile `n s w e c`, never stretch the corners.
 * - `button` 9-slice, 4 x 4 pieces: anims `<state>_<piece>` with states
 *   `normal`, `pressed`, `disabled`.
 * - `slider_track` 4 x 6: `left`, `mid`, `right`. `slider_knob` 8 x 12:
 *   `normal`, `pressed`, `disabled`. `checkbox` 10 x 10: `off`, `on`,
 *   `disabled_off`, `disabled_on`. `dropdown` 12 x 12: `normal`,
 *   `pressed`, `disabled`.
 *
 * Shared:
 * - `power_fill` 8 x 1: `green`, `yellow`, `red`; stretch it down the bar.
 * - `power_marker` 16 x 5: the drain marker, pivot [0, 2] (its middle row
 *   sits on the drain level).
 * - `radar_static` 146 x 130: anim `idle`, 8 frames at 15 fps, looping.
 * - `clock` 64 x 48: the build clock wipe, anim `wipe` with 54 steps
 *   (step k shades what is still to build after k of 54 steps; draw
 *   nothing when done). `hold`, `ready`, `dark` 64 x 48: one-frame overlays
 *   (`dark` is the busy-category shade).
 * - `progress_fill` 1 x 6: the loading bar fill, stretch it across
 *   `LOADING_BAR` (see emblems.ts).
 */
import type { AnimDef } from '../../../src/render/atlasData';
import type { SpriteSource } from '../../../tools/pack';
import { freeNoise, rnd } from '../tiles/kit';
import { outline } from '../../../tools/effects';
import { C, IndexedCanvas, disc, fillPoly, line, over, ramp, ring, tint, toFrame, type IndexedFrame } from '../../../tools/ui-sprites';
import { wrench } from './cursors';
import { drawText, measureText } from './font';

export const CHROME_SHEET = 'chrome';
export const SKINS = ['concord', 'directorate'] as const;
export type Skin = (typeof SKINS)[number];
export const STATES = ['normal', 'pressed', 'disabled'] as const;
export type ButtonState = (typeof STATES)[number];

/**
 * Where the pieces go, in logical pixels of the 640 x 400 screen
 * (research/06 section 2.1). The sidebar occupies x 480..639.
 */
export const SIDEBAR_LAYOUT = {
  x: 480,
  width: 160,
  tabHeight: 16,
  radar: { x: 480, y: 16, w: 160, h: 138, window: { x: 487, y: 20, w: 146, h: 130 } },
  panelTop: { x: 480, y: 154, w: 160, h: 26 },
  buttons: {
    repair: { x: 497, y: 156, w: 46, h: 22 },
    sell: { x: 545, y: 156, w: 46, h: 22 },
    map: { x: 593, y: 156, w: 46, h: 22 },
  },
  panelStrip: { x: 480, y: 180, w: 160, h: 192 },
  /** Build columns: left structures, right everything else; 4 slots of 64 x 48. */
  columns: [
    { x: 496, y: 180, w: 64, slotH: 48, slots: 4 },
    { x: 566, y: 180, w: 64, slotH: 48, slots: 4 },
  ],
  panelBottom: { x: 480, y: 372, w: 160, h: 28 },
  /** Up arrow then down arrow under each column. */
  arrows: [
    { up: { x: 496, y: 374 }, down: { x: 528, y: 374 } },
    { up: { x: 566, y: 374 }, down: { x: 598, y: 374 } },
  ],
  powerBar: { x: 480, y: 180, w: 16, h: 220, fill: { x: 484, w: 8 } },
} as const;

export const CLOCK_STEPS = 54;
export const CAMEO_W = 64;
export const CAMEO_H = 48;

const CON = ramp('concrete');
const RUST = ramp('rust');
const GOLD = ramp('oreGold');
const STEEL = ramp('steel');
const SMOKE = ramp('smoke');
const FIRE = ramp('fire');

interface SkinPaint {
  /** Panel surface at a pixel; `seed` varies the noise per piece. */
  surface(x: number, y: number, seed: number, darker?: number): number;
  light: number;
  dark: number;
  edge: number;
  trim: number;
  trimLight: number;
  trimDark: number;
  well: number;
  wellEdge: number;
  rivets: boolean;
}

function concordSurface(x: number, y: number, seed: number, darker = 0): number {
  const n = freeNoise(x, y, 5, seed) * 0.6 + rnd(seed, x, y) * 0.4;
  const step = 8 - darker + (n > 0.78 ? 1 : n < 0.22 ? -1 : 0);
  return CON[Math.max(0, Math.min(15, step))]!;
}

function directorateSurface(x: number, y: number, seed: number, darker = 0): number {
  const rib = [2, 1, 0, -2][((x % 4) + 4) % 4]!;
  const n = rnd(seed, x, y);
  const stain = freeNoise(x, y, 7, seed) > 0.72 ? -1 : 0;
  const step = 6 - darker + rib + stain + (n > 0.93 ? 1 : n < 0.05 ? -1 : 0);
  return RUST[Math.max(0, Math.min(15, step))]!;
}

const PAINT: Record<Skin, SkinPaint> = {
  concord: {
    surface: concordSurface,
    light: CON[13]!,
    dark: CON[4]!,
    edge: CON[1]!,
    trim: C.brass,
    trimLight: GOLD[13]!,
    trimDark: GOLD[5]!,
    well: STEEL[1]!,
    wellEdge: STEEL[4]!,
    rivets: false,
  },
  directorate: {
    surface: directorateSurface,
    light: RUST[11]!,
    dark: RUST[2]!,
    edge: RUST[0]!,
    trim: GOLD[11]!,
    trimLight: GOLD[13]!,
    trimDark: GOLD[5]!,
    well: RUST[0]!,
    wellEdge: RUST[3]!,
    rivets: true,
  },
};

// ---------------------------------------------------------------- building blocks

interface PlateOptions {
  seed: number;
  pressed?: boolean;
  /** Draw the trim line this many pixels inside the edge (0 for none). */
  trim?: number;
  /** Rivets at the corners (directorate) or brass screws (concord). */
  screws?: boolean;
  disabled?: boolean;
}

/** A bevelled plate of skin material, w x h, drawn at (x0, y0) on `c`. */
function plate(c: IndexedCanvas, skin: Skin, x0: number, y0: number, w: number, h: number, o: PlateOptions): void {
  const p = PAINT[skin];
  const darker = o.pressed ? 1 : 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let idx = p.surface(x0 + x, y0 + y, o.seed, darker);
      if (o.disabled) idx = SMOKE[Math.max(0, Math.min(15, Math.round((idx - (skin === 'concord' ? CON[0]! : RUST[0]!)) * 0.8) + 2))]!;
      c.set(x0 + x, y0 + y, idx);
    }
  }
  const hi = o.pressed ? p.dark : p.light;
  const lo = o.pressed ? p.light : p.dark;
  for (let x = 1; x < w - 1; x++) {
    c.set(x0 + x, y0 + 1, hi);
    c.set(x0 + x, y0 + h - 2, lo);
  }
  for (let y = 1; y < h - 1; y++) {
    c.set(x0 + 1, y0 + y, hi);
    c.set(x0 + w - 2, y0 + y, lo);
  }
  for (let x = 0; x < w; x++) {
    c.set(x0 + x, y0, p.edge);
    c.set(x0 + x, y0 + h - 1, p.edge);
  }
  for (let y = 0; y < h; y++) {
    c.set(x0, y0 + y, p.edge);
    c.set(x0 + w - 1, y0 + y, p.edge);
  }
  const t = o.trim ?? 0;
  if (t > 0 && w > 2 * t + 2 && h > 2 * t + 2) {
    const col = o.disabled ? SMOKE[8]! : p.trim;
    for (let x = t; x < w - t; x++) {
      c.set(x0 + x, y0 + t, col);
      c.set(x0 + x, y0 + h - 1 - t, skin === 'concord' ? col : p.trimDark);
    }
    for (let y = t; y < h - t; y++) {
      c.set(x0 + t, y0 + y, col);
      c.set(x0 + w - 1 - t, y0 + y, skin === 'concord' ? col : p.trimDark);
    }
  }
  if (o.screws && w >= 12 && h >= 10) {
    const inset = Math.max(3, t + 2);
    for (const [sx, sy] of [
      [inset, inset],
      [w - 1 - inset, inset],
      [inset, h - 1 - inset],
      [w - 1 - inset, h - 1 - inset],
    ] as const) {
      rivet(c, skin, x0 + sx, y0 + sy);
    }
  }
}

function rivet(c: IndexedCanvas, skin: Skin, x: number, y: number): void {
  const p = PAINT[skin];
  if (skin === 'directorate') {
    c.set(x, y, p.light);
    c.set(x + 1, y, RUST[8]!);
    c.set(x, y + 1, RUST[8]!);
    c.set(x + 1, y + 1, p.dark);
  } else {
    c.set(x, y, p.trimLight);
    c.set(x + 1, y, p.trim);
    c.set(x, y + 1, p.trim);
    c.set(x + 1, y + 1, p.trimDark);
  }
}

/** A recessed dark well (slot, window surround). */
function well(c: IndexedCanvas, skin: Skin, x0: number, y0: number, w: number, h: number): void {
  const p = PAINT[skin];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) c.set(x0 + x, y0 + y, p.well);
  for (let x = 0; x < w; x++) {
    c.set(x0 + x, y0, p.dark);
    c.set(x0 + x, y0 + h - 1, p.light);
  }
  for (let y = 0; y < h; y++) {
    c.set(x0, y0 + y, p.dark);
    c.set(x0 + w - 1, y0 + y, p.light);
  }
  for (let x = 1; x < w - 1; x++) c.set(x0 + x, y0 + 1, p.wellEdge);
}

/** Diagonal ochre and black hazard band (directorate markings). */
function hazard(c: IndexedCanvas, x0: number, y0: number, w: number, h: number): void {
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) c.set(x0 + x, y0 + y, (((x0 + x + y0 + y) >> 2) & 1) === 0 ? GOLD[11]! : C.black);
}

function sprite(id: string, canvas: [number, number], frames: IndexedFrame[], anims: Record<string, AnimDef>, pivot: [number, number] = [0, 0]): SpriteSource {
  return { id, sheet: CHROME_SHEET, canvas, pivot, anims, frames };
}

function named(names: readonly string[]): Record<string, AnimDef> {
  return Object.fromEntries(names.map((n, i) => [n, { start: i, length: 1, fps: 0 }]));
}

function seedOf(skin: Skin, piece: string): number {
  let h = skin === 'concord' ? 0x1c0 : 0xd17;
  for (const ch of piece) h = (h * 31 + ch.charCodeAt(0)) | 0;
  return h >>> 0;
}

// ---------------------------------------------------------------- icons

function iconCanvas(kind: 'repair' | 'sell' | 'map', skin: Skin): IndexedCanvas {
  const p = PAINT[skin];
  const c = new IndexedCanvas(18, 16);
  if (kind === 'repair') {
    over(c, wrench(0, p.trim, p.trimLight, 17, 0.85), 1, -1);
  } else if (kind === 'sell') {
    drawText(c, 'heading', 1, 14, '$', p.trim, 2);
    // Light top-left edge on the glyph strokes.
    for (let y = 0; y < c.h; y++) for (let x = 0; x < c.w; x++) if (c.get(x, y) === p.trim && !c.get(x - 1, y) && !c.get(x, y - 1)) c.set(x, y, p.trimLight);
  } else {
    // A small globe: rim, equator, and one meridian (the game's name).
    disc(c, 9, 8, 6.6, 6.6, skin === 'concord' ? ramp('water')[9]! : RUST[5]!);
    ring(c, 9, 8, 6.2, 1.3, p.trim);
    line(c, 3, 8, 15, 8, p.trimLight);
    for (let y = 2; y <= 14; y++) {
      const dx = Math.round(2.6 * Math.sqrt(Math.max(0, 1 - ((y - 8) / 6.3) ** 2)));
      c.set(9 - dx, y, p.trimLight);
      c.set(9 + dx, y, p.trimLight);
    }
    line(c, 9, 2, 9, 14, p.trim);
  }
  return outline(c, C.black, false);
}

function button(kind: 'repair' | 'sell' | 'map', skin: Skin): SpriteSource {
  const frames = STATES.map((state) => {
    const c = new IndexedCanvas(46, 22);
    plate(c, skin, 0, 0, 46, 22, { seed: seedOf(skin, kind), pressed: state === 'pressed', disabled: state === 'disabled', trim: skin === 'concord' ? 3 : 0, screws: skin === 'directorate' });
    let icon = iconCanvas(kind, skin);
    if (state === 'disabled') icon = tint(icon, C.dark);
    const d = state === 'pressed' ? 1 : 0;
    over(c, icon, 14 + d, 3 + d);
    return toFrame(c);
  });
  return sprite(`ui.chrome.${skin}.${kind}`, [46, 22], frames, named(STATES));
}

function arrows(skin: Skin): SpriteSource[] {
  const p = PAINT[skin];
  return (['up', 'down'] as const).map((dir) => {
    const frames = STATES.map((state) => {
      const c = new IndexedCanvas(32, 24);
      plate(c, skin, 0, 0, 32, 24, { seed: seedOf(skin, `arrow_${dir}`), pressed: state === 'pressed', disabled: state === 'disabled', trim: skin === 'concord' ? 3 : 0, screws: skin === 'directorate' });
      const tri = new IndexedCanvas(14, 9);
      const pts: [number, number][] = dir === 'up' ? [[7, 0.5], [13.5, 8], [0.5, 8]] : [[0.5, 1], [13.5, 1], [7, 8.5]];
      fillPoly(tri, pts, state === 'disabled' ? C.dark : p.trim);
      if (state !== 'disabled') for (let y = 0; y < tri.h; y++) for (let x = 0; x < tri.w; x++) if (tri.get(x, y) && !tri.get(x - 1, y)) tri.set(x, y, p.trimLight);
      const d = state === 'pressed' ? 1 : 0;
      over(c, outline(tri, C.black), 8 + d, 7 + d);
      return toFrame(c);
    });
    return sprite(`ui.chrome.${skin}.arrow_${dir}`, [32, 24], frames, named(STATES));
  });
}

// ---------------------------------------------------------------- panels

function tab(skin: Skin): SpriteSource[] {
  const frames = (['normal', 'pressed', 'flash'] as const).map((state) => {
    const c = new IndexedCanvas(160, 16);
    plate(c, skin, 0, 0, 160, 16, { seed: seedOf(skin, 'tab'), pressed: state === 'pressed' });
    if (skin === 'directorate') {
      hazard(c, 3, 3, 10, 10);
      hazard(c, 147, 3, 10, 10);
    } else {
      for (const x of [4, 152]) {
        for (let y = 4; y < 12; y++) c.set(x, y, C.brass);
        for (let y = 4; y < 12; y++) c.set(x + 3, y, C.brass);
      }
    }
    // A recessed label well for the runtime text, lit red when flashing.
    const p = PAINT[skin];
    for (let y = 3; y < 13; y++) for (let x = 18; x < 142; x++) c.set(x, y, state === 'flash' ? FIRE[3]! : p.well);
    for (let x = 18; x < 142; x++) {
      c.set(x, 3, p.dark);
      c.set(x, 12, state === 'flash' ? C.pureRed : p.light);
    }
    return toFrame(c);
  });
  const bar = new IndexedCanvas(16, 16);
  // A seamless 16 px tile: plain surface with the top and bottom bevel only.
  const p = PAINT[skin];
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) bar.set(x, y, p.surface(x, y, seedOf(skin, 'tab_bar_tile') & 0xf0));
  for (let x = 0; x < 16; x++) {
    bar.set(x, 0, p.edge);
    bar.set(x, 1, p.light);
    bar.set(x, 14, p.dark);
    bar.set(x, 15, p.edge);
  }
  return [sprite(`ui.chrome.${skin}.tab`, [160, 16], frames, named(['normal', 'pressed', 'flash'])), sprite(`ui.chrome.${skin}.tab_bar`, [16, 16], [toFrame(bar)], named(['idle']))];
}

function radarFrame(skin: Skin): SpriteSource {
  const W = 160;
  const H = 138;
  const c = new IndexedCanvas(W, H);
  plate(c, skin, 0, 0, W, H, { seed: seedOf(skin, 'radar'), trim: 2, screws: true });
  const p = PAINT[skin];
  // Window surround: a dark lip one pixel outside the window.
  const wx = 7;
  const wy = 4;
  const ww = 146;
  const wh = 130;
  for (let x = wx - 1; x <= wx + ww; x++) {
    c.set(x, wy - 1, p.dark);
    c.set(x, wy + wh, p.light);
  }
  for (let y = wy - 1; y <= wy + wh; y++) {
    c.set(wx - 1, y, p.dark);
    c.set(wx + ww, y, p.light);
  }
  if (skin === 'concord') {
    // Brass corner brackets around the window.
    for (const [cx, cy, sx, sy] of [
      [wx - 3, wy - 3, 1, 1],
      [wx + ww + 2, wy - 3, -1, 1],
      [wx - 3, wy + wh + 2, 1, -1],
      [wx + ww + 2, wy + wh + 2, -1, -1],
    ] as const) {
      for (let k = 0; k < 9; k++) {
        c.set(cx + sx * k, cy, C.brass);
        c.set(cx, cy + sy * k, C.brass);
      }
    }
  } else {
    hazard(c, 20, H - 3, 120, 2);
  }
  for (let y = wy; y < wy + wh; y++) for (let x = wx; x < wx + ww; x++) c.set(x, y, 0);
  return sprite(`ui.chrome.${skin}.radar_frame`, [W, H], [toFrame(c)], named(['idle']));
}

function radarDoors(skin: Skin): SpriteSource {
  const W = 146;
  const H = 130;
  const p = PAINT[skin];
  const open = [0, 0.3, 0.6, 0.85];
  const frames = open.map((f) => {
    const c = new IndexedCanvas(W, H);
    const half = Math.round((H / 2) * (1 - f));
    if (half <= 0) return toFrame(c);
    // Top door slides up, bottom door slides down.
    plate(c, skin, 0, half - H / 2, W, H / 2, { seed: seedOf(skin, 'door_top'), trim: 0 });
    plate(c, skin, 0, H - half, W, H / 2, { seed: seedOf(skin, 'door_bottom'), trim: 0 });
    const edgeTop = half - 1;
    const edgeBottom = H - half;
    if (skin === 'directorate') {
      hazard(c, 0, Math.max(0, edgeTop - 4), W, Math.min(4, half));
      hazard(c, 0, edgeBottom, W, Math.min(4, half));
    } else {
      for (let x = 0; x < W; x++) {
        c.set(x, edgeTop, C.brass);
        c.set(x, edgeBottom, C.brass);
        if (edgeTop - 2 >= 0) c.set(x, edgeTop - 2, p.trimDark);
      }
    }
    return toFrame(c);
  });
  return sprite(`ui.chrome.${skin}.radar_doors`, [W, H], frames, { on: { start: 0, length: 4, fps: 8, loop: false }, off: { ref: 'on', reverse: true } });
}

function panelTop(skin: Skin): SpriteSource {
  const c = new IndexedCanvas(160, 26);
  plate(c, skin, 0, 0, 160, 26, { seed: seedOf(skin, 'panel_top') });
  for (const x of [17, 65, 113]) well(c, skin, x - 1, 1, 48, 24);
  rivet(c, skin, 6, 6);
  rivet(c, skin, 6, 17);
  return sprite(`ui.chrome.${skin}.panel_top`, [160, 26], [toFrame(c)], named(['idle']));
}

function panelStrip(skin: Skin): SpriteSource {
  const c = new IndexedCanvas(160, 192);
  plate(c, skin, 0, 0, 160, 192, { seed: seedOf(skin, 'panel_strip') });
  const p = PAINT[skin];
  for (const x0 of [16, 86]) {
    well(c, skin, x0 - 1, 0, 66, 192);
    for (let s = 1; s < 4; s++) for (let x = x0; x < x0 + 64; x++) c.set(x, s * 48, p.wellEdge);
  }
  // The gap between columns and the right margin carry the skin's mark.
  if (skin === 'concord') {
    for (let y = 2; y < 190; y++) {
      c.set(83, y, C.brass);
      c.set(155, y, C.brass);
    }
  } else {
    for (let y = 6; y < 190; y += 16) {
      rivet(c, skin, 82, y);
      rivet(c, skin, 154, y);
    }
  }
  return sprite(`ui.chrome.${skin}.panel_strip`, [160, 192], [toFrame(c)], named(['idle']));
}

function panelBottom(skin: Skin): SpriteSource {
  const c = new IndexedCanvas(160, 28);
  plate(c, skin, 0, 0, 160, 28, { seed: seedOf(skin, 'panel_bottom') });
  for (const x of [16, 48, 86, 118]) well(c, skin, x - 1, 1, 34, 26);
  if (skin === 'directorate') hazard(c, 151, 3, 6, 22);
  else for (let y = 3; y < 25; y++) c.set(155, y, C.brass);
  return sprite(`ui.chrome.${skin}.panel_bottom`, [160, 28], [toFrame(c)], named(['idle']));
}

function powerFrame(skin: Skin): SpriteSource {
  const p = PAINT[skin];
  const piece = (h: number, cap: 'top' | 'mid' | 'bottom'): IndexedFrame => {
    const c = new IndexedCanvas(16, h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < 16; x++) {
        let idx = p.surface(x, y, seedOf(skin, 'power') & 0xff00);
        if (x === 0 || x === 15) idx = p.edge;
        else if (x === 1) idx = p.light;
        else if (x === 14) idx = p.dark;
        else if (x === 3) idx = p.dark;
        else if (x === 12) idx = p.light;
        else if (x >= 4 && x <= 11) idx = p.well;
        if (cap === 'top' && y === 0) idx = p.edge;
        if (cap === 'top' && y === 1 && x > 0 && x < 15) idx = p.light;
        if (cap === 'top' && y >= 2 && x >= 4 && x <= 11) idx = y === 3 ? p.dark : p.surface(x, y, 7);
        if (cap === 'bottom' && y === h - 1) idx = p.edge;
        if (cap === 'bottom' && y === h - 2 && x > 0 && x < 15) idx = p.dark;
        if (cap === 'bottom' && y <= 1 && x >= 4 && x <= 11) idx = y === 0 ? p.light : p.surface(x, y, 9);
        c.set(x, y, idx);
      }
    }
    if (skin === 'concord' && cap === 'mid') {
      c.set(2, 0, C.brass);
      c.set(13, 0, C.brass);
    }
    return toFrame(c);
  };
  return {
    id: `ui.chrome.${skin}.power_frame`,
    sheet: CHROME_SHEET,
    canvas: [16, 4],
    pivot: [0, 0],
    anims: named(['top', 'mid', 'bottom']),
    frames: [piece(4, 'top'), piece(1, 'mid'), piece(4, 'bottom')],
  };
}

function nineSlice(skin: Skin): SpriteSource {
  // Draw a 24 x 24 menu panel and cut it into 8 x 8 pieces; the middle
  // pieces are drawn from tile-periodic paint so they repeat cleanly.
  const S = 8;
  const big = new IndexedCanvas(3 * S, 3 * S);
  const p = PAINT[skin];
  const seed = seedOf(skin, 'panel9') & 0xfff0;
  for (let y = 0; y < 3 * S; y++) for (let x = 0; x < 3 * S; x++) big.set(x, y, p.surface(x % S, y % S, seed));
  for (let k = 0; k < 3 * S; k++) {
    big.set(k, 0, p.edge);
    big.set(k, 3 * S - 1, p.edge);
    big.set(0, k, p.edge);
    big.set(3 * S - 1, k, p.edge);
    if (k > 0 && k < 3 * S - 1) {
      big.set(k, 1, p.light);
      big.set(1, k, p.light);
      big.set(k, 3 * S - 2, p.dark);
      big.set(3 * S - 2, k, p.dark);
      big.set(k, 4, k >= 4 && k <= 3 * S - 5 ? p.trim : big.get(k, 4));
      big.set(4, k, k >= 4 && k <= 3 * S - 5 ? p.trim : big.get(4, k));
      big.set(k, 3 * S - 5, k >= 4 && k <= 3 * S - 5 ? (skin === 'concord' ? p.trim : p.trimDark) : big.get(k, 3 * S - 5));
      big.set(3 * S - 5, k, k >= 4 && k <= 3 * S - 5 ? (skin === 'concord' ? p.trim : p.trimDark) : big.get(3 * S - 5, k));
    }
  }
  if (skin === 'directorate') {
    rivet(big, skin, 2, 2);
    rivet(big, skin, 3 * S - 4, 2);
    rivet(big, skin, 2, 3 * S - 4);
    rivet(big, skin, 3 * S - 4, 3 * S - 4);
  }
  // Centre stays plain surface (the trim lines only run along the border pieces).
  for (let y = S; y < 2 * S; y++) for (let x = S; x < 2 * S; x++) big.set(x, y, p.surface(x % S, y % S, seed));
  // Edge pieces must tile: rebuild them from one column or row of the border.
  const names = ['nw', 'n', 'ne', 'w', 'c', 'e', 'sw', 's', 'se'];
  const frames = names.map((_, i) => {
    const px = (i % 3) * S;
    const py = Math.floor(i / 3) * S;
    const c = new IndexedCanvas(S, S);
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        // n and s repeat along x: take the row profile from the left corner's last column pattern.
        let sx = px + x;
        let sy = py + y;
        if (i === 1 || i === 7) sx = S + x;
        if (i === 3 || i === 5) sy = S + y;
        c.set(x, y, big.get(sx, sy));
      }
    }
    return toFrame(c);
  });
  return { id: `ui.chrome.${skin}.panel`, sheet: CHROME_SHEET, canvas: [S, S], pivot: [0, 0], anims: named(names), frames };
}

function buttonSlice(skin: Skin): SpriteSource {
  const S = 4;
  const names = ['nw', 'n', 'ne', 'w', 'c', 'e', 'sw', 's', 'se'];
  const frames: IndexedFrame[] = [];
  const anims: Record<string, AnimDef> = {};
  for (const state of STATES) {
    const big = new IndexedCanvas(3 * S, 3 * S);
    const seed = seedOf(skin, 'button9') & 0xfff0;
    const pd = PAINT[skin];
    plate(big, skin, 0, 0, 3 * S, 3 * S, { seed, pressed: state === 'pressed', disabled: state === 'disabled' });
    for (let y = S; y < 2 * S; y++) for (let x = 0; x < 3 * S; x++) if (x > 1 && x < 3 * S - 2) big.set(x, y, big.get(x, S));
    for (let y = 2; y < 3 * S - 2; y++) for (let x = S; x < 2 * S; x++) big.set(x, y, pd.surface(x % S, y % S, seed, state === 'pressed' ? 1 : 0));
    if (state === 'disabled') for (let y = 2; y < 3 * S - 2; y++) for (let x = 2; x < 3 * S - 2; x++) big.set(x, y, SMOKE[6]!);
    names.forEach((n, i) => {
      const c = new IndexedCanvas(S, S);
      for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) c.set(x, y, big.get((i % 3) * S + x, Math.floor(i / 3) * S + y));
      anims[`${state}_${n}`] = { start: frames.length, length: 1, fps: 0 };
      frames.push(toFrame(c));
    });
  }
  return { id: `ui.chrome.${skin}.button`, sheet: CHROME_SHEET, canvas: [S, S], pivot: [0, 0], anims, frames };
}

function controls(skin: Skin): SpriteSource[] {
  const p = PAINT[skin];
  // Slider track: a groove, 3-slice.
  const track = ['left', 'mid', 'right'].map((part) => {
    const c = new IndexedCanvas(4, 6);
    for (let x = 0; x < 4; x++) {
      c.set(x, 1, p.dark);
      c.set(x, 2, p.well);
      c.set(x, 3, p.well);
      c.set(x, 4, p.light);
    }
    if (part === 'left') for (let y = 1; y <= 4; y++) c.set(0, y, p.dark);
    if (part === 'right') for (let y = 1; y <= 4; y++) c.set(3, y, p.light);
    if (part !== 'mid') {
      c.set(part === 'left' ? 0 : 3, 1, 0);
      c.set(part === 'left' ? 0 : 3, 4, 0);
    }
    return toFrame(c);
  });
  const knob = STATES.map((state) => {
    const c = new IndexedCanvas(8, 12);
    plate(c, skin, 0, 0, 8, 12, { seed: seedOf(skin, 'knob'), pressed: state === 'pressed', disabled: state === 'disabled' });
    for (const y of [4, 6, 8]) {
      c.set(2, y - 1 + (state === 'pressed' ? 1 : 0), state === 'disabled' ? C.mid : p.trim);
      c.set(3, y - 1 + (state === 'pressed' ? 1 : 0), state === 'disabled' ? C.mid : p.trim);
      c.set(4, y - 1 + (state === 'pressed' ? 1 : 0), state === 'disabled' ? C.mid : p.trim);
      c.set(5, y - 1 + (state === 'pressed' ? 1 : 0), state === 'disabled' ? C.mid : p.trimDark);
    }
    return toFrame(c);
  });
  const box = (on: boolean, disabled: boolean): IndexedFrame => {
    const c = new IndexedCanvas(10, 10);
    well(c, skin, 0, 0, 10, 10);
    if (disabled) for (let y = 2; y < 8; y++) for (let x = 2; x < 8; x++) c.set(x, y, SMOKE[3]!);
    if (on) {
      const col = disabled ? C.mid : skin === 'concord' ? C.brass : GOLD[12]!;
      for (const [x, y] of [
        [2, 5],
        [3, 6],
        [4, 7],
        [5, 6],
        [6, 5],
        [7, 4],
        [7, 3],
        [2, 4],
        [3, 5],
        [4, 6],
        [5, 5],
        [6, 4],
        [6, 3],
      ] as const)
        c.set(x, y, col);
    }
    return toFrame(c);
  };
  const drop = STATES.map((state) => {
    const c = new IndexedCanvas(12, 12);
    plate(c, skin, 0, 0, 12, 12, { seed: seedOf(skin, 'drop'), pressed: state === 'pressed', disabled: state === 'disabled' });
    const d = state === 'pressed' ? 1 : 0;
    const col = state === 'disabled' ? C.dark : p.trim;
    for (let r = 0; r < 4; r++) for (let x = 2 + r; x <= 8 - r; x++) c.set(x + d, 4 + r + d, col);
    return toFrame(c);
  });
  return [
    { id: `ui.chrome.${skin}.slider_track`, sheet: CHROME_SHEET, canvas: [4, 6], pivot: [0, 0], anims: named(['left', 'mid', 'right']), frames: track },
    sprite(`ui.chrome.${skin}.slider_knob`, [8, 12], knob, named(STATES)),
    sprite(`ui.chrome.${skin}.checkbox`, [10, 10], [box(false, false), box(true, false), box(false, true), box(true, true)], named(['off', 'on', 'disabled_off', 'disabled_on'])),
    sprite(`ui.chrome.${skin}.dropdown`, [12, 12], drop, named(STATES)),
  ];
}

// ---------------------------------------------------------------- shared

/** The 50 percent shade: every other pixel pure black, checkerboard. */
function shadeAt(x: number, y: number): boolean {
  return ((x + y) & 1) === 0;
}

function clockFrames(): SpriteSource {
  const frames: IndexedFrame[] = [];
  const cx = CAMEO_W / 2;
  const cy = CAMEO_H / 2;
  for (let k = 0; k < CLOCK_STEPS; k++) {
    const c = new IndexedCanvas(CAMEO_W, CAMEO_H);
    const done = k / CLOCK_STEPS;
    for (let y = 0; y < CAMEO_H; y++) {
      for (let x = 0; x < CAMEO_W; x++) {
        let a = Math.atan2(x + 0.5 - cx, -(y + 0.5 - cy)) / (2 * Math.PI);
        if (a < 0) a += 1;
        if (a >= done && shadeAt(x, y)) c.set(x, y, 1);
      }
    }
    frames.push(toFrame(c));
  }
  return sprite('ui.chrome.shared.clock', [CAMEO_W, CAMEO_H], frames, { wipe: { start: 0, length: CLOCK_STEPS, fps: 0, loop: false } });
}

function labelOverlay(text: string, color: number): IndexedFrame {
  const c = new IndexedCanvas(CAMEO_W, CAMEO_H);
  const ink = new IndexedCanvas(CAMEO_W, CAMEO_H);
  const w = measureText('m5x7', text);
  drawText(ink, 'm5x7', Math.floor((CAMEO_W - w) / 2), 27, text, color);
  // A dark band behind the word so it reads over any cameo.
  for (let y = 18; y < 31; y++) for (let x = 0; x < CAMEO_W; x++) if (shadeAt(x, y)) c.set(x, y, 1);
  over(c, outline(ink, 1, true));
  return toFrame(c);
}

function overlays(): SpriteSource[] {
  const dark = new IndexedCanvas(CAMEO_W, CAMEO_H);
  for (let y = 0; y < CAMEO_H; y++) for (let x = 0; x < CAMEO_W; x++) if (shadeAt(x, y)) dark.set(x, y, 1);
  return [
    sprite('ui.chrome.shared.hold', [CAMEO_W, CAMEO_H], [labelOverlay('ON HOLD', C.white)], named(['idle'])),
    sprite('ui.chrome.shared.ready', [CAMEO_W, CAMEO_H], [labelOverlay('READY', C.yellow)], named(['idle'])),
    sprite('ui.chrome.shared.dark', [CAMEO_W, CAMEO_H], [toFrame(dark)], named(['idle'])),
  ];
}

function radarStatic(): SpriteSource {
  const W = 146;
  const H = 130;
  const frames: IndexedFrame[] = [];
  for (let f = 0; f < 8; f++) {
    const c = new IndexedCanvas(W, H);
    for (let y = 0; y < H; y++) {
      const band = rnd(0x57a7, f, y) < 0.1 ? 4 : rnd(0x57a8, f, y >> 2) < 0.15 ? 2 : 0;
      const roll = ((y + f * 17) % H) < 6 ? 3 : 0;
      for (let x = 0; x < W; x++) {
        const v = rnd(0x57a1, f, x, y);
        let step = v < 0.35 ? 1 : v < 0.65 ? 4 : v < 0.88 ? 8 : 12;
        step = Math.min(15, step + band + roll);
        c.set(x, y, v > 0.985 ? C.radar : SMOKE[step]!);
      }
    }
    frames.push(toFrame(c));
  }
  return sprite('ui.chrome.shared.radar_static', [W, H], frames, { idle: { start: 0, length: 8, fps: 15, loop: true } });
}

function power(): SpriteSource[] {
  const fillRow = (lit: number, base: number, dark: number): IndexedFrame => {
    const c = new IndexedCanvas(8, 1);
    [dark, lit, lit, base, base, base, dark, dark].forEach((v, x) => c.set(x, 0, v));
    return toFrame(c);
  };
  const fill = sprite(
    'ui.chrome.shared.power_fill',
    [8, 1],
    [fillRow(C.radar, C.green, ramp('grass')[6]!), fillRow(FIRE[14]!, C.yellow, FIRE[9]!), fillRow(FIRE[11]!, C.red, FIRE[3]!)],
    named(['green', 'yellow', 'red']),
  );
  const m = new IndexedCanvas(16, 5);
  fillPoly(m, [[0, 0], [4, 2.5], [0, 5]], C.white);
  fillPoly(m, [[16, 0], [12, 2.5], [16, 5]], C.white);
  for (let x = 4; x < 12; x++) m.set(x, 2, C.white);
  const marker = sprite('ui.chrome.shared.power_marker', [16, 5], [toFrame(m)], named(['idle']), [0, 2]);
  const prog = new IndexedCanvas(1, 6);
  [GOLD[14]!, GOLD[12]!, C.brass, C.brass, GOLD[8]!, GOLD[5]!].forEach((v, y) => prog.set(0, y, v));
  const progress = sprite('ui.chrome.shared.progress_fill', [1, 6], [toFrame(prog)], named(['idle']));
  return [fill, marker, progress];
}

let cache: SpriteSource[] | null = null;

export function chromeSprites(): SpriteSource[] {
  if (cache) return cache;
  const out: SpriteSource[] = [];
  for (const skin of SKINS) {
    out.push(
      ...tab(skin),
      radarFrame(skin),
      radarDoors(skin),
      panelTop(skin),
      panelStrip(skin),
      panelBottom(skin),
      button('repair', skin),
      button('sell', skin),
      button('map', skin),
      ...arrows(skin),
      powerFrame(skin),
      nineSlice(skin),
      buttonSlice(skin),
      ...controls(skin),
    );
  }
  out.push(clockFrames(), ...overlays(), radarStatic(), ...power());
  cache = out;
  return out;
}

/** Plate painter for other UI art (emblem plates, loading screen). */
export function paintPlate(c: IndexedCanvas, skin: Skin, x: number, y: number, w: number, h: number, seed: number, trim = 0): void {
  plate(c, skin, x, y, w, h, { seed, trim, screws: trim > 0 });
}
