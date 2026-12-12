/**
 * Terrain props (card 603): trees, bridge decks, ore and gem overlays,
 * craters and scorch marks. All drawn as indexed pixels with light from
 * the north west, a 1 px dark outline on round shapes, and transparency
 * (index 0) where the ground shows through.
 */
import { BRIDGE_PIECES, type BridgePiece, type BridgeState } from '../../../src/render/tileset';
import { CELL, IndexedCanvas, dither, freeNoise, pick, rnd, shade, type Paint } from './kit';

/** Index 1 is the palette shadow color; any non-zero pixel in a shadow frame is shadow. */
const SHADOW = 1;

// ---------------------------------------------------------------- trees

/** Tree canvas: one cell wide plus 12 px for the shadow, two cells tall. Pivot [0, 24]. */
export const TREE_CANVAS: [number, number] = [36, 48];
export const TREE_PIVOT: [number, number] = [0, 24];
const BASE_Y = 44;

interface Ball {
  x: number;
  y: number;
  r: number;
}

type TreeShape =
  | { kind: 'round'; balls: Ball[]; alt?: boolean; trunkTop: number; birch?: boolean }
  | { kind: 'pine'; pines: { x: number; top: number; height: number; width: number }[] }
  | { kind: 'dead' };

/** The twelve kinds. Canvas y 24..47 is the tree's own cell; above it is the cell to the north. */
const TREES: readonly TreeShape[] = [
  { kind: 'round', balls: [{ x: 12, y: 26, r: 9 }], trunkTop: 32 },
  { kind: 'round', balls: [{ x: 12, y: 24, r: 10.5 }], alt: true, trunkTop: 32 },
  { kind: 'round', balls: [{ x: 12, y: 31, r: 7 }], trunkTop: 36 },
  { kind: 'round', balls: [{ x: 8.5, y: 28, r: 7 }, { x: 15.5, y: 26, r: 7.5 }, { x: 12, y: 19, r: 6.5 }], trunkTop: 33 },
  { kind: 'round', balls: [{ x: 9, y: 30, r: 6.5 }, { x: 15, y: 26, r: 7 }], alt: true, trunkTop: 34 },
  { kind: 'pine', pines: [{ x: 12, top: 4, height: 38, width: 9 }] },
  { kind: 'pine', pines: [{ x: 12, top: 14, height: 29, width: 8 }] },
  { kind: 'pine', pines: [{ x: 7.5, top: 20, height: 23, width: 6 }, { x: 16.5, top: 15, height: 27, width: 6.5 }] },
  { kind: 'round', balls: [{ x: 9.5, y: 38, r: 5 }, { x: 15, y: 37, r: 5.5 }, { x: 12, y: 34, r: 4.5 }], trunkTop: 48 },
  { kind: 'dead' },
  { kind: 'round', balls: [{ x: 12, y: 24, r: 7 }, { x: 14, y: 18, r: 5 }], birch: true, trunkTop: 30 },
  { kind: 'round', balls: [{ x: 12, y: 33, r: 5 }, { x: 12, y: 25, r: 5.5 }, { x: 12, y: 17, r: 5 }, { x: 12, y: 10, r: 4 }], alt: true, trunkTop: 38 },
];
export const TREE_KINDS = TREES.length;

/** Light direction for canopies: from the north west and above. */
const LX = -0.48;
const LY = -0.56;
const LZ = 0.67;

function line(c: IndexedCanvas, x0: number, y0: number, x1: number, y1: number, color: (x: number, y: number, t: number) => number): void {
  const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
  for (let i = 0; i <= steps; i++) {
    const t = steps === 0 ? 0 : i / steps;
    const x = Math.round(x0 + (x1 - x0) * t);
    const y = Math.round(y0 + (y1 - y0) * t);
    c.set(x, y, color(x, y, t));
  }
}

function trunk(c: IndexedCanvas, p: Paint, cx: number, top: number, birch: boolean): void {
  const ramp = birch ? p.birch : p.trunk;
  for (let y = Math.floor(top); y <= BASE_Y; y++) {
    for (let x = Math.round(cx) - 1; x <= Math.round(cx) + 1; x++) {
      const side = x - Math.round(cx);
      let t = side < 0 ? 0.75 : side === 0 ? 0.5 : 0.2;
      if (birch && rnd(0x2000, x, y) < 0.22) t = 0.05;
      c.set(x, y, pick(ramp, t));
    }
  }
  // Root flare.
  c.set(Math.round(cx) - 2, BASE_Y, pick(ramp, 0.3));
  c.set(Math.round(cx) + 2, BASE_Y, pick(ramp, 0.1));
}

