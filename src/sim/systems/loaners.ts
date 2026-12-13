/**
 * Off-map loaner aircraft (card 802), written from research/08 section 1.3
 * and research/10 section 3.6 and "What this means" item 9: the one helper
 * the airfield powers (and later parabombs) fly with.
 *
 * `spawnLoaner` puts the power's aircraft (the spy plane or the cargo
 * plane from the content) at its flight level on the edge of the playable
 * area nearest the power's source structure (the target when there is
 * none), facing the target. The original sent its loaners in from the
 * house's side of the map; the nearest edge to the base is our reading.
 *
 * `updateLoaner` runs instead of the aircraft system for an actor with a
 * `loaner` component (tick.ts routes it). Phases:
 * - inbound: fixed-wing steering toward the target cell's center
 *   (aircraft.ts jetSteer, so the plane flies a pursuit curve at full
 *   speed and never stops). Within LOANER_ARRIVE_LEPTONS of it the plane
 *   acts: `loanerArrived`, then the spy plane's photo (revealDisc of the
 *   power's radiusCells for the owner, once) and it turns outbound; a
 *   cargo plane starts dropping.
 * - dropping: flying straight on, one passenger jumps every
 *   PARADROP_INTERVAL_TICKS, landing on the free spot nearest the target
 *   cell within DROP_ZONE_CELLS (a rifleman of the owner, guarding where
 *   it lands, `paradropped` with the plane's point and height for the
 *   parachute). A jumper with no free spot in the drop zone is lost. Then
 *   outbound.
 * - outbound: straight on along its heading until the next step would
 *   leave the playable area, where it leaves the world (retired: removed
 *   at the end of the tick, no death).
 *
 * A loaner has no `mobile` component and the selection never offers it; it
 * runs only this function, so any order sent to it changes nothing it
 * does. It is a flying aircraft like any other to the enemy: AA weapons
 * can shoot it down. Shot down (our call, documented): it dies like any
 * aircraft with no crew; passengers still aboard die with it, so a drop
 * cut short lands only those who already jumped, and a spy plane killed
 * before the target takes no photo. The power's charge is spent either
 * way, as in the original.
 */
import { distance, facingFromDelta, facingStep, LEPTONS_PER_CELL } from '../../core/fixed';
import type { PlayerId } from '../../core/ids';
import { nearestCell } from '../path/groupDest';
import { MISSION } from '../rules/schema';
import type { Actor, LoanerState } from '../types';
import type { World } from '../world';
import { jetForward, jetSteer, setPoint } from './aircraft';
import { retireActor } from './death';
import { canSpawnAt, spawnAircraft, spawnUnit } from './spawn';
import { cellPoint, supportPowerRecord } from './supportPowers';
import { revealDisc } from './vision';

/** Loaner phases (`LoanerState.phase`). */
export const LOANER_PHASE = { inbound: 0, dropping: 1, outbound: 2 } as const;

/** A loaner acts once it is this close to the target's center: one cell (ours). */
export const LOANER_ARRIVE_LEPTONS = LEPTONS_PER_CELL;
/** Ticks between paratroopers jumping (ours: five jumps over about a second). */
export const PARADROP_INTERVAL_TICKS = 3;
/** Paratroopers land within this many cells of the target (research/10 section 3.6: DropZoneRadius 4, ra1-rules). */
export const DROP_ZONE_CELLS = 4;

/** The playable area in leptons: [x0, y0] inclusive to [x1, y1] exclusive. */
function playArea(world: World): { x0: number; y0: number; x1: number; y1: number } {
  const b = world.state.map.bounds;
  return { x0: b.x * LEPTONS_PER_CELL, y0: b.y * LEPTONS_PER_CELL, x1: (b.x + b.w) * LEPTONS_PER_CELL, y1: (b.y + b.h) * LEPTONS_PER_CELL };
}

/** The entry point: on the playable area's edge nearest `from`, level with it. */
function entryPoint(world: World, from: { x: number; y: number }): { x: number; y: number } {
  const r = playArea(world);
  const left = from.x - r.x0;
  const right = r.x1 - 1 - from.x;
  const top = from.y - r.y0;
  const bottom = r.y1 - 1 - from.y;
  const min = Math.min(left, right, top, bottom);
  if (min === left) return { x: r.x0, y: from.y };
  if (min === right) return { x: r.x1 - 1, y: from.y };
  if (min === top) return { x: from.x, y: r.y0 };
  return { x: from.x, y: r.y1 - 1 };
}

