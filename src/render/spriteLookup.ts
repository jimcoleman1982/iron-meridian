/**
 * Pure sprite selection for the renderer (card 607): which atlas sprite,
 * anim, drawn facing and step to show for an actor, a wall, a projectile
 * or an effect. No PixiJS and no DOM, so tests import it directly and the
 * headless lookup test runs every content def through it.
 *
 * Id conventions (docs/art-review.md, cards 602 to 606):
 * - bodies `${faction}.${id}.body`, then `shared.${id}.body`, then each
 *   faction the def lists; turrets the same with `.turret`;
 * - walls `shared|concord|directorate.${type}.body`, frame = connection
 *   mask (N 1, E 2, S 4, W 8), anim `damaged` once the wall took a level;
 * - projectiles `proj.${projectileId}` (32 facings when directional),
 *   except the ids in PROJECTILE_FALLBACKS, which draw nothing in flight;
 * - effects `fx.<name>`; muzzle flashes at 8 facings.
 */
import { OVERLAY } from '../sim/map/cells';
import { DEATH } from '../sim/systems/death';
import { facingIndex, resolveFrameIndex, type AnimDef, type SpriteDef } from './atlasData';

// ---------------------------------------------------------------- ids

/** Sprite ids to try for a unit or structure part, in order: the owner's faction, shared, then each faction of the def. */
export function partSpriteIds(defId: string, part: 'body' | 'turret', faction: string, defFactions: readonly string[] = []): string[] {
  const out = [`${faction}.${defId}.${part}`, `shared.${defId}.${part}`];
  for (const f of defFactions) if (!out.includes(`${f}.${defId}.${part}`)) out.push(`${f}.${defId}.${part}`);
  return out;
}

/** The first id the atlas has, or null. */
export function firstKnown(has: (id: string) => boolean, ids: readonly string[]): string | null {
  for (const id of ids) if (has(id)) return id;
  return null;
}

/** Wall sprite ids by type, in lookup order (walls have no owner). */
export function wallSpriteIds(type: string): string[] {
  return [`shared.${type}.body`, `concord.${type}.body`, `directorate.${type}.body`];
}

/**
 * Projectile ids with no flight sprite (assets/src/effects/projectiles.ts
 * PROJECTILE_FALLBACKS): instant hits show only their muzzle flash and
 * impact, flak shows a tiny burst at the target, the hound leaps itself.
 */
export const PROJECTILE_FALLBACKS: readonly string[] = ['invisible', 'flak', 'dog_leap'];

/** Flight sprite of a projectile def, or null when it draws nothing in flight. */
export function projectileSpriteId(projectileId: string, invisible = false): string | null {
  if (invisible || PROJECTILE_FALLBACKS.includes(projectileId)) return null;
  return `proj.${projectileId}`;
}

// ---------------------------------------------------------------- anims

type PlainAnim = Exclude<AnimDef, { ref: string }>;

function plainAnim(sprite: SpriteDef, anim: string): PlainAnim | null {
  let def = sprite.anims[anim];
  for (let hops = 0; def && 'ref' in def; hops++) {
    if (hops > 4) return null;
    def = sprite.anims[def.ref];
  }
  return def ?? null;
}

/** Frames per second of an anim (following refs), 0 when unknown or static. */
export function animFps(sprite: SpriteDef, anim: string): number {
  return plainAnim(sprite, anim)?.fps ?? 0;
}

/** Steps in an anim (following refs), 0 when unknown. */
export function animSteps(sprite: SpriteDef, anim: string): number {
  const a = plainAnim(sprite, anim);
  if (!a) return 0;
  return 'frames' in a ? a.frames.length : a.length;
}

/** True when the anim loops (the default). */
export function animLoops(sprite: SpriteDef, anim: string): boolean {
  return plainAnim(sprite, anim)?.loop ?? true;
}

/** Step of an anim `elapsedMs` after it started, at the anim's own rate (wrapping or holding is up to getFrame). */
export function stepAt(sprite: SpriteDef, anim: string, elapsedMs: number): number {
  const fps = animFps(sprite, anim);
  return fps > 0 && elapsedMs > 0 ? Math.floor((elapsedMs * fps) / 1000) : 0;
}

/** Length of an anim in milliseconds at its own rate (0 for a static anim). */
export function animMs(sprite: SpriteDef, anim: string): number {
  const fps = animFps(sprite, anim);
  return fps > 0 ? (animSteps(sprite, anim) * 1000) / fps : 0;
}

/** The anim to use from a sprite: the wanted one, else its undamaged form, else idle. */
export function pickAnim(sprite: SpriteDef, anim: string): string {
  const has = (name: string): boolean => Object.prototype.hasOwnProperty.call(sprite.anims, name);
  if (has(anim)) return anim;
  if (anim.startsWith('active') && has(`idle${anim.slice(6)}`)) return `idle${anim.slice(6)}`;
  if (anim.endsWith('Damaged') && has(anim.slice(0, -7))) return anim.slice(0, -7);
  return has('idle') ? 'idle' : (Object.keys(sprite.anims)[0] ?? 'idle');
}

