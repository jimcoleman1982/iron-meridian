/**
 * Effect sprites (card 605): explosions in five sizes, muzzle flashes,
 * smoke, fire, bullet hits, ore sparkle, arc hit, shell impact, building
 * collapse dust, water splash, parachute and the nuke blast. Ids
 * `fx.<name>`, sheet group `fx`. Every effect is non-directional except
 * the muzzle flashes (8 facings, 3 steps each, perFacing).
 *
 * Pivots: explosions, hits and puffs pivot on the impact point (the
 * fireball center on the ground); smoke and fire pivot at their base;
 * the parachute pivots where its lines meet the load; muzzle flashes pivot
 * on the barrel tip, so draw them at the unit's `barrelTip`.
 *
 * `FX_SPECS` lists every effect with its frame count and rate; the tests
 * and card 607 read it.
 */
import type { AnimDef } from '../../../src/render/atlasData';
import type { IndexedFrame, SpriteSource } from '../../../tools/pack';
import {
  FIRE,
  IndexedCanvas,
  SMOKE,
  UI,
  blobField,
  clamp01,
  drawSparks,
  easeOut,
  explosionCanvas,
  explosionFrames,
  facingVector,
  ramp,
  renderField,
  rnd,
  shadeIndex,
  smoothstep,
  toFrame,
  type Blob,
  type Spark,
} from '../../../tools/effects';
import { freeNoise } from '../tiles/kit';

export const FX_SHEET = 'fx';

export interface FxSpec {
  /** Sprite id. */
  id: string;
  /** Frames per facing (or in total when not directional). */
  frames: number;
  fps: number;
  loop: boolean;
  /** 8 for muzzle flashes, else 1. */
  facings: 1 | 8;
}

/** The five explosion sizes, smallest first, with fireball radius in pixels. */
export const EXPLOSION_SIZES = [
  { name: 'tiny', radius: 4, frames: 10 },
  { name: 'small', radius: 7, frames: 12 },
  { name: 'medium', radius: 11, frames: 14 },
  { name: 'large', radius: 16, frames: 16 },
  { name: 'huge', radius: 23, frames: 18 },
] as const;

export const MUZZLE_TYPES = ['small', 'cannon', 'rocket'] as const;

const DUST = [...ramp('dirt', 2, 12)];
const MUD = [...ramp('dirt', 1, 9)];
const RUBBLE_DUST = [ramp('dirt', 3)[0]!, ...ramp('concrete', 2, 13)];
const WATER = ramp('water');
const GEM = ramp('gemBlue');

function sprite(id: string, canvas: [number, number], pivot: [number, number], frames: IndexedFrame[], anims: Record<string, AnimDef>, facings?: 8): SpriteSource {
  const s: SpriteSource = { id, sheet: FX_SHEET, canvas, pivot, anims, frames };
  if (facings) s.facings = facings;
  return s;
}

function once(n: number, fps: number): Record<string, AnimDef> {
  return { idle: { start: 0, length: n, fps, loop: false } };
}

function looping(n: number, fps: number): Record<string, AnimDef> {
  return { idle: { start: 0, length: n, fps, loop: true } };
}

// ---------------------------------------------------------------- explosions

function explosions(): SpriteSource[] {
  return EXPLOSION_SIZES.map((s, i) => {
    const { w, h, pivot } = explosionCanvas(s.radius);
    const frames = explosionFrames({ radius: s.radius, frames: s.frames, seed: 101 + i * 17 });
    return sprite(`fx.explosion_${s.name}`, [w, h], pivot, frames, once(s.frames, 15));
  });
}

// ---------------------------------------------------------------- muzzle flashes

const MUZZLE_SHAPE = {
  // length, half width, side spikes, smoke per step
  small: { canvas: 11, len: [5, 3.5, 2], wid: [1.3, 1, 0.7], spike: 1.8, smoke: [0, 0, 0] },
  cannon: { canvas: 21, len: [9, 7, 4.5], wid: [2.6, 2.4, 2.2], spike: 3.5, smoke: [0.2, 0.7, 0.8] },
  rocket: { canvas: 17, len: [6, 5, 3], wid: [2.2, 2, 1.8], spike: 0, smoke: [0.4, 0.8, 0.9] },
} as const;

