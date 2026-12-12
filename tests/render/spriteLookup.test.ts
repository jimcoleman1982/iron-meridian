import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { AtlasDoc, SpriteDef } from '../../src/render/atlasData';
import {
  animMs,
  blastSize,
  deathExplosion,
  FIDGET_MIN_MS,
  FIDGET_SPAN_MS,
  frameIndexOf,
  impactFx,
  infantryAnim,
  infantryDeathAnim,
  infantryDeathFx,
  muzzleType,
  partSpriteIds,
  pickAnim,
  projectileSpriteId,
  stepAt,
  wallMask,
  wallPick,
  type InfantryInput,
} from '../../src/render/spriteLookup';
import { OVERLAY } from '../../src/sim/map/cells';
import { DEATH } from '../../src/sim/systems/death';

const atlas = JSON.parse(readFileSync(fileURLToPath(new URL('../../public/assets/atlas.json', import.meta.url)), 'utf8')) as AtlasDoc;
const sprite = (id: string): SpriteDef => atlas.sprites[id]!;
const rifle = sprite('shared.rifle_infantry.body');

const base: InfantryInput = { id: 1, facing: 128, moving: false, sinceFiredMs: null, dying: null, clockMs: 0 };

describe('infantry anim selection (card 607)', () => {
  it('walks at the sprite rate, looping through 6 steps per facing', () => {
    const picks = Array.from({ length: 12 }, (_, i) => infantryAnim(rifle, { ...base, moving: true, clockMs: i * 100 }));
    expect(picks.every((p) => p.anim === 'walk' && p.facing === 4)).toBe(true);
    // 10 fps: one step per 100 ms, so 12 frames cover all 6 steps twice.
    const frames = new Set(picks.map((p) => frameIndexOf(rifle, p)));
    expect(frames.size).toBe(6);
  });

  it('fires for one pass of the fire anim after a fired event, from step 0', () => {
    expect(infantryAnim(rifle, { ...base, sinceFiredMs: 0 })).toEqual({ anim: 'fire', facing: 4, step: 0 });
    expect(infantryAnim(rifle, { ...base, sinceFiredMs: 250 })).toEqual({ anim: 'fire', facing: 4, step: 2 });
    // Firing wins over walking (a unit shooting while it moves).
    expect(infantryAnim(rifle, { ...base, moving: true, sinceFiredMs: 50 }).anim).toBe('fire');
    // After 4 steps at 10 fps the window closes.
    expect(infantryAnim(rifle, { ...base, facing: 0, sinceFiredMs: animMs(rifle, 'fire') }).anim).toBe('stand');
  });

  it('plays the death by kind and holds its last frame', () => {
    expect(infantryDeathAnim(DEATH.shot)).toBe('dieShot');
    expect(infantryDeathAnim(DEATH.blast)).toBe('dieBlast');
    expect(infantryDeathAnim(DEATH.flung)).toBe('dieBlast');
    expect(infantryDeathAnim(DEATH.fire)).toBe('dieBlast');
    expect(infantryDeathAnim(DEATH.electro)).toBe('dieShot');
    const at = (ms: number) => infantryAnim(rifle, { ...base, dying: { kind: DEATH.shot, elapsedMs: ms } });
    expect(at(0)).toMatchObject({ anim: 'dieShot', step: 0 });
    expect(at(350).step).toBe(3);
    expect(at(5000).step).toBe(7);
    // Dying wins over everything else.
    expect(infantryAnim(rifle, { ...base, moving: true, sinceFiredMs: 0, dying: { kind: DEATH.blast, elapsedMs: 0 } }).anim).toBe('dieBlast');
  });

  it('fidgets on a per-unit cosmetic timer, only facing south-ish, and stands otherwise', () => {
    const period = FIDGET_MIN_MS + FIDGET_SPAN_MS;
    const southIdle = Array.from({ length: period / 50 }, (_, i) => infantryAnim(rifle, { ...base, clockMs: i * 50 })).filter((p) => p.anim === 'idle');
    expect(southIdle.length).toBeGreaterThan(0);
    // One pass of 6 steps at 6 fps is a second of the period.
    expect(southIdle.length * 50).toBeLessThanOrEqual(2 * animMs(rifle, 'idle'));
    const north = Array.from({ length: period / 50 }, (_, i) => infantryAnim(rifle, { ...base, facing: 0, clockMs: i * 50 }));
    expect(north.every((p) => p.anim === 'stand')).toBe(true);
    // Two units do not fidget in step.
    const a = Array.from({ length: 400 }, (_, i) => infantryAnim(rifle, { ...base, id: 1, clockMs: i * 50 }).anim).join();
    const b = Array.from({ length: 400 }, (_, i) => infantryAnim(rifle, { ...base, id: 2, clockMs: i * 50 }).anim).join();
    expect(a).not.toBe(b);
  });

  it('steps an anim by its fps', () => {
    expect(stepAt(rifle, 'walk', 0)).toBe(0);
    expect(stepAt(rifle, 'walk', 99)).toBe(0);
    expect(stepAt(rifle, 'walk', 100)).toBe(1);
    expect(stepAt(rifle, 'stand', 5000)).toBe(0);
  });
});

