/**
 * Actors in the tactical view (card 201): a placeholder 32-facing arrow per
 * unit, drawn in code into a small strip texture per owner color, until the
 * real sprite sheets arrive (Phase 6). Infantry draw at half size on their
 * sub-cell spots (card 203). Selection marks live in selectionLayer.ts.
 *
 * Card 302 adds, on one Graphics layer above the units: a placeholder
 * turret (a small block and a barrel) at the body position plus the
 * turret's mount offset, pointing along the turret facing, with the barrel
 * ending at the barrel tip from Rules.barrels (the atlas data); projectiles
 * as 2 x 2 dots (no projectile sprites exist in the atlas yet), raised by
 * their height with a dark dot on the ground under arcing shells; and a
 * 3-frame muzzle flash at the muzzle point of each `fired` event.
 *
 * Card 304: a dead (dying) actor's body is not drawn; it vanishes the
 * moment it dies, as the original leaves no husk, and effectsLayer.ts
 * draws its death in its place. Health bars are in selectionLayer.ts.
 *
 * Card 401: structures, under the units, from the structure sheets of the
 * sprite atlas (`useStructureArt`), by faction (`<faction>.<id>.body`, then
 * `shared`, then any faction the def lists) in the owner's house colors,
 * with the shadow frame under the body. The anim follows the build state
 * and HP (`structureAnim`): build while it builds up, sell while it sells,
 * otherwise idle or active, damaged at or below the yellow health
 * threshold. A structure is drawn at its footprint's top-left (the
 * sprite's pivot). Until the art loads, or for a def with no sprite, its
 * solid cells are drawn as owner-colored blocks.
 *
 * Smooth motion: before each sim tick the layer records every actor's
 * position, and each display frame draws at prev + (current - prev) x alpha,
 * where alpha comes from the fixed-step loop. The sim is never touched; this
 * file only reads state.
 */
import { Container, Graphics, Rectangle, Sprite, Texture } from 'pixi.js';
import { CELL_PX, LEPTONS_PER_CELL, facingTo32 } from '../core/fixed';
import type { ActorId } from '../core/ids';
import type { SimEventOf } from '../sim/events';
import type { Rules } from '../sim/rules/load';
import { BUILDUP_FRAMES, buildupTicks, footprintOf, STRUCTURE_STATE } from '../sim/systems/structures';
import type { Actor, StructureState, WorldState } from '../sim/types';
import type { SpriteAtlas } from './atlas';
import type { SpriteDef } from './atlasData';
import { FACTION_RAMPS } from './houseColors';
import { SHADOW_ALPHA } from './shadowLayer';

export const ARROW_FRAMES = 32;
export const ARROW_SIZE = CELL_PX;

/** Pixel classes in an arrow frame. */
export const PX_EMPTY = 0;
export const PX_OUTLINE = 1;
export const PX_BODY = 2;
export const PX_NOSE = 3;

/** Arrow outline pointing north, in pixels from the frame center (y down). */
const ARROW_SHAPE: readonly [number, number][] = [
  [0, -10],
  [8, 8],
  [0, 4],
  [-8, 8],
];

