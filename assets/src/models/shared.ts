/**
 * Shared model kit (card 602): materials, plan-space helpers for
 * structures, vehicle parts, the units both factions field (harvester,
 * command vehicle, minelayer, supply truck, transport helicopter, landing
 * craft), walls, barrels, mines and rubble.
 *
 * All designs are original, built from the archetype descriptions and the
 * faction shape language in research/11 section 2.2. House-colored areas
 * use the `house` ramp (palette indices 16..31) so `houseColors.ts` can swap
 * them per player.
 *
 * Model space: logical pixels, x east, y north (facing 0), z up.
 */
import {
  archProfile,
  box,
  cbox,
  cylinder,
  dome,
  extrudeX,
  extrudeY,
  hash01,
  merge,
  prism,
  rod,
  seedOf,
  turnZ,
  tiltX,
  vcyl,
  type Material,
  type Model,
  type Inset,
  type StructState,
  type TurretSpec,
  type UnitSpec,
  type Vec3,
} from '../../../tools/render';

// ---------------------------------------------------------------- materials

export const M = {
  // Concord: blue-grey panels, clean concrete, off-white and brass.
  cHull: { ramp: 'steel', lo: 3, hi: 13 },
  cHullDark: { ramp: 'steel', lo: 1, hi: 9 },
  cPanel: { ramp: 'steel', lo: 4, hi: 13, pattern: { kind: 'panels', period: 6, amp: 1 } },
  offWhite: { ramp: 'concrete', lo: 8, hi: 15, outline: 4 },
  concrete: { ramp: 'concrete', lo: 5, hi: 14, outline: 3, pattern: { kind: 'panels', period: 8, amp: 1 } },
  concreteDark: { ramp: 'concrete', lo: 2, hi: 9 },
  brass: { ramp: 'oreGold', lo: 4, hi: 12 },
  // Directorate: ribbed red-brown plating, rivets, ochre and black.
  dHull: { ramp: 'rust', lo: 2, hi: 12 },
  dRib: { ramp: 'rust', lo: 2, hi: 12, pattern: { kind: 'ribs', axis: 'x', period: 2, amp: 0.9 } },
  dRibY: { ramp: 'rust', lo: 2, hi: 12, pattern: { kind: 'ribs', axis: 'y', period: 2, amp: 0.9 } },
  dRivet: { ramp: 'rust', lo: 2, hi: 12, pattern: { kind: 'rivets', period: 3, amp: 2 } },
  ochre: { ramp: 'oreGold', lo: 6, hi: 13 },
  black: { ramp: 'smoke', lo: 0, hi: 5 },
  // Common.
  track: { ramp: 'smoke', lo: 1, hi: 6, pattern: { kind: 'ribs', axis: 'y', period: 2, amp: 0.8 } },
  tire: { ramp: 'smoke', lo: 0, hi: 4 },
  gun: { ramp: 'steel', lo: 1, hi: 8 },
  metal: { ramp: 'steel', lo: 3, hi: 12 },
  olive: { ramp: 'oliveDrab', lo: 3, hi: 13 },
  house: { ramp: 'house', lo: 3, hi: 14 },
  houseDark: { ramp: 'house', lo: 1, hi: 9 },
  glass: { ramp: 'glass', lo: 1, hi: 7, clean: true },
  tarp: { ramp: 'clothKhaki', lo: 3, hi: 12, pattern: { kind: 'ribs', axis: 'y', period: 3, amp: 0.7 } },
  khaki: { ramp: 'clothKhaki', lo: 3, hi: 13 },
  wood: { ramp: 'dirt', lo: 3, hi: 12 },
  ore: { ramp: 'oreGold', lo: 3, hi: 13, pattern: { kind: 'rivets', period: 2, amp: 2 } },
  blade: { ramp: 'smoke', lo: 7, hi: 13, clean: true, outline: 5 },
  puff: { ramp: 'smoke', lo: 8, hi: 14, clean: true, outline: 7, noShadow: true },
  scorch: { ramp: 'smoke', lo: 1, hi: 4 },
  grass: { ramp: 'grass', lo: 3, hi: 12 },
  lampOn: { ramp: 'fire', lo: 0, hi: 15, emissive: 14, clean: true },
  lampRed: { ramp: 'fire', lo: 0, hi: 15, emissive: 7, clean: true },
  lampOff: { ramp: 'smoke', lo: 0, hi: 15, emissive: 4, clean: true },
} satisfies Record<string, Material>;