describe('sprite ids and anim fallbacks', () => {
  it('tries the owner faction, then shared, then the def factions', () => {
    expect(partSpriteIds('light_tank', 'turret', 'directorate', ['concord'])).toEqual(['directorate.light_tank.turret', 'shared.light_tank.turret', 'concord.light_tank.turret']);
  });

  it('falls back from a missing anim to its plain or idle form', () => {
    const silo = sprite('concord.silo.body');
    expect(pickAnim(silo, 'activeDamaged')).toBe('idleDamaged');
    expect(pickAnim(silo, 'active')).toBe('idle');
    expect(pickAnim(sprite('concord.power_plant.body'), 'activeDamaged')).toBe('activeDamaged');
    expect(pickAnim(sprite('concord.gun_turret.turret'), 'damaged')).toBe('damaged');
    expect(pickAnim(sprite('concord.light_tank.turret'), 'damaged')).toBe('idle');
  });

  it('draws nothing in flight for the fallback projectiles', () => {
    expect(projectileSpriteId('heat_seeker')).toBe('proj.heat_seeker');
    expect(projectileSpriteId('invisible')).toBeNull();
    expect(projectileSpriteId('flak')).toBeNull();
    expect(projectileSpriteId('dog_leap')).toBeNull();
    expect(projectileSpriteId('cannon_shell', true)).toBeNull();
  });
});

describe('walls by connection mask', () => {
  // A plus of one wall type with a lone wall of another type at the corner.
  //   . A B
  //   A A A
  //   . A .
  const w = 3;
  const h = 3;
  const overlay = Uint8Array.from([0, 3, 3, 3, 3, 3, 0, 3, 0].map((v) => (v ? OVERLAY.wall : 0)));
  const type = Uint8Array.from([0, 1, 2, 1, 1, 1, 0, 1, 0]);

  it('connects to walls of the same type only (N 1, E 2, S 4, W 8)', () => {
    expect(wallMask(overlay, type, w, h, 1, 1)).toBe(1 | 2 | 4 | 8);
    expect(wallMask(overlay, type, w, h, 1, 0)).toBe(4);
    expect(wallMask(overlay, type, w, h, 2, 1)).toBe(8);
    expect(wallMask(overlay, type, w, h, 2, 0)).toBe(0);
    expect(wallMask(overlay, type, w, h, 0, 1)).toBe(2);
  });

  it('uses the damaged set once the wall lost a level', () => {
    expect(wallPick(5, 0)).toEqual({ anim: 'idle', facing: 0, step: 5 });
    expect(wallPick(5, 1)).toEqual({ anim: 'damaged', facing: 0, step: 5 });
    // The damaged set is the second block of 16 frames.
    const wall = sprite('shared.concrete_wall.body');
    expect(frameIndexOf(wall, wallPick(5, 1))).toBe(21);
  });
});

describe('effects by weapon, warhead and death', () => {
  it('picks the muzzle flash by projectile', () => {
    expect(muzzleType('invisible', 'small_arms')).toBe('small');
    expect(muzzleType('cannon_shell', 'armor_piercing')).toBe('cannon');
    expect(muzzleType('heat_seeker', 'armor_piercing')).toBe('rocket');
    expect(muzzleType('lobbed_grenade', 'high_explosive')).toBeNull();
    expect(muzzleType('invisible', 'organic')).toBeNull();
    expect(muzzleType('invisible', 'super')).toBeNull();
  });

  it('picks the impact by warhead and surface', () => {
    expect(impactFx('invisible', 'small_arms', 15, 'dirt')).toBe('fx.hit_dirt');
    expect(impactFx('invisible', 'small_arms', 15, 'armor')).toBe('fx.hit_armor');
    expect(impactFx('invisible', 'small_arms', 15, 'water')).toBe('fx.hit_water');
    expect(impactFx('cannon_shell', 'armor_piercing', 30, 'armor')).toBe('fx.explosion_small');
    expect(impactFx('cannon_shell', 'armor_piercing', 30, 'dirt')).toBe('fx.shell_impact');
    expect(impactFx('lobbed_grenade', 'high_explosive', 50, 'dirt')).toBe('fx.explosion_small');
    expect(impactFx('ballistic_shell', 'high_explosive', 150, 'dirt')).toBe('fx.explosion_medium');
    expect(impactFx('long_range_rocket', 'high_explosive', 600, 'dirt')).toBe('fx.explosion_huge');
    expect(impactFx('ballistic_shell', 'high_explosive', 500, 'water')).toBe('fx.water_splash');
    expect(impactFx('invisible', 'super', 100, 'armor')).toBe('fx.arc_hit');
    expect(impactFx('flak', 'armor_piercing', 25, 'dirt')).toBe('fx.explosion_tiny');
    expect(impactFx('invisible', 'organic', -50, 'dirt')).toBeNull();
    expect(blastSize(10)).toBe('tiny');
  });

  it('sizes death explosions by kind and footprint', () => {
    expect(deathExplosion(DEATH.explosion)).toBe('fx.explosion_medium');
    expect(deathExplosion(DEATH.bigExplosion)).toBe('fx.explosion_large');
    expect(deathExplosion(DEATH.collapse, 1)).toBe('fx.explosion_medium');
    expect(deathExplosion(DEATH.collapse, 4)).toBe('fx.explosion_large');
    expect(deathExplosion(DEATH.collapse, 9)).toBe('fx.explosion_huge');
    expect(deathExplosion(DEATH.shot)).toBeNull();
    expect(infantryDeathFx(DEATH.fire)).toBe('fx.fire');
    expect(infantryDeathFx(DEATH.electro)).toBe('fx.arc_hit');
    expect(infantryDeathFx(DEATH.shot)).toBeNull();
  });
});
