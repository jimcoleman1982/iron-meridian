/**
 * Projectile sprites (card 605). Ids are `proj.<projectile id>` for every
 * id in src/content/projectiles.json that is drawn, plus `proj.arc_bolt`
 * (a bolt segment texture; the arc weapon itself is instant) and
 * `proj.nuke_missile` (the support power). Sheet group `proj`. The pivot
 * is the projectile's position (its center; for the parachute bomb, the
 * point where the parachute lines meet).
 *
 * Directional projectiles carry 32 facings (0 north, clockwise; convert a
 * 0..255 facing with `facingIndex(f, 32)`):
 * - rockets and missiles: anim `idle`, 2 exhaust flicker steps per facing;
 * - torpedo: `idle`, 1 step per facing, drawn half under water with a wake;
 * - nuke missile: `idle` (no flame) and `flame` (2 steps), per facing.
 * The rest are not directional: shells are dots, the grenade tumbles
 * (4), the fireball flickers (4), the bomb sways (4), the depth charge is
 * one frame, the bolt segment has 3 jitter frames.
 *
 * `PROJECTILE_FALLBACKS` names the projectile ids that get no sprite and
 * why, so every content id is accounted for.
 */
import type { AnimDef } from '../../../src/render/atlasData';
import type { IndexedFrame, SpriteSource } from '../../../tools/pack';
import {
  FIRE,
  IndexedCanvas,
  UI,
  blobField,
  clamp01,
  facingVector,
  outline,
  paintRotated,
  ramp,
  renderField,
  shadeIndex,
  toFrame,
  type LocalShape,
} from '../../../tools/effects';
import { boltPoints, drawPolyline, glow } from './fx';

export const PROJ_SHEET = 'proj';

/** Projectile ids drawn with no sprite, and why. */
export const PROJECTILE_FALLBACKS: Readonly<Record<string, string>> = {
  invisible: 'instant hit: draw only the muzzle flash and the impact effect',
  flak: 'instant anti-air burst: draw fx.explosion_tiny at the target',
  dog_leap: 'the hound itself leaps; nothing is fired',
};

const STEEL = ramp('steel');
const CONCRETE = ramp('concrete');
const OLIVE = ramp('oliveDrab');
const WATER = ramp('water');
const GEM = ramp('gemBlue');
const RUST = ramp('rust');
const DARK = STEEL[1]!;

function sprite(id: string, canvas: [number, number], pivot: [number, number], frames: IndexedFrame[], anims: Record<string, AnimDef>, facings?: 32): SpriteSource {
  const s: SpriteSource = { id, sheet: PROJ_SHEET, canvas, pivot, anims, frames };
  if (facings) s.facings = facings;
  return s;
}

interface MissileLook {
  len: number;
  r: number;
  body: readonly number[];
  nose: number;
  fin: number;
  /** Fin span beyond the body radius. */
  finSpan: number;
  /** Exhaust flame length per flicker step; empty for none. */
  flame: readonly number[];
  /** Torpedo: lower-right half under water, with a wake. */
  submerged?: boolean;
  /** A dark band just behind the nose. */
  band?: number;
}

/** Light from the upper left, as a screen direction. */
const LIGHT: readonly [number, number] = [-0.7071, -0.7071];

function missileFrame(size: number, look: MissileLook, facing: number, flameStep: number): IndexedFrame {
  const c0 = (size - 1) / 2;
  const pivot: [number, number] = [c0, c0];
  const [fx, fy] = facingVector(facing, 32);
  const rx = -fy;
  const ry = fx;
  const half = look.len / 2;
  const body: LocalShape = {
    paint: (u, v) => {
      if (u > half + 0.6 || u < -half) return 0;
      // Ogive nose: radius tapers over the front 30%.
      const front = (u - half * 0.4) / (half * 0.6 + 0.6);
      const r = front > 0 ? look.r * Math.sqrt(Math.max(0, 1 - front * front)) + 0.15 : look.r;
      if (Math.abs(v) > r) return 0;
      if (front > 0.55) return look.nose;
      if (look.band !== undefined && front > 0.2 && front <= 0.55) return look.band;
      // Screen-space normal of the body side at this point.
      const k = v / Math.max(0.5, look.r);
      const nx = rx * k;
      const ny = ry * k;
      const lit = clamp01(0.55 + 0.55 * (nx * LIGHT[0] + ny * LIGHT[1]) + (1 - Math.abs(k)) * 0.15);
      if (look.submerged && nx * -LIGHT[0] + ny * -LIGHT[1] > 0.15) return WATER[7]!;
      return look.body[Math.min(look.body.length - 1, Math.floor(lit * look.body.length))]!;
    },
  };
  const fins: LocalShape = {
    paint: (u, v) => (u < -half + 1.6 && u > -half - 0.4 && Math.abs(v) < look.r + look.finSpan ? look.fin : 0),
  };
  let c = paintRotated(size, size, pivot, facing, 32, look.submerged ? [body] : [body, fins]);
  c = outline(c, look.submerged ? WATER[3]! : DARK);
  const flameLen = look.flame[flameStep] ?? 0;
  if (flameLen > 0) {
    const flame = paintRotated(size, size, pivot, facing, 32, [
      {
        paint: (u, v) => {
          const back = -half - u;
          if (back < -0.2 || back > flameLen) return 0;
          const w = look.r * 0.9 * (1 - back / (flameLen + 0.5)) + 0.35;
          if (Math.abs(v) > w) return 0;
          const k = back / flameLen;
          return k < 0.3 ? UI.white : k < 0.6 ? FIRE[14]! : k < 0.85 ? FIRE[11]! : FIRE[7]!;
        },
      },
    ]);
    for (let i = 0; i < c.pixels.length; i++) if (flame.pixels[i] && (!c.pixels[i] || c.pixels[i] === DARK)) c.pixels[i] = flame.pixels[i]!;
  }
  if (look.submerged) {
    // Wake: a fan of foam dots behind the torpedo.
    const wake = paintRotated(size, size, pivot, facing, 32, [
      {
        paint: (u, v) => {
          const back = -half - u;
          if (back < 0 || back > 6) return 0;
          const w = 0.8 + back * 0.35;
          if (Math.abs(Math.abs(v) - w * 0.7) > 0.7) return 0;
          return back < 3 ? UI.white : WATER[14]!;
        },
      },
    ]);
    for (let i = 0; i < c.pixels.length; i++) if (wake.pixels[i] && !c.pixels[i]) c.pixels[i] = wake.pixels[i]!;
  }
  return toFrame(c);
}