export const HAZARD: Material = { ramp: 'oreGold', lo: 6, hi: 13, pattern: { kind: 'stripes', period: 4, alt: M.black } };

export function glow(step: number): Material {
  return { ramp: 'glass', lo: 0, hi: 7, emissive: Math.max(0, Math.min(7, step)), clean: true };
}

/** Darker copy of a material for rubble and wrecks. */
export function charred(m: Material): Material {
  return { ramp: m.ramp, lo: Math.max(0, m.lo - 1), hi: Math.max(m.lo + 2, m.hi - 5) };
}

// ---------------------------------------------------------------- plan space

/**
 * Structure helpers in plan space: x east and y south in pixels from the
 * footprint's north-west corner, z up. Converted to model space (y north).
 */
export const P = {
  pt(x: number, y: number, z: number): Vec3 {
    return [x, -y, z];
  },
  box(x: number, y: number, w: number, d: number, z0: number, h: number, mat: Material, inset: Inset = {}): Model {
    return box(x, -(y + d), z0, x + w, -y, z0 + h, mat, inset);
  },
  cyl(cx: number, cy: number, z0: number, h: number, r: number, mat: Material, r1 = r, seg = 12): Model {
    return vcyl(cx, -cy, z0, z0 + h, r, mat, r1, seg);
  },
  dome(cx: number, cy: number, z0: number, r: number, mat: Material, squash = 1): Model {
    return dome(cx, -cy, z0, r, mat, squash);
  },
  rod(a: Vec3, b: Vec3, width: number, mat: Material): Model {
    return rod([a[0], -a[1], a[2]], [b[0], -b[1], b[2]], width, mat);
  },
  prism(poly: readonly (readonly [number, number])[], z0: number, z1: number, mat: Material, topScale = 1): Model {
    return prism(
      poly.map(([x, y]) => [x, -y] as const),
      z0,
      z1,
      mat,
      topScale,
    );
  },
  /** Roof running east to west over plan rows y..y+d: profile is gable (`peak`) or arch. */
  roofX(x: number, y: number, w: number, d: number, z0: number, rise: number, mat: Material, arch = false): Model {
    const prof: [number, number][] = arch ? archProfile(-(y + d / 2), d / 2, z0, rise) : [[-y, z0], [-(y + d / 2), z0 + rise], [-(y + d), z0]];
    return extrudeX(prof, x, x + w, mat);
  },
  /** Roof running north to south over plan columns x..x+w. */
  roofY(x: number, y: number, w: number, d: number, z0: number, rise: number, mat: Material, arch = false): Model {
    const prof: [number, number][] = arch ? archProfile(x + w / 2, w / 2, z0, rise) : [[x, z0], [x + w / 2, z0 + rise], [x + w, z0]];
    return extrudeY(prof, -(y + d), -y, mat);
  },
  lamp(x: number, y: number, z: number, on: boolean, mat: Material = M.lampOn): Model {
    return P.box(x - 0.5, y - 0.5, 1, 1, z, 1, on ? mat : M.lampOff);
  },
};

/** Octagon around (cx, cy) in plan space. */
export function octagon(cx: number, cy: number, r: number): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < 8; i++) {
    const a = ((i + 0.5) / 8) * Math.PI * 2;
    out.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
  }
  return out;
}

/** Smoke puff rising from (x, y, z) in plan space for animation step 0..3. */
export function puff(x: number, y: number, z: number, step: number, seed = 0): Model {
  const parts: Model[] = [];
  for (let k = 0; k < 2; k++) {
    const s = (step + k * 2) % 4;
    const drift = s * 1.2 + hash01(seed, k) * 1.5;
    const r = 1.6 + s * 0.6;
    parts.push(P.dome(x + drift, y - drift * 0.4, z + 2 + s * 3.2, r, M.puff, 0.9));
  }
  return merge(...parts);
}

