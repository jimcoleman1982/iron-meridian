/**
 * Procedural effect renderer (card 605): fire, smoke, dust and spark
 * fields baked to indexed frames, plus a small shape kit for projectiles.
 * The effect definitions live in assets/src/effects; this file holds the
 * reusable machinery only.
 *
 * Fields. An effect frame is a function from pixel to `{ heat, smoke }`,
 * usually the sum of a few soft blobs whose edges are broken up by value
 * noise that moves with the blob. Heat maps onto the fire ramp (white hot
 * core, yellow, orange, dark red), smoke onto a smoke or dust ramp, lit
 * from the upper left like every other sprite (research/11 section 1.4),
 * and thin smoke is ordered-dithered so it fades without alpha.
 *
 * Determinism: integer hashing for every random choice, and only
 * arithmetic, Math.sqrt, Math.cos and Math.sin on the same inputs, so a
 * fresh pack reproduces the committed sheets.
 */
import paletteJson from '../assets/palette/palette.json';
import { IndexedCanvas, bayer, freeNoise, rnd } from '../assets/src/tiles/kit';
import type { IndexedFrame } from './pack';

export { IndexedCanvas, bayer, rnd };

// ---------------------------------------------------------------- palette

type RampName = keyof typeof paletteJson.ramps;

/** Palette indices of a material ramp, dark to light, steps `from..to` inclusive. */
export function ramp(name: RampName, from = 0, to = 15): number[] {
  const r = paletteJson.ramps[name];
  const out: number[] = [];
  for (let i = from; i <= Math.min(to, r.length - 1); i++) out.push(r.start + i);
  return out;
}

/** UI indices 2..15 (white, black, health colors and so on). */
export const UI = paletteJson.ui;
/** Pure black, the shadow index (used opaque for the shroud). */
export const BLACK = paletteJson.shadow;
/** First index of the house remap band. */
export const KEY = paletteJson.remapKey.start;

export const FIRE = ramp('fire');
export const SMOKE = ramp('smoke');

// ---------------------------------------------------------------- helpers

export function clamp01(t: number): number {
  return t < 0 ? 0 : t > 1 ? 1 : t;
}

export function smoothstep(a: number, b: number, t: number): number {
  const x = clamp01((t - a) / (b - a));
  return x * x * (3 - 2 * x);
}

export function easeOut(t: number, p = 3): number {
  return 1 - (1 - clamp01(t)) ** p;
}

/** Ordered-dither a shade 0..1 into a ramp of palette indices (dark to light). */
export function shadeIndex(r: readonly number[], t: number, x: number, y: number): number {
  const v = clamp01(t) * (r.length - 1);
  const i = Math.floor(v);
  const idx = v - i > bayer(x, y) ? i + 1 : i;
  return r[Math.min(r.length - 1, idx)]!;
}

export function toFrame(c: IndexedCanvas): IndexedFrame {
  return { w: c.w, h: c.h, pixels: c.pixels };
}

/** One unit vector per drawn facing: facing 0 north, clockwise, y down. */
export function facingVector(facing: number, facings: number): [number, number] {
  const a = (facing / facings) * 2 * Math.PI;
  return [Math.sin(a), -Math.cos(a)];
}

// ---------------------------------------------------------------- fields

export interface Sample {
  /** 0..1, fire. */
  heat: number;
  /** 0..1, smoke or dust density. */
  smoke: number;
  /** 0..1, how lit the smoke is here; when absent the density gradient decides. */
  light?: number;
}

export interface FieldStyle {
  /** Ramp for smoke or dust, dark to light. */
  smokeRamp: readonly number[];
  /** Ramp for fire, dark to light. Default: the fire ramp from dark red up. */
  fireRamp?: readonly number[];
  /** Heat below this is not drawn as flame. */
  heatCut?: number;
  /** Heat above this is drawn white. Default 0.93; 2 turns it off. */
  whiteHot?: number;
  /** Lowest and highest smoke shade (0..1 along the smoke ramp). */
  smokeLow?: number;
  smokeHigh?: number;
  /** Smoke density needed before any pixel shows (the dither floor). */
  smokeFloor?: number;
  /** Tint thin heat in smoke with a dark ember color. */
  embers?: boolean;
}

/**
 * Renders a field into palette indices: flame where hot, lit smoke where
 * dense, ordered dither where thin, transparent elsewhere.
 */
