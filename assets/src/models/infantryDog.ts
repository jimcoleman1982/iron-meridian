/**
 * The attack hound (card 604): a quadruped rig on the same ray-cast
 * primitives as the human mannequin. A lean short-coated working dog with
 * a dark saddle, upright ears and a house-colored harness band so the team
 * color reads at 1x. Original design.
 *
 * Model space as for the human figures: x east, y forward (north at
 * facing 0), z up. Anims: stand, walk (a 6-step trot with diagonal leg
 * pairs), fire (a 4-step lunge and bite), idle (6, drawn side-on at the
 * south-east facing, since a hound seen head-on is a thin bar: head turns
 * and a tail wag), dieShot (8, east facing) and dieBlast (8). Hounds never go
 * prone, so there is no prone set.
 */
import { capsule, ellipsoid, recolorPrims, type InfantrySpec, type Material, type RigAnim, type RigFigure, type RigPrim, type Vec3 } from '../../../tools/render';
import { BLAST_FACING, IM, STEPS, charred, swingFold } from './infantryKit';

const COAT: Material = { ramp: 'dirt', lo: 4, hi: 12, outline: 1 };
const SADDLE: Material = { ramp: 'smoke', lo: 1, hi: 6, outline: 0 };
const PAW: Material = { ramp: 'smoke', lo: 1, hi: 4, outline: 0 };
const MASK: Material = { ramp: 'dirt', lo: 1, hi: 5, outline: 0 };

export const DOG_ANIMS: RigAnim[] = [
  { name: 'stand', length: 1, fps: 0, loop: true, perFacing: true },
  { name: 'walk', length: STEPS.walk, fps: 12, loop: true, perFacing: true },
  { name: 'fire', length: STEPS.fire, fps: 10, loop: false, perFacing: true },
  { name: 'idle', length: STEPS.idle, fps: 6, loop: false, perFacing: false, facing: 3 },
  { name: 'dieShot', length: STEPS.die, fps: 10, loop: false, perFacing: false, facing: 2 },
  { name: 'dieBlast', length: STEPS.die, fps: 10, loop: false, perFacing: false, facing: BLAST_FACING },
];

/** Leg swing (pitch forward) and joint bend, front left, front right, rear left, rear right. */
type Legs = [[number, number], [number, number], [number, number], [number, number]];

export interface DogPose {
  legs: Legs;
  /** Nose-down pitch of the body about its middle. */
  bodyPitch?: number;
  headPitch?: number;
  headYaw?: number;
  /** Tail swing to the right and lift. */
  tailYaw?: number;
  tailLift?: number;
  /** Open jaw angle. */
  jaw?: number;
  /** Forward lunge of the whole body. */
  lunge?: number;
  /** Whole-body roll (positive onto the right side), backward tumble, clockwise spin. */
  fallRoll?: number;
  fall?: number;
  spin?: number;
  /** Lowest joint height after the whole-body motion (defaults to standing on the paws). */
  settle?: number;
}

const UPPER = 3.4;
const LOWER = 3.4;
const SHOULDER: Vec3 = [0, 3.8, 7.4];
const HIP: Vec3 = [0, -4.2, 7.4];

function rx(v: Vec3, a: number): Vec3 {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [v[0], v[1] * c - v[2] * s, v[1] * s + v[2] * c];
}
function ry(v: Vec3, a: number): Vec3 {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [v[0] * c + v[2] * s, v[1], -v[0] * s + v[2] * c];
}
function rz(v: Vec3, a: number): Vec3 {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [v[0] * c - v[1] * s, v[0] * s + v[1] * c, v[2]];
}
function add(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}
function mul(a: Vec3, k: number): Vec3 {
  return [a[0] * k, a[1] * k, a[2] * k];
}

