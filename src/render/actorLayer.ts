/**
 * Actors in the tactical view, drawn from the sprite atlas (card 607).
 * Render side only: reads sim state and the sim's events, never changes
 * either.
 *
 * - Lookup: `${faction}.${id}.body`, then `shared.${id}.body`, then each
 *   faction the def lists (./spriteLookup.ts); the owner's house colors
 *   through one remapped copy per remappable sheet per player ramp
 *   (./houseColors.ts), prepared once when the layer is made.
 * - Vehicles and ships: the body at the 32-facing nearest the body facing
 *   (`facingIndex(f, 32)`), the `.turret` at the body position plus the
 *   turret's `mountOffset`, at the turret facing.
 * - Infantry: the state machine in `infantryAnim` (stand, walk while
 *   driving, fire for one pass after each `fired` event, an idle fidget on
 *   a per-unit cosmetic timer, dieShot or dieBlast from the `dying`
 *   component, holding the last frame until the sim removes the body).
 * - Aircraft: lifted by their height; the `fly` anim while airborne. Their
 *   shadow frames carry the altitude offset baked in, so body and shadow
 *   share one anchor.
 * - Structures (card 401 rules): build while building up, sell while
 *   selling (stepped by progress), otherwise idle or active with the
 *   damaged variant at or below the yellow threshold; `rubble` while a
 *   destroyed structure plays out its dying period. Rotating defenses add
 *   their `.turret`.
 * - Walls: read from the overlay layer every frame (so damage and removal
 *   show at once), frame = connection mask to walls of the same type, the
 *   `damaged` set once the wall lost a level. The terrain layer no longer
 *   draws them.
 * - Submarines (card 902): faded by how far under they are, down to half
 *   alpha fully submerged. Enemies never get that far: the renderer's
 *   `hidden` test (actorVisibleTo) drops a submerged enemy sub, so only its
 *   own side sees it, half faded.
 * - Projectiles: `proj.<id>` at their flight facing, raised by their
 *   height with a black silhouette on the ground under arcing shells;
 *   PROJECTILE_FALLBACKS draw nothing in flight.
 *
 * Ground actors (structures, walls, vehicles, infantry, ships) share one
 * container sorted by y, then id; aircraft sort above them, projectiles in
 * between. Every shadow goes to the shared ShadowLayer, which composites
 * them once at 45%. Sprites are kept per actor and per pool and only their
 * textures change, so no texture is ever made per frame (getFrame caches
 * one Texture per frame and color).
 *
 * Smooth motion: before each sim tick `capture` records every actor's
 * position, and each display frame draws at prev + (current - prev) x
 * alpha, where alpha comes from the fixed-step loop.
 */
import { Container, Sprite } from 'pixi.js';
import { CELL_PX, LEPTONS_PER_CELL } from '../core/fixed';
import type { ActorId } from '../core/ids';
import type { SimEventOf } from '../sim/events';
import { OVERLAY } from '../sim/map/cells';
import type { Rules } from '../sim/rules/load';
import { BUILDUP_FRAMES, buildupTicks, STRUCTURE_STATE } from '../sim/systems/structures';
import type { Actor, StructureState, WorldState } from '../sim/types';
import type { SpriteAtlas, SpriteFrame } from './atlas';
import { facingIndex, type SpriteDef } from './atlasData';
import { FACTION_RAMPS } from './houseColors';
import type { ShadowLayer } from './shadowLayer';
import { firstKnown, infantryAnim, partSpriteIds, pickAnim, projectileSpriteId, stepAt, wallMask, wallPick, wallSpriteIds, type AnimPick } from './spriteLookup';

/** Leptons to world logical pixels (floats are fine on the render side). */
export const toPx = (l: number): number => (l * CELL_PX) / LEPTONS_PER_CELL;

/** Nominal milliseconds per sim tick (15 ticks per game second), for anims driven by sim counters. */
export const TICK_MS = 1000 / 15;

export interface SelectionView {
  readonly ids: readonly ActorId[];
}

export interface ActorLayerStats {
  actors: number;
  drawn: number;
  /** Sprites shown this frame (bodies, turrets, walls, projectiles; shadows not counted). */
  sprites: number;
}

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
  return partSpriteIds(defId, 'body', faction, defFactions);
}

