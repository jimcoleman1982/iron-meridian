/**
 * Infantry archetypes (card 604): eleven posed mannequins, one per infantry
 * id in `src/content/units.json`, registered as `shared.<id>.body` (both
 * factions share the body; the house remap on the vest and headgear band
 * carries the team color).
 *
 * Each archetype is a dress (`infantryKit.ts`), a carry style that places
 * the hands and the hand-held prop per anim, and the gear worn on the body.
 * Anims (research/11 section 1.2 targets): stand 1, walk 6, fire 4 per
 * facing at 8 facings; idle 6 at the south facing; dieShot 8 and dieBlast 8
 * at one facing. Prone is left out (research/11 cuts it from v1). The silhouettes
 * are meant to separate at 1x: rifle line ahead of the body, rocket tube
 * over the shoulder with a pack, hard hat and toolbox, white helmet and bag,
 * tanks and hood, soft cap and pouches, hat and long coat, loot sack,
 * beret and bare arms, peaked cap; the hound is a quadruped.
 *
 * All designs are original, drawn from the archetype descriptions only.
 */
import {
  assignSheets,
  infantrySprites,
  line,
  poseSkeleton,
  recolorPrims,
  type ArmPose,
  type InfantrySpec,
  type PixelOverride,
  type Pose,
  type RigFigure,
  type RigPrim,
  type Skeleton,
  type Vec3,
} from '../../../tools/render';
import type { SpriteSource } from '../../../tools/pack';
import {
  CROUCH,
  DIMS,
  DIMS_BIG,
  HANG_L,
  HANG_R,
  HUMAN_ANIMS,
  IM,
  KNEEL,
  STAND_LEGS,
  binoculars,
  charred,
  dieBlastPose,
  dieShotPose,
  flameTanks,
  grenade,
  grenadePouches,
  idleOverlay,
  lootSack,
  mannequin,
  medkit,
  pistol,
  rifle,
  rocketPack,
  satchel,
  segPoint,
  swingArms,
  toolbox,
  tube,
  walkLegs,
  wand,
  type Dress,
  type Held,
  type Seg,
} from './infantryKit';
import { dogSpec } from './infantryDog';

export const INFANTRY_CANVAS: [number, number] = [48, 44];
export const INFANTRY_PIVOT: [number, number] = [22, 32];
export const INFANTRY_SHEET = 'inf';

/** What a carry style contributes to one frame. */
interface StyleFrame {
  pose: Partial<Pose>;
  held?(sk: Skeleton): Held;
}

interface Style {
  stand(): StyleFrame;
  walk(phase: number): StyleFrame;
  fire(step: number): StyleFrame;
  /** Hand that reaches up to the headgear in the idle fidget, if any is free. */
  adjust: 'L' | 'R' | null;
  /** Weapon lying on the ground after a death (model space, drawn from the fourth step). */
  dropped?(): RigPrim[];
}

const NO_HELD: Held = { prims: [] };

/** Reach targets for both hands at fractions along a torso-space segment, with an offset each. */
function gripArms(seg: Seg, tR: number, tL: number, offR: Vec3 = [0, 0, 0], offL: Vec3 = [0, 0, 0]): { armL: ArmPose; armR: ArmPose } {
  const r = segPoint(seg, tR);
  const l = segPoint(seg, tL);
  return {
    armR: { reach: [r[0] + offR[0], r[1] + offR[1], r[2] + offR[2]], pole: [1, -0.5, -1] },
    armL: { reach: [l[0] + offL[0], l[1] + offL[1], l[2] + offL[2]], pole: [-1, -0.2, -1] },
  };
}

function shiftSeg(s: Seg, back: number, up: number): Seg {
  return [
    [s[0][0], s[0][1] - back, s[0][2] + up * 0.3],
    [s[1][0], s[1][1] - back, s[1][2] + up],
  ];
}

