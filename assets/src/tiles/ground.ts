/**
 * Ground tiles and transition tiles (card 603). Every function returns a
 * palette index for one pixel of a 24 x 24 tile.
 *
 * Transitions use one distance field per blob mask (`blobDistance`): how
 * far a pixel is from the nearest neighbor cell that is outside the family.
 * The field is built per quarter of the tile from the three neighbors
 * around that corner, so it agrees with the neighboring tile along every
 * shared edge; edge noise is periodic over the cell for the same reason.
 * Bands of the field paint the sand lip, foam, river banks and cliff faces.
 */
import { E, N, NE, NW, S, SE, SW, W } from '../../../src/render/tileset';
import { CELL, bayer, dither, freeNoise, pick, rnd, shade, tileNoise, type Paint } from './kit';

const HALF = CELL / 2;

// ---------------------------------------------------------------- fields

/**
 * Distance in pixels from (fx, fy) inside the tile to the nearest outside
 * neighbor, capped at 12. `mask` is a reduced 8-neighbor mask (bit set =
 * neighbor inside). Convex corners of the inside are rounded with radius
 * `r` (at most 12), which can push the value below 0 in the very corner:
 * those pixels belong to the outside material.
 */
export function blobDistance(mask: number, fx: number, fy: number, r: number): number {
  const east = fx >= HALF;
  const south = fy >= HALF;
  const vIn = (mask & (south ? S : N)) !== 0;
  const hIn = (mask & (east ? E : W)) !== 0;
  const dIn = (mask & (south ? (east ? SE : SW) : east ? NE : NW)) !== 0;
  const a = south ? CELL - fy : fy;
  const b = east ? CELL - fx : fx;
  let d: number;
  if (!vIn && !hIn) d = a < r && b < r ? r - Math.sqrt((r - a) * (r - a) + (r - b) * (r - b)) : Math.min(a, b);
  else if (!vIn) d = a;
  else if (!hIn) d = b;
  else if (!dIn) d = Math.sqrt(a * a + b * b);
  else d = HALF;
  return Math.min(HALF, d);
}

/** Unit vector pointing out of the family (toward lower distance), or 0, 0 deep inside. */
export function outwardNormal(mask: number, fx: number, fy: number, r: number): [number, number] {
  const h = 0.5;
  const cl = (v: number): number => Math.min(CELL, Math.max(0, v));
  const gx = blobDistance(mask, cl(fx + h), fy, r) - blobDistance(mask, cl(fx - h), fy, r);
  const gy = blobDistance(mask, fx, cl(fy + h), r) - blobDistance(mask, fx, cl(fy - h), r);
  const len = Math.sqrt(gx * gx + gy * gy);
  return len < 1e-6 ? [0, 0] : [-gx / len, -gy / len];
}

/** Ragged-edge noise, -amp..amp, identical in every tile (fully periodic). */
export function edgeNoise(fx: number, fy: number, seed: number, amp: number): number {
  const n = 0.7 * (tileNoise(fx, fy, 6, 6, seed, seed) - 0.5) + 0.3 * (tileNoise(fx, fy, 3, 3, seed + 1, seed + 1) - 0.5);
  return n * 2 * amp;
}

// ---------------------------------------------------------------- plain ground

/** Grass (or snow): two octaves of shared-edge noise, pixel grain, a few darker blades. */
export function groundAt(p: Paint, v: number, x: number, y: number): number {
  const fx = x + 0.5;
  const fy = y + 0.5;
  const bladeRate = p.snowy ? 0.018 : 0.045;
  const blade = rnd(0x400 + v, x, y) < bladeRate || rnd(0x400 + v, x, (y + 1) % CELL) < bladeRate;
  if (blade) return shade(p.blades, 0.25 + 0.6 * rnd(0x500 + v, x, y), x, y);
  // Shared-edge octaves stay weak (they repeat along every border); the
  // finer octave and the grain are free per variant.
  const t =
    0.52 +
    0.1 * (tileNoise(fx, fy, 12, 12, 0x100 + v) - 0.5) +
    0.14 * (tileNoise(fx, fy, 6, 6, 0x200 + v) - 0.5) +
    0.2 * (tileNoise(fx, fy, 3, 3, 0x210 + v, 0x210 + v) - 0.5) +
    0.14 * (rnd(0x300 + v, x, y) - 0.5);
  return shade(p.ground, t, x, y);
}