export function renderField(w: number, h: number, field: (x: number, y: number) => Sample, style: FieldStyle): IndexedCanvas {
  const heat = new Float64Array(w * h);
  const smoke = new Float64Array(w * h);
  const light = new Float64Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const s = field(x + 0.5, y + 0.5);
      heat[y * w + x] = s.heat;
      smoke[y * w + x] = s.smoke;
      light[y * w + x] = s.light ?? -1;
    }
  }
  const at = (a: Float64Array, x: number, y: number): number => (x < 0 || y < 0 || x >= w || y >= h ? 0 : a[y * w + x]!);
  const fireRamp = style.fireRamp ?? FIRE.slice(2);
  const heatCut = style.heatCut ?? 0.16;
  const whiteHot = style.whiteHot ?? 0.93;
  const lo = style.smokeLow ?? 0.12;
  const hi = style.smokeHigh ?? 0.85;
  const floor = style.smokeFloor ?? 0.06;
  const c = new IndexedCanvas(w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const H = heat[y * w + x]!;
      const D = smoke[y * w + x]!;
      // Cooling flame sinks into its own smoke: thick smoke wins over dull red, dithered.
      const smothered = D > 0.45 && H < 0.45 && bayer(x, y) < (0.45 - H) / 0.22;
      if (H > heatCut && !smothered) {
        if (H > whiteHot) c.set(x, y, UI.white);
        else c.set(x, y, shadeIndex(fireRamp, (H - heatCut) / (whiteHot - heatCut), x, y));
        continue;
      }
      // Thin smoke dithers out: a pixel shows when its density beats the Bayer threshold.
      if (D <= floor + (1 - floor) * bayer(x, y) * 0.9) continue;
      if (style.embers && H > heatCut * 0.45) {
        c.set(x, y, fireRamp[0]!);
        continue;
      }
      // Lit from the upper left: the blob's own sphere shading, or failing
      // that, brighter where density rises toward the lower right.
      const L = light[y * w + x]!;
      const g = at(smoke, x + 1, y + 1) + at(smoke, x + 1, y) * 0.5 - at(smoke, x - 1, y - 1) - at(smoke, x - 1, y) * 0.5;
      const t = L >= 0 ? clamp01(L - (1 - D) * 0.12) : clamp01(0.55 + g * 1.1 - (1 - D) * 0.15);
      c.set(x, y, shadeIndex(style.smokeRamp, lo + (hi - lo) * t, x, y));
    }
  }
  return c;
}

export interface Blob {
  x: number;
  y: number;
  r: number;
  heat: number;
  smoke: number;
  seed: number;
  /** Vertical squash: 1 round, below 1 flattened (ground dust). */
  squash?: number;
  /** Noise strength on the edge, default 0.4. */
  rough?: number;
}

/**
 * Field of soft blobs with noisy edges that travel with each blob. Heat
 * takes the hottest blob, mottled by a second noise; smoke densities add,
 * and the smoke is shaded as the sphere of the blob that dominates the
 * pixel, lit from the upper left, so overlapping puffs read as billows.
 */
export function blobField(blobs: readonly Blob[], noiseScale = 3): (x: number, y: number) => Sample {
  return (x, y) => {
    let heat = 0;
    let smoke = 0;
    let best = 0;
    let light = 0.5;
    for (const b of blobs) {
      if (b.r <= 0) continue;
      const dx = x - b.x;
      const dy = (y - b.y) / (b.squash ?? 1);
      const d2 = dx * dx + dy * dy;
      const reach = b.r * 1.45;
      if (d2 > reach * reach) continue;
      const scale = Math.max(1.5, Math.min(noiseScale, b.r * 0.6));
      const n = freeNoise(dx + 97, dy + 97, scale, b.seed) - 0.5;
      const d = Math.sqrt(d2) / b.r + n * (b.rough ?? 0.4) * 2;
      const f = clamp01(1 - d);
      if (f <= 0) continue;
      const m = freeNoise(dx + 31, dy + 57, Math.max(1.2, scale * 0.6), b.seed + 7) - 0.5;
      // As a blob cools its hot region shrinks toward its center.
      const hot = b.heat * smoothstep(0, 0.55, f) * (1 + m * 0.7) - (1 - f) * 0.7 * (1 - b.heat);
      heat = Math.max(heat, clamp01(hot + (b.heat > 0.3 ? f * 0.15 : 0)));
      const s = b.smoke * smoothstep(0, 0.4, f);
      smoke = Math.min(1, smoke + s);
      if (s * (0.5 + f) > best) {
        best = s * (0.5 + f);
        // Sphere normal: the upper-left side faces the light.
        const nx = dx / b.r;
        const ny = dy / b.r;
        light = clamp01(0.58 - (nx + ny) * 0.42 + m * 0.35 - (1 - f) * 0.1);
      }
    }
    return { heat, smoke, light };
  };
}