function muzzle(type: (typeof MUZZLE_TYPES)[number]): SpriteSource {
  const m = MUZZLE_SHAPE[type];
  const size = m.canvas;
  const c0 = (size - 1) / 2;
  const frames: IndexedFrame[] = [];
  for (let f = 0; f < 8; f++) {
    const [fx, fy] = facingVector(f, 8);
    for (let s = 0; s < 3; s++) {
      const L = m.len[s]!;
      const W = m.wid[s]!;
      const cool = [1, 0.8, 0.55][s]!;
      const field = (x: number, y: number): { heat: number; smoke: number } => {
        const dx = x - c0 - 0.5;
        const dy = y - c0 - 0.5;
        const u = dx * fx + dy * fy;
        const v = -dx * fy + dy * fx;
        // A teardrop flame along the facing, widest near the muzzle.
        let heat = 0;
        if (u > -1 && u < L) {
          const k = clamp01(u / L);
          const half = W * (1 - k) ** 0.6 * (0.6 + 0.4 * Math.min(1, (u + 1) / 1.5));
          heat = clamp01(1.25 - Math.abs(v) / Math.max(0.3, half)) * (1 - k * 0.45) * cool;
        }
        // Side spikes for guns: a short cross flash at the muzzle on the first step.
        if (m.spike > 0 && s === 0 && Math.abs(u - 1) < 0.8) heat = Math.max(heat, clamp01(1 - Math.abs(v) / m.spike) * 0.75);
        let smoke = 0;
        if (m.smoke[s]! > 0) {
          for (const side of [-1, 1]) {
            const su = u - L * 0.35;
            const sv = v - side * (W + 1.5 + s);
            const d = Math.sqrt(su * su + sv * sv) / (1.6 + s * 0.8);
            smoke = Math.max(smoke, m.smoke[s]! * clamp01(1.2 - d) * (0.7 + 0.6 * freeNoise(x, y, 2, 31 + s)));
          }
        }
        return { heat, smoke };
      };
      frames.push(toFrame(renderField(size, size, field, { smokeRamp: SMOKE.slice(5, 14), heatCut: 0.18, whiteHot: 0.8 })));
    }
  }
  return sprite(`fx.muzzle_${type}`, [size, size], [Math.floor(c0), Math.floor(c0)], frames, { idle: { start: 0, length: 3, fps: 15, loop: false, perFacing: true } }, 8);
}

// ---------------------------------------------------------------- smoke and fire

function smokePuff(): SpriteSource {
  const w = 17;
  const h = 24;
  const pivot: [number, number] = [8, 19];
  const frames: IndexedFrame[] = [];
  for (let i = 0; i < 8; i++) {
    const t = (i + 0.5) / 8;
    const blobs: Blob[] = [
      { x: pivot[0], y: pivot[1] - 10 * easeOut(t, 2), r: 2.4 + 4.2 * easeOut(t), heat: 0, smoke: 1 - smoothstep(0.35, 1, t) * 0.95, seed: 7 },
      { x: pivot[0] - 2 - 1.5 * t, y: pivot[1] - 1 - 7 * easeOut(t, 2), r: 1.6 + 2.6 * easeOut(t), heat: 0, smoke: 0.8 - smoothstep(0.3, 0.9, t) * 0.8, seed: 8 },
      { x: pivot[0] + 2 + 1.5 * t, y: pivot[1] - 2 - 8 * easeOut(t, 2), r: 1.5 + 2.4 * easeOut(t), heat: 0, smoke: 0.8 - smoothstep(0.25, 0.85, t) * 0.8, seed: 9 },
    ];
    frames.push(toFrame(renderField(w, h, blobField(blobs, 2.5), { smokeRamp: SMOKE.slice(3, 15) })));
  }
  return sprite('fx.smoke_puff', [w, h], pivot, frames, once(8, 10));
}

