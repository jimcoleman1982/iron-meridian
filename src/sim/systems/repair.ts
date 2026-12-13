/**
 * Repair (card 405), written from research/01 section 2.5 and research/03
 * section 6b: the structure wrench and the service depot.
 *
 * The wrench. `toggleRepair` turns repair on for an own, finished,
 * repairable, damaged structure (walls, barrels and mines are not
 * repairable), or off. While it is on, every `repairStepTicks` (14) ticks
 * the structure gains `repairStepHp` (7) and its owner pays one step. When
 * the step cannot be paid the repair stops (it is not paused; the player
 * turns it on again), with insufficientFunds at most once per
 * insufficientFundsAlertTicks; it also stops at full HP, when the
 * structure starts selling and when it changes hands. `repairChanged`
 * fires every time the wrench goes on or off.
 *
 * What a step costs. A full repair from 0 HP costs `repairCostPercent`
 * (20) of the structure's valueForRefund (its cost, less a bundled unit).
 * Each step charges its share of that total for the hit points it adds:
 * `floor(value x percent x hpAfter / (100 x maxHp)) - floor(value x percent
 * x hpBefore / (100 x maxHp))` (repairCharge). The two floors telescope, so
 * any repair from h to full costs exactly the total less what h was worth,
 * within one credit, and a full repair is 20% to the credit on every
 * structure; single steps differ by at most one credit. The original
 * charged a flat `(value / (maxHp / step)) x percent` per step with
 * integer division inside, which lands between 17% and 19% and is free for
 * cheap buildings such as the silo (research/01 section 2.5); we keep the
 * stated 20%.
 *
 * The service depot (a structure with `repairsUnits`). A damaged vehicle
 * ordered to enter an own or allied depot (the enter command, Enter
 * mission in missions.ts) walks next to it and docks: one unit per depot,
 * a second one waits beside it. Docked, it gains `unitRepairStepHp` (10)
 * every `depotRepairStepTicks` (14) ticks and its owner pays the same
 * share formula with the unit's cost and `unitRepairCostPercent` (20).
 * At full HP it is released onto Guard where it stands and `unitRepaired`
 * fires; it is released without it when the money runs out
 * (insufficientFunds), when the depot dies, is sold or changes hands, or
 * when the unit gets another order.
 *
 * Card 901: ships are mended beside their yard with the same numbers, with
 * no docking (src/sim/systems/naval.ts).
 */
import { NO_ACTOR, type PlayerId } from '../../core/ids';
import { idiv } from '../../core/fixed';
import type { Command } from '../commands';
import { MISSION } from '../rules/schema';
import type { Rules } from '../rules/load';
import type { Actor, WorldState } from '../types';
import type { World } from '../world';
import { getActor } from '../world';
import { setMission } from './missions';
import { yardCanService } from './naval';
import { availableFunds, fundsAlert, spendFunds } from './production';
import { isAllied } from './victory';

/** Structure state idle (STRUCTURE_STATE in structures.ts; repeated to avoid an import cycle). */
const IDLE = 2;

/**
 * Credits to mend an object worth `value` from `hpBefore` to `hpAfter`
 * when a full repair from 0 costs `percent` of the value (see the file
 * header for why it is a difference of two floors).
 */
export function repairCharge(value: number, percent: number, maxHp: number, hpBefore: number, hpAfter: number): number {
  if (maxHp <= 0 || hpAfter <= hpBefore) return 0;
  const den = 100 * maxHp;
  return idiv(value * percent * hpAfter, den) - idiv(value * percent * hpBefore, den);
}

/** May `player` turn the wrench on for this actor? Its own finished, repairable, damaged structure. The repair cursor asks this. */
export function canRepair(state: WorldState, rules: Rules, player: PlayerId, a: Actor | undefined): boolean {
  if (!a || a.dead || a.owner !== player || a.structure?.state !== IDLE || !a.health || !state.players[player]) return false;
  const def = rules.structureById[a.defId];
  return def !== undefined && def.repairable && def.wall === undefined && def.mine === undefined && a.health.hp < a.health.max;
}

/** Turns a structure's wrench off (no-op when it is off). `reason` goes into repairChanged. */
export function stopRepair(world: World, a: Actor, reason: string): void {
  const s = a.structure;
  if (!s?.repairing) return;
  s.repairing = false;
  s.repairTimer = 0;
  world.events.push({ kind: 'repairChanged', tick: world.state.tick, id: a.id, owner: a.owner, on: false, reason });
}