/** Sort key for the ground and air containers: y, then id; `sub` orders an actor's own parts (body 0, turret 1). */
export function sortKey(yPx: number, id: number, sub = 0): number {
  return (Math.round(yPx) * 1048576 + (id % 1048576)) * 4 + sub;
}

interface ActorSprites {
  body: Sprite;
  turret: Sprite | null;
  /** Frame number this record was last used on. */
  seen: number;
}

/** A pool of sprites in one container, reused frame to frame. */
class SpritePool {
  private readonly sprites: Sprite[] = [];
  used = 0;
  constructor(private readonly parent: Container) {}
  take(): Sprite {
    let s = this.sprites[this.used];
    if (!s) {
      s = new Sprite();
      this.sprites.push(s);
      this.parent.addChild(s);
    }
    s.visible = true;
    this.used++;
    return s;
  }
  /** Hides the sprites not taken since the last `begin`. */
  finish(): void {
    for (let i = this.used; i < this.sprites.length; i++) this.sprites[i]!.visible = false;
  }
  begin(): void {
    this.used = 0;
  }
}

export class ActorLayer {
  readonly container = new Container();
  /** Structures, walls, vehicles, infantry and ships, sorted by y then id. */
  private readonly ground = new Container();
  private readonly shots = new Container();
  private readonly air = new Container();
  private readonly records = new Map<ActorId, ActorSprites>();
  private readonly walls: SpritePool;
  private readonly projectiles: SpritePool;
  private readonly prev = new Map<ActorId, { x: number; y: number }>();
  /** Render time of each unit's last `fired` event. */
  private readonly lastFired = new Map<ActorId, number>();
  private readonly ramps: (string | undefined)[];
  private alpha = 1;
  private frameNo = 0;
  /** Card 501: actors not to draw (enemies the local player cannot see). Null draws everything. */
  hidden: ((a: Actor) => boolean) | null = null;
  private stat: ActorLayerStats = { actors: 0, drawn: 0, sprites: 0 };

  constructor(
    private readonly state: WorldState,
    private readonly rules: Rules | null,
    private readonly art: SpriteAtlas | null,
    private readonly shadows: ShadowLayer | null = null,
    private readonly now: () => number = () => performance.now(),
  ) {
    this.ground.sortableChildren = true;
    this.air.sortableChildren = true;
    this.walls = new SpritePool(this.ground);
    this.projectiles = new SpritePool(this.shots);
    this.container.addChild(this.ground, this.shots, this.air);
    // One house-color copy of each remappable sheet per player color, made now, never per frame.
    this.ramps = state.players.map((p) => FACTION_RAMPS[p.faction]);
    for (const r of new Set(this.ramps)) if (r) art?.prepareRamp(r);
  }

  /** The owner's house color ramp, from the faction's default (two players of one faction share it for now). */
  private rampOf(owner: number): string | undefined {
    return this.ramps[owner];
  }

  /** Notes a `fired` event: infantry play their fire anim from it. */
  noteFired(e: SimEventOf<'fired'>): void {
    this.lastFired.set(e.id, this.now());
  }

  /** Card 802: soldiers coming down by parachute, by id: lift in pixels at render time `born`, falling to 0 over `ms`. */
  private readonly drops = new Map<ActorId, { px: number; ms: number; born: number }>();

  /** Card 802: draws a paratrooper lifted by `px`, falling to the ground over `ms` (the effects layer's canopy matches). */
  noteParachute(id: ActorId, px: number, ms: number, born: number): void {
    this.drops.set(id, { px, ms, born });
  }

  /** Pixels a parachuting soldier is drawn above the ground now (0 once down). */
  private dropLift(id: ActorId, now: number): number {
    const d = this.drops.get(id);
    if (!d) return 0;
    const t = now - d.born;
    if (t >= d.ms) {
      this.drops.delete(id);
      return 0;
    }
    return Math.round(d.px * (1 - Math.max(0, t) / d.ms));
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
    for (const id of [...this.lastFired.keys()]) if (!seen.has(id)) this.lastFired.delete(id);
  }

  /** Blend between the last two ticks, 0..1, from the loop. */
  setAlpha(alpha: number): void {
    this.alpha = Math.max(0, Math.min(1, alpha));
  }

  /** The current blend between the last two ticks (for the effects layer). */
  get blend(): number {
    return this.alpha;
  }