function fireLoop(): SpriteSource {
  const w = 17;
  const h = 26;
  const pivot: [number, number] = [8, 23];
  const H = 20;
  const P = 18; // pixels of noise scroll per loop
  const frames: IndexedFrame[] = [];
  for (let i = 0; i < 8; i++) {
    const t = i / 8;
    const field = (x: number, y: number): { heat: number; smoke: number } => {
      // Looping noise: cross-fade two scrolled copies so frame 8 equals frame 0.
      const a = freeNoise(x * 1.3, y + t * P, 3, 41);
      const b = freeNoise(x * 1.3, y + (t - 1) * P, 3, 41);
      const n = a * (1 - t) + b * t;
      const a2 = freeNoise(x * 1.7, y + t * P * 2, 2, 43);
      const b2 = freeNoise(x * 1.7, y + (t - 1) * P * 2, 2, 43);
      const n2 = a2 * (1 - t) + b2 * t;
      const up = (pivot[1] - y) / H; // 0 at the base, 1 at the tip
      if (up < -0.12) return { heat: 0, smoke: 0 };
      const half = 6.5 * (1 - clamp01(up)) ** 0.8 + 0.8;
      const side = Math.abs(x - pivot[0] - 0.5) / half;
      const base = clamp01(1.05 - side) * clamp01(1.1 - up * 0.95) * smoothstep(-0.12, 0.08, up);
      const heat = clamp01(base * 1.35 + (n - 0.5) * 1.1 + (n2 - 0.5) * 0.5 - up * 0.25) * smoothstep(0, 0.12, base);
      return { heat, smoke: 0 };
    };
    frames.push(toFrame(renderField(w, h, field, { smokeRamp: SMOKE, heatCut: 0.2, whiteHot: 0.9 })));
  }
  return sprite('fx.fire', [w, h], pivot, frames, looping(8, 10));
}

// ---------------------------------------------------------------- hits

function hitDirt(): SpriteSource {
  const w = 15;
  const h = 16;
  const pivot: [number, number] = [7, 10];
  const frames: IndexedFrame[] = [];
  for (let i = 0; i < 6; i++) {
    const t = (i + 0.5) / 6;
    const blobs: Blob[] = [
      { x: pivot[0], y: pivot[1] - 3 * easeOut(t), r: 1.5 + 3 * easeOut(t), heat: 0, smoke: 0.95 - smoothstep(0.3, 1, t) * 0.9, seed: 61, squash: 0.85 },
      { x: pivot[0] + 1, y: pivot[1] - 5 * easeOut(t), r: 1 + 2 * easeOut(t), heat: 0, smoke: 0.7 - smoothstep(0.2, 0.9, t) * 0.7, seed: 62 },
    ];
    const c = renderField(w, h, blobField(blobs, 2), { smokeRamp: DUST, smokeLow: 0.05, smokeHigh: 0.9 });
    const sp: Spark[] = [];
    for (let k = 0; k < 6; k++) {
      const a = -Math.PI / 2 + (rnd(63, k) - 0.5) * 2.4;
      const v = 5 + 3 * rnd(64, k);
      const u = t * 1.2;
      if (u > 1) continue;
      sp.push({ x: pivot[0] + Math.cos(a) * v * u, y: pivot[1] + Math.sin(a) * v * u * 1.1 + 9 * u * u, color: MUD[1 + (k % 3)]! });
    }
    drawSparks(c, sp);
    frames.push(toFrame(c));
  }
  return sprite('fx.hit_dirt', [w, h], pivot, frames, once(6, 15));
}

function hitArmor(): SpriteSource {
  const w = 15;
  const h = 15;
  const pivot: [number, number] = [7, 7];
  const frames: IndexedFrame[] = [];
  for (let i = 0; i < 6; i++) {
    const t = i / 5;
    const flash = clamp01(1 - t * 2.2);
    const field = (x: number, y: number): { heat: number; smoke: number } => {
      const dx = x - pivot[0] - 0.5;
      const dy = y - pivot[1] - 0.5;
      const d = Math.sqrt(dx * dx + dy * dy);
      // A four-point star that shrinks fast.
      const star = Math.max(clamp01(1 - Math.abs(dx) / 0.8) * clamp01(1 - Math.abs(dy) / (4 * flash + 0.01)), clamp01(1 - Math.abs(dy) / 0.8) * clamp01(1 - Math.abs(dx) / (4 * flash + 0.01)));
      const heat = Math.max(clamp01(1 - d / (2.4 * flash + 0.01)), star * 0.85) * (0.4 + 0.6 * flash);
      const puff = i >= 2 ? (0.75 - t * 0.6) * clamp01(1.2 - Math.sqrt(dx * dx + (dy + 1.5 * t) ** 2) / (1.4 + 2.2 * t)) : 0;
      return { heat, smoke: puff };
    };
    const c = renderField(w, h, field, { smokeRamp: SMOKE.slice(4, 13), heatCut: 0.12, whiteHot: 0.75 });
    const sp: Spark[] = [];
    for (let k = 0; k < 7; k++) {
      const a = rnd(65, k) * 2 * Math.PI;
      const v = 4 + 4 * rnd(66, k);
      const u = (t + 0.15) * (0.8 + 0.4 * rnd(67, k));
      if (u > 1 || i === 0) continue;
      const color = u < 0.45 ? FIRE[15]! : u < 0.7 ? FIRE[12]! : FIRE[8]!;
      sp.push({ x: pivot[0] + 0.5 + Math.cos(a) * v * u, y: pivot[1] + 0.5 + Math.sin(a) * v * u + 3 * u * u, color });
    }
    drawSparks(c, sp);
    frames.push(toFrame(c));
  }
  return sprite('fx.hit_armor', [w, h], pivot, frames, once(6, 15));
}

