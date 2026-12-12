/**
 * Infantry kit (card 604): materials, body proportions, the dressed
 * mannequin, headgear, carried props and the shared pose library. The
 * archetypes themselves live in `infantry.ts`, the dog in `infantryDog.ts`.
 *
 * Every design is original, built from the archetype descriptions in the
 * content files. House color sits on the vest (the largest flat area, so
 * team colors read at 1x) and on a band of the headgear.
 *
 * Model space: logical pixels on the ground, x east, y forward (north at
 * facing 0), z up; height shows at 0.7 px per unit. Torso space (used for
 * props and hand targets): origin at the middle of the shoulder line, x to
 * the figure's right, y forward, z up along the spine.
 */
import {
  capsule,
  ellipsoid,
  line,
  obox,
  type ArmPose,
  type Band,
  type BodyDims,
  type Frame3,
  type LegPose,
  type Material,
  type Pose,
  type RigAnim,
  type RigPrim,
  type Skeleton,
  type Vec3,
} from '../../../tools/render';

// ---------------------------------------------------------------- materials

export const IM = {
  khaki: { ramp: 'clothKhaki', lo: 4, hi: 12, outline: 1 },
  khakiDark: { ramp: 'clothKhaki', lo: 2, hi: 9, outline: 0 },
  grey: { ramp: 'clothGrey', lo: 4, hi: 12, outline: 1 },
  coat: { ramp: 'clothGrey', lo: 6, hi: 15, outline: 2 },
  greyDark: { ramp: 'clothGrey', lo: 1, hi: 8, outline: 0 },
  olive: { ramp: 'oliveDrab', lo: 3, hi: 11, outline: 0 },
  launcher: { ramp: 'steel', lo: 1, hi: 8, outline: 0 },
  oliveDark: { ramp: 'oliveDrab', lo: 1, hi: 7, outline: 0 },
  black: { ramp: 'smoke', lo: 1, hi: 6, outline: 0 },
  vest: { ramp: 'house', lo: 3, hi: 13, outline: 1 },
  vestDark: { ramp: 'house', lo: 1, hi: 9, outline: 0 },
  skin: { ramp: 'skin', lo: 2, hi: 7, outline: 0 },
  boot: { ramp: 'smoke', lo: 0, hi: 4, outline: 0 },
  belt: { ramp: 'dirt', lo: 1, hi: 6, outline: 0 },
  gun: { ramp: 'smoke', lo: 1, hi: 5, outline: 0 },
  gunLight: { ramp: 'steel', lo: 2, hi: 9, outline: 0 },
  wood: { ramp: 'dirt', lo: 3, hi: 9, outline: 1 },
  ochre: { ramp: 'oreGold', lo: 5, hi: 13, outline: 2 },
  white: { ramp: 'concrete', lo: 9, hi: 15, outline: 4 },
  rust: { ramp: 'rust', lo: 4, hi: 12, outline: 1 },
  glass: { ramp: 'glass', lo: 2, hi: 7, outline: 0, clean: true },
  sack: { ramp: 'clothKhaki', lo: 6, hi: 15, outline: 2 },
  trench: { ramp: 'dirt', lo: 6, hi: 15, outline: 2 },
  arc: { ramp: 'glass', lo: 0, hi: 7, emissive: 7, clean: true },
  pilot: { ramp: 'fire', lo: 0, hi: 15, emissive: 13, clean: true, noShadow: true },
} satisfies Record<string, Material>;

/** Burnt by a blast: cloth and skin go to soot, the house color keeps a dark trace. */
export function charred(m: Material): Material {
  if (m.emissive !== undefined) return { ...m, emissive: Math.max(0, m.emissive - 6) };
  if (m.ramp === 'house') return { ramp: 'house', lo: 0, hi: 5, outline: 0 };
  return { ramp: 'smoke', lo: 0, hi: Math.min(6, Math.max(2, m.hi - 7)), outline: 0 };
}

// ---------------------------------------------------------------- body

/** A standing soldier: about 10 x 18 px on screen at 1x. */
export const DIMS: BodyDims = {
  hipZ: 10.2,
  hipW: 1.15,
  thigh: 5.0,
  shin: 4.5,
  ankleZ: 0.9,
  footLen: 1.8,
  torso: 6.1,
  shoulderW: 2.5,
  upperArm: 3.6,
  foreArm: 3.4,
  neck: 1.9,
  headR: 2.1,
};