  /** Interpolated world pixel position of an actor on the ground (aircraft are drawn higher by their height). */
  drawPosition(id: ActorId, x: number, y: number): { x: number; y: number } {
    const p = this.prev.get(id);
    const t = this.alpha;
    const lx = p ? p.x + (x - p.x) * t : x;
    const ly = p ? p.y + (y - p.y) * t : y;
    return { x: toPx(lx), y: toPx(ly) };
  }

  /** The sprite and its id for a unit or structure part, or null when the atlas has none. */
  private part(a: Actor, part: 'body' | 'turret'): { id: string; sprite: SpriteDef } | null {
    const art = this.art;
    if (!art) return null;
    const faction = this.state.players[a.owner]?.faction ?? '';
    const factions = this.rules?.unitById[a.defId]?.factions ?? this.rules?.structureById[a.defId]?.factions ?? [];
    const id = firstKnown((sid) => art.has(sid), partSpriteIds(a.defId, part, faction, factions));
    const sprite = id ? art.sprite(id) : undefined;
    return id && sprite ? { id, sprite } : null;
  }

  private record(a: Actor, withTurret: boolean, container: Container): ActorSprites {
    let r = this.records.get(a.id);
    if (!r) {
      r = { body: new Sprite(), turret: null, seen: 0 };
      container.addChild(r.body);
      this.records.set(a.id, r);
    }
    if (withTurret && !r.turret) {
      r.turret = new Sprite();
      container.addChild(r.turret);
    }
    r.seen = this.frameNo;
    return r;
  }

  /** Places one frame (and queues its shadow) at a world pixel anchor; returns the frame or null. */
  private place(s: Sprite, id: string, sprite: SpriteDef, pick: AnimPick, x: number, y: number, ramp: string | undefined, shadowAt = { x, y }): SpriteFrame | null {
    const art = this.art!;
    const f = art.getFrame(id, pick.anim, pick.facing, pick.step, ramp);
    if (!f) {
      s.visible = false;
      return null;
    }
    s.texture = f.texture;
    s.position.set(x + f.dx, y + f.dy);
    s.visible = true;
    const shadowId = sprite.shadow ?? `${id}.shadow`;
    if (this.shadows && art.has(shadowId)) {
      const sh = art.getFrame(shadowId, pick.anim, pick.facing, pick.step);
      if (sh) this.shadows.add(sh.texture, shadowAt.x + sh.dx, shadowAt.y + sh.dy);
    }
    return f;
  }

  private drawStructure(a: Actor, viewX: number, viewY: number, viewW: number, viewH: number): number {
    const s = a.structure!;
    const w = this.state.map.w;
    const ox = (s.origin % w) * CELL_PX;
    const oy = Math.floor(s.origin / w) * CELL_PX;
    const body = this.part(a, 'body');
    if (!body) return 0;
    const [cw, ch] = body.sprite.canvas;
    const left = ox - body.sprite.pivot[0];
    const top = oy - body.sprite.pivot[1];
    if (left > viewX + viewW || top > viewY + viewH || left + cw < viewX || top + ch < viewY) return 0;
    const def = this.rules?.structureById[a.defId];
    const yellow = this.rules?.constants.conditionYellowPercent ?? 50;
    let pick: AnimPick;
    if (a.dying) {
      if (!body.sprite.anims.rubble) return 0;
      pick = { anim: 'rubble', facing: 0, step: 0 };
    } else {
      const ticks = this.rules ? buildupTicks(this.rules) : 18;
      const look = structureAnim(s, a.health?.hp ?? 1, a.health?.max ?? 1, structureActive(def), ticks, yellow);
      const anim = pickAnim(body.sprite, look.anim);
      pick = { anim, facing: 0, step: look.step >= 0 ? look.step : stepAt(body.sprite, anim, this.now()) };
    }
    const turret = !a.dying && s.state !== STRUCTURE_STATE.building && s.state !== STRUCTURE_STATE.selling ? this.part(a, 'turret') : null;
    const r = this.record(a, turret !== null, this.ground);
    const footH = def?.footprint.h ?? 1;
    const key = sortKey(oy + footH * CELL_PX - 1, a.id);
    r.body.zIndex = key;
    const ramp = this.rampOf(a.owner);
    let n = this.place(r.body, body.id, body.sprite, pick, ox, oy, ramp) ? 1 : 0;
    if (r.turret) {
      r.turret.visible = false;
      if (turret) {
        const mo = turret.sprite.mountOffset ?? [0, 0];
        const damaged = (a.health?.max ?? 0) > 0 && (a.health?.hp ?? 0) * 100 <= (a.health?.max ?? 0) * yellow;
        const f = facingIndex(a.turretFacing ?? a.facing ?? 0, turret.sprite.facings ?? 32);
        r.turret.zIndex = key + 1;
        if (this.place(r.turret, turret.id, turret.sprite, { anim: pickAnim(turret.sprite, damaged ? 'damaged' : 'idle'), facing: f, step: 0 }, ox + mo[0], oy + mo[1], ramp)) n++;
      }
    }
    return n;
  }

