/**
 * Effects from the atlas (card 607), driven by sim events and read-only
 * sim state, on their own render clock. A pooled list of short-lived
 * sprites; nothing here touches the sim or its RNG (the jitter and timing
 * below use a cosmetic RNG of the layer's own).
 *
 * - `fired`: a muzzle flash (`fx.muzzle_{small,cannon,rocket}`, 8 facings
 *   by the gun facing) at the barrel tip: the sim's muzzle point for units
 *   with barrel data, else the body sprite's `barrelTip` for the facing.
 *   The arc weapon draws a jittering bolt (`proj.arc_bolt`, stretched and
 *   turned) from the emitter to its target instead.
 * - `impact`: a hit by warhead and surface (`impactFx`): dirt, water or
 *   armor (a vehicle, ship, building or wall in the cell).
 * - `destroyed`: the explosion by death kind (`deathExplosion`); a
 *   collapsing structure adds `fx.collapse_dust` and a few smaller blasts
 *   over its footprint; a burning or electrocuted soldier gets flames or
 *   sparks over the body (the body itself plays dieShot or dieBlast in the
 *   actor layer).
 * - Structures at or below the yellow health threshold (50%) puff
 *   `fx.smoke_puff` from a random point of the footprint now and then.
 * - Card 802: `paradropped` (and card 801's parachuting pilot,
 *   `survivorSpawned` with `parachute`): `fx.parachute` sways down onto
 *   the soldier's landing spot over PARACHUTE_MS from the plane's height,
 *   and the actor layer lifts the soldier the same way (noteParachute), so
 *   the canopy rides on him all the way down.
 */
import { Container, Sprite } from 'pixi.js';
import { CELL_PX, LEPTONS_PER_CELL } from '../core/fixed';
import type { ActorId } from '../core/ids';
import type { SimEvent, SimEventOf } from '../sim/events';
import { OVERLAY } from '../sim/map/cells';
import { LAND } from '../sim/map/types';
import type { Rules } from '../sim/rules/load';
import { footprintOf, STRUCTURE_STATE } from '../sim/systems/structures';
import type { Actor, WorldState } from '../sim/types';
import { getActor } from '../sim/world';
import type { SpriteAtlas } from './atlas';
import { facingIndex } from './atlasData';
import { animMs, deathExplosion, firstKnown, infantryDeathFx, impactFx, muzzleType, partSpriteIds, stepAt, type Surface } from './spriteLookup';

/** Where and how far through its tick an actor is drawn: the actor layer's interpolation. */
export interface EffectsView {
  drawPosition(id: ActorId, x: number, y: number): { x: number; y: number };
  readonly blend: number;
  /** Card 802: draw this soldier lifted by `px`, falling to the ground over `ms` from render time `born`. */
  noteParachute?(id: ActorId, px: number, ms: number, born: number): void;
}

/** How long a parachute takes to come down, in ms (ours, cosmetic). */
export const PARACHUTE_MS = 1400;
/** The least height a parachute falls from, in pixels, so a drop always reads. */
const PARACHUTE_MIN_FALL = 30;