function outline(c: IndexedCanvas, inside: Uint8Array, dark: number): void {
  for (let y = 0; y < c.h; y++) {
    for (let x = 0; x < c.w; x++) {
      if (!inside[y * c.w + x]) continue;
      const edge = x === 0 || y === 0 || !inside[y * c.w + x - 1] || !inside[y * c.w + x + 1] || !inside[(y - 1) * c.w + x] || !inside[(y + 1) * c.w + x];
      if (edge) c.set(x, y, dark);
    }
  }
}

function roundCanopy(c: IndexedCanvas, p: Paint, balls: readonly Ball[], alt: boolean, seed: number): void {
  const ramp = alt ? p.foliageAlt : p.foliage;
  const inside = new Uint8Array(c.w * c.h);
  for (let y = 0; y < c.h; y++) {
    for (let x = 0; x < c.w; x++) {
      const fx = x + 0.5;
      const fy = y + 0.5;
      let best = -1;
      let nx = 0;
      let ny = 0;
      let nz = 0;
      for (const b of balls) {
        const dx = (fx - b.x) / b.r;
        const dy = (fy - b.y) / b.r;
        const d2 = dx * dx + dy * dy;
        const lumpy = 0.82 + 0.32 * freeNoise(fx, fy, 2.6, seed + 11);
        if (d2 > lumpy) continue;
        const z = Math.sqrt(Math.max(0, 1 - Math.min(1, d2))) + b.y * -0.001;
        // Prefer the ball nearest the viewer: the lower one on screen in front.
        const front = z + b.y * 0.02;
        if (front > best) {
          best = front;
          nx = dx;
          ny = dy;
          nz = Math.sqrt(Math.max(0, 1 - Math.min(1, d2)));
        }
      }
      if (best < 0) continue;
      inside[y * c.w + x] = 1;
      const light = nx * LX + ny * LY + nz * LZ;
      const leaf = freeNoise(fx, fy, 2.2, seed) - 0.5;
      const t = 0.22 + 0.6 * Math.max(0, light) + 0.32 * leaf;
      if (p.snowy && ny < -0.15 && light + leaf * 0.5 > 0.45) {
        c.set(x, y, shade(p.canopyLight, 0.4 + light * 0.6, x, y));
        continue;
      }
      c.set(x, y, shade(ramp, t, x, y));
    }
  }
  outline(c, inside, ramp[0]!);
}

function pineCanopy(c: IndexedCanvas, p: Paint, pine: { x: number; top: number; height: number; width: number }, seed: number): void {
  const ramp = p.foliage;
  const inside = new Uint8Array(c.w * c.h);
  const tiers = 3;
  const tierH = pine.height / (tiers + 0.4);
  for (let y = 0; y < c.h; y++) {
    for (let x = 0; x < c.w; x++) {
      const fx = x + 0.5;
      const fy = y + 0.5;
      let hit = false;
      let rel = 0;
      let down = 0;
      for (let t = 0; t < tiers; t++) {
        const top = pine.top + t * tierH * 0.85;
        const h = tierH * 1.35;
        if (fy < top || fy > top + h) continue;
        const k = (fy - top) / h;
        const half = pine.width * (0.35 + 0.65 * k) * (0.55 + 0.45 * ((t + 1) / tiers));
        const jag = 0.9 * (freeNoise(fx, fy, 1.7, seed + t) - 0.5);
        if (Math.abs(fx - pine.x) <= half + jag) {
          hit = true;
          rel = (fx - pine.x) / Math.max(1, half);
          down = k;
        }
      }
      if (!hit) continue;
      inside[y * c.w + x] = 1;
      const lightK = -rel * 0.5 + 0.2 - down * 0.35;
      const leaf = freeNoise(fx, fy, 1.8, seed + 7) - 0.5;
      if (p.snowy && down < 0.32 && rel < 0.35 && leaf > -0.15) {
        c.set(x, y, shade(p.canopyLight, 0.5 + lightK, x, y));
        continue;
      }
      c.set(x, y, shade(ramp, 0.42 + lightK + 0.3 * leaf, x, y));
    }
  }
  outline(c, inside, ramp[0]!);
}

function deadTree(c: IndexedCanvas, p: Paint): void {
  trunk(c, p, 12, 24, false);
  const branches: [number, number, number, number][] = [
    [12, 31, 6, 23],
    [12, 28, 18, 19],
    [12, 25, 9, 15],
    [12, 24, 14, 11],
    [8, 26, 4, 21],
    [16, 23, 21, 18],
    [10, 19, 7, 13],
    [13, 15, 16, 9],
  ];
  for (const [x0, y0, x1, y1] of branches) {
    line(c, x0, y0, x1, y1, (_x, _y, t) => pick(p.trunk, t < 0.5 ? 0.45 : 0.6));
    if (p.snowy) c.set(x1, y1 - 1, pick(p.canopyLight, 0.8));
  }
}

