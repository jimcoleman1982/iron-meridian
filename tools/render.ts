/**
 * Procedural sprite renderer (card 602, research/11 sections 1.4, 3.1 and 3.5).
 *
 * A tiny software rasterizer that turns simple 3D models (boxes, wedges,
 * cylinders, domes, prisms and thin rods) into palette-indexed frames, the
 * way the 1996 art was pre-rendered from models and reduced to a palette.
 *
 * Space: model units are logical pixels. x is east, y is north (the facing
 * 0 direction), z is up. The camera is top-down with a slight tilt: the
 * ground plane maps 1:1 onto the screen (square grid, not isometric) and
 * height lifts a point by `HEIGHT_SCALE` pixels per unit, so roofs and the
 * south faces of objects are visible.
 *
 *   screenX = originX + x
 *   screenY = originY - y - HEIGHT_SCALE * z
 *
 * Shading: flat per face, a fixed light from the upper left (north west and
 * above), quantized to steps of the part's material ramp with a 4 x 4 Bayer
 * ordered dither on the in-between values, a soft gradient across the
 * frame so large faces get a dithered band, and seeded single-pixel grime.
 * Edges: a 1 px selective outline in the material's dark step, only against
 * transparency or a much lighter neighbor; a dark contact line under raised
 * parts and a light rim on the upper-left edge of raised tops.
 * Shadow: the model projected onto the ground along the light, as a
 * separate frame (offset down and right).
 *
 * Everything is deterministic: no Math.random, variation comes from
 * `hash01` seeded by sprite id, pixel and purpose.
 */
import paletteJson from '../assets/palette/palette.json';
import type { AnimDef } from '../src/render/atlasData';
import type { IndexedFrame, SpriteSource } from './pack';

export type Vec3 = readonly [number, number, number];

/** Screen pixels of upward travel per unit of height. */
export const HEIGHT_SCALE = 0.7;
/** Shadow travel on the ground per unit of height: east and south, in pixels. */
export const SHADOW_SLOPE: readonly [number, number] = [0.6, 0.4];
/** Extra canvas around a structure footprint: room for height above, shadow right and below. */
export const STRUCT_OVERHANG = { top: 24, right: 12, bottom: 8 } as const;
export const CELL = 24;

const AMBIENT = 0.16;
const DIFFUSE = 0.84;
const LIGHT: Vec3 = normalize([-1, 0.9, 1.5]);
/** Direction toward the viewer: points along it share a screen pixel. */
const VIEW: Vec3 = [0, -HEIGHT_SCALE, 1];
const CONTACT_GAP = 1.2;
const LIGHTER_NEIGHBOR = 120;

// ---------------------------------------------------------------- materials

export type Pattern =
  /** Alternating raised and sunk strips (corrugation, track links). */
  | { kind: 'ribs'; axis: 'x' | 'y' | 'z'; period: number; amp: number }
  /** Light dots on a grid (rivets, bolts, ore lumps). */
  | { kind: 'rivets'; period: number; amp: number }
  /** Dark seams on a grid (concrete panels). */
  | { kind: 'panels'; period: number; amp: number }
  /** Diagonal stripes that swap to a second material (hazard paint). */
  | { kind: 'stripes'; period: number; alt: Material };

export interface Material {
  /** A ramp name from the palette, or `house` for the 16-index remap band. */
  ramp: string;
  /** Darkest and lightest ramp steps the shading may use. */
  lo: number;
  hi: number;
  /** Ramp step for the outline; default one below `lo`. */
  outline?: number;
  /** Fixed step, unshaded (lamps, glow). */
  emissive?: number;
  pattern?: Pattern;
  /** Skip grime (glass, lamps). */
  clean?: boolean;
  /**
   * See-through dither for blurs (rotor discs): only every other pixel is
   * drawn (1) or one in four (2), offset by `phase`. Casts no shadow, no outline.
   */
  sparse?: 1 | 2;
  phase?: number;
  /** Casts no shadow (smoke). */
  noShadow?: boolean;
}

interface Ramp {
  start: number;
  length: number;
}

const RAMPS: Record<string, Ramp> = { ...paletteJson.ramps, house: { start: paletteJson.remapKey.start, length: paletteJson.remapKey.length } };

function rampOf(name: string): Ramp {
  const r = RAMPS[name];
  if (!r) throw new Error(`unknown material ramp ${name}`);
  return r;
}

/** For each palette index, the ramp it belongs to (start, length), or start -1. */
const INDEX_RAMP: { start: number; length: number }[] = (() => {
  const out = Array.from({ length: 256 }, () => ({ start: -1, length: 0 }));
  for (const r of Object.values(RAMPS)) for (let i = 0; i < r.length; i++) out[r.start + i] = { start: r.start, length: r.length };
  return out;
})();

const LUMA: number[] = paletteJson.colors.map((hex) => {
  const n = Number.parseInt(hex.slice(1), 16);
  return 0.3 * ((n >> 16) & 255) + 0.59 * ((n >> 8) & 255) + 0.11 * (n & 255);
});

// ---------------------------------------------------------------- hashing

/** Integer hash of up to four values to 0..1. Deterministic everywhere. */
export function hash01(a: number, b = 0, c = 0, d = 0): number {
  let h = 0x9e3779b1 ^ Math.imul(a | 0, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 15) ^ Math.imul(b | 0, 0xc2b2ae35), 0x27d4eb2f);
  h = Math.imul(h ^ (h >>> 13) ^ Math.imul(c | 0, 0x165667b1), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 16) ^ Math.imul(d | 0, 0xd3a2646c), 0xc2b2ae35);
  h ^= h >>> 15;
  return (h >>> 0) / 0x100000000;
}

/** Stable seed from a string (FNV-1a). */
export function seedOf(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

// ---------------------------------------------------------------- vectors

function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function normalize(a: Vec3): Vec3 {
  const l = Math.hypot(a[0], a[1], a[2]);
  return l === 0 ? [0, 0, 0] : [a[0] / l, a[1] / l, a[2] / l];
}

// ---------------------------------------------------------------- geometry

export interface Face {
  pts: Vec3[];
  /** Outward unit normal in model space. */
  n: Vec3;
  mat: Material;
  part: number;
}

export interface Rod {
  a: Vec3;
  b: Vec3;
  /** 1 or 2 pixels. */
  width: number;
  mat: Material;
  part: number;
}

export interface Model {
  faces: Face[];
  rods: Rod[];
}

let partCounter = 0;
function nextPart(): number {
  partCounter = (partCounter + 1) | 0;
  return partCounter;
}

/** Builds a face with its normal pointing away from `center`; null if degenerate. */
function makeFace(pts: Vec3[], mat: Material, part: number, center: Vec3): Face | null {
  let nx = 0;
  let ny = 0;
  let nz = 0;
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    nx += (a[1] - b[1]) * (a[2] + b[2]);
    ny += (a[2] - b[2]) * (a[0] + b[0]);
    nz += (a[0] - b[0]) * (a[1] + b[1]);
    cx += a[0];
    cy += a[1];
    cz += a[2];
  }
  const len = Math.hypot(nx, ny, nz);
  if (len < 1e-7) return null;
  let n: Vec3 = [nx / len, ny / len, nz / len];
  const c: Vec3 = [cx / pts.length, cy / pts.length, cz / pts.length];
  if (dot(n, sub(c, center)) < 0) {
    n = [-n[0], -n[1], -n[2]];
    pts = [...pts].reverse();
  }
  return { pts, n, mat, part };
}

function solid(polys: Vec3[][], mat: Material, center: Vec3): Model {
  const part = nextPart();
  const faces: Face[] = [];
  for (const p of polys) {
    const f = makeFace(p, mat, part, center);
    if (f) faces.push(f);
  }
  return { faces, rods: [] };
}

function centroid(pts: readonly Vec3[]): Vec3 {
  let x = 0;
  let y = 0;
  let z = 0;
  for (const p of pts) {
    x += p[0];
    y += p[1];
    z += p[2];
  }
  return [x / pts.length, y / pts.length, z / pts.length];
}

/**
 * Six-sided solid from eight corners: bottom 0..3 then top 4..7, each ring
 * in the order south-west, south-east, north-east, north-west.
 */
export function hexa(c: readonly Vec3[], mat: Material): Model {
  const [a, b, cc, d, e, f, g, h] = c as [Vec3, Vec3, Vec3, Vec3, Vec3, Vec3, Vec3, Vec3];
  return solid(
    [
      [a, b, cc, d],
      [e, f, g, h],
      [a, b, f, e],
      [b, cc, g, f],
      [cc, d, h, g],
      [d, a, e, h],
    ],
    mat,
    centroid(c),
  );
}

export interface Inset {
  /** Pull the top edge in from the north (+y), south, east (+x) or west side. */
  n?: number;
  s?: number;
  e?: number;
  w?: number;
}

/** Axis-aligned box from (x0, y0, z0) to (x1, y1, z1); `inset` slopes the top edges inward (glacis, hips). */
export function box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, mat: Material, inset: Inset = {}): Model {
  const tx0 = x0 + (inset.w ?? 0);
  const tx1 = x1 - (inset.e ?? 0);
  const ty0 = y0 + (inset.s ?? 0);
  const ty1 = y1 - (inset.n ?? 0);
  return hexa(
    [
      [x0, y0, z0],
      [x1, y0, z0],
      [x1, y1, z0],
      [x0, y1, z0],
      [tx0, ty0, z1],
      [tx1, ty0, z1],
      [tx1, ty1, z1],
      [tx0, ty1, z1],
    ],
    mat,
  );
}

/** Box centered on (cx, cy) with width w (x) and length l (y). */
export function cbox(cx: number, cy: number, w: number, l: number, z0: number, z1: number, mat: Material, inset: Inset = {}): Model {
  return box(cx - w / 2, cy - l / 2, z0, cx + w / 2, cy + l / 2, z1, mat, inset);
}

