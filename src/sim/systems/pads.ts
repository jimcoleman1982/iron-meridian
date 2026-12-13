/**
 * Pads (card 801), written from research/08 sections 2.1 to 2.3 and items 3
 * and 4 of its section 7.
 *
 * Helipads and airfields (structures with `reloadsAmmo`) are reservation
 * resources. Each holds exactly one aircraft (`PadState.dock`), whether
 * that aircraft is parked on it or away on a sortie; the aircraft names
 * the pad back in `AirState.pad`. The aircraft a pad delivers at
 * production, and the helipad's free helicopter, is assigned to that pad
 * and parks on it. The assignment holds until the aircraft dies, the pad
 * dies, is sold or captured, or the aircraft is sent to another pad, so
 * every aircraft comes home to its own pad (as in the original, one pad
 * per helicopter: a pad never serves two).
 *
 * An aircraft that needs a pad and finds none free (its own is gone, or it
 * never had one) waits in line at the nearest pad that reloads it
 * (`PadState.queue`, first come first served): a helicopter lands on open
 * ground near it, a jet circles over it. When the pad's aircraft is gone
 * the pad goes to the first in line, which flies over and lands.
 * Helicopter production is not limited by the pad count, so a helicopter
 * built while every pad is taken starts in line; jet production is capped
 * by the airfield count (padLimited, the tech tree's `padLimit` refusal).
 *
 * Reload (reloadOnPad): only while landed on its own pad, one ammo point
 * per `padReloadTicksPerAmmo` (36) ticks, times the owner's
 * `padReloadPercent` (card 402: 100 at full power, up to 200 in low
 * power). One aircraft per pad, so reloading is serial per pad. The pad
 * does not repair.
 *
 * Everything here keeps itself right lazily, in id order: a pad drops an
 * assignment or a queue entry that no longer holds on its own tick
 * (updatePad), and an aircraft drops a pad that no longer serves it on
 * its own tick (aircraft.ts), so a pad that dies simply stops serving and
 * its aircraft find another or land on the ground.
 */
import { distance, idiv } from '../../core/fixed';
import { NO_ACTOR, type PlayerId } from '../../core/ids';
import type { Rules, StructureRules, UnitRules } from '../rules/load';
import { MISSION } from '../rules/schema';
import type { Actor, PadState, PlayerState, WorldState } from '../types';
import type { World } from '../world';
import { getActor } from '../world';
import type { Holdings } from './techTree';
import { AIR_TASK } from './aircraft';
import { spawnAircraft } from './spawn';

/** Structure state idle (STRUCTURE_STATE in structures.ts; repeated to avoid an import cycle). */
const IDLE = 2;

/** True for a structure def that reloads aircraft: helipad and airfield. */
export function isPadDef(def: Pick<StructureRules, 'reloadsAmmo'> | undefined): boolean {
  return def?.reloadsAmmo === true;
}

/** A pad component for a new pad structure: no aircraft, nobody waiting. */
export function newPad(): PadState {
  return { dock: NO_ACTOR, queue: [] };
}

/**
 * Does this pad serve this aircraft now? It must be a live, finished pad of
 * the aircraft's owner whose def is in the aircraft's `rearmAt`.
 */
export function padServes(world: World, pad: Actor | undefined, a: Actor): pad is Actor {
  if (!pad?.pad || pad.dead || !pad.pos || pad.structure?.state !== IDLE || pad.owner !== a.owner) return false;
  return world.rules.unitById[a.defId]?.rearmAt.includes(pad.defId) === true;
}

/** Takes the aircraft out of its pad's wait queue, if it is in one. */
export function leaveQueue(world: World, a: Actor): void {
  const air = a.air;
  if (!air || air.queue === NO_ACTOR) return;
  const q = getActor(world.state, air.queue)?.pad?.queue;
  if (q) {
    const i = q.indexOf(a.id);
    if (i >= 0) q.splice(i, 1);
  }
  air.queue = NO_ACTOR;
}

/** Gives up the aircraft's pad (the pad becomes free for the next in line) and its place in any queue. */
export function releasePad(world: World, a: Actor): void {
  const air = a.air;
  if (!air) return;
  if (air.pad !== NO_ACTOR) {
    const pad = getActor(world.state, air.pad)?.pad;
    if (pad && pad.dock === a.id) pad.dock = NO_ACTOR;
    air.pad = NO_ACTOR;
  }
  leaveQueue(world, a);
}

/** Assigns a free pad to the aircraft, giving up any pad or queue place it had. */
export function assignPad(world: World, a: Actor, pad: Actor): void {
  if (!a.air || !pad.pad) return;
  releasePad(world, a);
  const q = pad.pad.queue;
  const i = q.indexOf(a.id);
  if (i >= 0) q.splice(i, 1);
  pad.pad.dock = a.id;
  a.air.pad = pad.id;
}

/** Puts the aircraft at the back of a pad's wait queue (once). */
export function joinQueue(world: World, a: Actor, pad: Actor): void {
  if (!a.air || !pad.pad || a.air.queue === pad.id) return;
  leaveQueue(world, a);
  pad.pad.queue.push(a.id);
  a.air.queue = pad.id;
}

/**
 * The nearest pad that serves the aircraft, measured from a lepton point;
 * with `free`, only pads no aircraft holds. Ties go to the lower id.
 */
