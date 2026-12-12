/**
 * Faction emblems, the title plate and the loading backdrop (card 606,
 * research/11 section 2.2). Drawn procedurally from the written
 * descriptions; no real-world or game insignia.
 *
 * - `ui.emblem.concord.<16|32|64|128>`: a four-point compass star inside a
 *   rounded heater shield, with a thin ring of small dots (one per member
 *   nation). Steel blue field, off-white star, brass rim.
 * - `ui.emblem.directorate.<16|32|64|128>`: a toothed gear ring enclosing a
 *   vertical lightning bolt that splits at the base like a pylon. Ochre
 *   gear and bolt on a dark oxblood field, black outline.
 *   Sheet group `emblems`, one frame, anim `idle`, pivot [0, 0]; the
 *   canvas is size x size.
 * - `ui.title` 320 x 64: the "IRON MERIDIAN" wordmark in the heading font
 *   at 3x with a brass bevel between two meridian rules. Sheet `screens`.
 * - `ui.loading` 640 x 400: dark concrete with the faction emblem and a
 *   progress bar frame; anims `concord`, `directorate`. Fill the bar with
 *   `ui.chrome.shared.progress_fill` stretched across `LOADING_BAR`.
 *
 * Shapes are sampled 4 x 4 per pixel and each pixel takes the most common
 * color, which keeps the 16 px versions legible without anti-aliasing.
 */
import type { SpriteSource } from '../../../tools/pack';
import { freeNoise, rnd } from '../tiles/kit';
import { outline } from '../../../tools/effects';
import { C, IndexedCanvas, over, ramp, toFrame } from '../../../tools/ui-sprites';
import { drawText, measureText } from './font';

export const EMBLEM_SHEET = 'emblems';
export const SCREEN_SHEET = 'screens';
export const EMBLEM_SIZES = [16, 32, 64, 128] as const;
export const EMBLEM_FACTIONS = ['concord', 'directorate'] as const;
export type EmblemFaction = (typeof EMBLEM_FACTIONS)[number];

/** The loading bar's inner rectangle (where the fill goes), in screen pixels. */
export const LOADING_BAR = { x: 202, y: 334, w: 236, h: 6 } as const;

const CON = ramp('concrete');
const WATER = ramp('water');
const GOLD = ramp('oreGold');
const FIRE = ramp('fire');
const RUST = ramp('rust');

type Painter = (u: number, v: number) => number;

/** Paints a size x size canvas by majority vote over 4 x 4 samples per pixel. */
function paint(size: number, f: Painter): IndexedCanvas {
  const c = new IndexedCanvas(size, size);
  const counts = new Map<number, number>();
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      counts.clear();
      for (let sy = 0; sy < 4; sy++) {
        for (let sx = 0; sx < 4; sx++) {
          const idx = f((x + (sx + 0.5) / 4) / size, (y + (sy + 0.5) / 4) / size);
          counts.set(idx, (counts.get(idx) ?? 0) + 1);
        }
      }
      let best = 0;
      let bestN = -1;
      for (const [idx, n] of counts) {
        if (n > bestN || (n === bestN && idx !== 0 && best === 0)) {
          best = idx;
          bestN = n;
        }
      }
      c.set(x, y, best);
    }
  }
  return c;
}

/** Dithered pick from a ramp by a 0..1 tone, using a fine 2 x 2 pattern at subsample level. */
function tone(r: readonly number[], t: number, u: number, v: number, size: number): number {
  const x = Math.floor(u * size);
  const y = Math.floor(v * size);
  const val = Math.min(1, Math.max(0, t)) * (r.length - 1);
  const i = Math.floor(val);
  const th = [0.125, 0.625, 0.875, 0.375][(y & 1) * 2 + (x & 1)]!;
  return r[Math.min(r.length - 1, val - i > th ? i + 1 : i)]!;
}

// ---------------------------------------------------------------- Concord