/** Orthonormal pair perpendicular to `d`. */
function basis(d: Vec3): [Vec3, Vec3] {
  const ref: Vec3 = Math.abs(d[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const u = normalize(cross(d, ref));
  const v = normalize(cross(d, u));
  return [u, v];
}

/** Cylinder or cone frustum from `a` to `b`, radii r0 at a and r1 at b. */
export function cylinder(a: Vec3, b: Vec3, r0: number, r1: number, mat: Material, seg = 10): Model {
  const d = normalize(sub(b, a));
  const [u, v] = basis(d);
  const ring = (c: Vec3, r: number): Vec3[] => {
    const out: Vec3[] = [];
    for (let i = 0; i < seg; i++) {
      const t = ((i + 0.5) / seg) * Math.PI * 2;
      const cu = Math.cos(t) * r;
      const sv = Math.sin(t) * r;
      out.push([c[0] + u[0] * cu + v[0] * sv, c[1] + u[1] * cu + v[1] * sv, c[2] + u[2] * cu + v[2] * sv]);
    }
    return out;
  };
  const ra = ring(a, r0);
  const rb = ring(b, r1);
  const polys: Vec3[][] = [];
  for (let i = 0; i < seg; i++) {
    const j = (i + 1) % seg;
    polys.push([ra[i]!, ra[j]!, rb[j]!, rb[i]!]);
  }
  if (r0 > 0) polys.push(ra);
  if (r1 > 0) polys.push(rb);
  return solid(polys, mat, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]);
}

/** Vertical cylinder centered on (cx, cy) from z0 to z1. */
export function vcyl(cx: number, cy: number, z0: number, z1: number, r: number, mat: Material, r1 = r, seg = 10): Model {
  return cylinder([cx, cy, z0], [cx, cy, z1], r, r1, mat, seg);
}

/** Hemisphere (or flattened dome) sitting on z0, centered on (cx, cy). `squash` scales its height. */
export function dome(cx: number, cy: number, z0: number, r: number, mat: Material, squash = 1, seg = 12, rings = 3): Model {
  const ringsPts: Vec3[][] = [];
  for (let k = 0; k <= rings; k++) {
    const a = (k / rings) * (Math.PI / 2);
    const rr = Math.cos(a) * r;
    const z = z0 + Math.sin(a) * r * squash;
    const ring: Vec3[] = [];
    for (let i = 0; i < seg; i++) {
      const t = ((i + 0.5) / seg) * Math.PI * 2;
      ring.push([cx + Math.cos(t) * rr, cy + Math.sin(t) * rr, z]);
    }
    ringsPts.push(ring);
  }
  const polys: Vec3[][] = [ringsPts[0]!];
  for (let k = 0; k < rings; k++) {
    for (let i = 0; i < seg; i++) {
      const j = (i + 1) % seg;
      polys.push([ringsPts[k]![i]!, ringsPts[k]![j]!, ringsPts[k + 1]![j]!, ringsPts[k + 1]![i]!]);
    }
  }
  const part = nextPart();
  const faces: Face[] = [];
  const center: Vec3 = [cx, cy, z0];
  for (const p of polys) {
    const f = makeFace(p, mat, part, center);
    if (f) faces.push(f);
  }
  return { faces, rods: [] };
}

/** Convex polygon (x, y) extruded from z0 to z1; `topScale` shrinks the top about the centroid. */
export function prism(poly: readonly (readonly [number, number])[], z0: number, z1: number, mat: Material, topScale = 1): Model {
  let cx = 0;
  let cy = 0;
  for (const [x, y] of poly) {
    cx += x;
    cy += y;
  }
  cx /= poly.length;
  cy /= poly.length;
  const bottom: Vec3[] = poly.map(([x, y]) => [x, y, z0]);
  const top: Vec3[] = poly.map(([x, y]) => [cx + (x - cx) * topScale, cy + (y - cy) * topScale, z1]);
  const polys: Vec3[][] = [bottom, top];
  for (let i = 0; i < poly.length; i++) {
    const j = (i + 1) % poly.length;
    polys.push([bottom[i]!, bottom[j]!, top[j]!, top[i]!]);
  }
  return solid(polys, mat, [cx, cy, (z0 + z1) / 2]);
}

/**
 * Convex profile in the (y, z) plane extruded along x from x0 to x1 (gabled
 * and arched roofs running east to west, hull cross sections).
 */
export function extrudeX(profile: readonly (readonly [number, number])[], x0: number, x1: number, mat: Material): Model {
  const a: Vec3[] = profile.map(([y, z]) => [x0, y, z]);
  const b: Vec3[] = profile.map(([y, z]) => [x1, y, z]);
  const polys: Vec3[][] = [a, b];
  for (let i = 0; i < profile.length; i++) {
    const j = (i + 1) % profile.length;
    polys.push([a[i]!, a[j]!, b[j]!, b[i]!]);
  }
  return solid(polys, mat, centroid([...a, ...b]));
}

/** Convex profile in the (x, z) plane extruded along y from y0 to y1. */
export function extrudeY(profile: readonly (readonly [number, number])[], y0: number, y1: number, mat: Material): Model {
  const a: Vec3[] = profile.map(([x, z]) => [x, y0, z]);
  const b: Vec3[] = profile.map(([x, z]) => [x, y1, z]);
  const polys: Vec3[][] = [a, b];
  for (let i = 0; i < profile.length; i++) {
    const j = (i + 1) % profile.length;
    polys.push([a[i]!, a[j]!, b[j]!, b[i]!]);
  }
  return solid(polys, mat, centroid([...a, ...b]));
}

/** Half-round arch profile (for `extrudeX` or `extrudeY`): centered on c, half width r, rising `rise` above z0. */
export function archProfile(c: number, r: number, z0: number, rise: number, seg = 8): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i <= seg; i++) {
    const t = (i / seg) * Math.PI;
    out.push([c + Math.cos(t) * r, z0 + Math.sin(t) * rise]);
  }
  return out;
}

/** Thin straight part drawn as a 1 or 2 pixel line (barrels, masts, antennas, blades). */
export function rod(a: Vec3, b: Vec3, width: number, mat: Material): Model {
  return { faces: [], rods: [{ a, b, width, mat, part: nextPart() }] };
}

export function merge(...models: (Model | null | undefined | false)[]): Model {
  const out: Model = { faces: [], rods: [] };
  for (const m of models) {
    if (!m) continue;
    for (const f of m.faces) out.faces.push(f);
    for (const r of m.rods) out.rods.push(r);
  }
  return out;
}

/** Applies a rigid rotation (3x3, row major) and translation to a model. */
export function transform(m: Model, rot: readonly number[], t: Vec3 = [0, 0, 0]): Model {
  const ap = (p: Vec3): Vec3 => [
    rot[0]! * p[0] + rot[1]! * p[1] + rot[2]! * p[2] + t[0],
    rot[3]! * p[0] + rot[4]! * p[1] + rot[5]! * p[2] + t[1],
    rot[6]! * p[0] + rot[7]! * p[1] + rot[8]! * p[2] + t[2],
  ];
  const an = (n: Vec3): Vec3 => [rot[0]! * n[0] + rot[1]! * n[1] + rot[2]! * n[2], rot[3]! * n[0] + rot[4]! * n[1] + rot[5]! * n[2], rot[6]! * n[0] + rot[7]! * n[1] + rot[8]! * n[2]];
  return {
    faces: m.faces.map((f) => ({ ...f, pts: f.pts.map(ap), n: an(f.n) })),
    rods: m.rods.map((r) => ({ ...r, a: ap(r.a), b: ap(r.b) })),
  };
}

/** Rotates clockwise (seen from above) by `turns` (0..1) about the vertical axis through (cx, cy). */
export function turnZ(m: Model, turns: number, cx = 0, cy = 0): Model {
  const a = turns * Math.PI * 2;
  const c = Math.cos(a);
  const s = Math.sin(a);
  const moved = transform(m, [1, 0, 0, 0, 1, 0, 0, 0, 1], [-cx, -cy, 0]);
  return transform(moved, [c, s, 0, -s, c, 0, 0, 0, 1], [cx, cy, 0]);
}

/** Tilts about the east-west axis through height z: positive lifts the north end. */
export function tiltX(m: Model, radians: number, y = 0, z = 0): Model {
  const c = Math.cos(radians);
  const s = Math.sin(radians);
  const moved = transform(m, [1, 0, 0, 0, 1, 0, 0, 0, 1], [0, -y, -z]);
  return transform(moved, [1, 0, 0, 0, c, -s, 0, s, c], [0, y, z]);
}

export function translate(m: Model, t: Vec3): Model {
  return transform(m, [1, 0, 0, 0, 1, 0, 0, 0, 1], t);
}

/** Mirror across the x = 0 plane (left and right halves of symmetric models). */
export function mirrorX(m: Model): Model {
  return {
    faces: m.faces.map((f) => ({ ...f, pts: f.pts.map((p): Vec3 => [-p[0], p[1], p[2]]).reverse(), n: [-f.n[0], f.n[1], f.n[2]] as Vec3 })),
    rods: m.rods.map((r) => ({ ...r, a: [-r.a[0], r.a[1], r.a[2]] as Vec3, b: [-r.b[0], r.b[1], r.b[2]] as Vec3 })),
  };
}

/** Highest z of any vertex. */
export function maxZ(m: Model): number {
  let z = 0;
  for (const f of m.faces) for (const p of f.pts) z = Math.max(z, p[2]);
  for (const r of m.rods) z = Math.max(z, r.a[2], r.b[2]);
  return z;
}

// ---------------------------------------------------------------- rasterizer

export interface RenderOptions {
  w: number;
  h: number;
  /** Screen position of the model origin (0, 0, 0). */
  origin: readonly [number, number];
  /** Clockwise rotation about the origin, 0..1 (facing / facings). */
  turns?: number;
  /** Build-up: discard everything above this height and paint exposed insides as scaffold. */
  clipZ?: number;
  /** Extra shadow offset in pixels (aircraft fly high). */
  shadowShift?: readonly [number, number];
  /** Seed for dither grime. */
  seed: number;
  /** Probability of a one-step grime pixel on shaded faces. */
  grime?: number;
}

export interface RenderResult {
  frame: IndexedFrame;
  /** Body pixels that fell outside the canvas (the canvas is too small if > 0). */
  clipped: number;
  shadowClipped: number;
  /** Screen pixel of a model point after the same rotation. */
  project(p: Vec3): [number, number];
}

const SCAFFOLD: Material = { ramp: 'oreGold', lo: 4, hi: 11 };

interface Buffers {
  w: number;
  h: number;
  depth: Float32Array;
  value: Float32Array;
  mat: Int16Array;
  part: Int32Array;
  up: Float32Array;
  cap: Uint8Array;
}

function modp(a: number, m: number): number {
  const r = a % m;
  return r < 0 ? r + m : r;
}

/** Pattern offset in ramp steps (or -1000 to switch to the stripes' alt material). */
function patternAt(p: Pattern, mx: number, my: number, mz: number, n: Vec3): number {
  const ax = Math.abs(n[0]);
  const ay = Math.abs(n[1]);
  const az = Math.abs(n[2]);
  // The two in-plane coordinates of the face.
  let u: number;
  let v: number;
  if (az >= ax && az >= ay) {
    u = mx;
    v = my;
  } else if (ax >= ay) {
    u = my;
    v = mz;
  } else {
    u = mx;
    v = mz;
  }
  if (p.kind === 'ribs') {
    const c = p.axis === 'x' ? mx : p.axis === 'y' ? my : mz;
    return modp(Math.floor(c), p.period) < p.period / 2 ? p.amp : -p.amp;
  }
  if (p.kind === 'rivets') return modp(Math.floor(u), p.period) === 0 && modp(Math.floor(v), p.period) === 0 ? p.amp : 0;
  if (p.kind === 'panels') return modp(Math.floor(u), p.period) === 0 || modp(Math.floor(v), p.period) === 0 ? -p.amp : 0;
  return modp(Math.floor(u + v), p.period) < p.period / 2 ? -1000 : 0;
}