/** Broad build for the commando (and the marshal who shares the body). */
export const DIMS_BIG: BodyDims = { ...DIMS, shoulderW: 2.85, hipW: 1.25, upperArm: 3.8 };

export type Headgear = 'helmet' | 'medicHelmet' | 'hardhat' | 'cap' | 'beret' | 'fedora' | 'beanie' | 'peaked' | 'hood';

export interface Dress {
  dims: BodyDims;
  trousers: Material;
  sleeves: Material;
  vest: Material;
  boots: Material;
  skin: Material;
  gloves?: Material;
  belt?: Material;
  head: Headgear;
  /** Long coat skirt to the knees. */
  coat?: Material;
  /** Diagonal strap across the chest (left shoulder to right hip). */
  strap?: Material;
  /** Neck scarf. */
  scarf?: Material;
  /** Torso radius (default 1.6). */
  girth?: number;
}

let parts = 0;
/** A fresh part id for a rigid part (contact lines are drawn between parts). */
function part(): number {
  parts = (parts + 1) % 1_000_000;
  return parts;
}

function band(axis: Vec3, origin: Vec3, min: number, max: number, mat: Material): Band {
  return { axis, origin, min, max, mat };
}

function frameAxes(f: Frame3): [Vec3, Vec3, Vec3] {
  return [f.right, f.fwd, f.up];
}