/** Water droplets thrown up in a column, falling back, plus a spreading ring. */
function splashFrames(w: number, h: number, pivot: [number, number], n: number, height: number, drops: number, ringMax: number, seed: number): IndexedFrame[] {
  const frames: IndexedFrame[] = [];
  const light = [WATER[12]!, WATER[14]!, WATER[15]!, UI.white];
  for (let i = 0; i < n; i++) {
    const t = (i + 0.5) / n;
    const c = new IndexedCanvas(w, h);
    // Ring: an ellipse on the water surface that widens and breaks up.
    const rx = 1.5 + ringMax * easeOut(t, 2);
    const ry = rx * 0.5;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const dx = (x + 0.5 - pivot[0] - 0.5) / rx;
        const dy = (y + 0.5 - pivot[1] - 0.5) / ry;
        const d = Math.sqrt(dx * dx + dy * dy);
        const band = 1 - Math.abs(d - 1) * Math.max(rx, 2) * 0.9;
        if (band > 0.15 && freeNoise(x, y, 2, seed + i) > 0.25 + t * 0.4) c.set(x, y, d < 1 ? WATER[11]! : WATER[13]!);
      }
    }
    // Column: a tapered spout that rises then sinks.
    const top = height * Math.sin(Math.PI * Math.min(1, t * 1.15));
    for (let y = 0; y < h; y++) {
      const up = pivot[1] - y;
      if (up < -1 || up > top) continue;
      const half = (1.6 + height * 0.08) * (1 - up / (top + 1)) ** 0.7 + 0.3;
      for (let x = 0; x < w; x++) {
        const dx = Math.abs(x + 0.5 - pivot[0] - 0.5);
        if (dx > half) continue;
        if (t > 0.6 && freeNoise(x, y, 2, seed + 50 + i) < (t - 0.6) * 1.8) continue;
        const k = clamp01(1 - dx / half + up / (top + 1) * 0.5);
        c.set(x, y, light[Math.min(3, Math.floor(k * 3.2))]!);
      }
    }
    // Droplets on arcs.
    for (let k = 0; k < drops; k++) {
      const a = -Math.PI / 2 + (rnd(seed, k) - 0.5) * 2.2;
      const v = height * (0.5 + 0.6 * rnd(seed + 1, k));
      const u = t * 1.1;
      if (u > 1) continue;
      c.set(Math.floor(pivot[0] + 0.5 + Math.cos(a) * v * 0.6 * u), Math.floor(pivot[1] + Math.sin(a) * v * u + v * 1.6 * u * u), k % 2 ? UI.white : WATER[14]!);
    }
    frames.push(toFrame(c));
  }
  return frames;
}

function hitWater(): SpriteSource {
  const w = 13;
  const h = 17;
  const pivot: [number, number] = [6, 12];
  return sprite('fx.hit_water', [w, h], pivot, splashFrames(w, h, pivot, 6, 7, 5, 4, 71), once(6, 15));
}

function waterSplash(): SpriteSource {
  const w = 25;
  const h = 33;
  const pivot: [number, number] = [12, 26];
  return sprite('fx.water_splash', [w, h], pivot, splashFrames(w, h, pivot, 6, 20, 10, 9, 73), once(6, 12));
}