const FIRE_LEGS = { legL: { pitch: 0.24, knee: 0.14, out: 0.06 }, legR: { pitch: -0.2, knee: 0.1, out: 0.08 } };
const RECOIL = [0, 0.75, 0.35, 0];

function droppedLong(mat: 'rifle' | 'tube'): () => RigPrim[] {
  return () =>
    mat === 'rifle'
      ? [line([-4.5, 5, 0.6], [3, 7.5, 0.6], IM.gun), line([-4.5, 5.5, 0.6], [-1.5, 6.5, 0.6], IM.wood)]
      : [line([-5, 5.5, 0.8], [3.5, 8, 0.8], IM.olive), line([-5, 6, 0.8], [3.5, 8.5, 0.8], IM.oliveDark)];
}

// ---------------------------------------------------------------- carry styles

const RIFLE_PORT: Seg = [
  [1.7, 1.5, -5.4],
  [-2.4, 2.6, 3.6],
];
const RIFLE_AIM: Seg = [
  [1.15, 0.9, -0.4],
  [0.5, 9.2, 0.1],
];

const rifleStyle: Style = {
  stand: () => ({ pose: gripArms(RIFLE_PORT, 0.18, 0.5), held: (sk) => rifle(sk, RIFLE_PORT) }),
  walk: () => ({ pose: gripArms(RIFLE_PORT, 0.18, 0.5), held: (sk) => rifle(sk, RIFLE_PORT) }),
  fire: (s) => {
    const seg = shiftSeg(RIFLE_AIM, RECOIL[s]!, RECOIL[s]! * 0.6);
    return { pose: { ...FIRE_LEGS, ...gripArms(seg, 0.17, 0.55), lean: 0.1 - RECOIL[s]! * 0.08 }, held: (sk) => rifle(sk, seg) };
  },
  adjust: 'L',
  dropped: droppedLong('rifle'),
};

const TUBE_CARRY: Seg = [
  [2.9, 1.7, -3.2],
  [2.9, -0.9, 7.8],
];
const TUBE_AIM: Seg = [
  [2.0, -4.1, 1.05],
  [2.0, 4.6, 1.2],
];

function tubeGrips(seg: Seg): { armL: ArmPose; armR: ArmPose } {
  return gripArms(seg, 0.5, 0.8, [-0.35, 0, -1.1], [-0.7, 0, -0.95]);
}

/** Right hand on the slung tube, just above the rear end. */
const slungGrip: ArmPose = (() => {
  const p = segPoint(TUBE_CARRY, 0.22);
  return { reach: [p[0] - 1.1, p[1] + 0.2, p[2]], pole: [1, -0.5, -1] };
})();

const tubeStyle: Style = {
  stand: () => ({ pose: { armL: HANG_L, armR: slungGrip }, held: (sk) => tube(sk, TUBE_CARRY) }),
  walk: (ph) => ({ pose: { armL: swingArms(ph).armL, armR: slungGrip }, held: (sk) => tube(sk, TUBE_CARRY) }),
  fire: (s) => {
    const seg = shiftSeg(TUBE_AIM, RECOIL[s]! * 0.8, RECOIL[s]! * 0.5);
    return { pose: { ...KNEEL, ...tubeGrips(seg), lean: 0.12 }, held: (sk) => tube(sk, seg) };
  },
  adjust: null,
  dropped: droppedLong('tube'),
};

function pistolIn(hand: 0 | 1, fwd: number, down: number): (sk: Skeleton) => Held {
  return (sk) => {
    const t = sk.torsoFrame;
    return pistol(sk.hand[hand], [t.fwd[0] * fwd - t.up[0] * down, t.fwd[1] * fwd - t.up[1] * down, t.fwd[2] * fwd - t.up[2] * down]);
  };
}