/** Builds the hound's primitives for a pose (model space, facing north). */
export function dogFigure(p: DogPose): RigPrim[] {
  const bp = p.bodyPitch ?? 0;
  const mid: Vec3 = [0, -0.2, 7.0];
  const body = (v: Vec3): Vec3 => add(rx(add(v, mul(mid, -1)), -bp), mid);
  const down: Vec3 = [0, 0, -1];
  const legPts = (i: number): [Vec3, Vec3, Vec3] => {
    const front = i < 2;
    const side = i % 2 === 0 ? -1 : 1;
    const top = body(add(front ? SHOULDER : HIP, [side * 1.05, 0, -0.6]));
    const [swing, bend] = p.legs[i]!;
    // Front legs fold the paw back; rear legs carry the hock behind the knee.
    const upperDir = rx(down, front ? swing : swing + 0.35);
    const lowerDir = rx(down, front ? swing - bend : swing + 0.35 - bend - 0.6);
    const knee = add(top, mul(upperDir, UPPER));
    const paw = add(knee, mul(lowerDir, LOWER));
    return [top, knee, paw];
  };
  const legs = [0, 1, 2, 3].map(legPts);
  const lowest = Math.min(...legs.map((l) => l[2][2]));
  let lift = 0.6 - lowest;

  const chest = body(add(SHOULDER, [0, -0.3, 0.3]));
  const rump = body(add(HIP, [0, 0.4, 0.2]));
  const neckBase = body(add(SHOULDER, [0, 0.9, 1.3]));
  const hp = p.headPitch ?? 0;
  const hy = p.headYaw ?? 0;
  const head = (v: Vec3): Vec3 => add(neckBase, rz(rx(v, -hp), -hy));
  const skull = head([0, 2.0, 2.4]);
  const snoutA = head([0, 2.9, 2.2]);
  const snoutB = head([0, 4.7, 1.6]);
  const jaw = p.jaw ?? 0;
  const jawB = head(add([0, 2.9, 1.7], rx([0, 1.6, 0], -jaw)));
  const tailBase = body(add(HIP, [0, -1.4, 1.2]));
  const tailTip = add(tailBase, rz(rx([0, -2.6, 0], p.tailLift ?? 0.55), -(p.tailYaw ?? 0)));

  const prims: RigPrim[] = [
    capsule(rump, chest, 2.0, 2.4, COAT, { part: 1, bands: [{ axis: rx([0, 1, 0], -bp), origin: chest, min: -1.5, max: -0.4, mat: IM.vest }] }),
    ellipsoid(body([0, -0.6, 9.3]), [1.4, 4.0, 0.9], SADDLE, undefined, { part: 1 }),
    capsule(neckBase, skull, 1.35, 1.15, COAT, { part: 2 }),
    ellipsoid(skull, [1.7, 1.8, 1.5], COAT, undefined, { part: 2 }),
    capsule(snoutA, snoutB, 1.0, 0.7, MASK, { part: 2 }),
    ellipsoid(snoutB, [0.42, 0.42, 0.42], PAW, undefined, { part: 2 }),
    ellipsoid(head([-0.95, 1.6, 3.8]), [0.5, 0.4, 0.95], SADDLE, undefined, { part: 2 }),
    ellipsoid(head([0.95, 1.6, 3.8]), [0.5, 0.4, 0.95], SADDLE, undefined, { part: 2 }),
    capsule(tailBase, tailTip, 0.55, 0.3, COAT, { part: 3 }),
  ];
  if (jaw > 0.05) prims.push(capsule(head([0, 2.9, 1.7]), jawB, 0.5, 0.4, COAT, { part: 2 }));
  legs.forEach(([top, knee, paw], i) => {
    prims.push(capsule(top, knee, i < 2 ? 1.0 : 1.2, 0.72, COAT, { part: 10 + i }));
    prims.push(capsule(knee, paw, 0.65, 0.55, COAT, { part: 20 + i }));
    prims.push(ellipsoid(add(paw, [0, 0.3, 0]), [0.55, 0.7, 0.45], PAW, undefined, { part: 20 + i }));
  });

  // Whole-body motion about the ground point under the body.
  const roll = p.fallRoll ?? 0;
  const fall = p.fall ?? 0;
  const spin = p.spin ?? 0;
  const lunge = p.lunge ?? 0;
  const root = (v: Vec3): Vec3 => rz(rx(ry(v, roll), fall), -spin);
  if (p.settle !== undefined) {
    const joints = [chest, rump, skull, tailBase, ...legs.flat()];
    const low = Math.min(...joints.map((j) => root(add(j, [0, 0, lift]))[2]));
    lift += p.settle - low;
  }
  const place = (v: Vec3): Vec3 => add(root(v), [0, lunge - 0.4, 0]);
  const moved = prims.map((pr) => {
    const up = (v: Vec3): Vec3 => place(add(v, [0, 0, lift]));
    const turn = (v: Vec3): Vec3 => root(v);
    switch (pr.kind) {
      case 'capsule':
      case 'rod':
        return { ...pr, a: up(pr.a), b: up(pr.b), ...(pr.bands ? { bands: pr.bands.map((b) => ({ ...b, axis: turn(b.axis), origin: up(b.origin) })) } : {}) };
      case 'ellipsoid':
      case 'obox':
        return { ...pr, c: up(pr.c), axes: [turn(pr.axes[0]), turn(pr.axes[1]), turn(pr.axes[2])] as [Vec3, Vec3, Vec3] };
    }
  });
  return moved;
}