function oreSparkle(): SpriteSource {
  const size = 9;
  const c0 = 4;
  const gold = ramp('oreGold');
  const frames: IndexedFrame[] = [];
  const arms = [1, 2, 4, 2];
  for (let i = 0; i < 4; i++) {
    const c = new IndexedCanvas(size, size);
    const a = arms[i]!;
    for (let k = -a; k <= a; k++) {
      const col = Math.abs(k) === a ? gold[12]! : Math.abs(k) >= a - 1 ? gold[15]! : UI.white;
      c.set(c0 + k, c0, col);
      c.set(c0, c0 + k, col);
    }
    if (i === 2) for (const [dx, dy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) c.set(c0 + dx, c0 + dy, gold[14]!);
    c.set(c0, c0, i === 3 ? gold[15]! : UI.white);
    frames.push(toFrame(c));
  }
  return sprite('fx.ore_sparkle', [size, size], [c0, c0], frames, once(4, 8));
}

/** A jagged bolt by midpoint displacement between two points, as pixels. */
export function boltPoints(x0: number, y0: number, x1: number, y1: number, seed: number, rough: number, depth = 4): [number, number][] {
  let pts: [number, number][] = [
    [x0, y0],
    [x1, y1],
  ];
  for (let d = 0; d < depth; d++) {
    const next: [number, number][] = [pts[0]!];
    for (let i = 1; i < pts.length; i++) {
      const [ax, ay] = pts[i - 1]!;
      const [bx, by] = pts[i]!;
      const len = Math.sqrt((bx - ax) ** 2 + (by - ay) ** 2);
      const off = (rnd(seed, d, i) - 0.5) * len * rough;
      // Offset perpendicular to the segment.
      next.push([(ax + bx) / 2 - ((by - ay) / (len || 1)) * off, (ay + by) / 2 + ((bx - ax) / (len || 1)) * off], pts[i]!);
    }
    pts = next;
  }
  return pts;
}

/** Rasterizes a polyline into a canvas (simple DDA). */
export function drawPolyline(c: IndexedCanvas, pts: readonly [number, number][], color: number): void {
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1]!;
    const [bx, by] = pts[i]!;
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(bx - ax), Math.abs(by - ay)) * 2));
    for (let s = 0; s <= steps; s++) c.set(Math.floor(ax + ((bx - ax) * s) / steps), Math.floor(ay + ((by - ay) * s) / steps), color);
  }
}

/** Adds a glow of `color` around non-zero pixels: solid next to them, dithered one further out. */
export function glow(c: IndexedCanvas, color: number, far = 0): IndexedCanvas {
  const out = new IndexedCanvas(c.w, c.h);
  out.pixels.set(c.pixels);
  for (let y = 0; y < c.h; y++) {
    for (let x = 0; x < c.w; x++) {
      if (c.get(x, y)) continue;
      let near = 9;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) if (c.get(x + dx, y + dy)) near = Math.min(near, Math.max(Math.abs(dx), Math.abs(dy)));
      if (near === 1) out.set(x, y, color);
      else if (near === 2 && far && (x + y) % 2 === 0) out.set(x, y, far);
    }
  }
  return out;
}

function arcHit(): SpriteSource {
  const size = 25;
  const c0 = 12;
  const frames: IndexedFrame[] = [];
  for (let i = 0; i < 6; i++) {
    let core = new IndexedCanvas(size, size);
    const forks = i < 4 ? 5 : 3;
    for (let k = 0; k < forks; k++) {
      const a = rnd(81, k, i) * 2 * Math.PI;
      const len = (5 + 6 * rnd(82, k, i)) * (i < 4 ? 1 : 0.6);
      drawPolyline(core, boltPoints(c0 + 0.5, c0 + 0.5, c0 + 0.5 + Math.cos(a) * len, c0 + 0.5 + Math.sin(a) * len, 83 + i * 7 + k, 0.7, 3), UI.white);
    }
    const ball = [2, 1, 1, 0, 0, 0][i]!;
    for (let y = -ball; y <= ball; y++) for (let x = -ball; x <= ball; x++) if (x * x + y * y <= ball * ball + 1) core.set(c0 + x, c0 + y, UI.white);
    core = glow(core, i < 3 ? GEM[12]! : GEM[10]!, i < 3 ? GEM[7]! : 0);
    frames.push(toFrame(core));
  }
  return sprite('fx.arc_hit', [size, size], [c0, c0], frames, once(6, 15));
}