/** Bare earth texture (dirt patches, road edges, under ore). */
export function dirtAt(p: Paint, seed: number, x: number, y: number): number {
  if (rnd(seed + 7, x, y) < 0.035) return shade(p.stone, 0.55 + 0.3 * rnd(seed + 8, x, y), x, y);
  const t = 0.48 + 0.26 * (tileNoise(x + 0.5, y + 0.5, 6, 6, seed) - 0.5) + 0.2 * (rnd(seed + 9, x, y) - 0.5);
  return shade(p.dirt, t, x, y);
}

/** Grass with a worn dirt patch in the middle; the border stays grass so it sits anywhere. */
export function dirtPatchTile(p: Paint, v: number): (x: number, y: number) => number {
  const cx = 12 + (rnd(0x600, v) - 0.5) * 4;
  const cy = 12 + (rnd(0x601, v) - 0.5) * 4;
  const r = 6.5 + rnd(0x602, v) * 3;
  return (x, y) => {
    const fx = x + 0.5;
    const fy = y + 0.5;
    const margin = Math.min(fx, fy, CELL - fx, CELL - fy);
    const dx = fx - cx;
    const dy = (fy - cy) * 1.3;
    let k = 1 - Math.sqrt(dx * dx + dy * dy) / r + 0.8 * (freeNoise(fx, fy, 3, 0x603 + v) - 0.5);
    if (margin < 2.5) k = Math.min(k, margin / 2.5 - 0.6);
    // Worn ground: mostly earth in the middle, grass breaking through toward the rim.
    const share = Math.min(0.8, k * 1.6);
    if (k > 0 && rnd(0x604 + v, x, y) < share) return dirtAt(p, 0x610 + v, x, y);
    return groundAt(p, v, x, y);
  };
}

/** Small boulder with light from the north west, drawn over a pixel function. */
function stoneAt(p: Paint, stones: readonly { x: number; y: number; w: number; h: number }[], x: number, y: number): number | null {
  for (const s of stones) {
    const dx = (x + 0.5 - s.x) / s.w;
    const dy = (y + 0.5 - s.y) / s.h;
    const d = dx * dx + dy * dy;
    if (d <= 1) return shade(p.stone, 0.62 - 0.32 * dx - 0.32 * dy - 0.15 * d, x, y);
    // Contact shadow just below and right of the stone.
    const sx = (x + 0.5 - s.x - 0.8) / s.w;
    const sy = (y + 0.5 - s.y - 0.9) / s.h;
    if (sx * sx + sy * sy <= 1) return pick(p.blades, 0);
  }
  return null;
}

/** Rough ground: grass with scattered stones, gravel and dry tufts (same grass at the border). */
export function roughTile(p: Paint, v: number): (x: number, y: number) => number {
  const count = 4 + (v % 3);
  const stones: { x: number; y: number; w: number; h: number }[] = [];
  for (let i = 0; i < count; i++) {
    stones.push({ x: 4 + rnd(0x700 + v, i) * 16, y: 4 + rnd(0x710 + v, i) * 16, w: 1.2 + rnd(0x720 + v, i) * 1.6, h: 1 + rnd(0x730 + v, i) * 1 });
  }
  return (x, y) => {
    const s = stoneAt(p, stones, x, y);
    if (s !== null) return s;
    const g = rnd(0x740 + v, x, y);
    if (g < 0.05) return shade(p.stone, 0.3 + 0.4 * rnd(0x741 + v, x, y), x, y);
    if (g < 0.11) return shade(p.dirt, 0.35 + 0.4 * rnd(0x742 + v, x, y), x, y);
    return groundAt(p, v + 8, x, y);
  };
}

/** Open sand: dunes of shade, wind ripples, a few pebbles. */
export function sandAt(p: Paint, v: number, x: number, y: number): number {
  const fx = x + 0.5;
  const fy = y + 0.5;
  if (rnd(0x800 + v, x, y) < 0.015) return shade(p.stone, 0.5, x, y);
  let t = 0.52 + 0.1 * (tileNoise(fx, fy, 12, 12, 0x810 + v) - 0.5) + 0.12 * (tileNoise(fx, fy, 3, 3, 0x815 + v, 0x815 + v) - 0.5) + 0.12 * (rnd(0x820 + v, x, y) - 0.5);
  const ripple = tileNoise(fx, fy, 12, 3, 0x830 + v, 0x83f);
  if (ripple > 0.76) t += 0.14;
  else if (ripple < 0.22) t -= 0.08;
  return shade(p.sand, t, x, y);
}