  private drawUnit(a: Actor, viewX: number, viewY: number, viewW: number, viewH: number): number {
    const def = this.rules?.unitById[a.defId];
    const infantry = def ? def.kind === 'infantry' : a.pos?.spot !== undefined;
    // No husks (card 304): a dead vehicle vanishes and the effects layer plays its explosion; infantry play their death.
    if (a.dead && !infantry) return 0;
    const body = this.part(a, 'body');
    if (!body) return 0;
    const at = this.drawPosition(a.id, a.pos!.x, a.pos!.y);
    // Card 802: a paratrooper still coming down is drawn above his spot.
    const chute = infantry ? this.dropLift(a.id, this.now()) : 0;
    const lift = toPx(a.pos!.height) + chute;
    const x = Math.round(at.x);
    const y = Math.round(at.y - lift);
    const margin = 2 * CELL_PX;
    if (x < viewX - margin || y < viewY - margin || x > viewX + viewW + margin || y > viewY + viewH + margin) {
      const r = this.records.get(a.id);
      if (r) {
        r.seen = this.frameNo;
        r.body.visible = false;
        if (r.turret) r.turret.visible = false;
      }
      return 0;
    }
    const aircraft = def?.kind === 'aircraft';
    const now = this.now();
    let pick: AnimPick;
    if (infantry) {
      const fired = this.lastFired.get(a.id);
      pick = infantryAnim(body.sprite, {
        id: a.id,
        facing: a.facing ?? 0,
        moving: (a.mobile?.nextCell ?? -1) >= 0,
        sinceFiredMs: fired === undefined ? null : now - fired,
        dying: a.dying ? { kind: a.dying.kind, elapsedMs: (a.dying.age + this.alpha) * TICK_MS } : null,
        clockMs: now,
      });
    } else {
      const anim = aircraft && a.pos!.height > 0 && body.sprite.anims.fly ? 'fly' : 'idle';
      pick = { anim, facing: facingIndex(a.facing ?? 0, body.sprite.facings ?? 1), step: stepAt(body.sprite, anim, now) };
    }
    const turret = a.turretFacing !== undefined ? this.part(a, 'turret') : null;
    const r = this.record(a, turret !== null, aircraft ? this.air : this.ground);
    const key = sortKey(at.y, a.id);
    r.body.zIndex = key;
    // Card 902: a submarine fades as it dives.
    r.body.alpha = this.diveAlpha(a);
    const ramp = this.rampOf(a.owner);
    let n = this.place(r.body, body.id, body.sprite, pick, x, y, ramp, chute > 0 ? { x, y: Math.round(at.y) } : { x, y }) ? 1 : 0;
    if (r.turret) {
      r.turret.visible = false;
      if (turret) {
        const mo = turret.sprite.mountOffset ?? [0, 0];
        r.turret.zIndex = key + 1;
        const tf = facingIndex(a.turretFacing ?? 0, turret.sprite.facings ?? 32);
        if (this.place(r.turret, turret.id, turret.sprite, { anim: 'idle', facing: tf, step: 0 }, x + mo[0], y + mo[1], ramp)) n++;
      }
    }
    return n;
  }

  /** Card 902: 1 at the surface down to 0.5 fully submerged, by the stage of the dive. */
  private diveAlpha(a: Actor): number {
    const st = a.stealth;
    const stages = this.rules?.unitById[a.defId]?.naval?.submerge?.cloakStages ?? 0;
    if (!st || stages <= 0) return 1;
    return 1 - (0.5 * Math.min(st.stage, stages)) / stages;
  }