function shellImpact(): SpriteSource {
  const w = 25;
  const h = 27;
  const pivot: [number, number] = [12, 17];
  const frames: IndexedFrame[] = [];
  for (let i = 0; i < 6; i++) {
    const t = (i + 0.5) / 6;
    const blobs: Blob[] = [];
    if (i < 2) blobs.push({ x: pivot[0], y: pivot[1], r: 3.5 + i * 1.5, heat: 1 - i * 0.45, smoke: 0, seed: 91 });
    for (let k = 0; k < 5; k++) {
      const a = (k / 5) * 2 * Math.PI + rnd(92, k);
      const dist = 3 + 4 * easeOut(t);
      blobs.push({
        x: pivot[0] + Math.cos(a) * dist,
        y: pivot[1] + Math.sin(a) * dist * 0.6 - 4 * easeOut(t, 2),
        r: 2.2 + 3 * easeOut(t),
        heat: 0,
        smoke: (0.95 - smoothstep(0.4, 1, t) * 0.9) * (k % 2 ? 0.9 : 1),
        seed: 93 + k,
      });
    }
    const c = renderField(w, h, blobField(blobs, 2.5), { smokeRamp: MUD.concat(DUST.slice(4)), smokeLow: 0.05, smokeHigh: 0.8, heatCut: 0.2 });
    const sp: Spark[] = [];
    for (let k = 0; k < 9; k++) {
      const a = -Math.PI / 2 + (rnd(94, k) - 0.5) * 3;
      const v = 7 + 6 * rnd(95, k);
      const u = t * 1.15;
      if (u > 1) continue;
      sp.push({ x: pivot[0] + Math.cos(a) * v * u, y: pivot[1] + Math.sin(a) * v * u + 12 * u * u, color: MUD[k % 4]! });
    }
    drawSparks(c, sp);
    frames.push(toFrame(c));
  }
  return sprite('fx.shell_impact', [w, h], pivot, frames, once(6, 12));
}

function collapseDust(): SpriteSource {
  const w = 73;
  const h = 55;
  const pivot: [number, number] = [36, 36];
  const n = 10;
  const parts = Array.from({ length: 16 }, (_, k) => ({
    x: ((k % 8) + 0.5) / 4 - 1 + (rnd(101, k) - 0.5) * 0.2,
    y: (k < 8 ? -0.45 : 0.45) + (rnd(102, k) - 0.5) * 0.6,
    size: 5 + 4 * rnd(103, k),
    lift: 4 + 10 * rnd(104, k),
  }));
  const frames: IndexedFrame[] = [];
  for (let i = 0; i < n; i++) {
    const t = (i + 0.5) / n;
    const spread = 0.45 + 0.75 * easeOut(t, 2);
    const blobs: Blob[] = parts.map((p, k) => ({
      x: pivot[0] + p.x * 24 * spread,
      y: pivot[1] + p.y * 10 * spread - p.lift * easeOut(t, 2),
      r: p.size * (0.7 + 0.8 * easeOut(t)),
      heat: 0,
      smoke: (0.95 - smoothstep(0.45, 1, t) * 0.92) * (0.75 + 0.25 * rnd(105, k)),
      seed: 106 + k,
      squash: 0.75,
    }));
    frames.push(toFrame(renderField(w, h, blobField(blobs, 4), { smokeRamp: RUBBLE_DUST, smokeLow: 0.1, smokeHigh: 0.85 })));
  }
  return sprite('fx.collapse_dust', [w, h], pivot, frames, once(n, 10));
}

// ---------------------------------------------------------------- parachute

const CHUTE_W = 23;
const CHUTE_H = 26;
const CHUTE_PIVOT: [number, number] = [11, 23];