/** Half width of the heater shield at height v (0 top .. 1 bottom), or -1 outside its height. */
function shieldHalf(v: number, inset: number): number {
  const top = 0.05 + inset;
  const bottom = 0.97 - inset * 1.6;
  if (v < top || v > bottom) return -1;
  const hw = 0.43 - inset;
  const shoulder = 0.5;
  if (v <= shoulder) {
    // Rounded top corners.
    const r = 0.1;
    const dy = top + r - v;
    if (dy > 0) return hw - r + Math.sqrt(Math.max(0, r * r - dy * dy));
    return hw;
  }
  const t = (v - shoulder) / (bottom - shoulder);
  return hw * Math.cos((t * Math.PI) / 2);
}

function inShield(u: number, v: number, inset: number): boolean {
  const h = shieldHalf(v, inset);
  return h >= 0 && Math.abs(u - 0.5) <= h;
}

function concordPainter(size: number): Painter {
  const border = Math.max(1.2 / size, 0.055);
  const cx = 0.5;
  const cy = 0.45;
  const R = 0.29;
  const r = size <= 16 ? 0.1 : 0.075;
  const dots = size >= 64 ? 12 : size >= 32 ? 8 : 0;
  const ringR = 0.33;
  const dotR = Math.max(0.6 / size, 0.022);
  return (u, v) => {
    if (!inShield(u, v, 0)) return 0;
    if (!inShield(u, v, border)) {
      // Brass rim, lit from the upper left.
      return u + v < 0.85 ? GOLD[13]! : u + v < 1.25 ? C.brass : GOLD[7]!;
    }
    const dx = u - cx;
    const dy = v - cy;
    const d = Math.hypot(dx, dy);
    // Four-point star: radius between the points falls from R to r.
    let a = Math.atan2(dx, -dy) / (Math.PI / 2);
    a = ((a % 4) + 4) % 4;
    const k = Math.round(a) % 4;
    let off = a - Math.round(a);
    const edge = r + (R - r) * Math.max(0, 1 - Math.abs(off) * 2) ** 1.5;
    if (d <= edge) {
      // Each point is split into a lit and a shaded half.
      if (k === 2 || k === 1) off = -off;
      return off <= 0 ? C.white : CON[9]!;
    }
    if (dots > 0) {
      for (let i = 0; i < dots; i++) {
        const t = (i / dots) * 2 * Math.PI + Math.PI / dots;
        const px = cx + ringR * Math.sin(t);
        const py = cy - ringR * Math.cos(t);
        if (Math.hypot(u - px, v - py) <= dotR) return CON[14]!;
      }
    }
    const lightT = 0.75 - (u * 0.5 + v * 0.6);
    return tone(WATER.slice(3, 11), lightT, u, v, size * 4);
  };
}

// ---------------------------------------------------------------- Directorate