function sparseHit(m: Material, x: number, y: number): boolean {
  const p = m.phase ?? 0;
  return m.sparse === 1 ? ((x + y + p) & 1) === 0 : ((x + p) & 1) === 0 && ((y + (p >> 1)) & 1) === 0;
}

export function render(model: Model, o: RenderOptions): RenderResult {
  const { w, h } = o;
  const [ox, oy] = o.origin;
  const a = (o.turns ?? 0) * Math.PI * 2;
  const ca = Math.cos(a);
  const sa = Math.sin(a);
  const rot = (p: Vec3): Vec3 => [p[0] * ca + p[1] * sa, -p[0] * sa + p[1] * ca, p[2]];
  const proj = (p: Vec3): [number, number] => [ox + p[0], oy - p[1] - HEIGHT_SCALE * p[2]];
  const clip = o.clipZ;

  const n = w * h;
  const buf: Buffers = {
    w,
    h,
    depth: new Float32Array(n).fill(-1e9),
    value: new Float32Array(n),
    mat: new Int16Array(n).fill(-1),
    part: new Int32Array(n),
    up: new Float32Array(n),
    cap: new Uint8Array(n),
  };
  const shadow = new Uint8Array(n);
  const mats: Material[] = [];
  const matId = new Map<Material, number>();
  const idOf = (m: Material): number => {
    let id = matId.get(m);
    if (id === undefined) {
      id = mats.length;
      mats.push(m);
      matId.set(m, id);
    }
    return id;
  };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const extend = (sx: number, sy: number): void => {
    minX = Math.min(minX, sx);
    minY = Math.min(minY, sy);
    maxX = Math.max(maxX, sx);
    maxY = Math.max(maxY, sy);
  };
  let shadowClipped = 0;
  const shift = o.shadowShift ?? [0, 0];

  // Shadow: every face and rod projected to the ground along the light.
  const groundOf = (p: Vec3): [number, number] => {
    const r = rot(p);
    const z = Math.max(0, r[2]);
    return [ox + r[0] + z * SHADOW_SLOPE[0] + shift[0], oy - r[1] + z * SHADOW_SLOPE[1] + shift[1]];
  };
  const fillShadowTri = (p0: [number, number], p1: [number, number], p2: [number, number]): void => {
    const area = (p1[0] - p0[0]) * (p2[1] - p0[1]) - (p1[1] - p0[1]) * (p2[0] - p0[0]);
    if (Math.abs(area) < 1e-9) return;
    const x0 = Math.floor(Math.min(p0[0], p1[0], p2[0]));
    const x1 = Math.ceil(Math.max(p0[0], p1[0], p2[0]));
    const y0 = Math.floor(Math.min(p0[1], p1[1], p2[1]));
    const y1 = Math.ceil(Math.max(p0[1], p1[1], p2[1]));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const px = x + 0.5;
        const py = y + 0.5;
        const w0 = ((p1[0] - px) * (p2[1] - py) - (p1[1] - py) * (p2[0] - px)) / area;
        const w1 = ((p2[0] - px) * (p0[1] - py) - (p2[1] - py) * (p0[0] - px)) / area;
        const w2 = 1 - w0 - w1;
        if (w0 < -1e-6 || w1 < -1e-6 || w2 < -1e-6) continue;
        if (x < 0 || y < 0 || x >= w || y >= h) {
          shadowClipped++;
          continue;
        }
        shadow[y * w + x] = 1;
      }
    }
  };

  for (const f of model.faces) {
    if (f.mat.sparse || f.mat.noShadow) continue;
    if (clip !== undefined && f.pts.every((p) => p[2] > clip + 1e-6)) continue;
    const g = f.pts.map((p) => {
      if (clip !== undefined && p[2] > clip) return groundOf([p[0], p[1], clip]);
      return groundOf(p);
    });
    for (let i = 1; i + 1 < g.length; i++) fillShadowTri(g[0]!, g[i]!, g[i + 1]!);
  }

  // Faces, with see-through (sparse) faces last and only into empty pixels.
  const ordered = [...model.faces.filter((f) => !f.mat.sparse), ...model.faces.filter((f) => f.mat.sparse)];
  for (const f of ordered) {
    const nr = rot(f.n);
    const facing = dot(nr, VIEW);
    const back = facing <= 1e-6;
    if (back && clip === undefined) continue;
    if (clip !== undefined && f.pts.every((p) => p[2] > clip + 1e-6)) continue;
    const mid = idOf(f.mat);
    const lambert = dot(nr, LIGHT) * 0.5 + 0.5;
    const intensity = AMBIENT + DIFFUSE * lambert;
    const m = f.mat;
    const base = m.emissive !== undefined ? m.emissive : m.lo + intensity * (m.hi - m.lo);
    const altBase = m.pattern?.kind === 'stripes' ? m.pattern.alt.lo + intensity * (m.pattern.alt.hi - m.pattern.alt.lo) : 0;
    const altId = m.pattern?.kind === 'stripes' ? idOf(m.pattern.alt) : 0;
    const verts = f.pts.map((p) => {
      const r = rot(p);
      const [sx, sy] = proj(r);
      if (!back) extend(sx, sy);
      return { sx, sy, depth: r[2] - HEIGHT_SCALE * r[1], mx: p[0], my: p[1], mz: p[2] };
    });
    for (let i = 1; i + 1 < verts.length; i++) {
      const v0 = verts[0]!;
      const v1 = verts[i]!;
      const v2 = verts[i + 1]!;
      const area = (v1.sx - v0.sx) * (v2.sy - v0.sy) - (v1.sy - v0.sy) * (v2.sx - v0.sx);
      if (Math.abs(area) < 1e-9) continue;
      const x0 = Math.max(0, Math.floor(Math.min(v0.sx, v1.sx, v2.sx)));
      const x1 = Math.min(w - 1, Math.ceil(Math.max(v0.sx, v1.sx, v2.sx)));
      const y0 = Math.max(0, Math.floor(Math.min(v0.sy, v1.sy, v2.sy)));
      const y1 = Math.min(h - 1, Math.ceil(Math.max(v0.sy, v1.sy, v2.sy)));
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const px = x + 0.5;
          const py = y + 0.5;
          const w0 = ((v1.sx - px) * (v2.sy - py) - (v1.sy - py) * (v2.sx - px)) / area;
          const w1 = ((v2.sx - px) * (v0.sy - py) - (v2.sy - py) * (v0.sx - px)) / area;
          const w2 = 1 - w0 - w1;
          if (w0 < -1e-6 || w1 < -1e-6 || w2 < -1e-6) continue;
          if (m.sparse && (!sparseHit(m, x, y) || buf.mat[y * w + x]! >= 0)) continue;
          const mz = w0 * v0.mz + w1 * v1.mz + w2 * v2.mz;
          if (clip !== undefined && mz > clip + 1e-6) continue;
          const depth = w0 * v0.depth + w1 * v1.depth + w2 * v2.depth + (back ? -0.01 : 0);
          const i2 = y * w + x;
          if (depth < buf.depth[i2]! - 1e-4) continue;
          buf.depth[i2] = depth;
          buf.part[i2] = f.part;
          buf.up[i2] = nr[2];
          if (back) {
            buf.cap[i2] = 1;
            buf.mat[i2] = idOf(SCAFFOLD);
            buf.value[i2] = 0;
            continue;
          }
          buf.cap[i2] = 0;
          let v = base;
          let id = mid;
          if (m.emissive === undefined) {
            v += -0.6 * ((x + y - (w + h) / 2) / ((w + h) / 2));
            if (m.pattern) {
              const mx = w0 * v0.mx + w1 * v1.mx + w2 * v2.mx;
              const my = w0 * v0.my + w1 * v1.my + w2 * v2.my;
              const d = patternAt(m.pattern, mx, my, mz, f.n);
              if (d <= -1000) {
                id = altId;
                v = altBase - 0.6 * ((x + y - (w + h) / 2) / ((w + h) / 2));
              } else v += d;
            }
          }
          buf.mat[i2] = id;
          buf.value[i2] = v;
        }
      }
    }
  }

  // Rods: stepped lines, drawn over the surfaces they touch.
  for (const r of model.rods) {
    let a3 = r.a;
    let b3 = r.b;
    if (clip !== undefined) {
      if (a3[2] > clip && b3[2] > clip) continue;
      const cut = (p: Vec3, q: Vec3): Vec3 => {
        const t = (clip - q[2]) / (p[2] - q[2]);
        return [q[0] + (p[0] - q[0]) * t, q[1] + (p[1] - q[1]) * t, clip];
      };
      if (a3[2] > clip) a3 = cut(a3, b3);
      else if (b3[2] > clip) b3 = cut(b3, a3);
    }
    const ra = rot(a3);
    const rb = rot(b3);
    const [ax, ay] = proj(ra);
    const [bx, by] = proj(rb);
    extend(ax, ay);
    extend(bx, by);
    const ga = groundOf(a3);
    const gb = groundOf(b3);
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(bx - ax), Math.abs(by - ay)) * 2));
    const horizontal = Math.abs(bx - ax) >= Math.abs(by - ay);
    const id = idOf(r.mat);
    const m = r.mat;
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const sx = ax + (bx - ax) * t;
      const sy = ay + (by - ay) * t;
      const depth = ra[2] - HEIGHT_SCALE * ra[1] + (rb[2] - HEIGHT_SCALE * rb[1] - (ra[2] - HEIGHT_SCALE * ra[1])) * t + 0.6;
      for (let k = 0; k < Math.min(2, r.width); k++) {
        const dx = k === 0 || horizontal ? 0 : 1;
        const dy = k === 1 && horizontal ? 1 : 0;
        const lit = k === 0 ? 0.78 : 0.48;
        const x = Math.floor(sx) + dx;
        const y = Math.floor(sy) + dy;
        if (x < 0 || y < 0 || x >= w || y >= h) continue;
        const i2 = y * w + x;
        if (depth < buf.depth[i2]! - 1e-4) continue;
        buf.depth[i2] = depth;
        buf.part[i2] = r.part;
        buf.up[i2] = 0;
        buf.cap[i2] = 0;
        buf.mat[i2] = id;
        buf.value[i2] = m.emissive !== undefined ? m.emissive : m.lo + lit * (m.hi - m.lo);
      }
      const gx = Math.floor(ga[0] + (gb[0] - ga[0]) * t);
      const gy = Math.floor(ga[1] + (gb[1] - ga[1]) * t);
      if (gx >= 0 && gy >= 0 && gx < w && gy < h) shadow[gy * w + gx] = 1;
      else shadowClipped++;
    }
  }

  // Resolve: dither the continuous step values to ramp indices.
  const steps = new Int16Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    const id = buf.mat[i]!;
    if (id < 0) continue;
    const m = mats[id]!;
    const x = i % w;
    const y = (i / w) | 0;
    if (buf.cap[i]) {
      steps[i] = ((x + y) & 3) < 2 ? 10 : 5;
      continue;
    }
    if (m.emissive !== undefined) {
      steps[i] = m.emissive;
      continue;
    }
    const v = buf.value[i]!;
    const fl = Math.floor(v);
    const fr = v - fl;
    const t = (BAYER4[(y & 3) * 4 + (x & 3)]! + 0.5) / 16;
    let s = fr < 0.25 ? fl : fr > 0.75 ? fl + 1 : (fr - 0.25) * 2 > t ? fl + 1 : fl;
    if (!m.clean && s > m.lo + 1 && hash01(o.seed, x, y, 7) < (o.grime ?? 0.035)) s -= 1;
    steps[i] = Math.max(m.lo, Math.min(m.hi, s));
  }

  // Edges: outline against transparency or much lighter neighbors, contact shade, rim light.
  const out = new Uint8Array(n);
  const scaffoldRamp = rampOf(SCAFFOLD.ramp);
  const plain = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (steps[i]! < 0) continue;
    const ramp = buf.cap[i] ? scaffoldRamp : rampOf(mats[buf.mat[i]!]!.ramp);
    plain[i] = ramp.start + Math.max(0, Math.min(ramp.length - 1, steps[i]!));
  }
  const NB = new Int32Array(4);
  for (let i = 0; i < n; i++) {
    if (steps[i]! < 0) continue;
    const x = i % w;
    const y = (i / w) | 0;
    const m = mats[buf.mat[i]!]!;
    const cap = buf.cap[i] === 1;
    const ramp = cap ? scaffoldRamp : rampOf(m.ramp);
    const outlineStep = m.outline ?? Math.max(0, m.lo - 1);
    NB[0] = x > 0 ? i - 1 : -1;
    NB[1] = x < w - 1 ? i + 1 : -1;
    NB[2] = y > 0 ? i - w : -1;
    NB[3] = y < h - 1 ? i + w : -1;
    let edge = false;
    let lighter = false;
    if (!m.sparse) {
      for (let k = 0; k < 4; k++) {
        const j = NB[k]!;
        if (j < 0 || steps[j]! < 0) {
          edge = true;
          break;
        }
        if (mats[buf.mat[j]!]!.sparse) continue;
        if (buf.part[j] !== buf.part[i] && LUMA[plain[j]!]! - LUMA[plain[i]!]! > LIGHTER_NEIGHBOR) lighter = true;
      }
    }
    let s = steps[i]!;
    if (edge || (lighter && m.emissive === undefined)) {
      s = cap ? 2 : outlineStep;
    } else if (m.emissive === undefined && !cap && !m.sparse) {
      let near = false;
      let far = false;
      for (let k = 0; k < 4; k += 2) {
        const j = NB[k]!;
        if (j < 0 || steps[j]! < 0) continue;
        const gap = buf.depth[j]! - buf.depth[i]!;
        if (buf.part[j] !== buf.part[i] && gap > CONTACT_GAP) near = true;
        else if (-gap > CONTACT_GAP) far = true;
      }
      if (near) s = Math.max(m.lo, s - 2);
      else if (far && buf.up[i]! > 0.5) s = Math.min(m.hi + 1, s + 2);
    }
    out[i] = ramp.start + Math.max(0, Math.min(ramp.length - 1, s));
  }

  const sides = [Math.ceil(-minX), Math.ceil(-minY), Math.ceil(maxX - w), Math.ceil(maxY - h)];
  const clipped = Math.max(0, ...sides);
  if (clipped > 0 && process.env.RENDER_DEBUG) console.log(`clip ${o.w}x${o.h} left ${sides[0]} top ${sides[1]} right ${sides[2]} bottom ${sides[3]}`);
  return {
    frame: { w, h, pixels: out, shadow: { w, h, pixels: shadow } },
    clipped: Number.isFinite(clipped) ? clipped : 0,
    shadowClipped,
    project(p: Vec3): [number, number] {
      const [sx, sy] = proj(rot(p));
      return [Math.floor(sx), Math.floor(sy)];
    },
  };
}