const pistolStyle: Style = {
  stand: () => ({ pose: { armL: HANG_L, armR: { pitch: 0.4, out: 0.1, elbow: 0.5 } }, held: pistolIn(1, 0.7, 0.7) }),
  walk: (ph) => {
    const sw = swingArms(ph, 0.45);
    return { pose: { armL: sw.armL, armR: { pitch: 0.45 + 0.15 * Math.sin(ph), out: 0.1, elbow: 0.55 } }, held: pistolIn(1, 0.75, 0.65) };
  },
  fire: (s) => {
    const r = RECOIL[s]!;
    return {
      pose: { ...FIRE_LEGS, armR: { reach: [0.85, 7.5 - r, -0.4 + r * 0.8], pole: [1, -0.3, -1] }, armL: { reach: [0.2, 6.5 - r, -0.9 + r * 0.6], pole: [-1, -0.3, -1] }, lean: 0.06 },
      held: pistolIn(1, 1, -r * 0.5),
    };
  },
  adjust: 'L',
};

const WAND_CARRY: Seg = [
  [1.35, 1.2, -5.0],
  [0.35, 6.9, -3.7],
];
const WAND_AIM: Seg = [
  [1.3, 1.5, -4.3],
  [0.45, 7.7, -3.3],
];

const wandStyle: Style = {
  stand: () => ({ pose: gripArms(WAND_CARRY, 0.14, 0.55), held: (sk) => wand(sk, WAND_CARRY, false) }),
  walk: () => ({ pose: gripArms(WAND_CARRY, 0.14, 0.55), held: (sk) => wand(sk, WAND_CARRY, false) }),
  fire: (s) => {
    const jit = [0, 0.25, -0.2, 0.1][s]!;
    const seg: Seg = [WAND_AIM[0], [WAND_AIM[1][0] + jit, WAND_AIM[1][1], WAND_AIM[1][2] + jit * 0.5]];
    return { pose: { ...FIRE_LEGS, ...gripArms(seg, 0.14, 0.55), lean: 0.12 }, held: (sk) => wand(sk, seg, true) };
  },
  adjust: null,
};

const GRENADE_HOLD: Vec3 = [3.0, 0.9, 1.4];
const throwStyle: Style = {
  stand: () => ({ pose: { armL: HANG_L, armR: { reach: GRENADE_HOLD, pole: [1, -0.3, -1] } }, held: (sk) => ({ prims: [grenade(sk.hand[1])] }) }),
  walk: (ph) => ({ pose: { armL: swingArms(ph).armL, armR: { reach: GRENADE_HOLD, pole: [1, -0.3, -1] } }, held: (sk) => ({ prims: [grenade(sk.hand[1])] }) }),
  fire: (s) => {
    const keys: { reach: Vec3; lean: number; twist: number }[] = [
      { reach: [2.6, -3.0, 1.4], lean: -0.15, twist: 0.4 },
      { reach: [1.8, 0.3, 3.9], lean: -0.05, twist: 0.15 },
      { reach: [1.0, 5.6, 0.3], lean: 0.3, twist: -0.25 },
      { reach: [0.5, 4.0, -3.6], lean: 0.22, twist: -0.15 },
    ];
    const k = keys[s]!;
    return {
      pose: { ...FIRE_LEGS, lean: k.lean, twist: k.twist, armR: { reach: k.reach, pole: [1, -1, 0] }, armL: { reach: [-1.2, 3.8, -1.8], pole: [-1, 0, -1] } },
      held: (sk) => (s < 2 ? { prims: [grenade(sk.hand[1])], muzzle: sk.hand[1] } : NO_HELD),
    };
  },
  adjust: 'L',
};

