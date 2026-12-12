/**
 * Shared kit for the terrain tile generator (card 603): seeded noise that
 * tiles seamlessly, ordered dithering into palette ramps, an indexed pixel
 * canvas, and the two theater paints.
 *
 * Seams. Every ground function is periodic over the 24 px cell, so the
 * last column of one tile and the first of the next are neighbors in one
 * continuous function. Noise lattices also share their edge rows and
 * columns between all variants (`tileNoise`), so two different grass
 * variants side by side still agree in low-frequency shade at the border.
 *
 * Determinism. Only integer hashing, + - * / and Math.sqrt (correctly
 * rounded everywhere). No Math.random, no trig.
 */
import paletteJson from '../../palette/palette.json';
import { hash32 } from '../../../src/render/tileset';
import type { Theater } from '../../../src/sim/map/types';

export const CELL = 24;

/** Uniform 0..1 from integers. */
export function rnd(a: number, b = 0, c = 0, d = 0): number {
  return hash32(a, b, c, d) / 4294967296;
}

function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}

/**
 * Value noise, periodic over 24 px in x and y, lattice spacing `sx` by `sy`
 * (each divides 24). Lattice points on row 0 or column 0 use `shared`, the
 * rest use `seed`, so all variants match along tile borders. Returns 0..1.
 */
export function tileNoise(x: number, y: number, sx: number, sy: number, seed: number, shared = 0x51ed): number {
  const nx = CELL / sx;
  const ny = CELL / sy;
  const fx = x / sx;
  const fy = y / sy;
  const i0 = Math.floor(fx);
  const j0 = Math.floor(fy);
  const tx = smooth(fx - i0);
  const ty = smooth(fy - j0);
  const v = (i: number, j: number): number => {
    const ii = ((i % nx) + nx) % nx;
    const jj = ((j % ny) + ny) % ny;
    return rnd(ii === 0 || jj === 0 ? shared : seed, ii, jj, sx * 64 + sy);
  };
  const a = v(i0, j0) + (v(i0 + 1, j0) - v(i0, j0)) * tx;
  const b = v(i0, j0 + 1) + (v(i0 + 1, j0 + 1) - v(i0, j0 + 1)) * tx;
  return a + (b - a) * ty;
}

/** Plain (non-periodic) value noise for props that never touch a tile edge. */
export function freeNoise(x: number, y: number, s: number, seed: number): number {
  const fx = x / s;
  const fy = y / s;
  const i0 = Math.floor(fx);
  const j0 = Math.floor(fy);
  const tx = smooth(fx - i0);
  const ty = smooth(fy - j0);
  const v = (i: number, j: number): number => rnd(seed, i, j, s);
  const a = v(i0, j0) + (v(i0 + 1, j0) - v(i0, j0)) * tx;
  const b = v(i0, j0 + 1) + (v(i0 + 1, j0 + 1) - v(i0, j0 + 1)) * tx;
  return a + (b - a) * ty;
}

const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

/** Bayer threshold for a pixel, 0..1 (exclusive). Period 4 divides 24, so it is seamless. */
export function bayer(x: number, y: number): number {
  return (BAYER4[((y & 3) << 2) | (x & 3)]! + 0.5) / 16;
}

/** Ordered-dither a shade 0..1 into a ramp of palette indices (dark to light). */
export function shade(ramp: readonly number[], t: number, x: number, y: number): number {
  const v = Math.min(1, Math.max(0, t)) * (ramp.length - 1);
  const i = Math.floor(v);
  const idx = v - i > bayer(x, y) ? i + 1 : i;
  return ramp[Math.min(ramp.length - 1, idx)]!;
}

/** True on a share `p` (0..1) of pixels, spread by the Bayer pattern. */
export function dither(p: number, x: number, y: number): boolean {
  return p > bayer(x, y);
}

// ---------------------------------------------------------------- canvas