/**
 * Sends a loaner: puts aircraft `defId` for `owner` at its flight level on
 * the map edge nearest `source` (the target when absent), heading for
 * `cell`, carrying `payload` passengers. Returns the plane, or undefined
 * (nothing changed) when the def or cell is bad.
 */
export function spawnLoaner(world: World, owner: PlayerId, defId: string, power: string, cell: number, source: Actor | undefined, payload: number): Actor | undefined {
  const state = world.state;
  const def = world.rules.unitById[defId];
  if (!def || def.kind !== 'aircraft' || !Number.isInteger(cell) || cell < 0 || cell >= state.map.w * state.map.h) return undefined;
  const t = cellPoint(state.map.w, cell);
  const from = source?.pos ? { x: source.pos.x, y: source.pos.y } : t;
  const at = entryPoint(world, from);
  const facing = facingFromDelta(t.x - at.x, t.y - at.y);
  const plane = spawnAircraft(world, defId, owner, at.x, at.y, { landed: false, facing, mission: MISSION.sleep });
  if (!plane) return undefined;
  // Not selectable, takes no orders: no movement component (the selection only offers movers).
  delete plane.mobile;
  plane.loaner = { power, cell, tx: t.x, ty: t.y, phase: LOANER_PHASE.inbound, payload: payload > 0 ? payload : 0, timer: 0 };
  return plane;
}

/** One tick of a loaner (see the file header). */
export function updateLoaner(world: World, a: Actor): void {
  const l = a.loaner;
  const def = world.rules.unitById[a.defId];
  if (!l || !def || !a.pos) return;
  switch (l.phase) {
    case LOANER_PHASE.inbound:
      jetSteer(world, a, def, l.tx, l.ty);
      if (distance(l.tx - a.pos.x, l.ty - a.pos.y) <= LOANER_ARRIVE_LEPTONS) arrive(world, a, l);
      return;
    case LOANER_PHASE.dropping:
      jetForward(world, a, def);
      if (l.timer > 0) {
        l.timer--;
        return;
      }
      jump(world, a, l);
      return;
    default:
      outbound(world, a, def.maxSpeed);
  }
}

/** Over the target: announce, then the photo, or the first jump. */
function arrive(world: World, a: Actor, l: LoanerState): void {
  world.events.push({ kind: 'loanerArrived', tick: world.state.tick, id: a.id, owner: a.owner, power: l.power, cell: l.cell });
  if (l.payload > 0) {
    l.phase = LOANER_PHASE.dropping;
    jump(world, a, l);
    return;
  }
  const radius = supportPowerRecord(world.rules, l.power)?.def.radiusCells ?? 0;
  if (radius > 0) revealDisc(world, a.owner, l.cell, radius);
  l.phase = LOANER_PHASE.outbound;
}

/** One paratrooper jumps and lands on the free spot nearest the target (lost when the drop zone is full). */
function jump(world: World, a: Actor, l: LoanerState): void {
  const state = world.state;
  const unit = supportPowerRecord(world.rules, l.power)?.def.payloadUnit;
  l.payload--;
  l.timer = PARADROP_INTERVAL_TICKS - 1;
  if (unit) {
    const cell = nearestCell(state.map, l.cell, DROP_ZONE_CELLS, (c) => canSpawnAt(world, unit, a.owner, c));
    const man = cell >= 0 ? spawnUnit(world, unit, a.owner, cell, { facing: a.facing ?? 0, mission: MISSION.guard, home: cell }) : undefined;
    if (man) {
      const pos = a.pos!;
      world.events.push({ kind: 'paradropped', tick: state.tick, id: man.id, owner: a.owner, from: a.id, cell, x: pos.x, y: pos.y, height: pos.height });
    }
  }
  if (l.payload <= 0) {
    l.payload = 0;
    l.timer = 0;
    l.phase = LOANER_PHASE.outbound;
  }
}

/** Straight on; gone once the next step would leave the playable area. */
function outbound(world: World, a: Actor, speed: number): void {
  const pos = a.pos!;
  const s = facingStep(a.facing ?? 0, speed);
  const x = pos.x + s.dx;
  const y = pos.y + s.dy;
  const r = playArea(world);
  if (x < r.x0 || y < r.y0 || x >= r.x1 || y >= r.y1) {
    retireActor(world, a);
    return;
  }
  setPoint(world, a, x, y);
}

/** True for an actor that is a loaner aircraft (the selection and the cursor skip it). */
export function isLoaner(a: Pick<Actor, 'loaner'>): boolean {
  return a.loaner !== undefined;
}