export interface Spark {
  x: number;
  y: number;
  /** Palette index. */
  color: number;
}

/** Draws 1 px sparks or debris over a canvas, clipped. */
export function drawSparks(c: IndexedCanvas, sparks: readonly Spark[]): void {
  for (const s of sparks) c.set(Math.floor(s.x), Math.floor(s.y), s.color);
}

// ---------------------------------------------------------------- explosions

export interface ExplosionSpec {
  /** Radius of the fireball at its widest, in pixels. */
  radius: number;
  frames: number;
  seed: number;
  /** Fireball particles (default from the radius). */
  particles?: number;
  /** Debris sparks flung out (default from the radius). */
  sparks?: number;
  /** Share of the run spent burning before smoke takes over, 0..1. */
  burn?: number;
  /** Smoke amount 0..1. */
  smoke?: number;
  /** How high the smoke rises over the run, in radii. */
  rise?: number;
  /** Ground squash of the fireball (below 1 is flatter). */
  squash?: number;
  smokeRamp?: readonly number[];
  /** Debris color when cold (default dark smoke). */
  debrisColor?: number;
}

/** Canvas size and pivot for an explosion of a radius: room above for rising smoke. */
export function explosionCanvas(radius: number, rise = 1): { w: number; h: number; pivot: [number, number] } {
  const w = Math.ceil(radius * 2.9) | 1;
  const below = Math.ceil(radius * 1.25);
  const above = Math.ceil(radius * (1.4 + rise * 0.9));
  return { w, h: below + above, pivot: [w >> 1, above] };
}

/**
 * Frames of a ground explosion: a white flash, a fireball of particles
 * that blooms and cools from yellow through orange to red, debris sparks
 * on arcs, then smoke that rises, spreads and dithers away.
 */
export function explosionFrames(spec: ExplosionSpec): IndexedFrame[] {
  const R = spec.radius;
  const rise = spec.rise ?? 1;
  const { w, h, pivot } = explosionCanvas(R, rise);
  const n = spec.particles ?? Math.max(4, Math.round(4 + R * 0.6));
  const sparkCount = spec.sparks ?? (R < 6 ? 0 : Math.round(R * 0.7));
  const burn = spec.burn ?? 0.42;
  const smokeAmt = spec.smoke ?? 0.9;
  const squash = spec.squash ?? 0.82;
  const smokeRamp = spec.smokeRamp ?? SMOKE.slice(1, 13);
  const parts = Array.from({ length: n }, (_, i) => {
    const s = spec.seed * 131 + i;
    return {
      a: rnd(s, 1) * 2 * Math.PI,
      dist: R * (0.15 + 0.55 * rnd(s, 2)),
      size: R * (0.32 + 0.3 * rnd(s, 3)),
      life: burn * (0.7 + 0.6 * rnd(s, 4)),
      lift: R * rise * (0.5 + 0.8 * rnd(s, 5)),
      seed: s,
    };
  });
  const sparks = Array.from({ length: sparkCount }, (_, i) => {
    const s = spec.seed * 977 + i;
    return { a: rnd(s, 1) * 2 * Math.PI, v: R * (0.9 + 0.9 * rnd(s, 2)), up: R * (0.6 + 1.2 * rnd(s, 3)), life: 0.35 + 0.4 * rnd(s, 4) };
  });
  const out: IndexedFrame[] = [];
  for (let i = 0; i < spec.frames; i++) {
    const t = 0.04 + (0.96 * i) / (spec.frames - 1);
    const blobs: Blob[] = [];
    // The core: brightest and largest at the start, gone by mid burn.
    const core = clamp01(1 - t / (burn * 0.8));
    if (core > 0) blobs.push({ x: pivot[0], y: pivot[1], r: R * (0.45 + 0.4 * easeOut(t / burn)), heat: core ** 0.7, smoke: 0, seed: spec.seed, squash, rough: 0.25 });
    for (const p of parts) {
      const spread = easeOut(t / (burn * 1.1));
      const px = pivot[0] + Math.cos(p.a) * p.dist * spread;
      const py = pivot[1] + Math.sin(p.a) * p.dist * spread * squash - p.lift * smoothstep(burn * 0.5, 1, t) ** 1.2;
      const r = p.size * (0.5 + 0.7 * easeOut(t / burn)) + R * 0.35 * smoothstep(burn, 1, t);
      const heat = clamp01(1 - t / p.life) ** 0.9;
      const smoke = smokeAmt * smoothstep(p.life * 0.4, p.life * 1.1, t) * (1 - smoothstep(0.5, 1, t)) ** 1.3;
      blobs.push({ x: px, y: py, r, heat, smoke, seed: p.seed });
    }
    const c = renderField(w, h, blobField(blobs, Math.max(2, R * 0.35)), { smokeRamp, embers: true });
    const sp: Spark[] = [];
    for (const s of sparks) {
      if (t > s.life) continue;
      const u = t / s.life;
      const x = pivot[0] + Math.cos(s.a) * s.v * u;
      const y = pivot[1] + Math.sin(s.a) * s.v * u * squash - s.up * (u - u * u) * 2;
      sp.push({ x, y, color: u < 0.45 ? FIRE[14]! : u < 0.75 ? FIRE[10]! : (spec.debrisColor ?? SMOKE[2]!) });
    }
    drawSparks(c, sp);
    out.push(toFrame(c));
  }
  return out;
}