const toolStyle: Style = {
  stand: () => ({ pose: { armL: HANG_L, armR: { pitch: 0.04, out: 0.2, elbow: 0.08 } }, held: (sk) => ({ prims: toolbox(sk, sk.hand[1]) }) }),
  walk: (ph) => {
    const sw = swingArms(ph, 0.45);
    return { pose: { armL: sw.armL, armR: { pitch: 0.2 * Math.sin(ph), out: 0.2, elbow: 0.1 } }, held: (sk) => ({ prims: toolbox(sk, sk.hand[1]) }) };
  },
  fire: (s) => {
    const sw = [0, 0.8, 0.2, 0.9][s]!;
    return {
      pose: { ...CROUCH, lean: 0.55, armR: { reach: [0.9, 4.5, -6.4 + sw * 0.6], pole: [1, -0.4, -1] }, armL: { reach: [-0.5, 4.3, -6.8], pole: [-1, -0.4, -1] } },
      held: (sk) => {
        const h = sk.hand[1];
        const tip: Vec3 = [h[0] + 0.6 - sw, h[1] + 1.4, h[2] - 0.4];
        return { prims: [...toolbox(sk, null, [3.4, 1.8, 0.95]), line(h, tip, IM.gunLight)] };
      },
    };
  },
  adjust: 'L',
};

const kitStyle: Style = {
  stand: () => ({ pose: { armR: HANG_R, armL: { pitch: 0.04, out: 0.2, elbow: 0.08 } }, held: (sk) => ({ prims: medkit(sk, sk.hand[0]) }) }),
  walk: (ph) => {
    const sw = swingArms(ph, 0.45);
    return { pose: { armR: sw.armR, armL: { pitch: -0.2 * Math.sin(ph), out: 0.2, elbow: 0.1 } }, held: (sk) => ({ prims: medkit(sk, sk.hand[0]) }) };
  },
  fire: (s) => {
    const sw = [0, 0.7, 0.2, 0.6][s]!;
    return {
      pose: { ...KNEEL, lean: 0.45, armR: { reach: [0.7, 4.6, -6.0 + sw], pole: [1, -0.4, -1] }, armL: { reach: [-0.6, 4.4 + sw * 0.4, -6.2], pole: [-1, -0.4, -1] } },
      held: (sk) => ({ prims: medkit(sk, null, [-3.0, 3.2, 1.0]) }),
    };
  },
  adjust: 'R',
};

const spyStyle: Style = {
  stand: () => ({ pose: { armL: { reach: [-1.75, 0.9, -6.3], pole: [-1, -0.6, 0] }, armR: { reach: [1.75, 0.9, -6.3], pole: [1, -0.6, 0] } } }),
  walk: (ph) => ({ pose: swingArms(ph, 0.32) }),
  fire: (s) => ({
    pose: { armL: { reach: [-0.8, 2.1, 2.7], pole: [-1, 0, -1] }, armR: { reach: [0.8, 2.1, 2.7], pole: [1, 0, -1] }, headPitch: -0.12, headYaw: [0, 0.12, 0.2, 0.1][s]!, twist: [0, 0.06, 0.1, 0.05][s]! },
  }),
  adjust: 'R',
};

const thiefStyle: Style = {
  stand: () => ({ pose: { legL: { pitch: 0.2, knee: 0.4, out: 0.1 }, legR: { pitch: 0.12, knee: 0.38, out: 0.1 }, lean: 0.28, armL: { pitch: 0.6, out: 0.18, elbow: 0.8 }, armR: { pitch: 0.55, out: 0.18, elbow: 0.85 } } }),
  walk: (ph) => {
    const sw = swingArms(ph, 0.35);
    return { pose: { lean: 0.32, bob: -0.6, armL: { ...sw.armL, pitch: (sw.armL.pitch ?? 0) + 0.4, elbow: 0.8 }, armR: { ...sw.armR, pitch: (sw.armR.pitch ?? 0) + 0.4, elbow: 0.8 } } };
  },
  fire: (s) => {
    const r = [0, 1.2, 0.6, 0][s]!;
    return { pose: { ...CROUCH, lean: 0.5, armR: { reach: [0.9, 5.2 + r, -6.2], pole: [1, -0.4, -1] }, armL: { reach: [-0.7, 4.4, -5.6], pole: [-1, -0.4, -1] } } };
  },
  adjust: null,
};