const STAND: DogPose = {
  legs: [
    [0.08, 0.05],
    [0.04, 0.05],
    [-0.05, 0.05],
    [-0.02, 0.05],
  ],
  tailLift: 0.5,
};

/** Trot: diagonal pairs (front left with rear right) swing together; a swinging leg folds to clear the ground. */
export function trot(s: number, n: number = STEPS.walk): DogPose {
  const ph = ((s + 0.5) / n) * Math.PI * 2;
  const leg = (q: number): [number, number] => [0.42 * Math.sin(q), 0.08 + swingFold(q, 0.9)];
  return { legs: [leg(ph), leg(ph + Math.PI), leg(ph + Math.PI), leg(ph)], tailLift: 0.45, tailYaw: 0.15 * Math.sin(ph), headPitch: 0.05 };
}

function dogPose(anim: string, s: number): DogPose {
  switch (anim) {
    case 'stand':
      return STAND;
    case 'walk':
      return trot(s);
    case 'fire': {
      const keys: DogPose[] = [
        { legs: [[0.2, 0.5], [0.15, 0.5], [0.6, 1.3], [0.55, 1.3]], bodyPitch: 0.12, headPitch: 0.15, lunge: -0.8, tailLift: 0.2 },
        { legs: [[0.9, 0.1], [0.8, 0.15], [-0.6, 0.2], [-0.5, 0.25]], bodyPitch: -0.12, headPitch: -0.1, jaw: 0.7, lunge: 1.5, tailLift: 0.7 },
        { legs: [[0.55, 0.3], [0.5, 0.3], [-0.3, 0.3], [-0.25, 0.3]], bodyPitch: 0.15, headPitch: 0.45, jaw: 0.15, lunge: 1.3, tailLift: 0.6 },
        { legs: [[0.2, 0.2], [0.15, 0.2], [-0.1, 0.2], [-0.05, 0.2]], bodyPitch: 0.05, headPitch: 0.1, lunge: 0.6, tailLift: 0.5 },
      ];
      return keys[s]!;
    }
    case 'idle': {
      const yaw = [0, -0.6, -0.6, 0.55, 0.3, 0][s]!;
      const wag = [0, 0.6, -0.6, 0.6, -0.6, 0][s]!;
      return { ...STAND, headYaw: yaw, headPitch: s === 4 ? -0.35 : 0, tailYaw: wag, tailLift: 0.75 };
    }
    case 'dieShot': {
      const roll = [0, 0.15, 0.45, 0.85, 1.2, 1.45, 1.55, 1.57][s]!;
      const buckle = Math.min(1, s / 4);
      return {
        legs: [
          [0.3 * buckle, 0.4 + 1.2 * buckle],
          [0.2 * buckle, 0.3 + 1.0 * buckle],
          [0.5 * buckle, 0.4 + 1.1 * buckle],
          [0.4 * buckle, 0.3 + 0.9 * buckle],
        ],
        bodyPitch: s === 0 ? -0.2 : 0.1,
        headPitch: s === 0 ? -0.4 : 0.2 + 0.1 * s,
        tailLift: 0.3 - 0.1 * s,
        fallRoll: -roll,
        settle: s === 0 ? undefined : 0.7,
      };
    }
    case 'dieBlast': {
      const heights = [0, 2, 3.6, 4, 3.2, 1.6, 0.75, 0.7];
      const falls = [0, 0.3, 0.6, 0.8, 0.9, 0.95, 0.9, 0.9];
      return {
        legs: [
          [0.9, 0.3],
          [0.6, 0.5],
          [-0.7, 0.2],
          [-0.4, 0.4],
        ],
        headPitch: -0.4,
        jaw: 0.4,
        tailLift: 0.9,
        fallRoll: s === 0 ? 0 : 0.9 + 0.08 * s,
        fall: falls[s]!,
        spin: 0.15 * s,
        settle: s === 0 ? undefined : heights[s]!,
      };
    }
    default:
      throw new Error(`unknown hound anim ${anim}`);
  }
}

function dogFigureFor(anim: string, step: number): RigFigure {
  let prims = dogFigure(dogPose(anim, step));
  if (anim === 'dieBlast' && step >= 1) prims = recolorPrims(prims, charred);
  return { prims };
}

export function dogSpec(sheet: string, canvas: [number, number], pivot: [number, number]): InfantrySpec {
  return { id: 'shared.attack_dog', sheet, canvas, pivot, facings: 8, anims: DOG_ANIMS, figure: dogFigureFor, shadowScale: 0.5 };
}