function addV(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}
function subV(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function mulV(a: Vec3, k: number): Vec3 {
  return [a[0] * k, a[1] * k, a[2] * k];
}
function unit(a: Vec3): Vec3 {
  const l = Math.hypot(a[0], a[1], a[2]);
  return l === 0 ? [0, 0, 1] : [a[0] / l, a[1] / l, a[2] / l];
}
export function mixV(a: Vec3, b: Vec3, t: number): Vec3 {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/** Frame whose `fwd` runs along a direction (for boxes and long props). */
function alongFrame(dir: Vec3, upHint: Vec3): [Vec3, Vec3, Vec3] {
  const f = unit(dir);
  let r: Vec3 = [f[1] * upHint[2] - f[2] * upHint[1], f[2] * upHint[0] - f[0] * upHint[2], f[0] * upHint[1] - f[1] * upHint[0]];
  if (Math.hypot(...r) < 1e-6) r = [1, 0, 0];
  r = unit(r);
  const u: Vec3 = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
  return [r, f, u];
}

function headgear(sk: Skeleton, d: Dress): RigPrim[] {
  const h = sk.headFrame;
  const r = d.dims.headR;
  const at = (x: number, y: number, z: number): Vec3 => sk.headPoint([x, y, z]);
  const axes = frameAxes(h);
  const p = part();
  switch (d.head) {
    case 'helmet':
    case 'medicHelmet': {
      const shell = d.head === 'helmet' ? IM.olive : IM.white;
      return [ellipsoid(at(0, -0.35, 1.3), [r * 1.2, r * 1.18, r * 0.6], shell, axes, { part: p, bands: [band(h.right, sk.head, -0.5, 0.5, IM.vest)] })];
    }
    case 'hardhat':
      return [
        ellipsoid(at(0, -0.1, 1.05), [r * 1.02, r * 1.06, r * 0.75], IM.ochre, axes, { part: p, bands: [band(h.right, sk.head, -0.45, 0.45, IM.vest)] }),
        ellipsoid(at(0, 0.3, 0.75), [r * 1.32, r * 1.42, 0.3], IM.ochre, axes, { part: p }),
      ];
    case 'cap':
      return [
        ellipsoid(at(0, -0.2, 1.1), [r * 1.04, r * 1.08, r * 0.62], IM.oliveDark, axes, { part: p, bands: [band(h.up, sk.head, 0.55, 1.0, IM.vest)] }),
        ellipsoid(at(0, r * 0.95, 0.75), [r * 0.8, r * 0.6, 0.28], IM.black, axes, { part: p }),
      ];
    case 'beret': {
      const tilt: [Vec3, Vec3, Vec3] = [unit(addV(h.right, mulV(h.up, -0.35))), h.fwd, unit(addV(h.up, mulV(h.right, 0.35)))];
      return [ellipsoid(at(0.45, -0.2, 1.05), [r * 1.15, r * 1.1, 0.75], IM.vest, tilt, { part: p })];
    }
    case 'fedora':
      return [
        ellipsoid(at(0, 0, 0.95), [r * 1.55, r * 1.6, 0.3], IM.black, axes, { part: p }),
        ellipsoid(at(0, -0.1, 1.45), [r * 0.95, r * 1.0, r * 0.7], IM.black, axes, { part: p, bands: [band(h.up, sk.head, 0.95, 1.5, IM.vest)] }),
      ];
    case 'beanie':
      return [ellipsoid(at(0, -0.25, 0.95), [r * 1.06, r * 1.08, r * 0.72], IM.black, axes, { part: p })];
    case 'peaked':
      return [
        ellipsoid(at(0, -0.1, 1.15), [r * 1.25, r * 1.3, 0.75], IM.vest, axes, { part: p, bands: [band(h.up, sk.head, 0.3, 0.95, IM.black)] }),
        ellipsoid(at(0, r * 0.95, 0.65), [r * 0.85, r * 0.6, 0.25], IM.black, axes, { part: p }),
      ];
    case 'hood':
      return [
        ellipsoid(at(0, -0.25, 0.2), [r * 1.15, r * 1.15, r * 1.12], IM.greyDark, axes, { part: p }),
        ellipsoid(at(0, r * 0.82, 0.1), [r * 0.75, 0.45, 0.5], IM.glass, axes, { part: p }),
      ];
  }
}

/** The dressed body: legs, hips, torso, arms, hands, neck, head and headgear. */
export function mannequin(sk: Skeleton, d: Dress): RigPrim[] {
  const out: RigPrim[] = [];
  const t = sk.torsoFrame;
  const girth = d.girth ?? 1.85;
  for (let i = 0; i < 2; i++) {
    const legPart = part();
    const shinAxis = unit(subV(sk.knee[i]!, sk.ankle[i]!));
    out.push(capsule(sk.hip[i]!, sk.knee[i]!, 1.35, 1.1, d.trousers, { part: legPart }));
    out.push(capsule(sk.knee[i]!, sk.ankle[i]!, 1.1, 0.95, d.trousers, { part: part(), bands: [band(shinAxis, sk.ankle[i]!, -2, 1.7, d.boots)] }));
    out.push(capsule(sk.ankle[i]!, sk.toe[i]!, d.dims.ankleZ, 0.7, d.boots, { part: part() }));
  }
  const torsoPart = part();
  out.push(capsule(sk.hip[0], sk.hip[1], 1.6, 1.6, d.trousers, { part: torsoPart }));
  const beltMat = d.belt ?? IM.belt;
  for (const side of [-1, 1]) {
    const a = addV(addV(sk.pelvis, mulV(t.right, side * 0.72)), mulV(t.up, 0.7));
    const b = addV(addV(sk.chest, mulV(t.right, side * 0.95)), mulV(t.up, -0.85));
    const bands: Band[] = [band(t.up, sk.pelvis, -9, 0.45, d.trousers), band(t.up, sk.pelvis, 0.45, 1.45, beltMat)];
    if (d.strap) {
      const diag = unit(addV(t.up, mulV(t.right, side === 1 ? 1.1 : 1.1)));
      bands.push(band(diag, addV(sk.chest, mulV(t.up, -3.6)), -0.45, 0.45, d.strap));
    }
    out.push(capsule(a, b, girth * 0.97, girth, d.vest, { part: torsoPart, bands }));
  }
  if (d.coat) {
    const top = addV(sk.pelvis, mulV(t.up, 1.4));
    const kneeMid = mixV(sk.knee[0], sk.knee[1], 0.5);
    const bottom = mixV(sk.pelvis, kneeMid, 0.95);
    out.push(capsule(top, bottom, 1.85, 2.35, d.coat, { part: torsoPart }));
  }
  for (let i = 0; i < 2; i++) {
    const armPart = part();
    out.push(capsule(sk.shoulder[i]!, sk.elbow[i]!, 1.1, 0.92, d.sleeves, { part: armPart }));
    out.push(capsule(sk.elbow[i]!, sk.hand[i]!, 0.92, 0.78, d.sleeves, { part: part() }));
    out.push(ellipsoid(sk.hand[i]!, [0.8, 0.8, 0.8], d.gloves ?? d.skin, undefined, { part: part() }));
  }
  const headPart = part();
  out.push(capsule(addV(sk.neck, mulV(t.up, -0.8)), sk.head, 0.72, 0.72, d.skin, { part: headPart }));
  if (d.scarf) out.push(ellipsoid(addV(sk.neck, mulV(t.up, -0.35)), [1.35, 1.25, 0.65], d.scarf, frameAxes(t), { part: part() }));
  out.push(ellipsoid(sk.head, [d.dims.headR, d.dims.headR, d.dims.headR], d.skin, frameAxes(sk.headFrame), { part: headPart }));
  out.push(...headgear(sk, d));
  return out;
}

// ---------------------------------------------------------------- props

export interface Held {
  prims: RigPrim[];
  muzzle?: Vec3;
}

/** A segment in torso space, rear end first. */
export type Seg = readonly [Vec3, Vec3];

export function segPoint(s: Seg, t: number): Vec3 {
  return mixV(s[0], s[1], t);
}

function worldSeg(sk: Skeleton, s: Seg): [Vec3, Vec3] {
  return [sk.torsoPoint(s[0]), sk.torsoPoint(s[1])];
}

/** Rifle: wooden stock, dark body and a one pixel barrel. */
export function rifle(sk: Skeleton, s: Seg): Held {
  const [a, b] = worldSeg(sk, s);
  const p = part();
  const body = mixV(a, b, 0.62);
  return {
    prims: [capsule(a, mixV(a, b, 0.32), 0.7, 0.55, IM.wood, { part: p }), capsule(mixV(a, b, 0.3), body, 0.55, 0.5, IM.gun, { part: p }), line(body, b, IM.gun, { part: p })],
    muzzle: b,
  };
}

/** Shoulder-fired rocket tube, dark with a light band, and the ochre warhead showing at the muzzle. */
export function tube(sk: Skeleton, s: Seg): Held {
  const [a, b] = worldSeg(sk, s);
  const axis = unit(subV(b, a));
  const len = Math.hypot(...subV(b, a));
  const p = part();
  return {
    prims: [
      capsule(a, b, 1.15, 1.2, IM.launcher, { part: p, bands: [band(axis, a, len * 0.45, len * 0.55, IM.khaki)] }),
      ellipsoid(addV(b, mulV(axis, 0.7)), [0.95, 0.95, 0.95], IM.ochre, undefined, { part: p }),
    ],
    muzzle: addV(b, mulV(axis, 1.2)),
  };
}

/** Pistol in a hand, pointing along `dir` (model space). */
export function pistol(hand: Vec3, dir: Vec3): Held {
  const d = unit(dir);
  const tip = addV(hand, mulV(d, 1.8));
  return { prims: [capsule(addV(hand, mulV(d, 0.2)), mixV(hand, tip, 0.75), 0.42, 0.38, IM.gun, { part: part() }), line(mixV(hand, tip, 0.6), tip, IM.gun)], muzzle: tip };
}

/** Flame wand with a pilot light in the fire anim. */
export function wand(sk: Skeleton, s: Seg, lit: boolean): Held {
  const [a, b] = worldSeg(sk, s);
  const p = part();
  const prims = [capsule(a, mixV(a, b, 0.35), 0.55, 0.5, IM.gun, { part: p }), line(mixV(a, b, 0.3), b, IM.gunLight, { part: p }), capsule(mixV(a, b, 0.9), b, 0.5, 0.5, IM.gun, { part: p })];
  if (lit) prims.push(ellipsoid(addV(b, mulV(unit(subV(b, a)), 0.6)), [0.45, 0.45, 0.45], IM.pilot, undefined, { part: p, noShadow: true }));
  // Hose from the tanks to the wand.
  const tankBase = sk.torsoPoint([0.9, -2.3, -6]);
  prims.push(line(tankBase, sk.torsoPoint([1.6, -0.6, -6.8]), IM.black), line(sk.torsoPoint([1.6, -0.6, -6.8]), a, IM.black));
  return { prims, muzzle: b };
}

/** Two fuel tanks with dark caps on the back. */
export function flameTanks(sk: Skeleton): RigPrim[] {
  const out: RigPrim[] = [];
  const up = sk.torsoFrame.up;
  for (const x of [-1.25, 1.25]) {
    const a = sk.torsoPoint([x, -2.7, -6.0]);
    const b = sk.torsoPoint([x, -2.7, 2.6]);
    out.push(capsule(a, b, 1.25, 1.25, IM.ochre, { part: part(), bands: [band(up, b, -0.6, 2, IM.black), band(up, a, -2, 0.4, IM.black)] }));
  }
  return out;
}

/** Backpack with two rocket noses showing over the shoulders. */
export function rocketPack(sk: Skeleton): RigPrim[] {
  const t = sk.torsoFrame;
  const p = part();
  return [
    obox(sk.torsoPoint([0, -2.5, -3]), [1.8, 1.0, 2.5], IM.khakiDark, frameAxes(t), { part: p }),
    capsule(sk.torsoPoint([-0.85, -2.6, -1.4]), sk.torsoPoint([-0.85, -2.6, 2.6]), 0.65, 0.5, IM.ochre, { part: part(), bands: [band(t.up, sk.torsoPoint([0, 0, 0]), -9, 0.8, IM.olive)] }),
    capsule(sk.torsoPoint([0.85, -2.6, -1.4]), sk.torsoPoint([0.85, -2.6, 2.0]), 0.65, 0.5, IM.ochre, { part: part(), bands: [band(t.up, sk.torsoPoint([0, 0, 0]), -9, 0.4, IM.olive)] }),
  ];
}

/** Toolbox hanging under a hand (or standing on the ground when `ground` is given). */
export function toolbox(sk: Skeleton, hand: Vec3 | null, ground?: Vec3): RigPrim[] {
  const c = ground ?? addV(hand!, [0, 0, -1.7]);
  const axes = alongFrame(ground ? sk.pelvisFrame.right : sk.torsoFrame.fwd, [0, 0, 1]);
  return [obox(c, [0.85, 1.9, 1.15], IM.rust, axes, { part: part(), bands: [band([0, 0, 1], c, 0.45, 2, IM.black)] })];
}

/** Medical bag: off-white with a house-colored flap. */
export function medkit(sk: Skeleton, hand: Vec3 | null, ground?: Vec3): RigPrim[] {
  const c = ground ?? addV(hand!, [0, 0, -1.6]);
  const axes = alongFrame(ground ? sk.pelvisFrame.right : sk.torsoFrame.fwd, [0, 0, 1]);
  return [obox(c, [1.0, 1.7, 1.2], IM.white, axes, { part: part(), bands: [band([0, 0, 1], c, 0.5, 2, IM.vest)] })];
}

/** Binoculars: on the chest, or raised to the eyes. */
export function binoculars(sk: Skeleton, raised: boolean): RigPrim[] {
  const t = sk.torsoFrame;
  const c = raised ? sk.headPoint([0, 2.25, 0.1]) : sk.torsoPoint([0, 1.75, -2.2]);
  const axes: [Vec3, Vec3, Vec3] = raised ? frameAxes(sk.headFrame) : frameAxes(t);
  return [obox(c, [0.95, 0.55, 0.5], IM.black, axes, { part: part() })];
}

/** Grenade pouches on the belt and a bag on the left hip. */
export function grenadePouches(sk: Skeleton): RigPrim[] {
  const axes = frameAxes(sk.torsoFrame);
  return [
    obox(sk.torsoPoint([-0.95, 1.45, -6.4]), [0.55, 0.4, 0.6], IM.oliveDark, axes, { part: part() }),
    obox(sk.torsoPoint([0.95, 1.45, -6.4]), [0.55, 0.4, 0.6], IM.oliveDark, axes, { part: part() }),
    ellipsoid(sk.torsoPoint([-2.1, 0.2, -6.6]), [0.75, 1.2, 1.0], IM.khakiDark, axes, { part: part() }),
  ];
}

export function grenade(at: Vec3): RigPrim {
  return ellipsoid(at, [0.62, 0.62, 0.7], IM.oliveDark, undefined, { part: part() });
}

/** Demolition satchel on the back. */
export function satchel(sk: Skeleton): RigPrim[] {
  return [obox(sk.torsoPoint([0, -2.05, -4.6]), [1.3, 0.7, 1.1], IM.khakiDark, frameAxes(sk.torsoFrame), { part: part(), bands: [band(sk.torsoFrame.up, sk.torsoPoint([0, 0, -4.6]), 0.3, 0.7, IM.belt)] })];
}

/** The pilferer's loot sack slung on the back. */
export function lootSack(sk: Skeleton): RigPrim[] {
  return [ellipsoid(sk.torsoPoint([0.5, -3.0, -0.6]), [2.5, 1.9, 3.1], IM.sack, frameAxes(sk.torsoFrame), { part: part() })];
}

/** Arc backpack with a coil and an insulated prod (kit prop; no content unit carries it yet). */
export function arcPack(sk: Skeleton, prod: Seg | null): Held {
  const t = sk.torsoFrame;
  const prims: RigPrim[] = [
    obox(sk.torsoPoint([0, -2.2, -3]), [1.5, 0.9, 2.2], IM.greyDark, frameAxes(t), { part: part() }),
    capsule(sk.torsoPoint([0, -2.4, -0.6]), sk.torsoPoint([0, -2.4, 1.6]), 0.75, 0.55, IM.ochre, { part: part(), bands: [band(t.up, sk.torsoPoint([0, 0, 0]), 0.2, 0.6, IM.black), band(t.up, sk.torsoPoint([0, 0, 0]), 1.0, 1.4, IM.black)] }),
  ];
  if (!prod) return { prims };
  const [a, b] = worldSeg(sk, prod);
  prims.push(capsule(a, mixV(a, b, 0.4), 0.5, 0.45, IM.black, { part: part() }), line(mixV(a, b, 0.4), b, IM.gunLight), ellipsoid(b, [0.4, 0.4, 0.4], IM.arc, undefined, { noShadow: true }));
  return { prims, muzzle: b };
}

// ---------------------------------------------------------------- poses

export const STEPS = { walk: 6, fire: 4, idle: 6, die: 8 } as const;

/** Drawn facing for the non-directional sets: idle faces the viewer, deaths fall toward the lower right. */
export const IDLE_FACING = 4;
export const DIE_FACING = 4;
export const BLAST_FACING = 3;

export const HUMAN_ANIMS: RigAnim[] = [
  { name: 'stand', length: 1, fps: 0, loop: true, perFacing: true },
  { name: 'walk', length: STEPS.walk, fps: 10, loop: true, perFacing: true },
  { name: 'fire', length: STEPS.fire, fps: 10, loop: false, perFacing: true },
  { name: 'idle', length: STEPS.idle, fps: 6, loop: false, perFacing: false, facing: IDLE_FACING },
  { name: 'dieShot', length: STEPS.die, fps: 10, loop: false, perFacing: false, facing: DIE_FACING },
  { name: 'dieBlast', length: STEPS.die, fps: 10, loop: false, perFacing: false, facing: BLAST_FACING },
];

export const STAND_LEGS: { legL: LegPose; legR: LegPose } = {
  legL: { pitch: 0.02, knee: 0.06, out: 0.05 },
  legR: { pitch: 0.02, knee: 0.06, out: 0.05 },
};

export const HANG_L: ArmPose = { pitch: 0.08, out: 0.12, elbow: 0.15 };
export const HANG_R: ArmPose = { pitch: 0.08, out: 0.12, elbow: 0.15 };

/**
 * Knee fold for a leg at gait phase `p` (radians): zero through the stance
 * half (the foot planted and pushing back), rising after toe-off and
 * straight again before the heel strikes at the forward extreme.
 */
export function swingFold(p: number, amp: number): number {
  const q = Math.atan2(Math.sin(p), Math.cos(p)) + Math.PI / 12;
  const half = (5 * Math.PI) / 12;
  return Math.abs(q) < half ? amp * Math.cos((q / half) * (Math.PI / 2)) : 0;
}

/**
 * Walk legs for step s of n: each hip swings sinusoidally, half a cycle
 * apart, sampled half a step off the symmetric points so every frame is a
 * distinct pose. A leg folds its knee only while it swings forward, so the
 * planted foot always slides backward under the body: no moonwalk (a test
 * checks it).
 */
export function walkLegs(s: number, n: number = STEPS.walk, amp = 0.45, kneeAmp = 1.0): { legL: LegPose; legR: LegPose; phase: number } {
  const ph = ((s + 0.5) / n) * Math.PI * 2;
  const leg = (p: number): LegPose => ({ pitch: amp * Math.sin(p), knee: 0.04 + swingFold(p, kneeAmp), out: 0.04 });
  return { legL: leg(ph), legR: leg(ph + Math.PI), phase: ph };
}

/** Free arm swing opposite the legs. */
export function swingArms(phase: number, amp = 0.5): { armL: ArmPose; armR: ArmPose } {
  return {
    armL: { pitch: -amp * Math.sin(phase), out: 0.1, elbow: 0.25 + 0.2 * Math.max(0, -Math.sin(phase)) },
    armR: { pitch: amp * Math.sin(phase), out: 0.1, elbow: 0.25 + 0.2 * Math.max(0, Math.sin(phase)) },
  };
}

export const KNEEL: { legL: LegPose; legR: LegPose; bob: number } = {
  legL: { pitch: 1.3, knee: 1.35, out: 0.08 },
  legR: { pitch: -0.25, knee: 1.75, out: 0.05 },
  bob: 0,
};

export const CROUCH: { legL: LegPose; legR: LegPose } = {
  legL: { pitch: 0.95, knee: 1.75, out: 0.15 },
  legR: { pitch: 0.55, knee: 1.6, out: 0.12 },
};

function mixNum(a: number | undefined, b: number | undefined, t: number): number | undefined {
  if (a === undefined && b === undefined) return undefined;
  return (a ?? 0) + ((b ?? 0) - (a ?? 0)) * t;
}

function mixLeg(a: LegPose, b: LegPose, t: number): LegPose {
  return { pitch: mixNum(a.pitch, b.pitch, t)!, knee: mixNum(a.knee, b.knee, t)!, out: mixNum(a.out, b.out, t) };
}

function mixArm(a: ArmPose, b: ArmPose, t: number): ArmPose {
  if (a.reach && b.reach) return { reach: mixV(a.reach, b.reach, t), pole: a.pole && b.pole ? mixV(a.pole, b.pole, t) : (b.pole ?? a.pole) };
  if (a.reach || b.reach) return t < 0.5 ? a : b;
  return { pitch: mixNum(a.pitch, b.pitch, t), out: mixNum(a.out, b.out, t), elbow: mixNum(a.elbow, b.elbow, t) };
}

/** Linear blend of two poses (keyframe interpolation). */
export function mixPose(a: Pose, b: Pose, t: number): Pose {
  const keys = ['lean', 'roll', 'twist', 'headYaw', 'headPitch', 'bob', 'fall', 'fallRoll', 'spin', 'lift', 'settle'] as const;
  const out: Pose = { legL: mixLeg(a.legL, b.legL, t), legR: mixLeg(a.legR, b.legR, t), armL: mixArm(a.armL, b.armL, t), armR: mixArm(a.armR, b.armR, t), ground: t < 0.5 ? a.ground : b.ground };
  for (const k of keys) {
    const v = mixNum(a[k], b[k], t);
    if (v !== undefined) out[k] = v;
  }
  if (a.shift || b.shift) out.shift = [mixNum(a.shift?.[0], b.shift?.[0], t)!, mixNum(a.shift?.[1], b.shift?.[1], t)!];
  return out;
}

/** Shot death: hit and jerk back, knees buckle, crumple onto the right side. */
export function dieShotPose(s: number, base: Pose): Pose {
  const keys: Pose[] = [
    { ...base, lean: -0.3, headPitch: -0.45, armL: { pitch: 0.7, out: 0.6, elbow: 0.5 }, armR: { pitch: 0.5, out: 0.7, elbow: 0.4 } },
    { ...STAND_LEGS, lean: -0.2, headPitch: -0.3, bob: -0.6, legL: { pitch: 0.25, knee: 0.6 }, legR: { pitch: 0.15, knee: 0.55 }, armL: { pitch: 0.3, out: 0.8, elbow: 0.3 }, armR: { pitch: 0.2, out: 0.9, elbow: 0.2 } },
    { ...STAND_LEGS, lean: 0.25, bob: 0, legL: { pitch: 0.8, knee: 1.5 }, legR: { pitch: 0.65, knee: 1.45 }, armL: { pitch: 0.2, out: 0.5, elbow: 0.4 }, armR: { pitch: 0.1, out: 0.6, elbow: 0.3 } },
    { ...STAND_LEGS, lean: 0.5, fallRoll: 0.25, legL: { pitch: 1.0, knee: 1.9 }, legR: { pitch: 0.9, knee: 1.9 }, armL: { pitch: 0.4, out: 0.4, elbow: 0.6 }, armR: { pitch: 0.3, out: 0.7, elbow: 0.5 }, settle: 0.9 },
    { ...STAND_LEGS, lean: 0.55, fallRoll: 0.7, legL: { pitch: 1.1, knee: 1.9 }, legR: { pitch: 1.0, knee: 1.9 }, armL: { pitch: 0.6, out: 0.3, elbow: 0.8 }, armR: { pitch: 0.3, out: 1.0, elbow: 0.4 }, settle: 0.9 },
    { ...STAND_LEGS, lean: 0.5, fallRoll: 1.15, legL: { pitch: 1.1, knee: 1.8 }, legR: { pitch: 0.9, knee: 1.7 }, armL: { pitch: 0.8, out: 0.3, elbow: 0.9 }, armR: { pitch: 0.4, out: 1.3, elbow: 0.3 }, headPitch: 0.2, settle: 0.9 },
    { ...STAND_LEGS, lean: 0.45, fallRoll: 1.45, legL: { pitch: 1.0, knee: 1.6 }, legR: { pitch: 0.8, knee: 1.4 }, armL: { pitch: 1.0, out: 0.2, elbow: 0.9 }, armR: { pitch: 0.6, out: 1.5, elbow: 0.2 }, headPitch: 0.3, settle: 0.85 },
    { ...STAND_LEGS, lean: 0.45, fallRoll: 1.55, legL: { pitch: 1.0, knee: 1.55 }, legR: { pitch: 0.75, knee: 1.35 }, armL: { pitch: 1.05, out: 0.15, elbow: 0.85 }, armR: { pitch: 0.65, out: 1.55, elbow: 0.15 }, headPitch: 0.3, settle: 0.85 },
  ];
  return keys[Math.max(0, Math.min(keys.length - 1, s))]!;
}

/** Blast death: flung up and backward, landing on the back, limbs splayed. */
export function dieBlastPose(s: number, base: Pose): Pose {
  const splay = { legL: { pitch: 0.6, knee: 0.9, out: 0.5 }, legR: { pitch: -0.3, knee: 0.5, out: 0.6 }, armL: { pitch: 2.4, out: 0.9, elbow: 0.3 }, armR: { pitch: 2.0, out: 1.2, elbow: 0.5 } };
  const lying = { legL: { pitch: 0.35, knee: 0.7, out: 0.35 }, legR: { pitch: 0.1, knee: 0.35, out: 0.45 }, armL: { pitch: 1.2, out: 1.4, elbow: 0.3 }, armR: { pitch: 0.9, out: 1.5, elbow: 0.4 } };
  const heights = [0, 2.2, 4.0, 4.6, 3.6, 1.8, 0.9, 0.85];
  const falls = [0, 0.45, 0.95, 1.3, 1.55, 1.62, 1.57, 1.57];
  if (s === 0) return { ...base, lean: -0.35, headPitch: -0.5, armL: { pitch: 1.4, out: 1.0, elbow: 0.2 }, armR: { pitch: 1.2, out: 1.1, elbow: 0.2 } };
  const limbs = s >= 6 ? lying : s === 5 ? { ...lying, legL: splay.legL } : splay;
  return { ...limbs, lean: s >= 6 ? 0 : -0.25, headPitch: s >= 6 ? 0.2 : -0.4, fall: falls[s]!, spin: 0.06 * s, settle: heights[s]!, shift: [0, -0.5 * Math.min(s, 4)] };
}

/** Idle fidget at the south facing: glance left, glance right, then `adjust` (a hand to the headgear). */
export function idleOverlay(s: number): { headYaw: number; twist: number; adjust: boolean } {
  const yaw = [0, -0.55, -0.65, 0.6, 0.15, 0][s] ?? 0;
  const twist = [0, -0.12, -0.15, 0.12, 0, 0][s] ?? 0;
  return { headYaw: yaw, twist, adjust: s === 4 };
}