/** Rock top: noise with an emboss lit from the north west, and cracks. */
export function rockAt(p: Paint, v: number, x: number, y: number): number {
  const fx = x + 0.5;
  const fy = y + 0.5;
  const n12 = tileNoise(fx, fy, 12, 12, 0xa00 + v);
  const b = 0xb00 + v;
  const bump = tileNoise(fx - 0.7, fy - 0.7, 4, 4, b, b) - tileNoise(fx + 0.7, fy + 0.7, 4, 4, b, b);
  const fine = tileNoise(fx, fy, 3, 3, 0xc00 + v, 0xc00 + v);
  let t = 0.56 + 0.12 * (n12 - 0.5) + 1.1 * bump + 0.18 * (fine - 0.5) + 0.1 * (rnd(0xc10 + v, x, y) - 0.5);
  if (v > 0) {
    // Interior variants carry a crack; plateau tops on cliff tiles (v 0) stay plain.
    const crack = Math.abs(tileNoise(fx, fy, 8, 8, 0xd00 + v, 0xd00 + v) - 0.5);
    if (crack < 0.026) t -= 0.34;
  }
  return shade(p.rock, t, x, y);
}

// ---------------------------------------------------------------- water

/** Foam band shift per frame, pixels. */
const FOAM_SHIFT = [0, 0.45, 0.9, 0.45];
/** Sideways shimmer of the wave dashes per frame, pixels. */
const DASH_SHIFT = [0, 1, 1, 0];

interface Dash {
  x: number;
  y: number;
  len: number;
  phase: number;
}

const dashCache = new Map<number, Dash[]>();

/** Short wave highlights for a water variant, kept 1 px inside the tile so none is cut by a border. */
function dashes(v: number): Dash[] {
  let list = dashCache.get(v);
  if (!list) {
    list = [];
    for (let i = 0; i < 9; i++) {
      const len = 2 + Math.floor(rnd(0xe40 + v, i) * 3);
      list.push({ x: 1 + Math.floor(rnd(0xe41 + v, i) * (CELL - len - 3)), y: 1 + Math.floor(rnd(0xe42 + v, i) * (CELL - 2)), len, phase: Math.floor(rnd(0xe43 + v, i) * 4) });
    }
    dashCache.set(v, list);
  }
  return list;
}

/**
 * Open water: gentle shared-edge noise and short wave dashes that shimmer
 * (each dash shows on two of the four frames and shifts a pixel). `v`
 * changes only the interior lattice and the dashes, so every variant and
 * every shore tile share their edges.
 */
export function waterAt(p: Paint, v: number, frame: number, x: number, y: number): number {
  const fx = x + 0.5;
  const fy = y + 0.5;
  let t = 0.42 + 0.14 * (tileNoise(fx, fy, 12, 12, 0xe00 + v, 0xe0f) - 0.5) + 0.12 * (tileNoise(fx, fy, 6, 6, 0xe10 + v, 0xe1f) - 0.5) + 0.06 * (rnd(0xe11 + v, x, y) - 0.5);
  for (const d of dashes(v)) {
    if (y !== d.y || (frame + d.phase) % 4 >= 2) continue;
    const x0 = d.x + DASH_SHIFT[frame]!;
    if (x >= x0 && x < x0 + d.len) t += x === x0 || x === x0 + d.len - 1 ? 0.18 : 0.32;
    else if (x === x0 + 1 && y === d.y) t -= 0.1;
  }
  return shade(p.water, t, x, y);
}