// ---------------------------------------------------------------- post effects

/**
 * Battle damage on a finished frame: seeded clusters of darkened pixels,
 * scorched holes with an ember, and soot streaks rising from them. The
 * same seed gives the same marks, so idle and active damaged sets match.
 */
export function damageFrame(frame: IndexedFrame, seed: number, density = 1): IndexedFrame {
  const { w, h } = frame;
  const src = frame.pixels;
  const px = new Uint8Array(src);
  const opaque: number[] = [];
  for (let i = 0; i < src.length; i++) if (src[i]! > 1) opaque.push(i);
  if (opaque.length === 0) return { ...frame, pixels: px };
  const smoke = rampOf('smoke');
  const fire = rampOf('fire');
  const clusters = Math.max(2, Math.round((opaque.length / 160) * density));
  for (let k = 0; k < clusters; k++) {
    const c = opaque[Math.floor(hash01(seed, k, 1) * opaque.length)]!;
    const cx = c % w;
    const cy = (c / w) | 0;
    const r = 1.5 + hash01(seed, k, 2) * 2.5;
    const hole = hash01(seed, k, 3) < 0.45;
    for (let y = Math.floor(cy - r - 1); y <= cy + r + 1; y++) {
      for (let x = Math.floor(cx - r - 1); x <= cx + r + 1; x++) {
        if (x < 0 || y < 0 || x >= w || y >= h) continue;
        const i = y * w + x;
        const p = src[i]!;
        if (p <= 1) continue;
        const d = Math.hypot(x - cx, y - cy) + (hash01(seed, x, y, k) - 0.5) * 1.6;
        if (d > r) continue;
        const ramp = INDEX_RAMP[p]!;
        if (hole && d < r * 0.45) {
          px[i] = smoke.start + 1 + Math.floor(hash01(seed, x, y, 9) * 2);
        } else if (ramp.start >= 0) {
          px[i] = ramp.start + Math.max(0, p - ramp.start - 4);
        }
      }
    }
    if (hole) {
      const ember = cy * w + cx;
      if (src[ember]! > 1) px[ember] = fire.start + 11 + Math.floor(hash01(seed, k, 4) * 3);
      // Soot streak rising from the hole.
      const len = 2 + Math.floor(hash01(seed, k, 5) * 4);
      for (let s = 1; s <= len; s++) {
        const i = (cy - s) * w + cx + (s > 2 && hash01(seed, k, s) < 0.5 ? 1 : 0);
        if (cy - s < 0 || src[i]! <= 1) break;
        const ramp = INDEX_RAMP[src[i]!]!;
        if (ramp.start >= 0) px[i] = ramp.start + Math.max(0, src[i]! - ramp.start - 3);
      }
    }
  }
  return { ...frame, pixels: px };
}

// ---------------------------------------------------------------- sprite assembly

export interface RenderedSet {
  sprites: SpriteSource[];
  /** Worst clipping found while rendering, for canvas size checks. */
  clipped: number;
  shadowClipped: number;
}

function track(set: RenderedSet, r: RenderResult): IndexedFrame {
  set.clipped = Math.max(set.clipped, r.clipped);
  set.shadowClipped = Math.max(set.shadowClipped, r.shadowClipped);
  return r.frame;
}

export interface TurretSpec {
  /** Turret parts in body space, built around the rotation axis at x = y = 0. */
  model: Model;
  /** Height of the turret ring: the turret sprite sits this far up the screen. */
  ringZ: number;
  /** Muzzle point (between twin barrels) in turret space, facing north. */
  tip: Vec3;
}

export interface UnitSpec {
  /** `<faction|shared>.<unitId>` */
  id: string;
  sheet: string;
  canvas: [number, number];
  /** Where the ground point under the unit's center sits in the canvas. */
  pivot: [number, number];
  facings: 1 | 32;
  /** Body model; `step` animates per-facing loops such as rotors. */
  body(step: number): Model;
  /** Per-facing animation steps (`fly` anim) when above 1. */
  steps?: number;
  stepFps?: number;
  stepAnim?: string;
  turret?: TurretSpec;
  shadowShift?: [number, number];
  /** Non-directional extra anims, drawn at one fixed facing. */
  extras?: { name: string; facing: number; length: number; fps: number; loop: boolean; model(step: number): Model }[];
}

/** Body (and turret) sprites for a vehicle, aircraft or ship. */
export function unitSprites(spec: UnitSpec): RenderedSet {
  const set: RenderedSet = { sprites: [], clipped: 0, shadowClipped: 0 };
  const [w, h] = spec.canvas;
  const seed = seedOf(spec.id);
  const base = { w, h, origin: spec.pivot, seed, shadowShift: spec.shadowShift } as const;
  const facings = spec.facings;
  const frames: IndexedFrame[] = [];
  const still = spec.body(0);
  for (let f = 0; f < facings; f++) frames.push(track(set, render(still, { ...base, turns: f / facings })));
  const anims: Record<string, AnimDef> = { idle: { frames: [0], fps: 0, loop: true, perFacing: true } };
  const steps = spec.steps ?? 1;
  if (steps > 1) {
    const start = frames.length;
    const models = Array.from({ length: steps }, (_, s) => spec.body(s));
    for (let f = 0; f < facings; f++) for (let s = 0; s < steps; s++) frames.push(track(set, render(models[s]!, { ...base, turns: f / facings })));
    anims[spec.stepAnim ?? 'fly'] = { start, length: steps, fps: spec.stepFps ?? 10, loop: true, perFacing: true };
  }
  for (const ex of spec.extras ?? []) {
    const start = frames.length;
    for (let s = 0; s < ex.length; s++) frames.push(track(set, render(ex.model(s), { ...base, turns: ex.facing / facings })));
    anims[ex.name] = { start, length: ex.length, fps: ex.fps, loop: ex.loop };
  }
  set.sprites.push({ id: `${spec.id}.body`, sheet: spec.sheet, canvas: spec.canvas, pivot: spec.pivot, facings, layers: ['body'], anims, frames });

  if (spec.turret) {
    const t = spec.turret;
    const lift = Math.round(t.ringZ * HEIGHT_SCALE);
    const tframes: IndexedFrame[] = [];
    const tips: [number, number][] = [];
    for (let f = 0; f < 32; f++) {
      const r = render(t.model, { ...base, turns: f / 32 });
      tframes.push(track(set, r));
      tips.push(r.project(t.tip));
    }
    set.sprites.push({
      id: `${spec.id}.turret`,
      sheet: spec.sheet,
      canvas: spec.canvas,
      pivot: [spec.pivot[0], spec.pivot[1] - lift],
      mountOffset: [0, -lift],
      facings: 32,
      layers: ['turret'],
      barrelTip: tips,
      anims: { idle: { frames: [0], fps: 0, loop: true, perFacing: true } },
      frames: tframes,
    });
  }
  return set;
}