function directoratePainter(size: number): Painter {
  const teeth = size <= 16 ? 8 : 12;
  const rOut = 0.49;
  const rTooth = size <= 16 ? 0.39 : 0.41;
  const rIn = size <= 16 ? 0.27 : 0.31;
  const wb = size <= 16 ? 0.12 : size <= 32 ? 0.09 : 0.07;
  const wl = wb * 0.75;
  // The bolt as thick strokes: a zigzag from the top that forks at its tip
  // into two splayed legs with feet, like a pylon.
  const strokes: [number, number, number, number, number][] = [
    [0.61, 0.15, 0.42, 0.46, wb],
    [0.42, 0.46, 0.58, 0.46, wb],
    [0.58, 0.46, 0.5, 0.62, wb],
    [0.5, 0.62, 0.37, 0.83, wl],
    [0.5, 0.62, 0.63, 0.83, wl],
    ...(size > 16
      ? ([
          [0.33, 0.84, 0.41, 0.84, wl * 0.9],
          [0.59, 0.84, 0.67, 0.84, wl * 0.9],
        ] as [number, number, number, number, number][])
      : []),
  ];
  // A dark keyline around the bolt keeps it apart from the gear where the feet stand on it.
  const keyline = size > 16 ? 2.2 / size : 0;
  const halo = strokes.map(([ax, ay, bx, by, w]): [number, number, number, number, number] => [ax, ay, bx, by, w + keyline]);
  const near = (u: number, v: number, [ax, ay, bx, by, w]: [number, number, number, number, number]): boolean => {
    const dx = bx - ax;
    const dy = by - ay;
    const t = Math.max(0, Math.min(1, ((u - ax) * dx + (v - ay) * dy) / (dx * dx + dy * dy)));
    // The first stroke tapers toward the top.
    const width = w === wb && ax === 0.61 ? w * (0.45 + 0.55 * t) : w;
    return Math.hypot(u - ax - dx * t, v - ay - dy * t) <= width / 2;
  };
  return (u, v) => {
    const dx = u - 0.5;
    const dy = v - 0.5;
    const d = Math.hypot(dx, dy);
    const inBolt = strokes.some((st) => near(u, v, st));
    if (!inBolt && keyline > 0 && d < rOut && halo.some((st) => near(u, v, st))) return C.black;
    if (inBolt) return u + v < 0.95 ? GOLD[15]! : C.yellow;
    if (d > rOut) return 0;
    let a = Math.atan2(dx, -dy) / (2 * Math.PI);
    a = ((a % 1) + 1) % 1;
    const ph = (a * teeth) % 1;
    const tooth = Math.abs(ph - 0.5) < 0.24 - (d - rTooth) * 0.6;
    if (d > rTooth && !tooth) return 0;
    if (d > rIn) {
      const lit = 0.6 - (dx * 0.8 + dy * 0.9);
      return tone(GOLD.slice(5, 14), lit, u, v, size * 4);
    }
    // Field: dark oxblood with a soft light from the upper left.
    return tone([FIRE[0]!, FIRE[1]!, FIRE[2]!, FIRE[3]!], 0.55 - (dx + dy) * 0.6, u, v, size * 4);
  };
}

/** The emblem at a size, with a 1 px near-black outline drawn inside the canvas. */
export function emblemCanvas(faction: EmblemFaction, size: number): IndexedCanvas {
  const inner = size - 2;
  const art = paint(inner, faction === 'concord' ? concordPainter(inner) : directoratePainter(inner));
  const c = new IndexedCanvas(size, size);
  over(c, art, 1, 1);
  return outline(c, C.black, size >= 32);
}

function emblemSprites(): SpriteSource[] {
  const out: SpriteSource[] = [];
  for (const f of EMBLEM_FACTIONS) {
    for (const s of EMBLEM_SIZES) {
      out.push({ id: `ui.emblem.${f}.${s}`, sheet: EMBLEM_SHEET, canvas: [s, s], pivot: [0, 0], anims: { idle: { start: 0, length: 1, fps: 0 } }, frames: [toFrame(emblemCanvas(f, s))] });
    }
  }
  return out;
}

// ---------------------------------------------------------------- title plate

export const TITLE_TEXT = 'IRON MERIDIAN';

export function titleCanvas(): IndexedCanvas {
  const W = 320;
  const H = 64;
  const S = 3;
  const c = new IndexedCanvas(W, H);
  const tw = measureText('heading', TITLE_TEXT) * S - S;
  const x0 = Math.floor((W - tw) / 2);
  const base = 45;
  // Extrusion: two darker copies down and right make the bevel's lower edge.
  const depth = new IndexedCanvas(W, H);
  drawText(depth, 'heading', x0 + 2, base + 2, TITLE_TEXT, GOLD[3]!, S);
  drawText(depth, 'heading', x0 + 1, base + 1, TITLE_TEXT, GOLD[6]!, S);
  const face = new IndexedCanvas(W, H);
  drawText(face, 'heading', x0, base, TITLE_TEXT, 1, S);
  let top = H;
  let bottom = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (face.get(x, y)) [top, bottom] = [Math.min(top, y), Math.max(bottom, y)];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (!face.get(x, y)) continue;
      const t = 1 - (y - top) / Math.max(1, bottom - top);
      let idx = tone(GOLD.slice(7, 16), t * 0.9 + 0.1, x / W, y / H, W);
      // Bevel: light where the stroke meets empty space above or left, dark below or right.
      if (!face.get(x - 1, y) || !face.get(x, y - 1)) idx = GOLD[15]!;
      else if (!face.get(x + 1, y) || !face.get(x, y + 1)) idx = GOLD[8]!;
      face.set(x, y, idx);
    }
  }
  over(depth, face);
  // Meridian rules above and below, with a centre mark.
  for (const y of [12, 55]) {
    for (let x = 16; x < W - 16; x++) depth.set(x, y, x < W / 2 ? GOLD[12]! : GOLD[9]!);
    for (let k = -3; k <= 3; k++) {
      depth.set(W / 2 + k, y - (3 - Math.abs(k)), GOLD[13]!);
      depth.set(W / 2 + k, y + (3 - Math.abs(k)), GOLD[8]!);
    }
    for (let x = 24; x < W - 16; x += 16) if (Math.abs(x - W / 2) > 6) depth.set(x, y - 1, GOLD[11]!);
  }
  over(c, outline(depth, C.black, true));
  return c;
}