// ---------------------------------------------------------------- vehicle kit

/** Pair of track runs centered at x = +-gap. */
export function tracks(len: number, gap: number, tw: number, th: number, y = 0): Model {
  return merge(cbox(-gap, y, tw, len, 0, th, M.track, { n: 1, s: 1 }), cbox(gap, y, tw, len, 0, th, M.track, { n: 1, s: 1 }));
}

/** Wheels as short cylinders across x, at (x, y) positions. */
export function wheels(at: readonly (readonly [number, number])[], r: number, width: number): Model {
  return merge(...at.map(([x, y]) => cylinder([x - width / 2, y, r], [x + width / 2, y, r], r, r, M.tire, 8)));
}

/** Fuel drum lying across the hull at (x, y), from x0 to x1. */
export function drum(x0: number, x1: number, y: number, z: number, r: number): Model {
  return merge(cylinder([x0, y, z], [x1, y, z], r, r, M.black, 8), cylinder([x1 - 0.6, y, z], [x1, y, z], r + 0.1, r + 0.1, M.ochre, 8));
}

/** Rotor around (0, y) at height z: a dithered blur disc plus `count` blades rotated by `turns`. */
export function rotor(y: number, z: number, radius: number, count: number, turns: number, phase = 0): Model {
  const disc: Material = { ramp: 'smoke', lo: 10, hi: 13, sparse: 2, phase: phase * 3 };
  const parts: Model[] = [vcyl(0, y, z - 1.2, z, 0.7, M.gun, 0.7, 6), vcyl(0, y, z - 0.05, z + 0.05, radius, disc, radius, 16)];
  for (let i = 0; i < count; i++) {
    const a = (turns + i / count) * Math.PI * 2;
    parts.push(rod([0, y, z], [Math.sin(a) * radius, y + Math.cos(a) * radius, z], 1, M.blade));
  }
  return merge(...parts);
}

/** Propeller disc at the nose: two crossing blades. */
export function propeller(y: number, z: number, r: number, turns: number): Model {
  const a = turns * Math.PI * 2;
  return merge(
    rod([-Math.cos(a) * r, y, z - Math.sin(a) * r * 0.6], [Math.cos(a) * r, y, z + Math.sin(a) * r * 0.6], 1, M.blade),
    cylinder([0, y - 0.5, z], [0, y + 1, z], 0.9, 0.2, M.gun, 6),
  );
}

/** Pointed hull outline for ships: beam b, from stern y0 to bow y1. */
export function shipHull(b: number, y0: number, y1: number, bow: number, z0: number, z1: number, mat: Material): Model {
  const hb = b / 2;
  return prism(
    [
      [-hb * 0.85, y0],
      [hb * 0.85, y0],
      [hb, y0 + 2],
      [hb, y1 - bow],
      [hb * 0.55, y1 - bow * 0.35],
      [0, y1],
      [-hb * 0.55, y1 - bow * 0.35],
      [-hb, y1 - bow],
      [-hb, y0 + 2],
    ],
    z0,
    z1,
    mat,
    0.97,
  );
}

// ---------------------------------------------------------------- shared units

function harvesterBody(dump: number, load: number): Model {
  const tilt = dump * 0.55;
  const hopper = merge(
    cbox(0, -3, 14, 12, 4.5, 9, M.house, { n: 0.5, s: 0.5 }),
    cbox(0, -3, 12, 10, 8.6, 9.2, M.houseDark),
    load > 0.1 && dome(0, -3, 8.8, 5 * Math.max(0.4, load), M.ore, 0.45 * load),
    cbox(0, -9.3, 14, 0.6, 5, 8.5, HAZARD),
  );
  return merge(
    tracks(21, 6.5, 4, 3.5),
    cbox(0, 0, 13, 21, 2, 4.5, M.metal, { n: 1, s: 1 }),
    cbox(0, 7.5, 10, 5.5, 4.5, 9, M.olive, { n: 1.8 }),
    cbox(0, 9.6, 7, 0.8, 6, 7.8, M.glass),
    cbox(0, 7, 7, 3, 9, 9.5, M.house),
    rod([4.5, 5, 9], [4.5, 5, 12], 1, M.black),
    dump > 0 ? tiltX(hopper, -tilt, -9, 4.5) : hopper,
  );
}

