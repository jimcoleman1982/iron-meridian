/**
 * Shots in flight (card 302), written from research/02 section 2.2 and
 * "What this means" item 5.
 *
 * A shot from an invisible weapon at speed 100 lands the tick it is fired.
 * Everything else becomes a projectile actor: it has a position (and a
 * height while an arcing shell is in the air), a flight facing, a speed in
 * leptons per tick and a fuse (distance / speed + 4 ticks). Each tick it
 * moves toward its aim point:
 * - a flat shot flies the straight line to the point it was aimed at,
 * - a homing shot (homingRot above 0) follows its target, turning at most
 *   homingRot facing units per tick, and keeps the miss offset it was
 *   launched with,
 * - an arcing shell flies the straight line at a ground speed of weapon
 *   speed + distance / 32 (at least 25) while it climbs and falls by the
 *   gravity constant; it bursts on its aim point, so it lands on the cell
 *   it was aimed at (scatter included).
 * It bursts when it reaches the aim point (once armed), or where it is
 * when the fuse runs out.
 *
 * Scatter (inaccuracy): the miss is distance / 16 - 64 leptons, clamped to
 * 0..2 cells for arcing shells (a random point within that circle) and
 * 0..1 cell for straight shots (over or under along the line of fire).
 *
 * A burst on a flying target, or with a damage override, or with a spread
 * 0 warhead, hits the target alone through applyDamage when it lands within
 * `directHitLeptons` of it. Any other burst is an explosion through
 * areaDamage with the stepped falloff, so the warhead's spread decides who
 * nearby gets hurt (friendly fire on).
 */
import { clamp, distance, facingFromDelta, facingStep, idiv, leptonToCell, turnToward } from '../../core/fixed';
import { NO_ACTOR, type ActorId } from '../../core/ids';
import { rngRange, type RngState } from '../../core/rng';
import type { RuleConstants, WeaponRules } from '../rules/load';
import type { Actor, Position } from '../types';
import type { World } from '../world';
import { addActor, getActor } from '../world';
import { applyDamage, areaDamage } from './damage';

type ScatterConstants = Pick<
  RuleConstants,
  'scatterDistanceDivisor' | 'scatterDistanceOffset' | 'arcingScatterMaxLeptons' | 'straightScatterMaxLeptons'
>;

/** Largest miss, in leptons, of an inaccurate shot over a distance. */
export function scatterRadius(k: ScatterConstants, distanceLeptons: number, arcing: boolean): number {
  const cap = arcing ? k.arcingScatterMaxLeptons : k.straightScatterMaxLeptons;
  return clamp(idiv(distanceLeptons, k.scatterDistanceDivisor) - k.scatterDistanceOffset, 0, cap);
}

/**
 * Where an inaccurate shot from (fx, fy) aimed at (tx, ty) really goes.
 * Arcing: a random point at most the scatter radius from the aim point.
 * Straight: the aim point moved along the line of fire by up to the radius
 * either way. Draws from the sim RNG only when the radius is above 0.
 */
export function scatterAim(
  rng: RngState,
  k: ScatterConstants,
  fx: number,
  fy: number,
  tx: number,
  ty: number,
  arcing: boolean,
): { x: number; y: number } {
  const r = scatterRadius(k, distance(tx - fx, ty - fy), arcing);
  if (r <= 0) return { x: tx, y: ty };
  if (arcing) {
    const dir = rngRange(rng, 0, 255);
    const s = facingStep(dir, rngRange(rng, 0, r));
    return { x: tx + s.dx, y: ty + s.dy };
  }
  const s = facingStep(facingFromDelta(tx - fx, ty - fy), rngRange(rng, -r, r));
  return { x: tx + s.dx, y: ty + s.dy };
}

/** The map cell holding a lepton point, clamped onto the map. */
function cellOf(world: World, x: number, y: number): number {
  const map = world.state.map;
  const cx = clamp(leptonToCell(x), 0, map.w - 1);
  const cy = clamp(leptonToCell(y), 0, map.h - 1);
  return cy * map.w + cx;
}

/** True for a shot that lands the tick it is fired. */
export function isInstant(world: World, w: WeaponRules): boolean {
  return w.speed >= 100 && world.rules.projectileById[w.projectile]?.invisible === true;
}

/**
 * Starts a projectile from `from` toward the aim point (scatter already
 * applied). `target` is the actor fired at, if any. Returns its actor id.
 */