/** Water against land (water cells): sand lip, wet sand, foam, shallows, then open water. */
export function shoreTile(p: Paint, mask: number, frame: number): (x: number, y: number) => number {
  return (x, y) => {
    const fx = x + 0.5;
    const fy = y + 0.5;
    const e = blobDistance(mask, fx, fy, 11) + edgeNoise(fx, fy, 0x1100, 2);
    if (e < 2.6) return sandAt(p, 0, x, y);
    if (e < 4) return shade(p.wetSand, 0.55 + 0.3 * (rnd(0x1110, x, y) - 0.5), x, y);
    if (e < 5.1 + FOAM_SHIFT[frame]!) return dither(0.6, x, y) ? shade(p.foam, 0.4 + 0.5 * rnd(0x1120 + frame, x, y), x, y) : shade(p.shallow, 0.75, x, y);
    if (e < 9.5) {
      const k = (e - 5.2) / 4.3;
      return dither(k, x, y) ? waterAt(p, 0, frame, x, y) : shade(p.shallow, 0.62 - 0.4 * k + 0.16 * (tileNoise(fx, fy, 6, 6, 0xe21, 0xe21) - 0.5), x, y);
    }
    return waterAt(p, 0, frame, x, y);
  };
}

/**
 * Beach sand against other land (beach cells). The ragged edge comes from
 * the fringe overlay on the land side; here the sand only gathers a few
 * blown grass blades and a slightly darker band near the grass.
 */
export function sandEdgeTile(p: Paint, mask: number): (x: number, y: number) => number {
  return (x, y) => {
    const fx = x + 0.5;
    const fy = y + 0.5;
    const e = blobDistance(mask, fx, fy, 8) + edgeNoise(fx, fy, 0x1200, 1.4);
    if (e < 2.4 && rnd(0x1210, x, y) < 0.12 * (1 - e / 2.4)) return shade(p.ground, 0.45, x, y);
    if (e < 3.5 && dither(0.35 * (1 - e / 3.5), x, y)) return shade(p.sand, 0.3, x, y);
    return sandAt(p, 0, x, y);
  };
}

/**
 * Sand fringe overlay for land next to water or beach (grass, rough, road
 * and dirt cells): ragged sand pixels reaching up to about 3 px in from
 * the edge, transparent elsewhere, so the shore's sand lip never ends on a
 * straight cell edge.
 */
export function fringeTile(p: Paint, mask: number): (x: number, y: number) => number {
  return (x, y) => {
    const fx = x + 0.5;
    const fy = y + 0.5;
    const e = blobDistance(mask, fx, fy, 6) + edgeNoise(fx, fy, 0x1180, 2.4);
    if (e < 1.3) return sandAt(p, 0, x, y);
    if (e < 3.2) return dither(0.5 * (1 - (e - 1.3) / 1.9), x, y) ? sandAt(p, 0, x, y) : 0;
    return 0;
  };
}

/**
 * River against land: grass fringe, a mud bank darkening toward the water,
 * a wet edge, shallows, then the channel. Wider banks than the shore make
 * a narrower water band. `ford` swaps the channel for shallows with stones.
 */
export function riverTile(p: Paint, mask: number, frame: number, ford: boolean): (x: number, y: number) => number {
  const stones: { x: number; y: number; w: number; h: number }[] = [];
  if (ford) {
    for (let j = 0; j < 3; j++) {
      for (let i = 0; i < 3; i++) {
        stones.push({ x: 4 + i * 8 + (rnd(0x1300, i, j) - 0.5) * 3, y: 4 + j * 8 + (rnd(0x1301, i, j) - 0.5) * 3, w: 1.6 + rnd(0x1302, i, j) * 0.9, h: 1.2 + rnd(0x1303, i, j) * 0.5 });
      }
    }
  }
  return (x, y) => {
    const fx = x + 0.5;
    const fy = y + 0.5;
    const e = blobDistance(mask, fx, fy, 10) + edgeNoise(fx, fy, 0x1310, 1.3);
    if (e < 1.2) return dither(e / 1.2, x, y) ? shade(p.mud, 0.75, x, y) : groundAt(p, 0, x, y);
    if (e < 4.5) {
      const k = (e - 1.2) / 3.3;
      return shade(p.mud, 0.72 - 0.45 * k + 0.22 * (tileNoise(fx, fy, 6, 6, 0x1320, 0x1320) - 0.5), x, y);
    }
    if (e < 5.6) return pick(p.mud, 0.05);
    if (ford) {
      const s = stoneAt(p, stones, x, y);
      if (s !== null && e > 5.9) return s;
      const ripple = Math.abs(tileNoise(fx + 6 * frame, fy, 12, 6, 0x1331, 0x1331) - 0.55) < 0.03;
      return shade(p.shallow, 0.5 + (ripple ? 0.3 : 0) + 0.12 * (rnd(0x1330, x, y) - 0.5), x, y);
    }
    if (e < 7) return shade(p.shallow, 0.4 + 0.2 * (bayer(x, y) - 0.5), x, y);
    return waterAt(p, 1, frame, x, y);
  };
}