/** Canopy and lines, opened `open` (0..1), swung by `angle` radians around the load point. */
function chuteFrame(open: number, angle: number): IndexedFrame {
  const cloth = ramp('clothGrey', 6, 15);
  const khaki = ramp('clothKhaki', 6, 14);
  const c = new IndexedCanvas(CHUTE_W, CHUTE_H);
  const ca = Math.cos(angle);
  const sa = Math.sin(angle);
  const [px, py] = CHUTE_PIVOT;
  // Local frame: canopy center 15 px above the load when open.
  const rx = 2 + 8.5 * open;
  const ry = 4.5 + 0.5 * open;
  const cy = -(9 + 6 * open);
  const toLocal = (x: number, y: number): [number, number] => {
    const dx = x + 0.5 - px - 0.5;
    const dy = y + 0.5 - py - 0.5;
    return [dx * ca + dy * sa, -dx * sa + dy * ca];
  };
  for (let y = 0; y < CHUTE_H; y++) {
    for (let x = 0; x < CHUTE_W; x++) {
      const [lx, ly] = toLocal(x, y);
      const ex = lx / rx;
      const ey = (ly - cy) / ry;
      // Upper half ellipse with a scalloped hem.
      const hem = 0.25 + 0.18 * Math.abs(Math.sin(ex * Math.PI * 2));
      if (ex * ex + ey * ey <= 1 && ey <= hem) {
        const panel = Math.floor((ex + 1) * 2.5) % 2;
        const lit = clamp01(0.75 - ex * 0.35 - ey * 0.35);
        c.set(x, y, shadeIndex(panel ? cloth : khaki, ey > hem - 0.3 ? lit * 0.45 : lit, x, y));
      }
    }
  }
  // Rigging lines from the hem to the load point.
  const lines = new IndexedCanvas(CHUTE_W, CHUTE_H);
  for (const k of [-0.9, -0.35, 0.35, 0.9]) {
    const hx = k * rx;
    const hy = cy + ry * 0.3;
    const pts: [number, number][] = [
      [px + 0.5 + hx * ca - hy * sa, py + 0.5 + hx * sa + hy * ca],
      [px + 0.5, py + 0.5],
    ];
    drawPolyline(lines, pts, ramp('smoke', 4, 4)[0]!);
  }
  for (let i = 0; i < c.pixels.length; i++) if (!c.pixels[i] && lines.pixels[i]) c.pixels[i] = lines.pixels[i]!;
  return toFrame(c);
}

function parachute(): SpriteSource {
  const frames = [chuteFrame(0, 0), chuteFrame(0.45, 0), chuteFrame(1, 0)];
  for (const deg of [-7, 0, 7, 0]) frames.push(chuteFrame(1, (deg * Math.PI) / 180));
  return sprite('fx.parachute', [CHUTE_W, CHUTE_H], CHUTE_PIVOT, frames, {
    open: { start: 0, length: 3, fps: 8, loop: false },
    sway: { start: 3, length: 4, fps: 4, loop: true },
  });
}

// ---------------------------------------------------------------- nuke