function missileSprite(id: string, size: number, look: MissileLook): SpriteSource {
  const frames: IndexedFrame[] = [];
  const steps = Math.max(1, look.flame.length);
  for (let f = 0; f < 32; f++) for (let s = 0; s < steps; s++) frames.push(missileFrame(size, look, f, s));
  const c = Math.floor((size - 1) / 2);
  return sprite(id, [size, size], [c, c], frames, { idle: { start: 0, length: steps, fps: 15, loop: true, perFacing: true } }, 32);
}

const LOOKS: Record<string, { size: number; look: MissileLook }> = {
  heat_seeker: { size: 17, look: { len: 7, r: 1.1, body: OLIVE.slice(4, 15), nose: RUST[11]!, fin: OLIVE[3]!, finSpan: 1, flame: [3, 2] } },
  laser_guided: { size: 19, look: { len: 9, r: 1.1, body: CONCRETE.slice(6, 16), nose: RUST[8]!, fin: STEEL[5]!, finSpan: 1.2, flame: [3, 2] } },
  aa_missile: { size: 17, look: { len: 8, r: 1, body: STEEL.slice(7, 16), nose: CONCRETE[15]!, fin: STEEL[4]!, finSpan: 1, flame: [3, 2] } },
  long_range_rocket: { size: 21, look: { len: 11, r: 1.5, body: OLIVE.slice(3, 14), nose: RUST[9]!, fin: OLIVE[2]!, finSpan: 1.3, flame: [5, 3], band: STEEL[3]! } },
  torpedo: { size: 21, look: { len: 9, r: 1.3, body: STEEL.slice(3, 11), nose: STEEL[2]!, fin: STEEL[2]!, finSpan: 0, flame: [], submerged: true } },
};

function nukeMissile(): SpriteSource {
  const size = 37;
  const look: MissileLook = { len: 17, r: 2.3, body: CONCRETE.slice(6, 16), nose: STEEL[2]!, fin: STEEL[4]!, finSpan: 1.8, flame: [], band: RUST[6]! };
  const frames: IndexedFrame[] = [];
  for (let f = 0; f < 32; f++) frames.push(missileFrame(size, look, f, 0));
  const lit = { ...look, flame: [8, 6] };
  for (let f = 0; f < 32; f++) for (let s = 0; s < 2; s++) frames.push(missileFrame(size, lit, f, s));
  return sprite('proj.nuke_missile', [size, size], [18, 18], frames, {
    idle: { start: 0, length: 1, fps: 0, perFacing: true },
    flame: { start: 32, length: 2, fps: 15, loop: true, perFacing: true },
  }, 32);
}

function grid(w: number, h: number, rows: readonly string[], key: Record<string, number>): IndexedFrame {
  const c = new IndexedCanvas(w, h);
  rows.forEach((row, y) =>
    [...row].forEach((ch, x) => {
      const idx = key[ch];
      if (idx) c.set(x, y, idx);
    }),
  );
  return toFrame(c);
}

function cannonShell(): SpriteSource {
  const key = { w: UI.white, y: FIRE[14]!, o: FIRE[10]! };
  return sprite('proj.cannon_shell', [5, 5], [2, 2], [grid(5, 5, ['.....', '..o..', '.ywy.', '..o..', '.....'], key)], { idle: { start: 0, length: 1, fps: 0 } });
}