/**
 * Rock against clear ground (rock cells). The face is a band along the
 * outside edge: wide on south faces, which the slight tilt shows, thin on
 * north faces; shaded by how the face turns toward the light (north west),
 * with a dark foot and a lit rim, then the rock top.
 */
export function cliffTile(p: Paint, mask: number): (x: number, y: number) => number {
  return (x, y) => {
    const fx = x + 0.5;
    const fy = y + 0.5;
    const d = blobDistance(mask, fx, fy, 12);
    const e = d + edgeNoise(fx, fy, 0x1400, 1.2);
    if (e < 0) return groundAt(p, 0, x, y);
    const [nx, ny] = outwardNormal(mask, fx, fy, 12);
    const face = 5 + 3 * ny;
    const lit = (-nx - ny) * 0.7071;
    if (e < 1) return pick(p.rock, 0);
    if (e < face) {
      const up = (e - 1) / Math.max(1, face - 1);
      const t = 0.34 + 0.26 * lit + 0.16 * up + 0.16 * (tileNoise(fx, fy, 3, 3, 0x1410, 0x1410) - 0.5);
      return shade(p.rock, t, x, y);
    }
    if (e < face + 1.2) return shade(p.rock, 0.74 + 0.16 * lit, x, y);
    return rockAt(p, 0, x, y);
  };
}

// ---------------------------------------------------------------- roads

function segDist(px: number, py: number, bx: number, by: number): number {
  // Segment from the tile center (12, 12) to (bx, by).
  const ax = HALF;
  const ay = HALF;
  const vx = bx - ax;
  const vy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / (vx * vx + vy * vy)));
  const dx = px - ax - vx * t;
  const dy = py - ay - vy * t;
  return Math.sqrt(dx * dx + dy * dy);
}

/** Road by 4-neighbor mask (N 1, E 2, S 4, W 8): packed surface with ruts, a worn edge, then grass. */
export function roadTile(p: Paint, mask: number): (x: number, y: number) => number {
  const arms: [number, number][] = [];
  if (mask & 1) arms.push([HALF, 0]);
  if (mask & 2) arms.push([CELL, HALF]);
  if (mask & 4) arms.push([HALF, CELL]);
  if (mask & 8) arms.push([0, HALF]);
  return (x, y) => {
    const fx = x + 0.5;
    const fy = y + 0.5;
    let ds = arms.length === 0 ? Math.sqrt((fx - HALF) ** 2 + (fy - HALF) ** 2) + 1 : Infinity;
    for (const [bx, by] of arms) ds = Math.min(ds, segDist(fx, fy, bx, by));
    const half = 6.5 + edgeNoise(fx, fy, 0x1500, 0.9);
    if (ds < half - 1.4) {
      let t = 0.52 + 0.2 * (tileNoise(fx, fy, 6, 6, 0x1510, 0x1510) - 0.5) + 0.14 * (rnd(0x1520, x, y) - 0.5);
      if (Math.abs(ds - 3) < 0.6) t -= 0.24;
      if (rnd(0x1530, x, y) < 0.03) t += 0.3;
      return shade(p.road, t, x, y);
    }
    if (ds < half) return dither(0.55, x, y) ? shade(p.road, 0.72, x, y) : dirtAt(p, 0x1540, x, y);
    if (ds < half + 1.7) {
      const k = 1 - (ds - half) / 1.7;
      if (p.snowy) return dither(0.5 * k, x, y) ? shade(p.ground, 0.97, x, y) : groundAt(p, 0, x, y);
      return dither(0.4 * k, x, y) ? dirtAt(p, 0x1540, x, y) : groundAt(p, 0, x, y);
    }
    return groundAt(p, 0, x, y);
  };
}