function treeShadow(shape: TreeShape): IndexedCanvas {
  const s = new IndexedCanvas(TREE_CANVAS[0], TREE_CANVAS[1]);
  let rx: number;
  let ry: number;
  let cx = 17;
  if (shape.kind === 'round') {
    const r = Math.max(...shape.balls.map((b) => b.r));
    const top = Math.min(...shape.balls.map((b) => b.y - b.r));
    rx = r * 0.95 + (BASE_Y - top) * 0.12;
    ry = Math.min(4.2, r * 0.5);
    cx = 12 + rx * 0.62;
  } else if (shape.kind === 'pine') {
    rx = 9;
    ry = 3;
    cx = 17;
  } else {
    rx = 8;
    ry = 2.5;
  }
  const cy = BASE_Y - 1;
  for (let y = 0; y < s.h; y++) {
    for (let x = 0; x < s.w; x++) {
      const dx = (x + 0.5 - cx) / rx;
      const dy = (y + 0.5 - cy) / ry;
      const d = dx * dx + dy * dy;
      // Dead branches cast a broken, sparse shadow.
      if (d <= 1 && (shape.kind !== 'dead' || dither(0.45, x, y))) s.set(x, y, SHADOW);
    }
  }
  return s;
}

/** One tree kind: the sprite canvas and its shadow canvas. */
export function treeSprite(p: Paint, kind: number): { body: IndexedCanvas; shadow: IndexedCanvas } {
  const shape = TREES[kind]!;
  const c = new IndexedCanvas(TREE_CANVAS[0], TREE_CANVAS[1]);
  const seed = 0x2100 + kind * 31;
  if (shape.kind === 'round') {
    if (shape.trunkTop < 48) trunk(c, p, 12, shape.trunkTop, shape.birch === true);
    roundCanopy(c, p, shape.balls, shape.alt === true, seed);
  } else if (shape.kind === 'pine') {
    for (const pine of shape.pines) {
      trunk(c, p, pine.x, pine.top + pine.height - 4, false);
      pineCanopy(c, p, pine, seed + pine.x * 3);
    }
  } else deadTree(c, p);
  return { body: c, shadow: treeShadow(shape) };
}

// ---------------------------------------------------------------- bridges