  private drawProjectile(a: Actor, viewX: number, viewY: number, viewW: number, viewH: number): number {
    const art = this.art;
    const pdef = this.rules?.projectileById[a.defId];
    const id = projectileSpriteId(a.defId, pdef?.invisible === true);
    if (!art || !id || !art.has(id)) return 0;
    const sprite = art.sprite(id)!;
    const at = this.drawPosition(a.id, a.pos!.x, a.pos!.y);
    if (at.x < viewX - CELL_PX || at.y < viewY - CELL_PX || at.x > viewX + viewW + CELL_PX || at.y > viewY + viewH + 3 * CELL_PX) return 0;
    const lift = toPx(a.pos!.height);
    const f = art.getFrame(id, 'idle', facingIndex(a.facing ?? 0, sprite.facings ?? 1), stepAt(sprite, 'idle', this.now() + a.id * 37));
    if (!f) return 0;
    const x = Math.round(at.x);
    const y = Math.round(at.y);
    const s = this.projectiles.take();
    s.texture = f.texture;
    s.position.set(x + f.dx, y - Math.round(lift) + f.dy);
    // A shell in the air casts its own silhouette on the ground.
    if (lift > 0) this.shadows?.add(f.texture, x + f.dx, y + f.dy, 0x000000);
    return 1;
  }

  /** Walls in view, from the overlay layer. */
  private drawWalls(viewX: number, viewY: number, viewW: number, viewH: number): number {
    const art = this.art;
    const rules = this.rules;
    if (!art || !rules) return 0;
    const { overlay, overlayType, overlayLevel } = this.state;
    const { w, h } = this.state.map;
    const x0 = Math.max(0, Math.floor(viewX / CELL_PX) - 1);
    const y0 = Math.max(0, Math.floor(viewY / CELL_PX));
    const x1 = Math.min(w - 1, Math.floor((viewX + viewW) / CELL_PX));
    const y1 = Math.min(h - 1, Math.floor((viewY + viewH) / CELL_PX) + 1);
    let n = 0;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const c = y * w + x;
        if (overlay[c] !== OVERLAY.wall) continue;
        const def = rules.structures[overlayType[c]!];
        const id = def ? firstKnown((sid) => art.has(sid), wallSpriteIds(def.id)) : null;
        if (!id) continue;
        const sprite = art.sprite(id)!;
        const pick = wallPick(wallMask(overlay, overlayType, w, h, x, y), overlayLevel[c]!);
        const s = this.walls.take();
        s.zIndex = sortKey(y * CELL_PX + CELL_PX - 1, 0);
        if (this.place(s, id, sprite, { ...pick, anim: pickAnim(sprite, pick.anim) }, x * CELL_PX, y * CELL_PX, undefined)) n++;
      }
    }
    return n;
  }

  /** Places, culls and animates every actor for a view rectangle in world pixels. Call `shadows.begin()` first. */
  update(viewX: number, viewY: number, viewW: number, viewH: number): void {
    this.frameNo++;
    this.walls.begin();
    this.projectiles.begin();
    let drawn = 0;
    let sprites = 0;
    const alive = new Set<ActorId>();
    for (const a of this.state.actors) {
      if (!a.pos) continue;
      alive.add(a.id);
      // Not drawn: its sprites stay in the pool, hidden like a culled actor's.
      if (this.hidden?.(a)) continue;
      let n: number;
      if (a.projectile) n = a.dead ? 0 : this.drawProjectile(a, viewX, viewY, viewW, viewH);
      else if (a.structure) n = this.drawStructure(a, viewX, viewY, viewW, viewH);
      else n = this.drawUnit(a, viewX, viewY, viewW, viewH);
      if (n > 0) drawn++;
      sprites += n;
    }
    sprites += this.drawWalls(viewX, viewY, viewW, viewH);
    this.walls.finish();
    this.projectiles.finish();
    for (const [id, r] of this.records) {
      if (r.seen === this.frameNo) continue;
      if (alive.has(id)) {
        // Still in the world but not drawn this frame (culled or no art).
        r.body.visible = false;
        if (r.turret) r.turret.visible = false;
        continue;
      }
      r.body.destroy();
      r.turret?.destroy();
      this.records.delete(id);
    }
    this.stat = { actors: this.state.actors.length, drawn, sprites };
  }

  stats(): ActorLayerStats {
    return this.stat;
  }

  destroy(): void {
    this.container.destroy({ children: true });
  }
}