/** Cosmetic random numbers (mulberry32): effect jitter only, never the sim. */
export class CosmeticRng {
  constructor(private s: number) {}
  /** 0 (inclusive) to 1 (exclusive). */
  next(): number {
    this.s = (this.s + 0x6d2b79f5) | 0;
    let t = this.s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  /** An integer in lo..hi inclusive. */
  range(lo: number, hi: number): number {
    return lo + Math.floor(this.next() * (hi - lo + 1));
  }
}

/** How long a bolt of the arc stays on screen, in ms. */
export const BOLT_MS = 200;
/** How long flames burn on a soldier who died by fire, in ms. */
export const BURN_MS = 1200;
/** Smoke from a damaged structure: wait between puffs, in ms (ours, cosmetic). */
export const SMOKE_MIN_MS = 450;
export const SMOKE_MAX_MS = 1100;
/** Height of an arc emitter's tip above its footprint's center, in pixels. */
const ARC_EMITTER_LIFT = 22;

interface Effect {
  id: string;
  anim: string;
  x: number;
  y: number;
  /** Render time it starts (may be in the future for staggered blasts). */
  born: number;
  /** Total length in ms. */
  ms: number;
  facing: number;
  /** A stretched, turned sprite (the arc bolt): its end point. */
  to?: { x: number; y: number };
  /** Card 802: pixels above (x, y) at the start, falling to 0 at the end (a parachute). */
  fall?: number;
}

const toPx = (l: number): number => (l * CELL_PX) / LEPTONS_PER_CELL;

/** What a shot at a cell struck, from the sim's layers. */
export function surfaceAt(state: Pick<WorldState, 'map' | 'vehicleAt' | 'buildingAt' | 'overlay'>, cell: number): Surface {
  if (cell < 0 || cell >= state.map.w * state.map.h) return 'dirt';
  if (state.vehicleAt[cell] || state.buildingAt[cell] || state.overlay[cell] === OVERLAY.wall) return 'armor';
  const land = state.map.land[cell];
  return land === LAND.water || land === LAND.river ? 'water' : 'dirt';
}

export class EffectsLayer {
  readonly container = new Container();
  private readonly sprites: Sprite[] = [];
  private effects: Effect[] = [];
  private readonly rng = new CosmeticRng(0x607);
  private readonly smokeNext = new Map<ActorId, number>();
  private used = 0;

  constructor(
    private readonly state: WorldState,
    private readonly view: EffectsView,
    private readonly rules: Rules | null,
    private readonly art: SpriteAtlas | null,
    private readonly now: () => number = () => performance.now(),
  ) {}

  /** Effects alive or waiting to start. */
  get count(): number {
    return this.effects.length;
  }

  /** Sprites drawn in the last frame. */
  get spriteCount(): number {
    return this.used;
  }

  /** Starts an effect, unless the atlas lacks it. `delayMs` staggers it. */
  spawn(id: string, x: number, y: number, opts: { facing?: number; delayMs?: number; ms?: number; anim?: string; to?: { x: number; y: number }; fall?: number } = {}): void {
    const sprite = this.art?.sprite(id);
    if (!sprite || !this.art?.has(id)) return;
    const anim = opts.anim ?? 'idle';
    const ms = opts.ms ?? animMs(sprite, anim);
    if (ms <= 0) return;
    const e: Effect = { id, anim, x, y, born: this.now() + (opts.delayMs ?? 0), ms, facing: opts.facing ?? 0 };
    if (opts.to) e.to = opts.to;
    if (opts.fall) e.fall = opts.fall;
    this.effects.push(e);
  }

  /** Feeds one sim event (fired, impact, destroyed; others are ignored). */
  handle(e: SimEvent): void {
    if (e.kind === 'fired') this.fired(e);
    else if (e.kind === 'impact') this.impact(e);
    else if (e.kind === 'destroyed') this.destroyed(e);
    else if (e.kind === 'paradropped') this.parachute(e.id, toPx(e.height));
    else if (e.kind === 'survivorSpawned' && e.parachute) this.parachute(e.id, 0);
  }

  /** Card 802: a soldier coming down under a canopy onto where he stands now. */
  private parachute(id: ActorId, heightPx: number): void {
    const a = getActor(this.state, id);
    if (!a?.pos || !this.art?.has('fx.parachute')) return;
    const fall = Math.max(PARACHUTE_MIN_FALL, Math.round(heightPx));
    const born = this.now();
    this.spawn('fx.parachute', toPx(a.pos.x), toPx(a.pos.y) - 6, { anim: 'sway', ms: PARACHUTE_MS, fall });
    this.view.noteParachute?.(id, fall, PARACHUTE_MS, born);
  }