function mcvBody(): Model {
  return merge(
    wheels(
      [
        [-6, 8],
        [6, 8],
        [-6, 1],
        [6, 1],
        [-6, -7],
        [6, -7],
      ],
      2.2,
      2.4,
    ),
    cbox(0, 0, 11, 24, 2, 4.2, M.metal, { n: 1, s: 0.5 }),
    cbox(0, 9.5, 11, 5, 4.2, 8.5, M.house, { n: 2 }),
    cbox(0, 11.3, 8, 0.8, 5.8, 7.5, M.glass),
    cbox(0, -3, 12, 15, 4.2, 9.5, M.olive, { n: 0.5, s: 0.5 }),
    cbox(-2.5, -4, 5, 8, 9.5, 10.5, M.house),
    cbox(3.5, -6, 3, 4, 9.5, 11, M.metal),
    rod([-4, -9, 10.5], [3, 5, 11], 2, M.ochre),
    vcyl(3.5, 2, 9.5, 11.5, 1.6, M.offWhite, 1.6, 8),
    cbox(0, -10.8, 11, 0.6, 3, 8, HAZARD),
  );
}

function minelayerBody(): Model {
  return merge(
    tracks(17, 5, 3, 3),
    cbox(0, 1.5, 10.5, 14, 1.5, 5.5, M.olive, { n: 3, e: 0.8, w: 0.8 }),
    cbox(0, -5.5, 9, 5.5, 3, 7, M.house, { n: 0.5 }),
    cbox(0, -8.6, 9, 0.6, 1, 5.5, HAZARD),
    cbox(-2, 2, 3, 3, 5.5, 6.5, M.metal),
    rod([0, -8.8, 2], [0, -10, 0.5], 2, M.black),
  );
}

function supplyTruckBody(): Model {
  return merge(
    wheels(
      [
        [-3.8, 5.5],
        [3.8, 5.5],
        [-3.8, -2.5],
        [3.8, -2.5],
        [-3.8, -6],
        [3.8, -6],
      ],
      1.6,
      1.8,
    ),
    cbox(0, 0, 7, 18, 1.5, 3, M.metal),
    cbox(0, 6, 7, 4.5, 3, 6, M.house, { n: 1.6 }),
    cbox(0, 7.6, 5.5, 0.8, 4.5, 5.6, M.glass),
    cbox(0, -3, 7.4, 10.5, 3, 6.5, M.tarp, { e: 1.6, w: 1.6 }),
  );
}

function transportHeliBody(step: number): Model {
  const turns = step * (1 / 6) + 1 / 12;
  return merge(
    cbox(0, 0, 7, 26, 1, 7.5, M.metal, { n: 2.5, s: 1, e: 1, w: 1 }),
    cbox(0, 1, 4.5, 16, 7.5, 8, M.house),
    cbox(0, 11.5, 5, 2.4, 3.5, 6.5, M.glass, { n: 1.2 }),
    cbox(0, -10.5, 4, 6, 7.5, 10, M.metal, { n: 1 }),
    cbox(-4.2, -2, 1.6, 8, 1, 4, M.olive),
    cbox(4.2, -2, 1.6, 8, 1, 4, M.olive),
    rotor(9, 9, 10, 3, turns, step),
    rotor(-10.5, 11.2, 10, 3, -turns + 0.1, step + 1),
  );
}

function landingCraftBody(): Model {
  return merge(
    cbox(0, 0, 12, 28, -1, 2.6, M.metal, { n: 0.5, s: 0.5, e: 0.4, w: 0.4 }),
    cbox(0, 1, 9.4, 22, 2.6, 2.9, M.cHullDark, { n: 0.3, s: 0.3 }),
    cbox(-5.4, 0, 1.2, 26, 2.6, 4, M.olive),
    cbox(5.4, 0, 1.2, 26, 2.6, 4, M.olive),
    cbox(0, 13.6, 11, 1.2, 0.5, 4.5, M.house, { n: 0.6 }),
    cbox(0, -11, 9, 4.5, 2.6, 7, M.house, { n: 0.5 }),
    cbox(0, -8.6, 6, 0.6, 5, 6.3, M.glass),
    rod([2.5, -11, 7], [2.5, -11, 11], 1, M.gun),
  );
}