// ---------------------------------------------------------------- loading backdrop

export function loadingCanvas(faction: EmblemFaction): IndexedCanvas {
  const W = 640;
  const H = 400;
  const c = new IndexedCanvas(W, H);
  const seed = faction === 'concord' ? 0x10ad : 0x10ae;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const n = freeNoise(x, y, 13, seed) * 0.5 + freeNoise(x, y, 3, seed + 1) * 0.2 + rnd(seed, x, y) * 0.3;
      const step = n > 0.72 ? 2 : n > 0.3 ? 1 : 0;
      // Pour seams every 80 x 80, with tie holes near each corner.
      let idx = CON[step]!;
      if (x % 80 === 0 || y % 80 === 0) idx = C.black;
      else if (x % 80 === 1 || y % 80 === 1) idx = CON[Math.min(4, step + 2)]!;
      if ((x % 80 === 8 || x % 80 === 72) && (y % 80 === 8 || y % 80 === 72)) idx = C.black;
      c.set(x, y, idx);
    }
  }
  if (faction === 'directorate') {
    // Rust stains under the seams.
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (y % 80 > 1 && y % 80 < 14 && freeNoise(x, y, 4, seed + 7) > 0.68 && rnd(seed, x, y, 3) < 0.6) c.set(x, y, RUST[3]!);
  }
  over(c, emblemCanvas(faction, 128), 256, 120);
  // Progress bar frame: brass rim, dark well, the fill area is LOADING_BAR.
  const fx = LOADING_BAR.x - 4;
  const fy = LOADING_BAR.y - 4;
  const fw = LOADING_BAR.w + 8;
  const fh = LOADING_BAR.h + 8;
  for (let y = 0; y < fh; y++) {
    for (let x = 0; x < fw; x++) {
      const edge = x === 0 || y === 0 || x === fw - 1 || y === fh - 1;
      const rim = x <= 2 || y <= 2 || x >= fw - 3 || y >= fh - 3;
      let idx: number;
      if (edge) idx = C.black;
      else if (rim) idx = x === 1 || y === 1 ? GOLD[13]! : x === fw - 2 || y === fh - 2 ? GOLD[6]! : C.brass;
      else if (x === 3 || y === 3) idx = C.black;
      else idx = CON[0]!;
      c.set(fx + x, fy + y, idx);
    }
  }
  const label = 'LOADING';
  drawText(c, 'm5x7', Math.floor((W - measureText('m5x7', label)) / 2), fy - 6, label, CON[12]!);
  return c;
}

let cache: SpriteSource[] | null = null;

export function emblemAndScreenSprites(): SpriteSource[] {
  cache ??= [
    ...emblemSprites(),
    { id: 'ui.title', sheet: SCREEN_SHEET, canvas: [320, 64], pivot: [0, 0], anims: { idle: { start: 0, length: 1, fps: 0 } }, frames: [toFrame(titleCanvas())] },
    {
      id: 'ui.loading',
      sheet: SCREEN_SHEET,
      canvas: [640, 400],
      pivot: [0, 0],
      anims: { concord: { start: 0, length: 1, fps: 0 }, directorate: { start: 1, length: 1, fps: 0 } },
      frames: [toFrame(loadingCanvas('concord')), toFrame(loadingCanvas('directorate'))],
    },
  ];
  return cache;
}