  private fired(e: SimEventOf<'fired'>): void {
    const w = this.rules?.weaponById[e.weapon];
    const shooter = getActor(this.state, e.id);
    if (!w || !shooter?.pos) return;
    const gun = shooter.turretFacing ?? shooter.facing ?? 0;
    if (w.warhead === 'super') {
      const target = getActor(this.state, e.target);
      if (!target?.pos) return;
      const from = this.view.drawPosition(shooter.id, shooter.pos.x, shooter.pos.y);
      const to = this.view.drawPosition(target.id, target.pos.x, target.pos.y);
      const lift = shooter.structure ? ARC_EMITTER_LIFT : 0;
      this.spawn('proj.arc_bolt', from.x, from.y - lift, { ms: BOLT_MS, to: { x: to.x, y: to.y - toPx(target.pos.height) } });
      return;
    }
    const type = muzzleType(w.projectile, w.warhead);
    if (!type) return;
    const at = this.muzzleAt(shooter, e, gun);
    this.spawn(`fx.muzzle_${type}`, at.x, at.y, { facing: facingIndex(gun, 8) });
  }

  /** Barrel tip in world pixels: the sim's muzzle point for units with barrel data, else the body sprite's barrelTip. */
  private muzzleAt(shooter: Actor, e: SimEventOf<'fired'>, gun: number): { x: number; y: number } {
    const lift = toPx(shooter.pos!.height);
    if (this.rules?.barrels[shooter.defId]) return { x: toPx(e.x), y: toPx(e.y) - lift };
    const at = this.view.drawPosition(shooter.id, shooter.pos!.x, shooter.pos!.y);
    const art = this.art;
    if (art) {
      const faction = this.state.players[shooter.owner]?.faction ?? '';
      const factions = this.rules?.unitById[shooter.defId]?.factions ?? [];
      const id = firstKnown((sid) => art.has(sid), partSpriteIds(shooter.defId, 'body', faction, factions));
      const sp = id ? art.sprite(id) : undefined;
      const tips = sp?.barrelTip;
      if (sp && tips && tips.length > 0) {
        const tip = tips[facingIndex(gun, tips.length)]!;
        return { x: at.x + tip[0] - sp.pivot[0], y: at.y - lift + tip[1] - sp.pivot[1] };
      }
    }
    return { x: at.x, y: at.y - lift };
  }

  private impact(e: SimEventOf<'impact'>): void {
    const w = this.rules?.weaponById[e.weapon];
    if (!w) return;
    const cx = Math.floor(e.x / LEPTONS_PER_CELL);
    const cy = Math.floor(e.y / LEPTONS_PER_CELL);
    const cell = cx >= 0 && cy >= 0 && cx < this.state.map.w ? cy * this.state.map.w + cx : -1;
    const id = impactFx(w.projectile, w.warhead, w.damage, surfaceAt(this.state, cell));
    if (id) this.spawn(id, toPx(e.x), toPx(e.y));
  }

  private destroyed(e: SimEventOf<'destroyed'>): void {
    const a = getActor(this.state, e.victim);
    if (!a?.pos || !a.dying) return;
    const kind = a.dying.kind;
    const at = this.view.drawPosition(a.id, a.pos.x, a.pos.y);
    const def = this.rules?.structureById[a.defId];
    if (a.structure && def) {
      const solid = footprintOf(def).filter((f) => f.kind === 'solid');
      const boom = deathExplosion(kind, solid.length);
      if (boom) this.spawn(boom, at.x, at.y);
      const w = this.state.map.w;
      const ox = (a.structure.origin % w) * CELL_PX;
      const oy = Math.floor(a.structure.origin / w) * CELL_PX;
      for (const f of solid) {
        if (this.rng.next() < 0.5) continue;
        const x = ox + f.dx * CELL_PX + this.rng.range(4, CELL_PX - 4);
        const y = oy + f.dy * CELL_PX + this.rng.range(4, CELL_PX - 4);
        this.spawn(this.rng.next() < 0.5 ? 'fx.explosion_small' : 'fx.explosion_tiny', x, y, { delayMs: this.rng.range(80, 700) });
      }
      this.spawn('fx.collapse_dust', at.x, at.y + CELL_PX / 2, { delayMs: 250 });
      return;
    }
    const boom = deathExplosion(kind);
    if (boom) {
      this.spawn(boom, at.x, at.y - toPx(a.pos.height));
      if (this.rules?.unitById[a.defId]?.kind !== 'infantry' && this.rng.next() < 0.6) {
        this.spawn('fx.explosion_tiny', at.x + this.rng.range(-6, 6), at.y + this.rng.range(-6, 4), { delayMs: this.rng.range(150, 400) });
      }
      return;
    }
    const extra = infantryDeathFx(kind);
    if (extra) this.spawn(extra, at.x, at.y - 2, extra === 'fx.fire' ? { ms: BURN_MS } : {});
  }