export const sharedUnits: UnitSpec[] = [
  {
    id: 'shared.harvester',
    sheet: 'units',
    canvas: [40, 40],
    pivot: [20, 21],
    facings: 32,
    body: () => harvesterBody(0, 1),
    // Dump at the refinery, drawn facing east (facing 8 of 32).
    extras: [{ name: 'unload', facing: 8, length: 8, fps: 8, loop: false, model: (s) => harvesterBody(s < 4 ? s / 3 : (7 - s) / 3, Math.max(0, 1 - s / 4)) }],
  },
  { id: 'shared.mcv', sheet: 'units', canvas: [44, 44], pivot: [22, 23], facings: 32, body: mcvBody },
  { id: 'shared.minelayer', sheet: 'units', canvas: [32, 32], pivot: [16, 17], facings: 32, body: minelayerBody },
  { id: 'shared.supply_truck', sheet: 'units', canvas: [32, 32], pivot: [16, 17], facings: 32, body: supplyTruckBody },
  {
    id: 'shared.transport_heli',
    sheet: 'air',
    canvas: [66, 66],
    pivot: [32, 31],
    facings: 32,
    body: transportHeliBody,
    steps: 2,
    shadowShift: [5, 8],
  },
  { id: 'shared.transport_ship', sheet: 'units', canvas: [40, 40], pivot: [20, 21], facings: 32, body: landingCraftBody },
];

// ---------------------------------------------------------------- walls

const ARMS: readonly [number, number, number][] = [
  [1, 12, 0],
  [2, 24, 12],
  [4, 12, 24],
  [8, 0, 12],
];

/** Wall piece: a center post plus an arm to each connected side. Plan space, cell 24. */
function wallPiece(mask: number, post: (x: number, y: number) => Model, arm: (x0: number, y0: number, x1: number, y1: number) => Model): Model {
  const parts: Model[] = [post(12, 12)];
  for (const [bit, x, y] of ARMS) if (mask & bit) parts.push(arm(12, 12, x, y));
  return merge(...parts);
}

function span(x0: number, y0: number, x1: number, y1: number, half: number): [number, number, number, number] {
  const ax = Math.min(x0, x1) - (x0 === x1 ? half : 0);
  const ay = Math.min(y0, y1) - (y0 === y1 ? half : 0);
  const bx = Math.max(x0, x1) + (x0 === x1 ? half : 0);
  const by = Math.max(y0, y1) + (y0 === y1 ? half : 0);
  return [ax, ay, bx - ax, by - ay];
}

export interface WallModel {
  id: string;
  piece(mask: number): Model;
}

function bags(x0: number, y0: number, x1: number, y1: number): Model {
  const parts: Model[] = [];
  // Keep the end bag inside the cell; neighbors meet at the edge.
  if (x1 > x0) x1 -= 3.5;
  if (x1 < x0) x1 += 3.5;
  if (y1 > y0) y1 -= 3.5;
  if (y1 < y0) y1 += 3.5;
  const len = Math.hypot(x1 - x0, y1 - y0);
  const n = Math.max(1, Math.round(len / 4));
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const x = x0 + (x1 - x0) * t;
    const y = y0 + (y1 - y0) * t;
    const along = x0 === x1;
    parts.push(P.box(x - (along ? 3.5 : 2.5), y - (along ? 2.5 : 3.5), along ? 7 : 5, along ? 5 : 7, 0, 3, M.khaki, { n: 1, s: 1, e: 1, w: 1 }));
    parts.push(P.box(x - (along ? 3 : 2), y - (along ? 2 : 3), along ? 6 : 4, along ? 4 : 6, 3, 2.5, M.khaki, { n: 1, s: 1, e: 1, w: 1 }));
  }
  return merge(...parts);
}