export type StructState = 'idle' | 'active';

export interface StructSpec {
  /** `<faction|shared>.<structureId>` */
  id: string;
  sheet: string;
  footprint: [number, number];
  occupancy?: string[];
  /** Model in plan space: origin at the footprint's north-west corner (see `plan`). */
  model(state: StructState, step: number): Model;
  /** Has a 4-frame working loop. */
  active: boolean;
  activeFps?: number;
  rubble: Model;
  buildSteps?: number;
  /** Rotating defense gun on top, rendered as its own 32-facing sprite. */
  turret?: TurretSpec & { center: [number, number] };
}

export function structCanvas(footprint: readonly [number, number]): [number, number] {
  return [footprint[0] * CELL + STRUCT_OVERHANG.right, footprint[1] * CELL + STRUCT_OVERHANG.top + STRUCT_OVERHANG.bottom];
}

/** Idle, active, damaged copies, build-up, sell (reversed build) and rubble for a structure. */
export function structureSprites(spec: StructSpec): RenderedSet {
  const set: RenderedSet = { sprites: [], clipped: 0, shadowClipped: 0 };
  const canvas = structCanvas(spec.footprint);
  const pivot: [number, number] = [0, STRUCT_OVERHANG.top];
  const seed = seedOf(spec.id);
  const base = { w: canvas[0], h: canvas[1], origin: pivot, seed } as const;
  const frames: IndexedFrame[] = [];
  const idleModel = spec.model('idle', 0);
  const idle = track(set, render(idleModel, base));
  frames.push(idle);
  const active: IndexedFrame[] = [];
  if (spec.active) for (let s = 0; s < 4; s++) active.push(track(set, render(spec.model('active', s), base)));
  frames.push(...active);
  const dmgSeed = seed ^ 0x5bd1e995;
  const idleDamaged = damageFrame(idle, dmgSeed);
  frames.push(idleDamaged);
  const activeDamaged = active.map((f) => damageFrame(f, dmgSeed));
  frames.push(...activeDamaged);
  const buildSteps = spec.buildSteps ?? 14;
  const top = maxZ(idleModel);
  const buildStart = frames.length;
  for (let k = 0; k < buildSteps; k++) frames.push(track(set, render(idleModel, { ...base, clipZ: (top * (k + 0.6)) / buildSteps })));
  const rubbleIndex = frames.length;
  frames.push(track(set, render(spec.rubble, { ...base, grime: 0.12 })));

  const range = (a: number, n: number): number[] => Array.from({ length: n }, (_, i) => a + i);
  const anims: Record<string, AnimDef> = { idle: { frames: [0], fps: 0, loop: true } };
  if (spec.active) anims.active = { frames: range(1, 4), fps: spec.activeFps ?? 6, loop: true };
  anims.idleDamaged = { frames: [1 + active.length], fps: 0, loop: true };
  if (spec.active) anims.activeDamaged = { frames: range(2 + active.length, 4), fps: spec.activeFps ?? 6, loop: true };
  anims.build = { frames: range(buildStart, buildSteps), fps: 12, loop: false };
  anims.sell = { ref: 'build', reverse: true };
  anims.rubble = { frames: [rubbleIndex], fps: 0, loop: true };
  const body: SpriteSource = { id: `${spec.id}.body`, sheet: spec.sheet, canvas, pivot, footprint: spec.footprint, anims, frames };
  if (spec.occupancy) body.occupancy = spec.occupancy;
  set.sprites.push(body);

  if (spec.turret) {
    const t = spec.turret;
    const [cx, cy] = t.center;
    const origin: [number, number] = [pivot[0] + cx, pivot[1] + cy];
    const lift = Math.round(t.ringZ * HEIGHT_SCALE);
    const tframes: IndexedFrame[] = [];
    const tips: [number, number][] = [];
    for (let f = 0; f < 32; f++) {
      const r = render(t.model, { ...base, origin, turns: f / 32 });
      tframes.push(track(set, r));
      tips.push(r.project(t.tip));
    }
    const damaged = tframes.map((f) => damageFrame(f, dmgSeed, 0.6));
    set.sprites.push({
      id: `${spec.id}.turret`,
      sheet: spec.sheet,
      canvas,
      pivot: [origin[0], origin[1] - lift],
      mountOffset: [origin[0] - pivot[0], origin[1] - lift - pivot[1]],
      facings: 32,
      layers: ['turret'],
      barrelTip: tips,
      anims: {
        idle: { start: 0, length: 1, fps: 0, loop: true, perFacing: true },
        damaged: { start: 32, length: 1, fps: 0, loop: true, perFacing: true },
      },
      frames: [...tframes, ...damaged],
    });
  }
  return set;
}

export interface WallSpec {
  id: string;
  sheet: string;
  /** Piece for a connection mask: N = 1, E = 2, S = 4, W = 8 (a neighbor wall of the same type). */
  piece(mask: number): Model;
}

/** 16 connection-mask pieces, then the same 16 damaged. Frame index = mask (+16 damaged). */
export function wallSprites(spec: WallSpec): RenderedSet {
  const set: RenderedSet = { sprites: [], clipped: 0, shadowClipped: 0 };
  const canvas = structCanvas([1, 1]);
  const pivot: [number, number] = [0, STRUCT_OVERHANG.top];
  const seed = seedOf(spec.id);
  const frames: IndexedFrame[] = [];
  for (let m = 0; m < 16; m++) frames.push(track(set, render(spec.piece(m), { w: canvas[0], h: canvas[1], origin: pivot, seed })));
  for (let m = 0; m < 16; m++) frames.push(damageFrame(frames[m]!, seed ^ 0x2545f491, 1.6));
  set.sprites.push({
    id: `${spec.id}.body`,
    sheet: spec.sheet,
    canvas,
    pivot,
    footprint: [1, 1],
    occupancy: ['x'],
    anims: {
      idle: { start: 0, length: 16, fps: 0, loop: true },
      damaged: { start: 16, length: 16, fps: 0, loop: true },
    },
    frames,
  });
  return set;
}

// ---------------------------------------------------------------- sheets