function ballisticShell(): SpriteSource {
  const key = { d: STEEL[1]!, m: STEEL[5]!, l: STEEL[11]!, h: STEEL[15]! };
  return sprite('proj.ballistic_shell', [5, 5], [2, 2], [grid(5, 5, ['.ddd.', 'dhlmd', 'dlmmd', 'dmmmd', '.ddd.'], key)], { idle: { start: 0, length: 1, fps: 0 } });
}

function grenade(): SpriteSource {
  const frames: IndexedFrame[] = [];
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 4;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const c = new IndexedCanvas(7, 7);
    for (let y = 0; y < 7; y++) {
      for (let x = 0; x < 7; x++) {
        const dx = x + 0.5 - 3.5;
        const dy = y + 0.5 - 3.5;
        const u = (dx * ca + dy * sa) / 2.3;
        const v = (-dx * sa + dy * ca) / 1.5;
        if (u * u + v * v > 1) continue;
        c.set(x, y, shadeIndex(OLIVE.slice(3, 14), clamp01(0.55 - (dx + dy) * 0.18), x, y));
      }
    }
    frames.push(toFrame(outline(c, OLIVE[0]!)));
  }
  return sprite('proj.lobbed_grenade', [7, 7], [3, 3], frames, { idle: { start: 0, length: 4, fps: 12, loop: true } });
}

function fireball(): SpriteSource {
  const frames: IndexedFrame[] = [];
  for (let i = 0; i < 4; i++) {
    const field = blobField(
      [
        { x: 5.5, y: 5.5, r: 4.2, heat: 1, smoke: 0, seed: 301 + i, rough: 0.35 },
        { x: 5.5 - 1 + (i % 2), y: 4.5, r: 2.5, heat: 1, smoke: 0, seed: 311 + i },
      ],
      2,
    );
    frames.push(toFrame(renderField(11, 11, field, { smokeRamp: FIRE, heatCut: 0.15, whiteHot: 0.85 })));
  }
  return sprite('proj.fireball', [11, 11], [5, 5], frames, { idle: { start: 0, length: 4, fps: 12, loop: true } });
}

function depthCharge(): SpriteSource {
  const key = { d: STEEL[1]!, b: STEEL[3]!, m: STEEL[6]!, l: STEEL[10]!, h: STEEL[13]! };
  const rows = ['.ddddd.', 'dlhhlmd', 'dmllmbd', 'dbbbbbd', 'dmlmmbd', 'dmlmmbd', 'dbbbbbd', '.ddddd.'];
  return sprite('proj.depth_charge', [7, 8], [3, 4], [grid(7, 8, rows, key)], { idle: { start: 0, length: 1, fps: 0 } });
}

function bomb(): SpriteSource {
  const frames: IndexedFrame[] = [];
  const shear = [-1, 0, 1, 0];
  for (let i = 0; i < 4; i++) {
    const c = new IndexedCanvas(9, 14);
    for (let y = 0; y < 14; y++) {
      for (let x = 0; x < 9; x++) {
        const sx = x + 0.5 - 4.5 - (shear[i]! * (y - 1)) / 12;
        const dy = y + 0.5 - 8;
        // Tail fins on top, a rounded body hanging nose down.
        if (y >= 1 && y <= 3 && Math.abs(sx) < 2.6) c.set(x, y, y === 1 ? STEEL[3]! : STEEL[5]!);
        else if ((sx / 2.2) ** 2 + (dy / 4.6) ** 2 <= 1 && y > 2) c.set(x, y, shadeIndex(OLIVE.slice(3, 13), clamp01(0.6 - sx * 0.25 - dy * 0.05), x, y));
      }
    }
    frames.push(toFrame(outline(c, OLIVE[0]!)));
  }
  return sprite('proj.parachute_bomb', [9, 14], [4, 0], frames, { idle: { start: 0, length: 4, fps: 6, loop: true } });
}

function arcBolt(): SpriteSource {
  const frames: IndexedFrame[] = [];
  for (let i = 0; i < 3; i++) {
    let c = new IndexedCanvas(24, 9);
    drawPolyline(c, boltPoints(0, 4.5, 23.99, 4.5, 401 + i, 0.45, 4), UI.white);
    c = glow(c, GEM[12]!, GEM[8]!);
    frames.push(toFrame(c));
  }
  return sprite('proj.arc_bolt', [24, 9], [0, 4], frames, { idle: { start: 0, length: 3, fps: 15, loop: true } });
}

let cache: SpriteSource[] | null = null;

/** Every projectile sprite, computed once per process. */
export function projectileSprites(): SpriteSource[] {
  cache ??= [
    ...Object.entries(LOOKS).map(([id, l]) => missileSprite(`proj.${id}`, l.size, l.look)),
    nukeMissile(),
    cannonShell(),
    ballisticShell(),
    grenade(),
    fireball(),
    depthCharge(),
    bomb(),
    arcBolt(),
  ];
  return cache;
}