/** A horizontal bridge piece (deck runs west to east); vertical pieces are the transpose. */
export function bridgePiece(p: Paint, piece: BridgePiece, state: BridgeState): IndexedCanvas {
  const c = new IndexedCanvas(CELL, CELL);
  const west = piece === 'start' || piece === 'single';
  const east = piece === 'end' || piece === 'single';
  const seed = 0x2400 + BRIDGE_PIECES.indexOf(piece) * 7;
  const abutment = (x: number): boolean => (west && x <= 3) || (east && x >= 20);
  const deckTop = 6;
  const deckBottom = 17;

  // Holes in a damaged deck, and how far the stubs reach on a destroyed one.
  const holes = [
    { x: 8 + rnd(seed, 1) * 3, y: 9 + rnd(seed, 2) * 4, r: 2.6 },
    { x: 15 + rnd(seed, 3) * 3, y: 11 + rnd(seed, 4) * 4, r: 2.2 },
  ];
  const inHole = (x: number, y: number): boolean => holes.some((h) => (x + 0.5 - h.x) ** 2 + ((y + 0.5 - h.y) * 1.2) ** 2 < h.r * h.r);
  const stub = (x: number, y: number): boolean => {
    const reach = 3 + Math.floor(rnd(seed + 9, y) * 3);
    return (west && x <= 3 + reach) || (east && x >= 20 - reach);
  };

  for (let y = 0; y < CELL; y++) {
    for (let x = 0; x < CELL; x++) {
      const destroyed = state === 'destroyed';
      if (abutment(x) && y >= 3 && y <= 21) {
        const lx = west && x <= 3 ? x / 3 : (23 - x) / 3;
        c.set(x, y, shade(p.stone, 0.35 + 0.35 * (1 - lx) - 0.25 * ((y - 3) / 18) + 0.1 * (rnd(seed + 1, x, y) - 0.5), x, y));
        continue;
      }
      if (destroyed && !stub(x, y)) continue;
      if (y >= deckTop && y <= deckBottom) {
        if (state === 'damaged' && inHole(x, y)) continue;
        const seam = x % 4 === 0;
        let t = 0.62 - 0.22 * ((y - deckTop) / (deckBottom - deckTop)) + 0.12 * (rnd(seed + 2, x, y) - 0.5) - (seam ? 0.16 : 0);
        if (state !== 'intact' && dither(0.18 + 0.4 * freeNoise(x, y, 3, seed + 3), x, y)) t -= 0.35;
        c.set(x, y, shade(p.deck, t, x, y));
      } else if (y === deckTop - 1 || y === deckBottom + 1) {
        const gap = state === 'damaged' && x >= 12 && x <= 16 && y === deckTop - 1;
        if (!gap) c.set(x, y, pick(p.rail, y === deckTop - 1 ? 0.85 : 0.4));
      } else if (y === deckTop - 2 && x % 4 === 2) {
        c.set(x, y, pick(p.rail, 0.6));
      } else if (y >= deckBottom + 2 && y <= deckBottom + 4 && !destroyed) {
        const pylon = piece === 'mid' && x >= 10 && x <= 13;
        if (pylon) c.set(x, y, shade(p.stone, 0.35 - 0.1 * (y - deckBottom - 2), x, y));
        else if (dither(0.5 - 0.15 * (y - deckBottom - 2), x, y)) c.set(x, y, pick(p.water, 0));
      }
    }
  }

  // Edges of broken deck: a dark ragged lip.
  if (state !== 'intact') {
    const copy = new Uint8Array(c.pixels);
    for (let y = deckTop; y <= deckBottom; y++) {
      for (let x = 0; x < CELL; x++) {
        if (copy[y * CELL + x] !== 0) continue;
        const near = [copy[y * CELL + x - 1], copy[y * CELL + x + 1], copy[(y - 1) * CELL + x], copy[(y + 1) * CELL + x]];
        if (x > 0 && x < CELL - 1 && near.some((n) => n !== undefined && n !== 0 && p.deck.includes(n))) c.set(x, y, pick(p.deck, 0));
      }
    }
  }
  if (state === 'destroyed') {
    // Rubble in the water.
    for (let i = 0; i < 9; i++) {
      const rx = Math.floor(5 + rnd(seed + 20, i) * 14);
      const ry = Math.floor(5 + rnd(seed + 21, i) * 15);
      c.set(rx, ry, pick(p.stone, 0.75));
      c.set(rx + 1, ry, pick(p.stone, 0.45));
      if (rnd(seed + 22, i) < 0.5) c.set(rx, ry + 1, pick(p.stone, 0.2));
    }
  }
  return c;
}

// ---------------------------------------------------------------- ore and gems

/** Twelve cluster spots spread over the tile, in the order stages add them. */
const SPOTS: readonly (readonly [number, number])[] = [
  [12, 12], [6, 6], [18, 17], [17, 6], [6, 18], [12, 4],
  [4, 12], [20, 11], [11, 20], [8, 13], [15, 9], [14, 15],
];

function crystal(c: IndexedCanvas, ramp: readonly number[], outlineIdx: number, cx: number, cy: number, k: number, sparkle: number | null): void {
  const tall = 1.6;
  for (let dy = -Math.ceil(k * tall); dy <= Math.ceil(k * tall); dy++) {
    for (let dx = -k; dx <= k; dx++) {
      if (Math.abs(dx) + Math.abs(dy) / tall > k + 0.25) continue;
      const t = 0.6 - 0.22 * (dx / Math.max(1, k)) - 0.2 * (dy / Math.max(1, k * tall));
      c.set(cx + dx, cy + dy, shade(ramp, t, cx + dx, cy + dy));
    }
  }
  c.set(cx, cy + Math.ceil(k * tall) + 1, outlineIdx);
  c.set(cx + 1, cy + Math.ceil(k * tall), outlineIdx);
  c.set(cx - Math.floor(k / 2), cy - Math.floor(k * tall * 0.6), sparkle ?? pick(ramp, 1));
}