function frameArea(f: IndexedFrame): number {
  let x0 = f.w;
  let y0 = f.h;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < f.h; y++) {
    for (let x = 0; x < f.w; x++) {
      if (f.pixels[y * f.w + x] === 0) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  return x1 < 0 ? 0 : (x1 - x0 + 2) * (y1 - y0 + 2);
}

/**
 * Splits sprites into sheet groups `<prefix>_a`, `<prefix>_b`, ... so each
 * group fits one 2048 x 2048 sheet (the packer keeps a sprite on one
 * sheet). Order is kept, so related sprites share a sheet.
 */
export function assignSheets(sprites: SpriteSource[], prefix: string, fill = 0.66): void {
  const capacity = 2048 * 2048 * fill;
  let group = 0;
  let used = 0;
  for (const s of sprites) {
    let area = 0;
    const seen = new Set<string>();
    for (const f of s.frames) {
      const key = `${f.w}x${f.h}:${Buffer.from(f.pixels).toString('base64')}`;
      if (seen.has(key)) continue;
      seen.add(key);
      area += frameArea(f) + (f.shadow ? frameArea(f.shadow) : 0);
    }
    if (used > 0 && used + area > capacity) {
      group++;
      used = 0;
    }
    used += area;
    s.sheet = `${prefix}_${String.fromCharCode(97 + group)}`;
  }
}

// ---------------------------------------------------------------- infantry rig (card 604)
//
// Infantry are about 10 x 18 pixels, too small for flat-shaded polygons: a
// two pixel leg drawn as a box flickers between one and three pixels as it
// turns. The rig instead ray-casts smooth primitives (tapered capsules,
// oriented ellipsoids and boxes, and one pixel rods for gun barrels) with
// the same camera, light and palette ramps as the vehicle renderer, then
// draws a one pixel selective outline outside the silhouette (each outline
// pixel takes the dark step of the ramp it borders, so khaki gets a dark
// khaki edge and the house vest a dark house edge). A skeleton with
// per-joint angles (`poseSkeleton`) places the parts; archetype files dress
// it and add props. `PixelOverride`s paint small hand-authored arrays over
// chosen frames where the render reads badly.

/** Unit vectors of the view basis: e1 east, e2 up the screen, toward the viewer. */
const VIEW_LEN = Math.hypot(1, HEIGHT_SCALE);
const E2: Vec3 = [0, 1 / VIEW_LEN, HEIGHT_SCALE / VIEW_LEN];
const TOWARD: Vec3 = [0, -HEIGHT_SCALE / VIEW_LEN, 1 / VIEW_LEN];

function add(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}
function scale(a: Vec3, k: number): Vec3 {
  return [a[0] * k, a[1] * k, a[2] * k];
}
function lerp3(a: Vec3, b: Vec3, t: number): Vec3 {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/** A zone of a primitive painted in another material: surface points whose offset from `origin` along `axis` lies in [min, max]. */
export interface Band {
  axis: Vec3;
  origin: Vec3;
  min: number;
  max: number;
  mat: Material;
}

interface PrimBase {
  mat: Material;
  /** Parts with the same id do not draw contact lines between each other. */
  part?: number;
  bands?: Band[];
  /** Casts no shadow. */
  noShadow?: boolean;
}

export type RigPrim =
  /** Tapered capsule from `a` (radius r0) to `b` (radius r1). */
  | (PrimBase & { kind: 'capsule'; a: Vec3; b: Vec3; r0: number; r1: number })
  /** Ellipsoid at `c` with orthonormal `axes` and radii. */
  | (PrimBase & { kind: 'ellipsoid'; c: Vec3; axes: readonly [Vec3, Vec3, Vec3]; radii: Vec3 })
  /** Box at `c` with orthonormal `axes` and half extents. */
  | (PrimBase & { kind: 'obox'; c: Vec3; axes: readonly [Vec3, Vec3, Vec3]; half: Vec3 })
  /** One pixel line (gun barrels, antennas, prods). */
  | (PrimBase & { kind: 'rod'; a: Vec3; b: Vec3 });

export const AXES: readonly [Vec3, Vec3, Vec3] = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];

export function capsule(a: Vec3, b: Vec3, r0: number, r1: number, mat: Material, extra: Partial<PrimBase> = {}): RigPrim {
  return { kind: 'capsule', a, b, r0, r1, mat, ...extra };
}
export function ellipsoid(c: Vec3, radii: Vec3, mat: Material, axes: readonly [Vec3, Vec3, Vec3] = AXES, extra: Partial<PrimBase> = {}): RigPrim {
  return { kind: 'ellipsoid', c, axes, radii, mat, ...extra };
}
export function sphere(c: Vec3, r: number, mat: Material, extra: Partial<PrimBase> = {}): RigPrim {
  return ellipsoid(c, [r, r, r], mat, AXES, extra);
}
export function obox(c: Vec3, half: Vec3, mat: Material, axes: readonly [Vec3, Vec3, Vec3] = AXES, extra: Partial<PrimBase> = {}): RigPrim {
  return { kind: 'obox', c, axes, half, mat, ...extra };
}
export function line(a: Vec3, b: Vec3, mat: Material, extra: Partial<PrimBase> = {}): RigPrim {
  return { kind: 'rod', a, b, mat, ...extra };
}

/** Rotates a vector clockwise (seen from above) by `turns`, the same rotation `render` applies per facing. */
export function turnVec(p: Vec3, turns: number): Vec3 {
  const a = turns * Math.PI * 2;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [p[0] * c + p[1] * s, -p[0] * s + p[1] * c, p[2]];
}

function mapPrim(p: RigPrim, f: (v: Vec3) => Vec3, g: (v: Vec3) => Vec3): RigPrim {
  const bands = p.bands?.map((b) => ({ ...b, axis: g(b.axis), origin: f(b.origin) }));
  const base = bands ? { bands } : {};
  switch (p.kind) {
    case 'capsule':
    case 'rod':
      return { ...p, ...base, a: f(p.a), b: f(p.b) };
    case 'ellipsoid':
    case 'obox':
      return { ...p, ...base, c: f(p.c), axes: [g(p.axes[0]), g(p.axes[1]), g(p.axes[2])] };
  }
}

/** Rigid transform of primitives: `rot` is a row-major 3x3 rotation, then `t` is added. */
export function transformPrims(prims: readonly RigPrim[], rot: readonly number[], t: Vec3 = [0, 0, 0]): RigPrim[] {
  const g = (n: Vec3): Vec3 => [rot[0]! * n[0] + rot[1]! * n[1] + rot[2]! * n[2], rot[3]! * n[0] + rot[4]! * n[1] + rot[5]! * n[2], rot[6]! * n[0] + rot[7]! * n[1] + rot[8]! * n[2]];
  const f = (p: Vec3): Vec3 => add(g(p), t);
  return prims.map((p) => mapPrim(p, f, g));
}

/** Swaps every material (and band material) through `f`: charring, disguise, flashes. */
export function recolorPrims(prims: readonly RigPrim[], f: (m: Material) => Material): RigPrim[] {
  return prims.map((p) => ({ ...p, mat: f(p.mat), ...(p.bands ? { bands: p.bands.map((b) => ({ ...b, mat: f(b.mat) })) } : {}) }));
}

/** A hand-authored pixel patch painted over one rendered frame. */
export interface PixelOverride {
  anim: string;
  /** Drawn facing (0..7), or every facing when omitted. Ignored for anims that are not per facing. */
  facing?: number;
  /** Anim step, or every step when omitted. */
  step?: number;
  /** Top-left of the patch relative to the sprite pivot. */
  at: [number, number];
  /** One char per pixel: `.` keeps the render, `_` clears to transparent, any other char is looked up in `key`. */
  rows: string[];
  key: Record<string, [string, number]>;
}

/** Applies a pixel override to a frame (canvas coordinates through `pivot`). Returns pixels changed. */
export function applyOverride(frame: IndexedFrame, pivot: readonly [number, number], ov: PixelOverride): number {
  let changed = 0;
  ov.rows.forEach((row, ry) => {
    for (let rx = 0; rx < row.length; rx++) {
      const ch = row[rx]!;
      if (ch === '.') continue;
      const x = pivot[0] + ov.at[0] + rx;
      const y = pivot[1] + ov.at[1] + ry;
      if (x < 0 || y < 0 || x >= frame.w || y >= frame.h) throw new Error(`override ${ov.anim} pixel ${rx},${ry} is outside the canvas`);
      let idx = 0;
      if (ch !== '_') {
        const k = ov.key[ch];
        if (!k) throw new Error(`override ${ov.anim}: no key for '${ch}'`);
        const ramp = rampOf(k[0]);
        if (k[1] < 0 || k[1] >= ramp.length) throw new Error(`override ${ov.anim}: step ${k[1]} outside ramp ${k[0]}`);
        idx = ramp.start + k[1];
      }
      const i = y * frame.w + x;
      if (frame.pixels[i] !== idx) changed++;
      frame.pixels[i] = idx;
    }
  });
  return changed;
}

export interface RigRenderOptions {
  w: number;
  h: number;
  origin: readonly [number, number];
  turns?: number;
  seed: number;
  /** Shadow length relative to the vehicle light slope (figures are tall and thin, so shorter reads cleaner). */
  shadowScale?: number;
}

interface Hit {
  depth: number;
  n: Vec3;
  p: Vec3;
}

/** Front-most intersection of the view ray through screen pixel (u, v) in view units, or null. */
function castPrim(pr: RigPrim, u: number, v: number): Hit | null {
  // The ray: P(w) = u * e1 + v * E2 + w * TOWARD, larger w is nearer the viewer.
  const base: Vec3 = [u, v * E2[1], v * E2[2]];
  if (pr.kind === 'capsule') {
    const ua = pr.a[0];
    const va = dot(pr.a, E2);
    const ub = pr.b[0];
    const vb = dot(pr.b, E2);
    const du = ub - ua;
    const dv = vb - va;
    const len2 = du * du + dv * dv;
    let t = len2 > 1e-9 ? ((u - ua) * du + (v - va) * dv) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    const r = pr.r0 + (pr.r1 - pr.r0) * t;
    const cu = ua + du * t;
    const cv = va + dv * t;
    const d2 = (u - cu) * (u - cu) + (v - cv) * (v - cv);
    if (d2 > r * r) return null;
    const q = lerp3(pr.a, pr.b, t);
    const w = dot(q, TOWARD) + Math.sqrt(r * r - d2);
    const p = add(base, scale(TOWARD, w));
    return { depth: w, n: normalize(sub(p, q)), p };
  }
  if (pr.kind === 'ellipsoid') {
    // Local coordinates scaled to the unit sphere.
    const rel = sub(base, pr.c);
    const o: Vec3 = [dot(rel, pr.axes[0]) / pr.radii[0], dot(rel, pr.axes[1]) / pr.radii[1], dot(rel, pr.axes[2]) / pr.radii[2]];
    const d: Vec3 = [dot(TOWARD, pr.axes[0]) / pr.radii[0], dot(TOWARD, pr.axes[1]) / pr.radii[1], dot(TOWARD, pr.axes[2]) / pr.radii[2]];
    const a = dot(d, d);
    const b = 2 * dot(o, d);
    const c = dot(o, o) - 1;
    const disc = b * b - 4 * a * c;
    if (disc < 0) return null;
    const w = (-b + Math.sqrt(disc)) / (2 * a);
    const p = add(base, scale(TOWARD, w));
    const l = sub(p, pr.c);
    const g: Vec3 = [dot(l, pr.axes[0]) / (pr.radii[0] * pr.radii[0]), dot(l, pr.axes[1]) / (pr.radii[1] * pr.radii[1]), dot(l, pr.axes[2]) / (pr.radii[2] * pr.radii[2])];
    const n = normalize(add(add(scale(pr.axes[0], g[0]), scale(pr.axes[1], g[1])), scale(pr.axes[2], g[2])));
    return { depth: w, n, p };
  }
  if (pr.kind === 'obox') {
    // Slab test along each box axis; keep the far end (nearest the viewer).
    const rel = sub(base, pr.c);
    let lo = -Infinity;
    let hi = Infinity;
    let hiAxis = 0;
    let hiSign = 1;
    for (let k = 0; k < 3; k++) {
      const ax = pr.axes[k]!;
      const o = dot(rel, ax);
      const d = dot(TOWARD, ax);
      const h = pr.half[k]!;
      if (Math.abs(d) < 1e-9) {
        if (o < -h || o > h) return null;
        continue;
      }
      let t0 = (-h - o) / d;
      let t1 = (h - o) / d;
      let s1 = d > 0 ? 1 : -1;
      if (t0 > t1) {
        [t0, t1] = [t1, t0];
      }
      if (d < 0) s1 = -1;
      lo = Math.max(lo, t0);
      if (t1 < hi) {
        hi = t1;
        hiAxis = k;
        hiSign = s1;
      }
    }
    if (lo > hi) return null;
    const p = add(base, scale(TOWARD, hi));
    return { depth: hi, n: scale(pr.axes[hiAxis]!, hiSign), p };
  }
  return null;
}

function primBounds(pr: RigPrim): { u0: number; u1: number; v0: number; v1: number } {
  const pts: Vec3[] = [];
  let pad: number;
  if (pr.kind === 'capsule' || pr.kind === 'rod') {
    pts.push(pr.a, pr.b);
    pad = pr.kind === 'capsule' ? Math.max(pr.r0, pr.r1) : 1;
  } else if (pr.kind === 'ellipsoid') {
    pts.push(pr.c);
    pad = Math.max(...pr.radii);
  } else {
    pts.push(pr.c);
    pad = Math.hypot(...pr.half);
  }
  let u0 = Infinity;
  let u1 = -Infinity;
  let v0 = Infinity;
  let v1 = -Infinity;
  for (const p of pts) {
    const u = p[0];
    const v = dot(p, E2);
    u0 = Math.min(u0, u - pad);
    u1 = Math.max(u1, u + pad);
    v0 = Math.min(v0, v - pad);
    v1 = Math.max(v1, v + pad);
  }
  return { u0, u1, v0, v1 };
}

/** Renders rig primitives to an indexed frame with a separate shadow frame. */
export function renderRig(prims: readonly RigPrim[], o: RigRenderOptions): RenderResult {
  const { w, h } = o;
  const [ox, oy] = o.origin;
  const turns = o.turns ?? 0;
  const rot = (p: Vec3): Vec3 => turnVec(p, turns);
  const placed = prims.map((p, i) => ({ ...mapPrim(p, rot, rot), part: p.part ?? 100000 + i }));
  const n = w * h;
  const depth = new Float32Array(n).fill(-1e9);
  const step = new Int16Array(n).fill(-1);
  const matOf: Material[] = new Array<Material>(n);
  const partOf = new Int32Array(n);
  const shadow = new Uint8Array(n);
  let clipped = 0;
  let shadowClipped = 0;
  const vs = VIEW_LEN; // screen pixels per view unit, vertically

  for (const pr of placed) {
    if (pr.kind === 'rod') {
      const [ax, ay] = [ox + pr.a[0], oy - pr.a[1] - HEIGHT_SCALE * pr.a[2]];
      const [bx, by] = [ox + pr.b[0], oy - pr.b[1] - HEIGHT_SCALE * pr.b[2]];
      const da = dot(pr.a, TOWARD);
      const db = dot(pr.b, TOWARD);
      const steps = Math.max(1, Math.ceil(Math.max(Math.abs(bx - ax), Math.abs(by - ay)) * 2));
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        const x = Math.floor(ax + (bx - ax) * t);
        const y = Math.floor(ay + (by - ay) * t);
        if (x < 0 || y < 0 || x >= w || y >= h) {
          clipped++;
          continue;
        }
        const i = y * w + x;
        const d = da + (db - da) * t + 0.4;
        if (d < depth[i]! - 1e-4) continue;
        depth[i] = d;
        matOf[i] = pr.mat;
        partOf[i] = pr.part;
        step[i] = pr.mat.emissive ?? Math.round(pr.mat.lo + 0.62 * (pr.mat.hi - pr.mat.lo));
      }
      continue;
    }
    const b = primBounds(pr);
    const x0 = Math.floor(ox + b.u0) - 1;
    const x1 = Math.ceil(ox + b.u1) + 1;
    const y0 = Math.floor(oy - b.v1 * vs) - 1;
    const y1 = Math.ceil(oy - b.v0 * vs) + 1;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const u = x + 0.5 - ox;
        const v = -(y + 0.5 - oy) / vs;
        const hit = castPrim(pr, u, v);
        if (!hit) continue;
        if (x < 0 || y < 0 || x >= w || y >= h) {
          clipped++;
          continue;
        }
        const i = y * w + x;
        if (hit.depth < depth[i]! - 1e-4) continue;
        depth[i] = hit.depth;
        partOf[i] = pr.part;
        let m = pr.mat;
        for (const band of pr.bands ?? []) {
          const k = dot(sub(hit.p, band.origin), band.axis);
          if (k >= band.min && k <= band.max) m = band.mat;
        }
        matOf[i] = m;
        if (m.emissive !== undefined) {
          step[i] = m.emissive;
          continue;
        }
        const lambert = dot(hit.n, LIGHT) * 0.5 + 0.5;
        const intensity = AMBIENT + DIFFUSE * lambert;
        step[i] = Math.max(m.lo, Math.min(m.hi, Math.round(m.lo + intensity * (m.hi - m.lo))));
      }
    }
  }

  // Shadow: each primitive flattened onto the ground along the (shortened) light slope.
  const k = o.shadowScale ?? 0.5;
  const ground = (p: Vec3): [number, number] => {
    const z = Math.max(0, p[2]);
    return [ox + p[0] + z * SHADOW_SLOPE[0] * k, oy - p[1] + z * SHADOW_SLOPE[1] * k];
  };
  const stamp = (cx: number, cy: number, ax: number, ay: number, r: number): void => {
    // Filled 2D capsule from (cx, cy) to (ax, ay) with radius r on the ground.
    const xa = Math.floor(Math.min(cx, ax) - r);
    const xb = Math.ceil(Math.max(cx, ax) + r);
    const ya = Math.floor(Math.min(cy, ay) - r);
    const yb = Math.ceil(Math.max(cy, ay) + r);
    const du = ax - cx;
    const dv = ay - cy;
    const len2 = du * du + dv * dv;
    for (let y = ya; y <= yb; y++) {
      for (let x = xa; x <= xb; x++) {
        const px = x + 0.5;
        const py = y + 0.5;
        let t = len2 > 1e-9 ? ((px - cx) * du + (py - cy) * dv) / len2 : 0;
        t = Math.max(0, Math.min(1, t));
        const ex = px - (cx + du * t);
        const ey = py - (cy + dv * t);
        if (ex * ex + ey * ey > r * r) continue;
        if (x < 0 || y < 0 || x >= w || y >= h) {
          shadowClipped++;
          continue;
        }
        shadow[y * w + x] = 1;
      }
    }
  };
  for (const pr of placed) {
    if (pr.noShadow || pr.mat.noShadow) continue;
    if (pr.kind === 'capsule') {
      const a = ground(pr.a);
      const b = ground(pr.b);
      stamp(a[0], a[1], b[0], b[1], Math.max(pr.r0, pr.r1) * 0.95);
    } else if (pr.kind === 'rod') {
      const a = ground(pr.a);
      const b = ground(pr.b);
      stamp(a[0], a[1], b[0], b[1], 0.5);
    } else {
      const g = ground(pr.c);
      const r = pr.kind === 'ellipsoid' ? Math.max(pr.radii[0], pr.radii[1]) * 0.95 : Math.max(pr.half[0], pr.half[1]) * 0.95;
      stamp(g[0], g[1], g[0], g[1], r);
    }
  }

  // Resolve with contact lines (a dark step where a nearer part overlaps this one).
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (step[i]! < 0) continue;
    const m = matOf[i]!;
    const x = i % w;
    const y = (i / w) | 0;
    let s = step[i]!;
    if (m.emissive === undefined) {
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]) {
        if (j < 0 || step[j]! < 0) continue;
        if (partOf[j] !== partOf[i] && depth[j]! - depth[i]! > 1.6) {
          s = Math.max(Math.min(m.lo, s), s - 2);
          break;
        }
      }
    }
    const ramp = rampOf(m.ramp);
    out[i] = ramp.start + Math.max(0, Math.min(ramp.length - 1, s));
  }
  // Selective outline outside the silhouette, in the bordering ramp's outline step.
  const outlined = new Uint8Array(out);
  for (let i = 0; i < n; i++) {
    if (out[i] !== 0) continue;
    const x = i % w;
    const y = (i / w) | 0;
    let best = -1;
    let bestLuma = Infinity;
    for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]) {
      if (j < 0 || out[j] === 0) continue;
      const m = matOf[j]!;
      const ramp = rampOf(m.ramp);
      const idx = ramp.start + Math.max(0, Math.min(ramp.length - 1, m.outline ?? Math.max(0, m.lo - 2)));
      if (LUMA[idx]! < bestLuma) {
        bestLuma = LUMA[idx]!;
        best = idx;
      }
    }
    if (best >= 0) outlined[i] = best;
  }
  return {
    frame: { w, h, pixels: outlined, shadow: { w, h, pixels: shadow } },
    clipped,
    shadowClipped,
    project(p: Vec3): [number, number] {
      const r = rot(p);
      return [Math.floor(ox + r[0]), Math.floor(oy - r[1] - HEIGHT_SCALE * r[2])];
    },
  };
}