function nukeBlast(): SpriteSource {
  const w = 113;
  const h = 125;
  const pivot: [number, number] = [56, 98];
  const n = 20;
  const ashen = [ramp('rust', 1, 1)[0]!, ...ramp('dirt', 2, 6), ...SMOKE.slice(6, 14)];
  const frames: IndexedFrame[] = [];
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    const blobs: Blob[] = [];
    const cool = (t0: number, t1: number): number => 1 - smoothstep(t0, t1, t);
    const fade = 1 - smoothstep(0.72, 1, t) * 0.95;
    // Flash and fireball, rising on its column.
    const rise = 52 * easeOut(smoothstep(0.08, 0.75, t), 2);
    const ballR = 15 + 7 * easeOut(t / 0.35);
    blobs.push({ x: pivot[0], y: pivot[1] - rise, r: i < 2 ? 13 + i * 4 : ballR, heat: i < 2 ? 1 : cool(0.15, 0.62), smoke: 0.9 * smoothstep(0.3, 0.6, t) * fade, seed: 201, rough: 0.25 });
    // Mushroom cap: a ring of rolling blobs around the fireball once it lifts.
    if (t > 0.18) {
      const capT = smoothstep(0.18, 0.8, t);
      for (let k = 0; k < 9; k++) {
        const a = (k / 9) * 2 * Math.PI + 0.3;
        const rr = 8 + 18 * capT;
        blobs.push({
          x: pivot[0] + Math.cos(a) * rr,
          y: pivot[1] - rise + Math.sin(a) * rr * 0.42 + 3,
          r: 7 + 5 * capT,
          heat: 0.85 * cool(0.25, 0.66) * (Math.sin(a) > 0 ? 0.8 : 1),
          smoke: 0.95 * smoothstep(0.25, 0.55, t) * fade,
          seed: 210 + k,
        });
      }
    }
    // Stem from the ground to the fireball.
    if (t > 0.12) {
      for (let k = 0; k < 6; k++) {
        const f = k / 5;
        blobs.push({
          x: pivot[0] + (rnd(220, k) - 0.5) * 3,
          y: pivot[1] - rise * f * 0.92,
          r: 5.5 + 2 * (1 - f) + 2 * smoothstep(0.3, 1, t),
          heat: 0.75 * cool(0.2, 0.55) * (1 - f * 0.4),
          smoke: 0.9 * smoothstep(0.18, 0.4, t) * fade,
          seed: 221 + k,
        });
      }
    }
    // Ground surge: a flat ring of dust running outward.
    const surge = 6 + 44 * easeOut(t / 0.7, 2);
    for (let k = 0; k < 26; k++) {
      const a = (k / 26) * 2 * Math.PI;
      blobs.push({
        x: pivot[0] + Math.cos(a) * surge,
        y: pivot[1] + Math.sin(a) * surge * 0.32 - 1,
        r: 7 + 5 * smoothstep(0, 1, t),
        heat: 0.7 * cool(0.05, 0.3),
        smoke: 0.85 * smoothstep(0.08, 0.3, t) * (1 - smoothstep(0.55, 1, t) * 0.98),
        seed: 240 + k,
        squash: 0.55,
        rough: 0.3,
      });
    }
    frames.push(toFrame(renderField(w, h, blobField(blobs, 5), { smokeRamp: ashen, smokeLow: 0.05, smokeHigh: 0.95, embers: true, heatCut: 0.15, whiteHot: 0.9 })));
  }
  return sprite('fx.nuke_blast', [w, h], pivot, frames, once(n, 10));
}

// ---------------------------------------------------------------- registry

/** Every effect sprite with its frame count and rate (single source for tests and card 607). */
export const FX_SPECS: readonly FxSpec[] = [
  ...EXPLOSION_SIZES.map((s): FxSpec => ({ id: `fx.explosion_${s.name}`, frames: s.frames, fps: 15, loop: false, facings: 1 })),
  ...MUZZLE_TYPES.map((m): FxSpec => ({ id: `fx.muzzle_${m}`, frames: 3, fps: 15, loop: false, facings: 8 })),
  { id: 'fx.smoke_puff', frames: 8, fps: 10, loop: false, facings: 1 },
  { id: 'fx.fire', frames: 8, fps: 10, loop: true, facings: 1 },
  { id: 'fx.hit_dirt', frames: 6, fps: 15, loop: false, facings: 1 },
  { id: 'fx.hit_armor', frames: 6, fps: 15, loop: false, facings: 1 },
  { id: 'fx.hit_water', frames: 6, fps: 15, loop: false, facings: 1 },
  { id: 'fx.ore_sparkle', frames: 4, fps: 8, loop: false, facings: 1 },
  { id: 'fx.arc_hit', frames: 6, fps: 15, loop: false, facings: 1 },
  { id: 'fx.shell_impact', frames: 6, fps: 12, loop: false, facings: 1 },
  { id: 'fx.collapse_dust', frames: 10, fps: 10, loop: false, facings: 1 },
  { id: 'fx.water_splash', frames: 6, fps: 12, loop: false, facings: 1 },
  { id: 'fx.parachute', frames: 7, fps: 4, loop: true, facings: 1 },
  { id: 'fx.nuke_blast', frames: 20, fps: 10, loop: false, facings: 1 },
];

let cache: SpriteSource[] | null = null;

/** All effect sprites, computed once per process. */
export function fxSprites(): SpriteSource[] {
  cache ??= [
    ...explosions(),
    ...MUZZLE_TYPES.map(muzzle),
    smokePuff(),
    fireLoop(),
    hitDirt(),
    hitArmor(),
    hitWater(),
    oreSparkle(),
    arcHit(),
    shellImpact(),
    collapseDust(),
    waterSplash(),
    parachute(),
    nukeBlast(),
  ];
  return cache;
}