/** Ore at a stage 0..11, look variant 0..2: a growing stain with gold crystal clusters. */
export function oreTile(p: Paint, stage: number, variant: number): IndexedCanvas {
  const c = new IndexedCanvas(CELL, CELL);
  const seed = 0x2800 + variant * 101;
  const grow = stage / 11;
  for (let y = 1; y < CELL - 1; y++) {
    for (let x = 1; x < CELL - 1; x++) {
      const r = Math.sqrt((x + 0.5 - 12) ** 2 + (y + 0.5 - 12) ** 2) / 12;
      const k = 0.55 * freeNoise(x, y, 4, seed) + 0.55 * (1 - r) + 0.5 * grow - 0.72;
      if (k > 0 && dither(Math.min(1, k * 3.5), x, y)) c.set(x, y, shade(p.oreStain, 0.3 + 0.5 * freeNoise(x, y, 2, seed + 1), x, y));
    }
  }
  const order = SPOTS.map((s, i) => ({ s, k: rnd(seed + 2, i) })).sort((a, b) => a.k - b.k);
  const count = stage + 1;
  for (let i = 0; i < count; i++) {
    const [sx, sy] = order[i]!.s;
    const jx = Math.round((rnd(seed + 3, i) - 0.5) * 3);
    const jy = Math.round((rnd(seed + 4, i) - 0.5) * 3);
    const size = Math.max(1, Math.min(3, 1 + Math.floor((stage - i) / 4)));
    const cx = Math.min(CELL - 3, Math.max(2, sx + jx));
    const cy = Math.min(CELL - 5, Math.max(3, sy + jy));
    crystal(c, p.ore, pick(p.oreStain, 0), cx, cy, size, null);
    if (size >= 2 && rnd(seed + 5, i) < 0.7) crystal(c, p.ore, pick(p.oreStain, 0), Math.min(CELL - 3, cx + 2), Math.min(CELL - 4, cy + 1), size - 1, null);
  }
  return c;
}

/** Gems at a stage 0..2, look variant 0..2: fewer, larger blue crystals with a white glint. */
export function gemTile(p: Paint, stage: number, variant: number): IndexedCanvas {
  const c = new IndexedCanvas(CELL, CELL);
  const seed = 0x2900 + variant * 97;
  const order = SPOTS.map((s, i) => ({ s, k: rnd(seed, i) })).sort((a, b) => a.k - b.k);
  const count = [3, 6, 9][stage] ?? 9;
  for (let i = 0; i < count; i++) {
    const [sx, sy] = order[i]!.s;
    const cx = Math.min(CELL - 4, Math.max(3, sx + Math.round((rnd(seed + 1, i) - 0.5) * 2)));
    const cy = Math.min(CELL - 6, Math.max(4, sy + Math.round((rnd(seed + 2, i) - 0.5) * 2)));
    const size = stage === 0 ? 2 : i < 3 ? 3 : 2;
    crystal(c, p.gems, pick(p.gems, 0), cx, cy, size, pick(p.foam, 1));
  }
  return c;
}

// ---------------------------------------------------------------- smudges

/** Crater 0..3: dark floor, inner wall lit on the south east side, a raised rim, debris. */
export function craterTile(p: Paint, k: number): IndexedCanvas {
  const c = new IndexedCanvas(CELL, CELL);
  const seed = 0x2a00 + k * 13;
  const R = 4 + k;
  const cx = 12 + (rnd(seed) - 0.5) * 2;
  const cy = 12 + (rnd(seed + 1) - 0.5) * 2;
  for (let y = 0; y < CELL; y++) {
    for (let x = 0; x < CELL; x++) {
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      const r = Math.sqrt(dx * dx + dy * dy) * (0.92 + 0.16 * freeNoise(x, y, 3, seed));
      const toward = r > 0.01 ? (dx + dy) / (r * 1.4142) : 0;
      if (r < R * 0.55) c.set(x, y, shade(p.dirt, 0.08 + 0.12 * freeNoise(x, y, 2, seed + 2), x, y));
      else if (r < R) c.set(x, y, shade(p.dirt, 0.3 + 0.32 * toward, x, y));
      else if (r < R + 1.6) c.set(x, y, shade(p.dirt, 0.62 - 0.22 * toward, x, y));
      else if (r < R + 4 && rnd(seed + 3, x, y) < 0.16) c.set(x, y, shade(p.dirt, 0.25 + 0.3 * rnd(seed + 4, x, y), x, y));
    }
  }
  return c;
}

/** Scorch 0..3: an irregular soot blotch, densest in the middle. */
export function scorchTile(p: Paint, k: number): IndexedCanvas {
  const c = new IndexedCanvas(CELL, CELL);
  const seed = 0x2b00 + k * 17;
  const R = 6 + k * 1.4;
  for (let y = 0; y < CELL; y++) {
    for (let x = 0; x < CELL; x++) {
      const r = Math.sqrt((x + 0.5 - 12) ** 2 + ((y + 0.5 - 12) * 1.15) ** 2);
      const v = 1 - r / R + 0.5 * (freeNoise(x, y, 3, seed) - 0.5);
      if (v > 0 && dither(Math.min(1, v * 1.8), x, y)) c.set(x, y, shade(p.scorch, 0.15 + 0.6 * (1 - Math.min(1, v * 1.4)), x, y));
    }
  }
  return c;
}