export function launchProjectile(
  world: World,
  shooter: Actor,
  w: WeaponRules,
  target: Actor | undefined,
  from: { x: number; y: number },
  aim: { x: number; y: number },
): ActorId {
  const { state, rules } = world;
  const k = rules.constants;
  const def = rules.projectileById[w.projectile]!;
  const dist = distance(aim.x - from.x, aim.y - from.y);
  let speed = w.speedLeptons < 1 ? 1 : w.speedLeptons;
  if (w.turboBoost && (target?.pos?.height ?? 0) > 0) speed = idiv(speed * 3, 2);
  let riser = 0;
  if (def.arcing) {
    speed += idiv(dist, k.arcSpeedDistanceDivisor);
    if (speed < k.arcMinSpeed) speed = k.arcMinSpeed;
    riser = idiv(idiv(dist, 2), speed + 1) * k.arcGravity;
    if (riser < k.arcMinRiser) riser = k.arcMinRiser;
  }
  const homing = def.homingRot > 0 && target?.pos !== undefined;
  const pos: Position = { x: from.x, y: from.y, cell: cellOf(world, from.x, from.y), height: 0 };
  const actor = addActor(state, {
    defId: def.id,
    typeIndex: def.index,
    owner: shooter.owner,
    pos,
    facing: facingFromDelta(aim.x - from.x, aim.y - from.y),
    projectile: {
      weapon: w.index,
      source: shooter.id,
      target: target?.id ?? NO_ACTOR,
      tx: aim.x,
      ty: aim.y,
      ox: homing ? aim.x - target.pos!.x : 0,
      oy: homing ? aim.y - target.pos!.y : 0,
      speed,
      fuse: idiv(dist, speed) + k.projectileFuseExtraTicks,
      age: 0,
      riser,
    },
  });
  return actor.id;
}

/**
 * A shot lands at (x, y): emits `impact`, then deals the damage (see the
 * file header for direct hits versus explosions).
 */
export function detonate(world: World, w: WeaponRules, sourceId: ActorId, targetId: ActorId, x: number, y: number): void {
  const { state, rules } = world;
  const k = rules.constants;
  world.events.push({ kind: 'impact', tick: state.tick, weapon: w.id, source: sourceId, x, y });
  const warhead = rules.warheadById[w.warhead];
  if (!warhead) return;
  const source = sourceId === NO_ACTOR ? null : sourceId;
  const target = targetId === NO_ACTOR ? undefined : getActor(state, targetId);
  const direct = warhead.spread === 0 || w.damageOverride !== 'none';
  if (target?.pos && !target.dead && (direct || target.pos.height > 0)) {
    const d = distance(target.pos.x - x, target.pos.y - y);
    if (d <= k.directHitLeptons) applyDamage(world, target.id, w.damage, w.warhead, source, d, w.damageOverride);
    return;
  }
  if (direct) return;
  areaDamage(world, { x, y }, k.explosionRadiusLeptons, w.damage, w.warhead, source, 'stepped');
}

function burst(world: World, a: Actor, x: number, y: number): void {
  const p = a.projectile!;
  const pos = a.pos!;
  pos.x = x;
  pos.y = y;
  pos.cell = cellOf(world, x, y);
  pos.height = 0;
  a.dead = true;
  const w = world.rules.weapons[p.weapon];
  if (w) detonate(world, w, p.source, p.target, x, y);
}

/** Moves one projectile one tick, and bursts it when it arrives or its fuse runs out. */
export function updateProjectile(world: World, a: Actor): void {
  const p = a.projectile;
  const pos = a.pos;
  if (!p || !pos) return;
  const { state, rules } = world;
  const w = rules.weapons[p.weapon];
  const def = w ? rules.projectileById[w.projectile] : undefined;
  if (!w || !def) {
    a.dead = true;
    return;
  }
  p.age++;
  p.fuse--;
  const homing = def.homingRot > 0 && p.target !== NO_ACTOR;
  if (homing) {
    const t = getActor(state, p.target);
    if (t?.pos && !t.dead) {
      p.tx = t.pos.x + p.ox;
      p.ty = t.pos.y + p.oy;
    }
    a.facing = turnToward(a.facing ?? 0, facingFromDelta(p.tx - pos.x, p.ty - pos.y), def.homingRot);
  }
  if (p.riser !== 0 || pos.height > 0) {
    pos.height += p.riser;
    p.riser -= rules.constants.arcGravity;
    if (pos.height < 0) pos.height = 0;
  }
  const dx = p.tx - pos.x;
  const dy = p.ty - pos.y;
  const left = distance(dx, dy);
  const armed = p.age >= def.armTicks;
  if (left <= p.speed) {
    if (armed) {
      burst(world, a, p.tx, p.ty);
      return;
    }
  } else if (homing) {
    const s = facingStep(a.facing ?? 0, p.speed);
    pos.x += s.dx;
    pos.y += s.dy;
  } else {
    pos.x += idiv(dx * p.speed, left);
    pos.y += idiv(dy * p.speed, left);
  }
  pos.cell = cellOf(world, pos.x, pos.y);
  if (p.fuse <= 0) burst(world, a, pos.x, pos.y);
}