function insidePolygon(x: number, y: number, poly: readonly [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]!;
    const [xj, yj] = poly[j]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * Rasterizes one arrow frame (frame 0 points north, frames turn clockwise in
 * 32 steps) into pixel classes, row-major ARROW_SIZE x ARROW_SIZE. Hard
 * edged: a pixel is in when its center is inside the rotated shape.
 */
export function arrowFrame(frame: number): Uint8Array {
  const out = new Uint8Array(ARROW_SIZE * ARROW_SIZE);
  const angle = (frame / ARROW_FRAMES) * Math.PI * 2;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const half = ARROW_SIZE / 2;
  const inside = (px: number, py: number): boolean => {
    if (px < 0 || py < 0 || px >= ARROW_SIZE || py >= ARROW_SIZE) return false;
    const x = px + 0.5 - half;
    const y = py + 0.5 - half;
    // Rotate back into the north-pointing shape's space.
    return insidePolygon(x * c + y * s, -x * s + y * c, ARROW_SHAPE);
  };
  for (let py = 0; py < ARROW_SIZE; py++) {
    for (let px = 0; px < ARROW_SIZE; px++) {
      if (!inside(px, py)) continue;
      const edge = !inside(px - 1, py) || !inside(px + 1, py) || !inside(px, py - 1) || !inside(px, py + 1);
      const x = px + 0.5 - half;
      const y = py + 0.5 - half;
      const along = -x * s + y * c; // shape-space y: negative toward the nose
      out[py * ARROW_SIZE + px] = edge ? PX_OUTLINE : along < -3 ? PX_NOSE : PX_BODY;
    }
  }
  return out;
}

/** Placeholder owner colors until the house palette (card 601) is wired in. */
const OWNER_COLORS: readonly number[] = [0x4a8ad8, 0xc8402c, 0x48a848, 0xd8b030];
const OUTLINE = 0x101010;

function shade(rgb: number, pct: number): [number, number, number] {
  const ch = (v: number) => Math.max(0, Math.min(255, Math.round((v * pct) / 100)));
  return [ch((rgb >> 16) & 0xff), ch((rgb >> 8) & 0xff), ch(rgb & 0xff)];
}

/** One strip texture of 32 frames for a color, split into frame textures. */
function buildArrowFrames(color: number): Texture[] {
  const canvas = document.createElement('canvas');
  canvas.width = ARROW_SIZE * ARROW_FRAMES;
  canvas.height = ARROW_SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('no 2d canvas context for the unit placeholder');
  const img = ctx.createImageData(canvas.width, canvas.height);
  const palette: Record<number, [number, number, number]> = {
    [PX_OUTLINE]: shade(OUTLINE, 100),
    [PX_BODY]: shade(color, 100),
    [PX_NOSE]: shade(color, 140),
  };
  for (let f = 0; f < ARROW_FRAMES; f++) {
    const px = arrowFrame(f);
    for (let i = 0; i < px.length; i++) {
      const rgb = palette[px[i]!];
      if (!rgb) continue;
      const x = f * ARROW_SIZE + (i % ARROW_SIZE);
      const y = Math.floor(i / ARROW_SIZE);
      const o = (y * canvas.width + x) * 4;
      img.data[o] = rgb[0];
      img.data[o + 1] = rgb[1];
      img.data[o + 2] = rgb[2];
      img.data[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const base = Texture.from(canvas);
  base.source.scaleMode = 'nearest';
  const frames: Texture[] = [];
  for (let f = 0; f < ARROW_FRAMES; f++) {
    frames.push(new Texture({ source: base.source, frame: new Rectangle(f * ARROW_SIZE, 0, ARROW_SIZE, ARROW_SIZE) }));
  }
  return frames;
}

/** Leptons to world logical pixels (floats are fine on the render side). */
const toPx = (l: number): number => (l * CELL_PX) / LEPTONS_PER_CELL;

export interface SelectionView {
  readonly ids: readonly ActorId[];
}

export interface ActorLayerStats {
  actors: number;
  drawn: number;
}

/** Infantry draw the placeholder arrow at half size so five fit a cell on their spots. */
const INFANTRY_SCALE = 0.5;

/** What the actor layer reads from the rules: turret geometry, and structure defs and timings (card 401). */
export type ActorLayerRules = Pick<Rules, 'barrels' | 'projectileById'> & Partial<Pick<Rules, 'structureById' | 'constants'>>;

/** A structure's anim and step: step -1 means "by the clock" (a looping anim at its own rate). */
export interface StructureLook {
  readonly anim: 'build' | 'sell' | 'idle' | 'active' | 'idleDamaged' | 'activeDamaged';
  readonly step: number;
}

/**
 * The anim a structure plays (card 401): build while it builds up and sell
 * while it sells, stepped through the 14 frames by progress; otherwise idle
 * or, for a structure that is working (`active`), active, each with its
 * damaged variant at or below `yellowPercent` of max HP.
 */
export function structureAnim(s: StructureState, hp: number, max: number, active: boolean, ticks: number, yellowPercent = 50): StructureLook {
  if (s.state === STRUCTURE_STATE.building || s.state === STRUCTURE_STATE.selling) {
    const n = ticks > 0 ? Math.floor((s.progress * BUILDUP_FRAMES) / ticks) : BUILDUP_FRAMES - 1;
    return { anim: s.state === STRUCTURE_STATE.building ? 'build' : 'sell', step: Math.max(0, Math.min(BUILDUP_FRAMES - 1, n)) };
  }
  const damaged = max > 0 && hp * 100 <= max * yellowPercent;
  if (active) return { anim: damaged ? 'activeDamaged' : 'active', step: -1 };
  return { anim: damaged ? 'idleDamaged' : 'idle', step: -1 };
}

/**
 * Whether an idle structure runs its active anim. For now a power producer
 * (its generator turns); card 403 adds factories while they produce and
 * card 402 stops powered buildings on low power.
 */
export function structureActive(def: { readonly power: number } | undefined): boolean {
  return (def?.power ?? 0) > 0;
}

/** Sprite ids to try for a structure, in order: the owner's faction, shared, then each faction of the def. */
export function structureSpriteIds(defId: string, faction: string, defFactions: readonly string[] = []): string[] {
  const out = [`${faction}.${defId}.body`, `shared.${defId}.body`];
  for (const f of defFactions) if (!out.includes(`${f}.${defId}.body`)) out.push(`${f}.${defId}.body`);
  return out;
}

/** The anim to use from a sprite: the wanted one, else its undamaged form, else idle. */
function pickAnim(sprite: SpriteDef, anim: string): string {
  if (sprite.anims[anim]) return anim;
  const plain = anim.startsWith('active') ? anim.replace('active', 'idle') : anim;
  if (sprite.anims[plain]) return plain;
  return 'idle';
}

/** Frames per second of an anim (following refs), 0 when unknown. */
function animFps(sprite: SpriteDef, anim: string): number {
  let def = sprite.anims[anim];
  for (let hops = 0; def && 'ref' in def && hops < 4; hops++) def = sprite.anims[def.ref];
  return def && 'fps' in def ? def.fps : 0;
}

interface StructureSprites {
  body: Sprite;
  shadow: Sprite;
}

/** Barrel length in pixels for a turreted unit with no barrel data. */
const DEFAULT_BARREL_PX = 8;

/**
 * Turret placeholder geometry in world pixels: the mount point (body
 * position plus mount offset) and the barrel tip for a turret facing.
 */
export function turretPoints(
  rules: ActorLayerRules,
  defId: string,
  bodyX: number,
  bodyY: number,
  turretFacing: number,
): { mx: number; my: number; tx: number; ty: number } {
  const b = rules.barrels[defId];
  const f = facingTo32(turretFacing);
  if (!b) {
    const angle = (f / 32) * Math.PI * 2;
    return { mx: bodyX, my: bodyY, tx: bodyX + Math.sin(angle) * DEFAULT_BARREL_PX, ty: bodyY - Math.cos(angle) * DEFAULT_BARREL_PX };
  }
  const mx = bodyX + b.mountPx[0];
  const my = bodyY + b.mountPx[1];
  const tip = b.tipsPx[f] ?? [0, 0];
  return { mx, my, tx: mx + tip[0], ty: my + tip[1] };
}

/** Placeholder dot color per projectile type. */
export function projectileColor(defId: string): number {
  if (defId === 'cannon_shell') return 0xf8f0b0;
  if (defId === 'fireball') return 0xff6020;
  if (defId === 'ballistic_shell' || defId === 'lobbed_grenade' || defId === 'depth_charge') return 0xd8d8d8;
  if (defId === 'heat_seeker' || defId === 'laser_guided' || defId === 'aa_missile' || defId === 'long_range_rocket') return 0xffa040;
  return 0xffffff;
}

/** Muzzle flash: frame length in ms, and (color, radius) per frame. */
export const FLASH_FRAME_MS = 67;
export const FLASH_FRAMES: readonly { color: number; radius: number }[] = [
  { color: 0xfff8c0, radius: 3 },
  { color: 0xffc040, radius: 2 },
  { color: 0xd04010, radius: 1 },
];

/** Flash frame for an age in ms, or -1 when it is over. */
export function flashFrame(ageMs: number): number {
  const f = Math.floor(ageMs / FLASH_FRAME_MS);
  return f >= 0 && f < FLASH_FRAMES.length ? f : -1;
}

export class ActorLayer {
  readonly container = new Container();
  /** Card 401: structures under the units, sorted by footprint row. */
  private readonly buildings = new Container();
  /** Placeholder blocks for structures with no art yet. */
  private readonly blocks = new Graphics();
  private readonly structureSprites = new Map<ActorId, StructureSprites>();
  private structureArt: SpriteAtlas | null = null;
  private readonly units = new Container();
  /** Turrets, projectiles and muzzle flashes, redrawn every frame. */
  private readonly fx = new Graphics();
  private readonly flashes: { x: number; y: number; born: number }[] = [];
  private readonly framesByOwner: Texture[][] = [];
  private readonly sprites = new Map<ActorId, Sprite>();
  private readonly prev = new Map<ActorId, { x: number; y: number }>();
  private alpha = 1;
  private drawn = 0;

  constructor(
    private readonly state: WorldState,
    private readonly rules: ActorLayerRules | null = null,
    private readonly now: () => number = () => performance.now(),
  ) {
    this.buildings.sortableChildren = true;
    this.container.addChild(this.blocks, this.buildings, this.units, this.fx);
  }

  /** Hands over the loaded structure art (card 401); until then structures draw as blocks. */
  useStructureArt(atlas: SpriteAtlas | null): void {
    this.structureArt = atlas;
  }

  /** The owner's house color ramp, from the faction's default (two players of one faction share it for now). */
  private rampOf(owner: number): string | undefined {
    const faction = this.state.players[owner]?.faction;
    return faction ? FACTION_RAMPS[faction] : undefined;
  }

  /** Draws one structure; returns false when it has no art (drawn as blocks instead). */
  private drawStructure(a: Actor): boolean {
    const s = a.structure!;
    const w = this.state.map.w;
    const ox = (s.origin % w) * CELL_PX;
    const oy = Math.floor(s.origin / w) * CELL_PX;
    const def = this.rules?.structureById?.[a.defId];
    const ticks = this.rules?.constants ? buildupTicks({ constants: this.rules.constants }) : 18;
    const look = structureAnim(s, a.health?.hp ?? 1, a.health?.max ?? 1, structureActive(def), ticks, this.rules?.constants?.conditionYellowPercent ?? 50);
    const art = this.structureArt;
    const faction = this.state.players[a.owner]?.faction ?? '';
    const id = art ? structureSpriteIds(a.defId, faction, def?.factions).find((sid) => art.has(sid)) : undefined;
    const sprite = id ? art!.sprite(id) : undefined;
    if (!art || !id || !sprite) {
      this.drawBlocks(a, ox, oy, look);
      return false;
    }
    const anim = pickAnim(sprite, look.anim);
    const fps = animFps(sprite, anim);
    const step = look.step >= 0 ? look.step : fps > 0 ? Math.floor((this.now() * fps) / 1000) : 0;
    const ramp = this.rampOf(a.owner);
    const frame = art.getFrame(id, anim, 0, step, ramp);
    if (!frame) {
      this.drawBlocks(a, ox, oy, look);
      return false;
    }
    let sp = this.structureSprites.get(a.id);
    if (!sp) {
      sp = { body: new Sprite(), shadow: new Sprite() };
      sp.shadow.alpha = SHADOW_ALPHA;
      this.buildings.addChild(sp.shadow, sp.body);
      this.structureSprites.set(a.id, sp);
    }
    // Shadows sort under every body; bodies sort by their footprint row so lower ones overlap upper ones.
    sp.shadow.zIndex = -1;
    sp.body.zIndex = Math.floor(s.origin / w);
    sp.body.texture = frame.texture;
    sp.body.position.set(ox + frame.dx, oy + frame.dy);
    sp.body.visible = true;
    const shadowId = sprite.shadow ?? `${id}.shadow`;
    const shadow = art.has(shadowId) ? art.getFrame(shadowId, pickAnim(art.sprite(shadowId)!, anim), 0, step) : null;
    sp.shadow.visible = shadow !== null;
    if (shadow) {
      sp.shadow.texture = shadow.texture;
      sp.shadow.position.set(ox + shadow.dx, oy + shadow.dy);
    }
    return true;
  }

  /** Placeholder: the solid cells as owner-colored blocks, rising with the build-up. */
  private drawBlocks(a: Actor, ox: number, oy: number, look: StructureLook): void {
    const def = this.rules?.structureById?.[a.defId];
    const color = OWNER_COLORS[a.owner] ?? OWNER_COLORS[OWNER_COLORS.length - 1]!;
    const alpha = look.step >= 0 ? 0.3 + (0.7 * look.step) / (BUILDUP_FRAMES - 1) : 1;
    const cells = def ? footprintOf(def).filter((f) => f.kind === 'solid') : [{ dx: 0, dy: 0 }];
    for (const f of cells) {
      this.blocks.rect(ox + f.dx * CELL_PX, oy + f.dy * CELL_PX, CELL_PX, CELL_PX).fill({ color: OUTLINE, alpha });
      this.blocks.rect(ox + f.dx * CELL_PX + 1, oy + f.dy * CELL_PX + 1, CELL_PX - 2, CELL_PX - 2).fill({ color, alpha });
    }
  }

  /** Starts a muzzle flash for a `fired` event (the muzzle point is in leptons). */
  flash(e: SimEventOf<'fired'>): void {
    this.flashes.push({ x: toPx(e.x), y: toPx(e.y), born: this.now() });
  }

  private drawTurret(a: Actor, x: number, y: number): void {
    if (!this.rules || a.turretFacing === undefined) return;
    const p = turretPoints(this.rules, a.defId, x, y, a.turretFacing);
    const color = OWNER_COLORS[a.owner] ?? OWNER_COLORS[OWNER_COLORS.length - 1]!;
    this.fx.moveTo(p.mx, p.my).lineTo(p.tx, p.ty).stroke({ width: 2, color: OUTLINE });
    this.fx.rect(p.mx - 2, p.my - 2, 4, 4).fill(OUTLINE);
    this.fx.rect(p.mx - 1, p.my - 1, 2, 2).fill(color);
  }

  private drawProjectile(a: Actor, x: number, y: number): void {
    const h = toPx(a.pos?.height ?? 0);
    if (h > 0) this.fx.rect(Math.round(x) - 1, Math.round(y) - 1, 2, 2).fill({ color: 0x000000, alpha: 0.5 });
    this.fx.rect(Math.round(x) - 1, Math.round(y - h) - 1, 2, 2).fill(projectileColor(a.defId));
  }

  private drawFlashes(): void {
    const t = this.now();
    let kept = 0;
    for (const f of this.flashes) {
      const frame = flashFrame(t - f.born);
      if (frame < 0) continue;
      this.flashes[kept++] = f;
      const look = FLASH_FRAMES[frame]!;
      this.fx.circle(f.x, f.y, look.radius).fill(look.color);
    }
    this.flashes.length = kept;
  }

  /** Records every actor's position; call right before each sim tick. */
  capture(): void {
    const seen = new Set<ActorId>();
    for (const a of this.state.actors) {
      if (!a.pos) continue;
      seen.add(a.id);
      const p = this.prev.get(a.id);
      if (p) {
        p.x = a.pos.x;
        p.y = a.pos.y;
      } else this.prev.set(a.id, { x: a.pos.x, y: a.pos.y });
    }
    for (const id of [...this.prev.keys()]) if (!seen.has(id)) this.prev.delete(id);
  }

  /** Blend between the last two ticks, 0..1, from the loop. */
  setAlpha(alpha: number): void {
    this.alpha = Math.max(0, Math.min(1, alpha));
  }

  /** The current blend between the last two ticks (for the effects layer). */
  get blend(): number {
    return this.alpha;
  }

  /** Interpolated world pixel position of an actor, or null. */
  drawPosition(id: ActorId, x: number, y: number): { x: number; y: number } {
    const p = this.prev.get(id);
    const t = this.alpha;
    const lx = p ? p.x + (x - p.x) * t : x;
    const ly = p ? p.y + (y - p.y) * t : y;
    return { x: toPx(lx), y: toPx(ly) };
  }

  private frames(owner: number): Texture[] {
    const key = owner >= 0 && owner < OWNER_COLORS.length ? owner : OWNER_COLORS.length - 1;
    let f = this.framesByOwner[key];
    if (!f) {
      f = buildArrowFrames(OWNER_COLORS[key]!);
      this.framesByOwner[key] = f;
    }
    return f;
  }

  /** Places, culls and marks every actor for a view rectangle in world pixels. */
  update(viewX: number, viewY: number, viewW: number, viewH: number): void {
    const margin = CELL_PX;
    const live = new Set<ActorId>();
    let drawn = 0;
    this.fx.clear();
    this.blocks.clear();
    const liveStructures = new Set<ActorId>();
    const inView = (x: number, y: number): boolean =>
      x > viewX - margin && y > viewY - margin && x < viewX + viewW + margin && y < viewY + viewH + margin;
    for (const a of this.state.actors) {
      if (!a.pos) continue;
      if (a.projectile) {
        const at = this.drawPosition(a.id, a.pos.x, a.pos.y);
        if (inView(at.x, at.y) && !this.rules?.projectileById[a.defId]?.invisible) this.drawProjectile(a, at.x, at.y);
        continue;
      }
      // Card 304: no husks; the effects layer draws the death.
      if (a.dead) continue;
      if (a.structure) {
        // Card 401: structures never move; cull by their footprint box.
        const w = this.state.map.w;
        const x = (a.structure.origin % w) * CELL_PX;
        const y = Math.floor(a.structure.origin / w) * CELL_PX;
        if (x > viewX + viewW + margin || y > viewY + viewH + margin || x < viewX - 4 * CELL_PX || y < viewY - 5 * CELL_PX) {
          const sp = this.structureSprites.get(a.id);
          if (sp) {
            sp.body.visible = false;
            sp.shadow.visible = false;
            liveStructures.add(a.id);
          }
          continue;
        }
        drawn++;
        if (this.drawStructure(a)) liveStructures.add(a.id);
        continue;
      }
      live.add(a.id);
      let sprite = this.sprites.get(a.id);
      if (!sprite) {
        sprite = new Sprite();
        sprite.anchor.set(0.5);
        if (a.pos.spot !== undefined) sprite.scale.set(INFANTRY_SCALE);
        this.units.addChild(sprite);
        this.sprites.set(a.id, sprite);
      }
      const at = this.drawPosition(a.id, a.pos.x, a.pos.y);
      const visible = inView(at.x, at.y);
      sprite.visible = visible;
      if (!visible) continue;
      drawn++;
      sprite.texture = this.frames(a.owner)[facingTo32(a.facing ?? 0)]!;
      sprite.position.set(Math.round(at.x), Math.round(at.y));
      this.drawTurret(a, Math.round(at.x), Math.round(at.y));
    }
    this.drawFlashes();
    for (const [id, sprite] of this.sprites) {
      if (live.has(id)) continue;
      sprite.destroy();
      this.sprites.delete(id);
    }
    for (const [id, sp] of this.structureSprites) {
      if (liveStructures.has(id)) continue;
      sp.body.destroy();
      sp.shadow.destroy();
      this.structureSprites.delete(id);
    }
    this.drawn = drawn;
  }

  stats(): ActorLayerStats {
    return { actors: this.state.actors.length, drawn: this.drawn };
  }

  destroy(): void {
    this.container.destroy({ children: true });
    for (const frames of this.framesByOwner) frames?.[0]?.source.destroy();
  }
}