  /** Smoke from structures in view at or below the yellow threshold. */
  private smoke(viewX: number, viewY: number, viewW: number, viewH: number): void {
    const t = this.now();
    const yellow = this.rules?.constants.conditionYellowPercent ?? 50;
    const w = this.state.map.w;
    for (const a of this.state.actors) {
      const s = a.structure;
      if (!s || a.dead || !a.health || s.state !== STRUCTURE_STATE.idle) continue;
      if (a.health.hp * 100 > a.health.max * yellow) {
        this.smokeNext.delete(a.id);
        continue;
      }
      const def = this.rules?.structureById[a.defId];
      if (!def || def.wall) continue;
      const ox = (s.origin % w) * CELL_PX;
      const oy = Math.floor(s.origin / w) * CELL_PX;
      const fw = def.footprint.w * CELL_PX;
      const fh = def.footprint.h * CELL_PX;
      if (ox > viewX + viewW || oy > viewY + viewH || ox + fw < viewX || oy + fh < viewY) continue;
      const next = this.smokeNext.get(a.id);
      if (next === undefined) {
        this.smokeNext.set(a.id, t + this.rng.range(0, SMOKE_MIN_MS));
        continue;
      }
      if (t < next) continue;
      this.spawn('fx.smoke_puff', ox + this.rng.range(4, fw - 4), oy + this.rng.range(2, Math.max(3, fh - 10)));
      this.smokeNext.set(a.id, t + this.rng.range(SMOKE_MIN_MS, SMOKE_MAX_MS));
    }
  }

  /** Advances and draws every effect inside the view rectangle (world pixels). */
  update(viewX: number, viewY: number, viewW: number, viewH: number): void {
    this.smoke(viewX, viewY, viewW, viewH);
    const t = this.now();
    const art = this.art;
    this.used = 0;
    const margin = 3 * CELL_PX;
    let kept = 0;
    for (const e of this.effects) {
      const elapsed = t - e.born;
      if (elapsed >= e.ms) continue;
      this.effects[kept++] = e;
      if (elapsed < 0 || !art) continue;
      if (e.x < viewX - margin || e.y < viewY - margin || e.x > viewX + viewW + margin || e.y > viewY + viewH + margin) continue;
      const sp = art.sprite(e.id)!;
      const f = art.getFrame(e.id, e.anim, e.facing, stepAt(sp, e.anim, elapsed));
      if (!f) continue;
      let s = this.sprites[this.used];
      if (!s) {
        s = new Sprite();
        this.sprites.push(s);
        this.container.addChild(s);
      }
      this.used++;
      s.visible = true;
      s.texture = f.texture;
      if (e.to) {
        // The bolt segment, pivot on its start, stretched and turned to reach the target.
        const dx = e.to.x - e.x;
        const dy = e.to.y - e.y;
        s.pivot.set(-f.dx, -f.dy);
        s.position.set(Math.round(e.x), Math.round(e.y));
        s.rotation = Math.atan2(dy, dx);
        s.scale.set(Math.max(0.1, Math.hypot(dx, dy) / Math.max(1, sp.canvas[0])), 1);
      } else {
        s.pivot.set(0, 0);
        s.rotation = 0;
        s.scale.set(1, 1);
        const lift = e.fall ? Math.round(e.fall * (1 - elapsed / e.ms)) : 0;
        s.position.set(Math.round(e.x) + f.dx, Math.round(e.y) - lift + f.dy);
      }
    }
    this.effects.length = kept;
    for (let i = this.used; i < this.sprites.length; i++) this.sprites[i]!.visible = false;
  }

  destroy(): void {
    this.container.destroy({ children: true });
  }
}