/** The toggleRepair command (see commands.ts). */
export function toggleRepairCommand(world: World, player: PlayerId, cmd: Extract<Command, { t: 'toggleRepair' }>): void {
  if (!Number.isInteger(cmd.id)) return;
  const a = getActor(world.state, cmd.id);
  if (!a?.structure || a.dead || a.owner !== player) return;
  if (a.structure.repairing) {
    stopRepair(world, a, 'player');
    return;
  }
  if (!canRepair(world.state, world.rules, player, a)) return;
  a.structure.repairing = true;
  a.structure.repairTimer = 0;
  world.events.push({ kind: 'repairChanged', tick: world.state.tick, id: a.id, owner: a.owner, on: true, reason: 'player' });
}

/** One tick of an idle structure's wrench. */
export function updateRepair(world: World, a: Actor): void {
  const s = a.structure;
  const h = a.health;
  if (!s?.repairing) return;
  if (!h || h.hp >= h.max) {
    stopRepair(world, a, 'done');
    return;
  }
  const k = world.rules.constants;
  s.repairTimer = (s.repairTimer ?? 0) + 1;
  if (s.repairTimer < k.repairStepTicks) return;
  s.repairTimer = 0;
  const p = world.state.players[a.owner];
  const def = world.rules.structureById[a.defId];
  if (!p || !def) return;
  const after = h.hp + k.repairStepHp < h.max ? h.hp + k.repairStepHp : h.max;
  const charge = repairCharge(def.valueForRefund ?? def.cost, k.repairCostPercent, h.max, h.hp, after);
  if (availableFunds(p) < charge) {
    fundsAlert(world, p);
    stopRepair(world, a, 'funds');
    return;
  }
  spendFunds(p, charge);
  h.hp = after;
  if (h.hp >= h.max) stopRepair(world, a, 'done');
}

// ---- The service depot ----

/** Is this a live, finished depot that serves units of `owner`? */
export function servesUnits(world: World, depot: Actor | undefined, owner: PlayerId): depot is Actor {
  if (!depot || depot.dead || depot.structure?.state !== IDLE) return false;
  return world.rules.structureById[depot.defId]?.repairsUnits === true && isAllied(world.state, owner, depot.owner);
}

/**
 * Could this unit be mended at this depot? A damaged vehicle of the depot's
 * side. Card 901: or a damaged vessel at a yard that mends it by adjacency
 * (naval.ts), so the Enter order and the repair cursor treat a ship sent to
 * its yard as a unit sent to a depot.
 */
export function depotCanService(world: World, unit: Actor, depot: Actor | undefined): boolean {
  const def = world.rules.unitById[unit.defId];
  if (def?.kind === 'vessel') return yardCanService(world, unit, depot);
  if (!def || def.kind !== 'vehicle' || unit.dead || !unit.health || unit.health.hp >= unit.health.max) return false;
  return servesUnits(world, depot, unit.owner);
}

/** The unit docked at a depot, or undefined. */
function dockedAt(state: WorldState, depotId: number): Actor | undefined {
  return state.actors.find((u) => !u.dead && u.service?.depot === depotId);
}

/** A unit next to a depot docks when the depot is free. Returns false while another unit holds it. */
export function dockAtDepot(world: World, a: Actor, depot: Actor): boolean {
  const busy = dockedAt(world.state, depot.id);
  if (busy && busy.id !== a.id) return false;
  a.service = { depot: depot.id, timer: 0 };
  return true;
}

/** Lets a docked unit go: off the depot, guarding where it stands. */
function release(world: World, a: Actor, repaired: boolean): void {
  const depot = a.service?.depot ?? NO_ACTOR;
  setMission(a, MISSION.guard, a.pos?.cell ?? -1);
  if (repaired) world.events.push({ kind: 'unitRepaired', tick: world.state.tick, id: a.id, owner: a.owner, depot });
}

/** One tick of a unit docked at a depot. */
export function updateService(world: World, a: Actor): void {
  const svc = a.service;
  const h = a.health;
  if (!svc) return;
  const depot = getActor(world.state, svc.depot);
  if (!h || !servesUnits(world, depot, a.owner)) {
    release(world, a, false);
    return;
  }
  if (h.hp >= h.max) {
    release(world, a, true);
    return;
  }
  const k = world.rules.constants;
  svc.timer++;
  if (svc.timer < k.depotRepairStepTicks) return;
  svc.timer = 0;
  const p = world.state.players[a.owner];
  const def = world.rules.unitById[a.defId];
  if (!p || !def) return;
  const after = h.hp + k.unitRepairStepHp < h.max ? h.hp + k.unitRepairStepHp : h.max;
  const charge = repairCharge(def.cost, k.unitRepairCostPercent, h.max, h.hp, after);
  if (availableFunds(p) < charge) {
    fundsAlert(world, p);
    release(world, a, false);
    return;
  }
  spendFunds(p, charge);
  h.hp = after;
  if (h.hp >= h.max) release(world, a, true);
}