/** Frame index for a pick, for tests (the same resolution getFrame uses). */
export function frameIndexOf(sprite: SpriteDef, pick: { anim: string; facing: number; step: number }): number {
  return resolveFrameIndex(sprite, pick.anim, pick.facing, pick.step);
}

/** A small, stable integer hash of an id, for cosmetic per-actor offsets (never the sim RNG). */
export function idHash(id: number): number {
  let h = Math.imul(id ^ 0x9e3779b9, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

// ---------------------------------------------------------------- infantry

/** What the infantry state machine reads, all render side: sim state plus the time since the last `fired` event. */
export interface InfantryInput {
  id: number;
  /** Body facing 0..255. */
  facing: number;
  /** Mid-step between cells or under a move order. */
  moving: boolean;
  /** Milliseconds since this unit last fired (from `fired` events), or null. */
  sinceFiredMs: number | null;
  /** The death in progress (kind and milliseconds since death), or null while alive. */
  dying: { kind: number; elapsedMs: number } | null;
  /** The render clock in milliseconds (drives walking and the idle fidget). */
  clockMs: number;
}

export interface AnimPick {
  anim: string;
  /** Drawn facing (0..facings-1). */
  facing: number;
  step: number;
}

/** Smallest and largest wait between idle fidgets, in milliseconds (ours, cosmetic). */
export const FIDGET_MIN_MS = 7000;
export const FIDGET_SPAN_MS = 9000;

/** Drawn facings (of 8) from which a standing soldier may fidget: the idle anim faces south, so only near-south facings use it. */
const FIDGET_FACINGS: ReadonlySet<number> = new Set([3, 4, 5]);

/** The dying anim for a death kind: blasts, flings and burns throw the body; everything else crumples. */
export function infantryDeathAnim(kind: number): 'dieShot' | 'dieBlast' {
  return kind === DEATH.blast || kind === DEATH.flung || kind === DEATH.fire ? 'dieBlast' : 'dieShot';
}

/**
 * The infantry animation state machine (research/11 section 1.2): dying
 * plays its death once and holds the last frame; a shot within the fire
 * anim's length plays `fire` from its first step; moving walks (looping);
 * a standing soldier fidgets (`idle`) for one pass on a per-unit cosmetic
 * timer, otherwise stands. Rates come from the sprite's anims.
 */
export function infantryAnim(sprite: SpriteDef, input: InfantryInput): AnimPick {
  const facing = facingIndex(input.facing, sprite.facings ?? 8);
  if (input.dying) {
    const anim = infantryDeathAnim(input.dying.kind);
    return { anim, facing, step: Math.min(stepAt(sprite, anim, input.dying.elapsedMs), animSteps(sprite, anim) - 1) };
  }
  const fireMs = animMs(sprite, 'fire');
  if (input.sinceFiredMs !== null && input.sinceFiredMs >= 0 && input.sinceFiredMs < fireMs) {
    return { anim: 'fire', facing, step: stepAt(sprite, 'fire', input.sinceFiredMs) };
  }
  const h = idHash(input.id);
  if (input.moving) return { anim: 'walk', facing, step: stepAt(sprite, 'walk', input.clockMs + (h % 1000)) };
  const idleMs = animMs(sprite, 'idle');
  if (idleMs > 0 && FIDGET_FACINGS.has(facing)) {
    const period = FIDGET_MIN_MS + (h % FIDGET_SPAN_MS);
    const phase = (input.clockMs + (h >>> 8)) % period;
    if (phase < idleMs) return { anim: 'idle', facing, step: stepAt(sprite, 'idle', phase) };
  }
  return { anim: 'stand', facing, step: 0 };
}

// ---------------------------------------------------------------- walls

/**
 * Wall connection mask of a cell (N 1, E 2, S 4, W 8): neighbors holding a
 * wall of the same type. Off the grid counts as no wall.
 */
export function wallMask(overlay: ArrayLike<number>, overlayType: ArrayLike<number>, w: number, h: number, x: number, y: number): number {
  const type = overlayType[y * w + x];
  const wall = (nx: number, ny: number): boolean =>
    nx >= 0 && ny >= 0 && nx < w && ny < h && overlay[ny * w + nx] === OVERLAY.wall && overlayType[ny * w + nx] === type;
  return (wall(x, y - 1) ? 1 : 0) | (wall(x + 1, y) ? 2 : 0) | (wall(x, y + 1) ? 4 : 0) | (wall(x - 1, y) ? 8 : 0);
}

/** Wall frame pick: idle or damaged (any damage level above 0), step = the connection mask. */
export function wallPick(mask: number, level: number): AnimPick {
  return { anim: level > 0 ? 'damaged' : 'idle', facing: 0, step: mask & 15 };
}

// ---------------------------------------------------------------- effects

export type MuzzleType = 'small' | 'cannon' | 'rocket';

/**
 * Muzzle flash for a weapon by its projectile and warhead: small arms and
 * flames a small flash, guns a cannon flash, rockets and missiles a rocket
 * flash. Thrown, dropped, launched under water, healing, biting, the
 * camera and the arc (drawn as a bolt) get none.
 */
export function muzzleType(projectileId: string, warheadId: string): MuzzleType | null {
  if (warheadId === 'organic' || warheadId === 'super') return null;
  switch (projectileId) {
    case 'invisible':
    case 'fireball':
      return 'small';
    case 'cannon_shell':
    case 'ballistic_shell':
    case 'flak':
      return 'cannon';
    case 'heat_seeker':
    case 'laser_guided':
    case 'aa_missile':
    case 'long_range_rocket':
      return 'rocket';
    default:
      return null;
  }
}

/** What a shot struck: open ground, water, or something hard (a vehicle, ship or building). */
export type Surface = 'dirt' | 'water' | 'armor';

/** Explosion size by damage for blast warheads (ours: grenade small, howitzer medium, bombs large, the heaviest guns and rockets huge). */
export function blastSize(damage: number): 'tiny' | 'small' | 'medium' | 'large' | 'huge' {
  if (damage < 30) return 'tiny';
  if (damage <= 75) return 'small';
  if (damage <= 150) return 'medium';
  if (damage <= 300) return 'large';
  return 'huge';
}

/**
 * Impact effect for a landed shot (card 607): bullets kick dirt, spark on
 * armor or plink in water; armor-piercing shells puff dirt or burst on
 * armor; blast warheads explode by damage (splash on water); fire flares;
 * the arc crackles; flak bursts tiny; healing and bites show nothing.
 */
export function impactFx(projectileId: string, warheadId: string, damage: number, surface: Surface): string | null {
  if (projectileId === 'flak') return 'fx.explosion_tiny';
  switch (warheadId) {
    case 'organic':
      return null;
    case 'super':
      return 'fx.arc_hit';
    case 'nuclear':
      return 'fx.nuke_blast';
    case 'small_arms':
    case 'hollow_point':
      return surface === 'water' ? 'fx.hit_water' : surface === 'armor' ? 'fx.hit_armor' : 'fx.hit_dirt';
    case 'fire':
      return surface === 'water' ? 'fx.hit_water' : 'fx.explosion_tiny';
    case 'armor_piercing':
      if (surface === 'water') return damage >= 80 ? 'fx.water_splash' : 'fx.hit_water';
      if (surface === 'armor') return damage >= 80 ? 'fx.explosion_medium' : damage >= 30 ? 'fx.explosion_small' : 'fx.explosion_tiny';
      return 'fx.shell_impact';
    default:
      return surface === 'water' ? 'fx.water_splash' : `fx.explosion_${blastSize(damage)}`;
  }
}

/**
 * Explosion for a destroyed vehicle or structure by death kind: a vehicle
 * medium, a big one large, a structure by its solid footprint (one cell
 * medium, up to four large, more huge). Infantry deaths return null (their
 * body plays the death).
 */
export function deathExplosion(kind: number, solidCells = 1): string | null {
  if (kind === DEATH.explosion) return 'fx.explosion_medium';
  if (kind === DEATH.bigExplosion) return 'fx.explosion_large';
  if (kind === DEATH.collapse) return solidCells <= 1 ? 'fx.explosion_medium' : solidCells <= 4 ? 'fx.explosion_large' : 'fx.explosion_huge';
  return null;
}

/** Extra effect on a dying soldier: flames for a burn, sparks for the arc. */
export function infantryDeathFx(kind: number): string | null {
  if (kind === DEATH.fire) return 'fx.fire';
  if (kind === DEATH.electro) return 'fx.arc_hit';
  return null;
}

/** Every effect id this module can name, for the atlas coverage test. */
export const EFFECT_IDS: readonly string[] = [
  'fx.explosion_tiny',
  'fx.explosion_small',
  'fx.explosion_medium',
  'fx.explosion_large',
  'fx.explosion_huge',
  'fx.muzzle_small',
  'fx.muzzle_cannon',
  'fx.muzzle_rocket',
  'fx.smoke_puff',
  'fx.fire',
  'fx.hit_dirt',
  'fx.hit_armor',
  'fx.hit_water',
  'fx.arc_hit',
  'fx.shell_impact',
  'fx.collapse_dust',
  'fx.water_splash',
  'fx.nuke_blast',
  'proj.arc_bolt',
];