// ---------------------------------------------------------------- shapes

/**
 * A tiny shape kit for projectiles and icons: shapes are tested at pixel
 * centers in a local frame (u forward along the facing, v to the right),
 * painted in order, then given a 1 px outline.
 */
export interface LocalShape {
  /** Returns a palette index for a point in local units, or 0 to skip. */
  paint: (u: number, v: number) => number;
}

/** Paints shapes rotated to a facing (0 north, clockwise) around the canvas pivot. */
export function paintRotated(w: number, h: number, pivot: readonly [number, number], facing: number, facings: number, shapes: readonly LocalShape[], ss = 1): IndexedCanvas {
  const [fx, fy] = facingVector(facing, facings);
  // Right-hand side vector (clockwise 90 degrees from forward).
  const rx = -fy;
  const ry = fx;
  const c = new IndexedCanvas(w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let hit = 0;
      for (let sy = 0; sy < ss && !hit; sy++) {
        for (let sx = 0; sx < ss && !hit; sx++) {
          const dx = x + (sx + 0.5) / ss - pivot[0];
          const dy = y + (sy + 0.5) / ss - pivot[1];
          const u = dx * fx + dy * fy;
          const v = dx * rx + dy * ry;
          for (const s of shapes) {
            const p = s.paint(u, v);
            if (p) {
              hit = p;
              break;
            }
          }
        }
      }
      if (hit) c.set(x, y, hit);
    }
  }
  return c;
}

/** Adds a 1 px outline of `color` around every opaque pixel (4-neighbor), outside the shape. */
export function outline(c: IndexedCanvas, color: number, diagonal = false): IndexedCanvas {
  const out = new IndexedCanvas(c.w, c.h);
  out.pixels.set(c.pixels);
  for (let y = 0; y < c.h; y++) {
    for (let x = 0; x < c.w; x++) {
      if (c.get(x, y) !== 0) continue;
      const near =
        c.get(x - 1, y) || c.get(x + 1, y) || c.get(x, y - 1) || c.get(x, y + 1) || (diagonal && (c.get(x - 1, y - 1) || c.get(x + 1, y - 1) || c.get(x - 1, y + 1) || c.get(x + 1, y + 1)));
      if (near) out.set(x, y, color);
    }
  }
  return out;
}

/** Draws `src` over `dst` (non-zero pixels win), offset by dx, dy. */
export function stamp(dst: IndexedCanvas, src: IndexedCanvas, dx = 0, dy = 0): IndexedCanvas {
  for (let y = 0; y < src.h; y++) for (let x = 0; x < src.w; x++) if (src.get(x, y)) dst.set(x + dx, y + dy, src.get(x, y));
  return dst;
}