export function nearestPad(world: World, a: Actor, x: number, y: number, free: boolean): Actor | undefined {
  let best: Actor | undefined;
  let bestD = 0;
  for (const p of world.state.actors) {
    if (!p.pad || !padServes(world, p, a)) continue;
    if (free && p.pad.dock !== NO_ACTOR && p.pad.dock !== a.id) continue;
    const d = distance(p.pos!.x - x, p.pos!.y - y);
    if (!best || d < bestD) {
      best = p;
      bestD = d;
    }
  }
  return best;
}

/**
 * One tick of a pad, from its structure's tick: drop an assignment whose
 * aircraft is gone, another player's or now assigned elsewhere; drop queue
 * entries that no longer wait here; then, while the pad is finished and
 * free, hand it to the first in line, which heads home to it.
 */
export function updatePad(world: World, s: Actor): void {
  const pad = s.pad;
  if (!pad) return;
  const state = world.state;
  if (pad.dock !== NO_ACTOR) {
    const d = getActor(state, pad.dock);
    if (!d || d.dead || d.owner !== s.owner || d.air?.pad !== s.id) pad.dock = NO_ACTOR;
  }
  if (pad.queue.length > 0) {
    pad.queue = pad.queue.filter((id) => {
      const q = getActor(state, id);
      return q !== undefined && !q.dead && q.owner === s.owner && q.air?.queue === s.id && q.air.pad === NO_ACTOR;
    });
  }
  if (pad.dock !== NO_ACTOR || s.structure?.state !== IDLE) return;
  while (pad.queue.length > 0) {
    const q = getActor(state, pad.queue.shift()!)!;
    if (!padServes(world, s, q)) {
      q.air!.queue = NO_ACTOR;
      continue;
    }
    q.air!.queue = NO_ACTOR;
    pad.dock = q.id;
    q.air!.pad = s.id;
    if (q.air!.task !== AIR_TASK.unload) q.air!.task = AIR_TASK.home;
    return;
  }
}

/** Ticks one ammo point takes on a pad for this player: 36 at full power, up to 72 in low power. */
export function reloadTicks(world: World, p: PlayerState | undefined): number {
  const t = idiv(world.rules.constants.padReloadTicksPerAmmo * (p?.padReloadPercent ?? 100), 100);
  return t < 1 ? 1 : t;
}

/** One tick of reloading for an aircraft parked on its own pad: one ammo point per reloadTicks. */
export function reloadOnPad(world: World, a: Actor): void {
  const w = a.weapon;
  const def = world.rules.unitById[a.defId];
  if (!w || !def) return;
  if (def.ammo <= 0 || w.ammo < 0 || w.ammo >= def.ammo) {
    w.reload = 0;
    return;
  }
  if (++w.reload >= reloadTicks(world, world.state.players[a.owner])) {
    w.ammo++;
    w.reload = 0;
  }
}

/**
 * Jet production cap (research/08 section 2.1): a def flagged
 * `capByPadCount` cannot be started while the player's live capped
 * aircraft number at least its finished pads of the def's `padType`.
 * Helicopters are not capped.
 */
export function padLimited(state: WorldState, rules: Rules, player: PlayerId, def: UnitRules, h: Holdings): boolean {
  const air = def.air;
  if (!air?.capByPadCount) return false;
  const padType = air.padType ?? def.rearmAt[0];
  let pads = 0;
  for (const s of h.structures) if (s.defId === padType) pads++;
  let jets = 0;
  for (const a of state.actors) {
    if (a.dead || a.owner !== player) continue;
    if (rules.unitById[a.defId]?.air?.capByPadCount) jets++;
  }
  return jets >= pads;
}

/**
 * Puts a new aircraft of `defId` on a pad of the player's, assigned to it:
 * the first of `pads` (in the order given) that is free, landed on it. When
 * every pad is taken, it starts in the air over the first one, heading home
 * (so it waits in line). Returns the aircraft, or undefined when `pads` is
 * empty or the def is not an aircraft.
 */
export function deliverAircraft(world: World, defId: string, owner: PlayerId, pads: readonly Actor[]): Actor | undefined {
  const def = world.rules.unitById[defId];
  if (!def || def.kind !== 'aircraft' || pads.length === 0) return undefined;
  for (const pad of pads) {
    if (!pad.pad || !pad.pos || pad.pad.dock !== NO_ACTOR) continue;
    const a = spawnAircraft(world, def.id, owner, pad.pos.x, pad.pos.y, { landed: true, facing: 0, mission: MISSION.guard });
    if (!a) continue;
    assignPad(world, a, pad);
    return a;
  }
  const first = pads[0]!;
  const a = spawnAircraft(world, def.id, owner, first.pos!.x, first.pos!.y, { landed: false, facing: 0, mission: MISSION.guard });
  if (a?.air) a.air.task = AIR_TASK.home;
  return a;
}

/**
 * A helipad that has just finished its build-up delivers its free attack
 * helicopter (the def's `bundledUnit` for the owner's faction) onto itself
 * (research/08 section 1, "Free helicopter").
 */
export function deliverFreeAircraft(world: World, s: Actor): void {
  const def = world.rules.structureById[s.defId];
  const p = world.state.players[s.owner];
  if (!def || !p || !s.pad) return;
  const unitId = def.bundledUnit?.[p.faction];
  if (!unitId || world.rules.unitById[unitId]?.kind !== 'aircraft') return;
  const a = deliverAircraft(world, unitId, s.owner, [s]);
  if (a) world.events.push({ kind: 'unitProduced', tick: world.state.tick, id: a.id, owner: s.owner, defId: a.defId, factory: s.id });
}