export class IndexedCanvas {
  readonly pixels: Uint8Array;
  constructor(
    readonly w: number,
    readonly h: number,
  ) {
    this.pixels = new Uint8Array(w * h);
  }
  get(x: number, y: number): number {
    return x < 0 || y < 0 || x >= this.w || y >= this.h ? 0 : this.pixels[y * this.w + x]!;
  }
  set(x: number, y: number, index: number): void {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    this.pixels[y * this.w + x] = index;
  }
  fill(f: (x: number, y: number) => number): this {
    for (let y = 0; y < this.h; y++) for (let x = 0; x < this.w; x++) this.pixels[y * this.w + x] = f(x, y);
    return this;
  }
  /** Swaps x and y (a horizontal bridge piece becomes a vertical one). */
  transposed(): IndexedCanvas {
    const out = new IndexedCanvas(this.h, this.w);
    for (let y = 0; y < this.h; y++) for (let x = 0; x < this.w; x++) out.pixels[x * this.h + y] = this.pixels[y * this.w + x]!;
    return out;
  }
}

// ---------------------------------------------------------------- paints

const COLORS: number[] = paletteJson.colors.map((h) => Number.parseInt(h.slice(1), 16));
/** Material ramps only: indices 32..255 (UI and house keys are never used in terrain). */
const FIRST_MATERIAL = 32;