// ---------------------------------------------------------------- archetypes

interface Archetype {
  id: string;
  dress: Dress;
  style: Style;
  /** Worn on the body in every frame (packs, tanks, pouches, sacks). */
  gear?(sk: Skeleton, anim: string): RigPrim[];
  overrides?: PixelOverride[];
  /** Armed: the fire anim's first step gives the barrel tip. */
  armed: boolean;
}

/**
 * Hand pixel overrides. The helmet brim leaves a two-row face at the south
 * facing that renders as a smear of skin and vest; this patch paints two
 * eye pixels under the brim and a lit chin, for the standing frame and the
 * idle frames that face the viewer squarely.
 */
const FACE_KEY: Record<string, [string, number]> = { e: ['skin', 0], s: ['skin', 5] };
const HELMET_FACE: PixelOverride[] = [
  { anim: 'stand', facing: 4, at: [-1, -14], rows: ['ee', 'ss'], key: FACE_KEY },
  { anim: 'idle', step: 0, at: [-1, -14], rows: ['ee', 'ss'], key: FACE_KEY },
  { anim: 'idle', step: 5, at: [-1, -14], rows: ['ee', 'ss'], key: FACE_KEY },
];

const SOLDIER: Dress = { dims: DIMS, trousers: IM.khaki, sleeves: IM.khaki, vest: IM.vest, boots: IM.boot, skin: IM.skin, head: 'helmet' };

const ARCHETYPES: Archetype[] = [
  { id: 'rifle_infantry', dress: SOLDIER, style: rifleStyle, armed: true, overrides: HELMET_FACE },
  { id: 'rocket_infantry', dress: SOLDIER, style: tubeStyle, gear: (sk) => rocketPack(sk), armed: true, overrides: HELMET_FACE },
  { id: 'grenadier', dress: { ...SOLDIER, head: 'cap', sleeves: IM.olive, trousers: IM.olive }, style: throwStyle, gear: (sk) => grenadePouches(sk), armed: true },
  { id: 'flamethrower_infantry', dress: { ...SOLDIER, head: 'hood', sleeves: IM.greyDark, trousers: IM.greyDark, gloves: IM.black }, style: wandStyle, gear: (sk) => flameTanks(sk), armed: true },
  { id: 'engineer', dress: { ...SOLDIER, head: 'hardhat', sleeves: IM.grey, trousers: IM.grey }, style: toolStyle, armed: false },
  { id: 'medic', dress: { ...SOLDIER, head: 'medicHelmet' }, style: kitStyle, armed: false, overrides: HELMET_FACE },
  { id: 'spy', dress: { ...SOLDIER, head: 'fedora', sleeves: IM.trench, trousers: IM.greyDark, coat: IM.trench, vest: IM.trench, scarf: IM.vest }, style: spyStyle, gear: (sk, anim) => binoculars(sk, anim === 'fire'), armed: false },
  { id: 'thief', dress: { ...SOLDIER, head: 'beanie', sleeves: IM.black, trousers: IM.black, vest: IM.vestDark, boots: IM.boot, gloves: IM.black, girth: 1.5 }, style: thiefStyle, gear: (sk) => lootSack(sk), armed: false },
  {
    id: 'commando',
    dress: { ...SOLDIER, dims: DIMS_BIG, head: 'beret', sleeves: IM.skin, trousers: IM.oliveDark, vest: IM.vest, strap: IM.belt, girth: 1.75 },
    style: pistolStyle,
    gear: (sk) => satchel(sk),
    armed: true,
  },
  { id: 'field_marshal', dress: { ...SOLDIER, dims: DIMS_BIG, head: 'peaked', sleeves: IM.khaki, trousers: IM.khakiDark, girth: 1.75, belt: IM.black }, style: pistolStyle, armed: true },
];