function fence(postMat: Material, railMat: Material, postH: number, rails: number[], mesh: boolean) {
  return {
    post: (x: number, y: number) => P.rod([x, y, 0], [x, y, postH], 1, postMat),
    arm: (x0: number, y0: number, x1: number, y1: number): Model => {
      const parts: Model[] = [];
      for (const z of rails) parts.push(P.rod([x0, y0, z], [x1, y1, z], 1, railMat));
      const mx = (x0 + x1) / 2;
      const my = (y0 + y1) / 2;
      parts.push(P.rod([x1 === x0 ? x0 : x1 - Math.sign(x1 - x0) * 0.5, y1 === y0 ? y0 : y1 - Math.sign(y1 - y0) * 0.5, 0], [x1 === x0 ? x0 : x1 - Math.sign(x1 - x0) * 0.5, y1 === y0 ? y0 : y1 - Math.sign(y1 - y0) * 0.5, postH], 1, postMat));
      if (mesh) {
        parts.push(P.rod([x0, y0, rails[0]!], [mx, my, rails[rails.length - 1]!], 1, railMat));
        parts.push(P.rod([mx, my, rails[0]!], [x1, y1, rails[rails.length - 1]!], 1, railMat));
      }
      return merge(...parts);
    },
  };
}

function coil(x0: number, y0: number, x1: number, y1: number): Model {
  const parts: Model[] = [];
  const len = Math.hypot(x1 - x0, y1 - y0);
  const n = Math.max(2, Math.round(len / 2));
  for (let i = 0; i < n; i++) {
    const t0 = i / n;
    const t1 = (i + 1) / n;
    const z0 = i % 2 === 0 ? 0.5 : 3.5;
    const z1 = i % 2 === 0 ? 3.5 : 0.5;
    const off = i % 2 === 0 ? 1.2 : -1.2;
    const ox = y0 === y1 ? 0 : off;
    const oy = x0 === x1 ? 0 : off;
    parts.push(P.rod([x0 + (x1 - x0) * t0 + ox, y0 + (y1 - y0) * t0 + oy, z0], [x0 + (x1 - x0) * t1 - ox, y0 + (y1 - y0) * t1 - oy, z1], 1, M.metal));
  }
  return merge(...parts);
}

export const sharedWalls: WallModel[] = [
  {
    id: 'concord.sandbag',
    piece: (m) => wallPiece(m, (x, y) => bags(x, y, x, y), bags),
  },
  {
    id: 'shared.concrete_wall',
    piece: (m) =>
      wallPiece(
        m,
        (x, y) => merge(P.box(x - 5, y - 5, 10, 10, 0, 9, M.concrete), P.box(x - 4, y - 4, 8, 8, 9, 0.8, M.concreteDark)),
        (x0, y0, x1, y1) => {
          const [x, y, w, d] = span(x0, y0, x1, y1, 4.5);
          return P.box(x, y, w, d, 0, 8.5, M.concrete);
        },
      ),
  },
  { id: 'shared.chain_fence', piece: (m) => wallPiece(m, fence(M.metal, M.metal, 9, [2, 8], true).post, fence(M.metal, M.metal, 9, [2, 8], true).arm) },
  { id: 'shared.barbed_wire', piece: (m) => wallPiece(m, (x, y) => P.rod([x, y, 0], [x, y, 4], 1, M.wood), coil) },
  { id: 'shared.wood_fence', piece: (m) => wallPiece(m, fence(M.wood, M.wood, 7, [2.5, 5.5], false).post, fence(M.wood, M.wood, 7, [2.5, 5.5], false).arm) },
  { id: 'directorate.wire_fence', piece: (m) => wallPiece(m, fence(M.black, M.gun, 8, [1.5, 4.5, 7.5], false).post, fence(M.black, M.gun, 8, [1.5, 4.5, 7.5], false).arm) },
];

// ---------------------------------------------------------------- props

export interface PropModel {
  id: string;
  model: Model;
}