// ---------------------------------------------------------------- skeleton

/** Proportions of a standing figure in model units (z up; 0.7 px per unit on screen). */
export interface BodyDims {
  hipZ: number;
  /** Half the distance between the hip joints. */
  hipW: number;
  thigh: number;
  shin: number;
  /** Ankle height over the sole (also the boot radius). */
  ankleZ: number;
  footLen: number;
  /** Pelvis to the shoulder line. */
  torso: number;
  /** Half the distance between the shoulder joints. */
  shoulderW: number;
  upperArm: number;
  foreArm: number;
  neck: number;
  headR: number;
}

export interface LegPose {
  /** Swing forward (radians); negative swings back. */
  pitch: number;
  /** Knee bend (radians, positive folds the shin back). */
  knee: number;
  /** Abduction away from the body center. */
  out?: number;
}

export interface ArmPose {
  /** Raise forward from hanging (radians, pi/2 points straight ahead). */
  pitch?: number;
  /** Raise sideways from hanging. */
  out?: number;
  /** Elbow bend (radians, positive bends the forearm forward and up). */
  elbow?: number;
  /** Hand target in torso space (x right, y forward, z up from the chest point); solved with two-bone IK. */
  reach?: Vec3;
  /** Where the elbow should point, torso space (default down, out and a little back). */
  pole?: Vec3;
}

export interface Pose {
  legL: LegPose;
  legR: LegPose;
  armL: ArmPose;
  armR: ArmPose;
  /** Torso pitch forward, roll to the right, twist clockwise (radians). */
  lean?: number;
  roll?: number;
  twist?: number;
  headYaw?: number;
  headPitch?: number;
  /** Extra pelvis height after grounding (negative crouches). */
  bob?: number;
  /** Keep the lowest foot on the ground (default true). */
  ground?: boolean;
  /** Whole-body motion about the point between the feet: fall backward, fall to the right, spin clockwise, then lift and shift. */
  fall?: number;
  fallRoll?: number;
  spin?: number;
  lift?: number;
  shift?: readonly [number, number];
  /** After the whole-body motion, raise or lower the body so its lowest joint rests `settle` above the ground. */
  settle?: number;
}

export interface Frame3 {
  right: Vec3;
  fwd: Vec3;
  up: Vec3;
}

export interface Skeleton {
  pelvis: Vec3;
  chest: Vec3;
  neck: Vec3;
  head: Vec3;
  /** Index 0 is the left side, 1 the right. */
  hip: [Vec3, Vec3];
  knee: [Vec3, Vec3];
  ankle: [Vec3, Vec3];
  toe: [Vec3, Vec3];
  shoulder: [Vec3, Vec3];
  elbow: [Vec3, Vec3];
  hand: [Vec3, Vec3];
  pelvisFrame: Frame3;
  torsoFrame: Frame3;
  headFrame: Frame3;
  /** Torso-space point to model space (props carried on the body). */
  torsoPoint(p: Vec3): Vec3;
  /** Head-space point to model space. */
  headPoint(p: Vec3): Vec3;
}

function rotXv(v: Vec3, a: number): Vec3 {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [v[0], v[1] * c - v[2] * s, v[1] * s + v[2] * c];
}
function rotYv(v: Vec3, a: number): Vec3 {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [v[0] * c + v[2] * s, v[1], -v[0] * s + v[2] * c];
}
function rotZv(v: Vec3, a: number): Vec3 {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [v[0] * c - v[1] * s, v[0] * s + v[1] * c, v[2]];
}
function inFrame(f: Frame3, p: Vec3): Vec3 {
  return add(add(scale(f.right, p[0]), scale(f.fwd, p[1])), scale(f.up, p[2]));
}