function figureFor(a: Archetype, anim: string, step: number): RigFigure {
  const st = a.style;
  let frame: StyleFrame;
  let pose: Pose;
  const standFrame = st.stand();
  const standPose: Pose = { ...STAND_LEGS, armL: HANG_L, armR: HANG_R, ...standFrame.pose };
  switch (anim) {
    case 'stand':
      frame = standFrame;
      pose = standPose;
      break;
    case 'walk': {
      const w = walkLegs(step);
      frame = st.walk(w.phase);
      pose = { ...swingArms(w.phase), legL: w.legL, legR: w.legR, lean: 0.06, ...frame.pose };
      if (frame.pose.legL === undefined) {
        pose.legL = w.legL;
        pose.legR = w.legR;
      }
      break;
    }
    case 'fire':
      frame = st.fire(step);
      pose = { ...standPose, ...frame.pose };
      break;
    case 'idle': {
      const o = idleOverlay(step);
      frame = standFrame;
      pose = { ...standPose, headYaw: o.headYaw, twist: o.twist };
      if (o.adjust && st.adjust === 'L') pose.armL = { reach: [-0.7, 1.6, 4.2], pole: [-1, -0.2, 0] };
      if (o.adjust && st.adjust === 'R') pose.armR = { reach: [0.7, 1.6, 4.2], pole: [1, -0.2, 0] };
      break;
    }
    case 'dieShot':
      frame = { pose: {} };
      pose = dieShotPose(step, standPose);
      break;
    case 'dieBlast':
      frame = { pose: {} };
      pose = dieBlastPose(step, standPose);
      break;
    default:
      throw new Error(`unknown infantry anim ${anim}`);
  }
  const sk = poseSkeleton(a.dress.dims, pose);
  let prims = mannequin(sk, a.dress);
  if (a.gear) prims.push(...a.gear(sk, anim));
  const held = frame.held?.(sk);
  if (held) prims.push(...held.prims);
  const dying = anim === 'dieShot' || anim === 'dieBlast';
  if (dying && step >= 3 && st.dropped) prims.push(...st.dropped());
  if (anim === 'dieBlast' && step >= 1) prims = recolorPrims(prims, charred);
  return { prims, muzzle: held?.muzzle };
}

function specFor(a: Archetype): InfantrySpec {
  return {
    id: `shared.${a.id}`,
    sheet: INFANTRY_SHEET,
    canvas: INFANTRY_CANVAS,
    pivot: INFANTRY_PIVOT,
    facings: 8,
    anims: HUMAN_ANIMS,
    figure: (anim, step) => figureFor(a, anim, step),
    tipFrom: a.armed ? { anim: 'fire', step: 0 } : undefined,
    overrides: a.overrides,
    shadowScale: 0.5,
  };
}

/** Every infantry archetype spec: ten human archetypes and the hound. */
export function infantrySpecs(): InfantrySpec[] {
  return [...ARCHETYPES.map(specFor), dogSpec(INFANTRY_SHEET, INFANTRY_CANVAS, INFANTRY_PIVOT)];
}

let cache: { sprites: SpriteSource[]; clipped: Record<string, number> } | null = null;

function build(): { sprites: SpriteSource[]; clipped: Record<string, number> } {
  const sprites: SpriteSource[] = [];
  const clipped: Record<string, number> = {};
  for (const spec of infantrySpecs()) {
    const set = infantrySprites(spec);
    for (const s of set.sprites) {
      if (set.clipped > 0) clipped[s.id] = set.clipped;
      sprites.push(s);
    }
  }
  assignSheets(sprites, INFANTRY_SHEET);
  return { sprites, clipped };
}

/** All infantry body sprites, rendered once per process. */
export function infantrySpriteSources(): SpriteSource[] {
  cache ??= build();
  return cache.sprites;
}

/** Body pixels that fell outside the canvas, per sprite (empty when every frame fits). */
export function infantryClipping(): Record<string, number> {
  cache ??= build();
  return cache.clipped;
}