function rgb(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Nearest material palette index to an RGB color (weighted RGB distance). */
export function nearestIndex(r: number, g: number, b: number): number {
  let best = FIRST_MATERIAL;
  let bestD = Infinity;
  for (let i = FIRST_MATERIAL; i < 256; i++) {
    const c = COLORS[i]!;
    const dr = ((c >> 16) & 255) - r;
    const dg = ((c >> 8) & 255) - g;
    const db = (c & 255) - b;
    const d = 3 * dr * dr + 4 * dg * dg + 2 * db * db;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

/**
 * A ramp of palette indices: `steps` colors spread evenly through the
 * anchors (dark to light), each snapped to the nearest palette color, with
 * repeats dropped. This is how a theater "repaints" a material: the shapes
 * stay, the ramp changes.
 */
export function ramp(anchors: readonly string[], steps = 8): number[] {
  const pts = anchors.map(rgb);
  const out: number[] = [];
  for (let i = 0; i < steps; i++) {
    const t = (i * (pts.length - 1)) / (steps - 1);
    const k = Math.min(pts.length - 2, Math.floor(t));
    const f = t - k;
    const a = pts[k]!;
    const b = pts[k + 1]!;
    const idx = nearestIndex(a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f);
    if (out[out.length - 1] !== idx) out.push(idx);
  }
  return out;
}

export interface Paint {
  theater: Theater;
  /** Ground cover: grass, or snow. */
  ground: number[];
  /** Darker blades or tufts in the ground. */
  blades: number[];
  dirt: number[];
  /** Pebbles, boulders and bridge abutments. */
  stone: number[];
  rock: number[];
  sand: number[];
  wetSand: number[];
  mud: number[];
  water: number[];
  shallow: number[];
  foam: number[];
  road: number[];
  foliage: number[];
  foliageAlt: number[];
  /** Snow on canopies (snow theater), or the lightest leaves. */
  canopyLight: number[];
  trunk: number[];
  birch: number[];
  deck: number[];
  rail: number[];
  ore: number[];
  oreStain: number[];
  gems: number[];
  scorch: number[];
  /** Snow theater: snow settles on tree tops and dead branches. */
  snowy: boolean;
}

const RAMP = (name: string, from = 0, to = 15): number[] => {
  const r = paletteJson.ramps[name as keyof typeof paletteJson.ramps];
  const out: number[] = [];
  for (let i = from; i <= Math.min(to, r.length - 1); i++) out.push(r.start + i);
  return out;
};

export const PAINTS: Readonly<Record<Theater, Paint>> = {
  temperate: {
    theater: 'temperate',
    ground: ramp(['#28441C', '#3C5E24', '#4C7230', '#64883C', '#7C9C50'], 9),
    blades: ramp(['#1C3010', '#2C4818', '#3C5E24'], 4),
    dirt: ramp(['#443420', '#5E4A30', '#7A6446', '#968060'], 7),
    stone: ramp(['#383430', '#5C5854', '#848078', '#ACA8A0', '#CCC8BC'], 7),
    rock: ramp(['#24201C', '#3C3834', '#5C5650', '#7C766C', '#9C968C', '#BCB6AA'], 10),
    sand: ramp(['#A08460', '#B89C74', '#C8B088', '#D8C8A0'], 6),
    wetSand: ramp(['#6C5434', '#806844', '#947C58'], 4),
    mud: ramp(['#302010', '#4C3420', '#664828', '#7C5C38'], 5),
    water: ramp(['#0C1C40', '#183464', '#20447A', '#2C5488', '#3C6498'], 7),
    shallow: ramp(['#2C5488', '#406CA0', '#5480B0', '#6C94C0'], 5),
    foam: ramp(['#94BCDC', '#C4D4E0', '#DEDEE0'], 3),
    road: ramp(['#4C3820', '#644C30', '#7C6444', '#94785C', '#A89070'], 7),
    foliage: ramp(['#0C1C08', '#1C3010', '#2C4818', '#3C6024', '#507830', '#78A050', '#A0C070'], 10),
    foliageAlt: ramp(['#1C2010', '#303418', '#4C5428', '#687038', '#889050', '#A8AC78'], 9),
    canopyLight: ramp(['#78A050', '#A0C070'], 2),
    trunk: ramp(['#200C04', '#402410', '#5C3C20', '#7C5C38'], 5),
    birch: ramp(['#5E5C58', '#A09C94', '#D2CEC2'], 4),
    deck: ramp(['#383430', '#5C5854', '#7C7870', '#A09C94', '#C4C0B8'], 7),
    rail: ramp(['#181C24', '#3C4450', '#707C88', '#B0B8C4'], 5),
    ore: RAMP('oreGold', 1, 15),
    oreStain: ramp(['#382810', '#504018', '#6C5420'], 4),
    gems: RAMP('gemBlue', 1, 15),
    scorch: ramp(['#121214', '#242426', '#363638', '#4A4A4C'], 4),
    snowy: false,
  },
  snow: {
    theater: 'snow',
    ground: ramp(['#8890A0', '#A4ACB8', '#BCC4CE', '#D0D6DE', '#E2E6EC'], 9),
    blades: ramp(['#64707C', '#7C8494', '#949CA8'], 4),
    dirt: ramp(['#5E5C58', '#74706C', '#88847C', '#A09C94'], 7),
    stone: ramp(['#202830', '#3C4450', '#5C6470', '#7C8894', '#A4ACB8'], 7),
    rock: ramp(['#14181C', '#202830', '#343C44', '#4C5460', '#64707C', '#8894A0'], 10),
    sand: ramp(['#7E828A', '#949CA4', '#ACB0B8', '#C4CAD2'], 6),
    wetSand: ramp(['#4A4E56', '#5C6068', '#70747C'], 4),
    mud: ramp(['#201E24', '#34363C', '#4A4E56', '#5E626A'], 5),
    water: ramp(['#183048', '#204460', '#2C5870', '#386C88', '#4C809C'], 7),
    shallow: ramp(['#306078', '#4C849C', '#70A4B8', '#94BCCC'], 5),
    foam: ramp(['#C8D0D8', '#D8F4FC', '#E8EEF2'], 3),
    road: ramp(['#18181C', '#24262C', '#34363C', '#46484E', '#585C64'], 7),
    foliage: ramp(['#081008', '#0C1C08', '#142414', '#1C3018', '#283C20', '#384C2C'], 8),
    foliageAlt: ramp(['#101408', '#1C2010', '#2C3018', '#3C4424', '#4C5430'], 7),
    canopyLight: ramp(['#B8C0CC', '#DCE0E8', '#F0F4F8'], 3),
    trunk: ramp(['#140804', '#2C180C', '#40281C', '#5C4024'], 5),
    birch: ramp(['#4A4E56', '#7E828A', '#C4CAD2'], 4),
    deck: ramp(['#202428', '#383C40', '#545860', '#747C84', '#949CA4'], 7),
    rail: ramp(['#101418', '#2C3038', '#545C64', '#8C949C'], 5),
    ore: RAMP('oreGold', 1, 15),
    oreStain: ramp(['#2C2418', '#40342C', '#54483C'], 4),
    gems: RAMP('gemBlue', 1, 15),
    scorch: ramp(['#121214', '#242426', '#363638', '#4A4A4C'], 4),
    snowy: true,
  },
};

/** Palette index of a ramp position 0..1 without dithering. */
export function pick(r: readonly number[], t: number): number {
  return r[Math.min(r.length - 1, Math.max(0, Math.round(t * (r.length - 1))))]!;
}