function barrelAt(x: number, y: number, h = 7, r = 3.2): Model {
  const red: Material = { ramp: 'rust', lo: 4, hi: 14 };
  return merge(P.cyl(x, y, 0, h, r, red, r, 10), P.cyl(x, y, h * 0.45, 1, r + 0.2, M.ochre, r + 0.2, 10), P.cyl(x, y, h, 0.4, r - 0.6, M.black, r - 0.6, 10));
}

export const sharedProps: PropModel[] = [
  { id: 'shared.barrel', model: barrelAt(12, 13) },
  { id: 'shared.barrel_cluster', model: merge(barrelAt(8, 9, 6.5, 3), barrelAt(16, 10, 6.5, 3), barrelAt(11, 17, 6.5, 3)) },
  { id: 'concord.av_mine', model: merge(P.cyl(12, 12, 0, 1.4, 4, M.cHullDark, 3.6, 10), P.cyl(12, 12, 1.4, 0.8, 1.2, M.brass, 1, 8)) },
  {
    id: 'directorate.ap_mine',
    model: merge(P.cyl(12, 12, 0, 1.6, 3, M.dHull, 2.6, 8), P.rod([12, 12, 1.6], [12, 12, 3.4], 1, M.ochre), P.rod([10, 11, 1.6], [9, 10, 3], 1, M.ochre), P.rod([14, 13, 1.6], [15, 14, 3], 1, M.ochre)),
  },
];

// ---------------------------------------------------------------- rubble

/** Collapsed remains over a footprint (plan space): scorched slab, broken blocks and bent beams. */
export function rubble(fw: number, fh: number, id: string, mats: readonly Material[]): Model {
  const seed = seedOf(`${id}.rubble`);
  const W = fw * 24;
  const H = fh * 24;
  const dark = (mats.length > 0 ? mats : [M.concreteDark, M.metal]).map(charred);
  const parts: Model[] = [P.box(2, 2, W - 4, H - 4, 0, 0.6, M.scorch)];
  const n = 5 + fw * fh * 4;
  for (let i = 0; i < n; i++) {
    const w = 2 + hash01(seed, i, 1) * 4;
    const d = 2 + hash01(seed, i, 2) * 4;
    const x = 4 + hash01(seed, i, 3) * (W - 8 - w);
    const y = 4 + hash01(seed, i, 4) * (H - 8 - d);
    const h = 1 + hash01(seed, i, 5) * (2 + fw);
    const mat = dark[Math.floor(hash01(seed, i, 6) * dark.length)]!;
    const piece = P.box(x, y, w, d, 0.6, h, mat, { n: hash01(seed, i, 7) * 1.5, e: hash01(seed, i, 8) * 1.5 });
    parts.push(turnZ(piece, hash01(seed, i, 9) * 0.25, x + w / 2, -(y + d / 2)));
  }
  for (let i = 0; i < fw * fh + 1; i++) {
    const x = 4 + hash01(seed, i, 11) * (W - 8);
    const y = 4 + hash01(seed, i, 12) * (H - 8);
    const ex = Math.min(W - 2, Math.max(2, x + (hash01(seed, i, 13) - 0.5) * 10));
    const ey = Math.min(H - 2, Math.max(2, y + (hash01(seed, i, 14) - 0.5) * 8));
    parts.push(P.rod([x, y, 0.6], [ex, ey, 2 + hash01(seed, i, 15) * 4], 1, M.gun));
  }
  return merge(...parts);
}

// ---------------------------------------------------------------- structure model contract

export interface StructModel {
  model(state: StructState, step: number): Model;
  active: boolean;
  activeFps?: number;
  /** Materials the rubble is made of. */
  rubble: Material[];
  /** Rotating defense gun: center in plan pixels; model around (0, 0) in model space. */
  turret?: TurretSpec & { center: [number, number] };
}

/** Shorthand: lamps that blink in sequence for a working loop. */
export function blinkers(points: readonly (readonly [number, number, number])[], state: StructState, step: number, mat: Material = M.lampOn): Model {
  return merge(...points.map(([x, y, z], i) => P.lamp(x, y, z, state === 'active' && (step + i) % 2 === 0, mat)));
}