/** Two-bone IK: elbow and hand for a shoulder, target, bone lengths and a pole direction. */
function solveArm(s: Vec3, target: Vec3, l1: number, l2: number, pole: Vec3): [Vec3, Vec3] {
  let d = sub(target, s);
  let dist = Math.hypot(d[0], d[1], d[2]);
  const maxR = (l1 + l2) * 0.999;
  const minR = Math.abs(l1 - l2) + 0.05;
  if (dist < 1e-6) {
    d = [0, 0, -1];
    dist = minR;
  }
  const dir = scale(d, 1 / Math.hypot(d[0], d[1], d[2]));
  const r = Math.max(minR, Math.min(maxR, dist));
  const cosA = Math.max(-1, Math.min(1, (l1 * l1 + r * r - l2 * l2) / (2 * l1 * r)));
  let perp = sub(pole, scale(dir, dot(pole, dir)));
  const pl = Math.hypot(perp[0], perp[1], perp[2]);
  perp = pl < 1e-6 ? normalize(cross(dir, [1, 0, 0])) : scale(perp, 1 / pl);
  const elbow = add(s, scale(add(scale(dir, cosA), scale(perp, Math.sqrt(1 - cosA * cosA))), l1));
  const hand = add(s, scale(dir, r));
  return [elbow, hand];
}

/** Forward kinematics (with IK for reaching hands) for a pose; model space, facing north. */
export function poseSkeleton(d: BodyDims, p: Pose): Skeleton {
  const down: Vec3 = [0, 0, -1];
  const legDir = (leg: LegPose, side: number): [Vec3, Vec3] => {
    const out = (leg.out ?? 0) * side;
    const thigh = rotYv(rotXv(down, leg.pitch), -out);
    const shin = rotYv(rotXv(down, leg.pitch - leg.knee), -out);
    return [thigh, shin];
  };
  // Legs first, from a pelvis at the nominal height, then ground the lowest foot.
  const legs = [legDir(p.legL, -1), legDir(p.legR, 1)] as const;
  let pelvisZ = d.hipZ;
  const footFwd: Vec3 = [0, 1, 0];
  const legPts = (pz: number, i: number): { hip: Vec3; knee: Vec3; ankle: Vec3; toe: Vec3 } => {
    const side = i === 0 ? -1 : 1;
    const hip: Vec3 = [side * d.hipW, 0, pz];
    const knee = add(hip, scale(legs[i]![0], d.thigh));
    const ankle = add(knee, scale(legs[i]![1], d.shin));
    // The foot stays level unless the shin is far off vertical (kneeling, falling).
    const toe = add(ankle, scale(normalize(add(footFwd, scale(legs[i]![1], 0.35))), d.footLen));
    return { hip, knee, ankle, toe };
  };
  if (p.ground ?? true) {
    const a = legPts(pelvisZ, 0);
    const b = legPts(pelvisZ, 1);
    const lowest = Math.min(a.ankle[2], b.ankle[2], a.toe[2] + 0.3, b.toe[2] + 0.3, a.knee[2], b.knee[2]);
    pelvisZ += d.ankleZ - lowest;
  }
  pelvisZ += p.bob ?? 0;
  const L = legPts(pelvisZ, 0);
  const R = legPts(pelvisZ, 1);
  const pelvis: Vec3 = [0, 0, pelvisZ];

  const twist = p.twist ?? 0;
  const tf = (v: Vec3): Vec3 => rotZv(rotXv(rotYv(v, p.roll ?? 0), -(p.lean ?? 0)), -twist);
  const torsoFrame: Frame3 = { right: tf([1, 0, 0]), fwd: tf([0, 1, 0]), up: tf([0, 0, 1]) };
  const chest = add(pelvis, scale(torsoFrame.up, d.torso));
  const neck = add(chest, scale(torsoFrame.up, d.neck));
  const hf = (v: Vec3): Vec3 => inFrame(torsoFrame, rotZv(rotXv(v, -(p.headPitch ?? 0)), -(p.headYaw ?? 0)));
  const headFrame: Frame3 = { right: hf([1, 0, 0]), fwd: hf([0, 1, 0]), up: hf([0, 0, 1]) };
  const head = add(neck, scale(headFrame.up, d.headR * 0.95));

  const arm = (a: ArmPose, i: number): [Vec3, Vec3, Vec3] => {
    const side = i === 0 ? -1 : 1;
    const shoulder = add(chest, scale(torsoFrame.right, side * d.shoulderW));
    if (a.reach) {
      const target = add(chest, inFrame(torsoFrame, a.reach));
      const pole = inFrame(torsoFrame, a.pole ?? [side * 0.6, -0.3, -1]);
      const [elbow, hand] = solveArm(shoulder, target, d.upperArm, d.foreArm, pole);
      return [shoulder, elbow, hand];
    }
    const pitch = a.pitch ?? 0;
    const out = (a.out ?? 0) * side;
    const upper = inFrame(torsoFrame, rotYv(rotXv(down, pitch), -out));
    const lower = inFrame(torsoFrame, rotYv(rotXv(down, pitch + (a.elbow ?? 0)), -out));
    const elbow = add(shoulder, scale(upper, d.upperArm));
    return [shoulder, elbow, add(elbow, scale(lower, d.foreArm))];
  };
  const [sL, eL, hL] = arm(p.armL, 0);
  const [sR, eR, hR] = arm(p.armR, 1);

  // Whole-body motion about the ground point between the feet.
  const rootRot = (v: Vec3): Vec3 => rotZv(rotXv(rotYv(v, p.fallRoll ?? 0), p.fall ?? 0), -(p.spin ?? 0));
  const shift: [number, number, number] = [p.shift?.[0] ?? 0, p.shift?.[1] ?? 0, p.lift ?? 0];
  if (p.settle !== undefined) {
    const joints = [pelvis, chest, add(head, [0, 0, -d.headR * 0.6]), L.hip, R.hip, L.knee, R.knee, L.ankle, R.ankle, L.toe, R.toe, sL, sR, eL, eR, hL, hR];
    const lowest = Math.min(...joints.map((j) => rootRot(j)[2] + shift[2]));
    shift[2] += p.settle - lowest;
  }
  const rp = (v: Vec3): Vec3 => add(rootRot(v), shift);
  const rf = (f: Frame3): Frame3 => ({ right: rootRot(f.right), fwd: rootRot(f.fwd), up: rootRot(f.up) });
  const pelvisFrame = rf({ right: [1, 0, 0], fwd: [0, 1, 0], up: [0, 0, 1] });
  const tFrame = rf(torsoFrame);
  const hFrame = rf(headFrame);
  const chestW = rp(chest);
  const headW = rp(head);
  return {
    pelvis: rp(pelvis),
    chest: chestW,
    neck: rp(neck),
    head: headW,
    hip: [rp(L.hip), rp(R.hip)],
    knee: [rp(L.knee), rp(R.knee)],
    ankle: [rp(L.ankle), rp(R.ankle)],
    toe: [rp(L.toe), rp(R.toe)],
    shoulder: [rp(sL), rp(sR)],
    elbow: [rp(eL), rp(eR)],
    hand: [rp(hL), rp(hR)],
    pelvisFrame,
    torsoFrame: tFrame,
    headFrame: hFrame,
    torsoPoint: (q: Vec3) => add(chestW, inFrame(tFrame, q)),
    headPoint: (q: Vec3) => add(headW, inFrame(hFrame, q)),
  };
}

// ---------------------------------------------------------------- infantry sprites

export interface RigAnim {
  name: string;
  length: number;
  fps: number;
  loop: boolean;
  /** Drawn at every facing; otherwise drawn once at `facing`. */
  perFacing: boolean;
  facing?: number;
}

export interface RigFigure {
  prims: RigPrim[];
  /** Muzzle point in model space (facing north), for the per-facing barrel tip. */
  muzzle?: Vec3;
}

export interface InfantrySpec {
  /** `<faction|shared>.<infantryId>` */
  id: string;
  sheet: string;
  canvas: [number, number];
  pivot: [number, number];
  facings: 8;
  anims: RigAnim[];
  figure(anim: string, step: number): RigFigure;
  /** Anim and step whose muzzle gives `barrelTip` (armed infantry only). */
  tipFrom?: { anim: string; step: number };
  overrides?: PixelOverride[];
  shadowScale?: number;
}

/** Body sprite for one infantry archetype: every anim, 8 facings where per facing, overrides applied. */
export function infantrySprites(spec: InfantrySpec): RenderedSet {
  const set: RenderedSet = { sprites: [], clipped: 0, shadowClipped: 0 };
  const [w, h] = spec.canvas;
  const seed = seedOf(spec.id);
  const base = { w, h, origin: spec.pivot, seed, shadowScale: spec.shadowScale } as const;
  const frames: IndexedFrame[] = [];
  const anims: Record<string, AnimDef> = {};
  for (const a of spec.anims) {
    const start = frames.length;
    const figures = Array.from({ length: a.length }, (_, s) => spec.figure(a.name, s));
    const facings = a.perFacing ? spec.facings : 1;
    for (let f = 0; f < facings; f++) {
      const turns = (a.perFacing ? f : (a.facing ?? 0)) / spec.facings;
      for (let s = 0; s < a.length; s++) {
        const frame = track(set, renderRig(figures[s]!.prims, { ...base, turns }));
        for (const ov of spec.overrides ?? []) {
          if (ov.anim !== a.name) continue;
          if (a.perFacing && ov.facing !== undefined && ov.facing !== f) continue;
          if (ov.step !== undefined && ov.step !== s) continue;
          applyOverride(frame, spec.pivot, ov);
        }
        frames.push(frame);
      }
    }
    anims[a.name] = a.perFacing ? { start, length: a.length, fps: a.fps, loop: a.loop, perFacing: true } : { start, length: a.length, fps: a.fps, loop: a.loop };
  }
  for (const ov of spec.overrides ?? []) if (!anims[ov.anim]) throw new Error(`${spec.id}: override for unknown anim ${ov.anim}`);
  const sprite: SpriteSource = { id: `${spec.id}.body`, sheet: spec.sheet, canvas: spec.canvas, pivot: spec.pivot, facings: spec.facings, layers: ['body'], anims, frames };
  if (spec.tipFrom) {
    const fig = spec.figure(spec.tipFrom.anim, spec.tipFrom.step);
    if (fig.muzzle) {
      const m = fig.muzzle;
      sprite.barrelTip = Array.from({ length: spec.facings }, (_, f) => {
        const r = turnVec(m, f / spec.facings);
        return [Math.floor(spec.pivot[0] + r[0]), Math.floor(spec.pivot[1] - r[1] - HEIGHT_SCALE * r[2])] as [number, number];
      });
    }
  }
  set.sprites.push(sprite);
  return set;
}
