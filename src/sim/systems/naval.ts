/**
 * Naval rules that are not plain movement or plain weapons (card 901),
 * written from research/08 sections 3, 4.1, 4.2, 4.4 and 4.5.
 *
 * What lives elsewhere, because it needed no naval code:
 * - Movement: a vessel's def has the float locomotor, so the ordinary
 *   cell-to-cell mover (movement.ts) drives it through the float zones
 *   (zones.ts), which only Water cells join (terrain.json: Water float
 *   100%, River, Beach and every land 0%, bridge decks included). Turn rate
 *   is the def's ROT, a ship turns while driving through shallow bends
 *   like a vehicle, holds one whole cell in vehicleAt (the cruiser too,
 *   research/08 section 3) and leaves no wake.
 * - Yards: canPlace (structures.ts) gives water-bound defs a float-only
 *   footprint and the long-range radius; production (production.ts) puts a
 *   finished vessel on the first exit cell a ship can float on and moves
 *   it one cell clear.
 * - Weapon legality: target layers (weapons.ts targetLayer). A submarine is
 *   `submerged` to a vessel and `naval` to everyone else, so ships need an
 *   anti-sub weapon to hit it even surfaced.
 *
 * Repair by adjacency (research/08 section 4.5, this file): a damaged
 * vessel standing on a cell next to a solid cell of a live, finished, own
 * or allied structure listed in its def's `naval.repairAt` (the naval yard
 * and the sub pen) is mended. There is no docking and no limit on how many
 * ships one yard mends. It reuses the depot's numbers and the `service`
 * component (card 405): every `depotRepairStepTicks` (14) ticks it gains
 * `unitRepairStepHp` (10) and its owner pays the depot's share formula
 * (repairCharge with `unitRepairCostPercent`, 20). At full HP the service
 * ends with `unitRepaired`, its `depot` naming the yard. When a step cannot
 * be paid the repair pauses (insufficientFunds, rate limited) and tries
 * again a step later, as the original's does. It stops as soon as the ship
 * moves, is ordered anywhere (setMission drops the service), or the yard
 * is gone, sold, captured or no longer next to it.
 *
 * The original checks for a yard when the ship finishes moving into a
 * cell; we check every tick a ship stands still, which also catches a
 * yard finished next to a parked ship. A ship on the Enter mission does
 * not repair until it arrives: the Enter mission (missions.ts) walks it
 * to a water cell beside the yard and leaves it guarding there.
 */
import { NO_ACTOR, type ActorId } from '../../core/ids';
import { MISSION } from '../rules/schema';
import type { Actor } from '../types';
import type { World } from '../world';
import { getActor } from '../world';
import { availableFunds, fundsAlert, spendFunds } from './production';
import { repairCharge } from './repair';
import { nextToStructure } from './structures';
import { isAllied } from './victory';

/** Structure state idle (STRUCTURE_STATE in structures.ts; repeated to keep the import list short). */
const IDLE = 2;

const STEP_X = [0, 1, 1, 1, 0, -1, -1, -1];
const STEP_Y = [-1, -1, 0, 1, 1, 1, 0, -1];

/** True for a unit whose def is a vessel. */
export function isVessel(world: World, a: Actor): boolean {
  return world.rules.unitById[a.defId]?.kind === 'vessel';
}

/** True for a vessel that can submerge (research/08 section 4.3; the stealth itself is card 902). */
export function isSubmarine(world: World, a: Actor): boolean {
  return (world.rules.unitById[a.defId]?.naval?.submerge ?? null) !== null;
}

/** Is `yard` a live, finished, own or allied structure that mends this vessel (its def's `naval.repairAt`)? */
export function repairsVessel(world: World, unit: Actor, yard: Actor | undefined): yard is Actor {
  if (!yard || yard.dead || yard.structure?.state !== IDLE) return false;
  const list = world.rules.unitById[unit.defId]?.naval?.repairAt ?? [];
  return list.includes(yard.defId) && isAllied(world.state, unit.owner, yard.owner);
}

/** Could this vessel be mended at that yard: a damaged vessel of the yard's side? (The Enter order's test, through depotCanService.) */
export function yardCanService(world: World, unit: Actor, yard: Actor | undefined): boolean {
  if (unit.dead || !unit.health || unit.health.hp >= unit.health.max || !isVessel(world, unit)) return false;
  return repairsVessel(world, unit, yard);
}

/** The lowest-id structure next to the vessel's cell that mends it, or undefined. */
export function adjacentRepairYard(world: World, a: Actor): Actor | undefined {
  const state = world.state;
  const map = state.map;
  const cell = a.pos?.cell ?? -1;
  if (cell < 0) return undefined;
  const x = cell % map.w;
  const y = (cell - x) / map.w;
  let best: Actor | undefined;
  for (let d = 0; d < 8; d++) {
    const nx = x + STEP_X[d]!;
    const ny = y + STEP_Y[d]!;
    if (nx < 0 || ny < 0 || nx >= map.w || ny >= map.h) continue;
    const id: ActorId = state.buildingAt[ny * map.w + nx] ?? NO_ACTOR;
    if (id === NO_ACTOR || (best !== undefined && id >= best.id)) continue;
    const yard = getActor(state, id);
    if (repairsVessel(world, a, yard) && nextToStructure(state, world.rules, cell, yard)) best = yard;
  }
  return best;
}

/** Standing on a cell center with no move under way. */
function standingStill(a: Actor): boolean {
  const m = a.mobile;
  return m !== undefined && m.nextCell < 0 && m.dest < 0 && !m.pathPending;
}

/**
 * One tick of a vessel's repair by adjacency (see the file header). Called
 * for every live vessel before its mission.
 */
export function updateNavalRepair(world: World, a: Actor): void {
  const h = a.health;
  if (!h || a.dead || a.pos === undefined) return;
  const yard =
    h.hp < h.max && standingStill(a) && a.mission?.kind !== MISSION.enter ? adjacentRepairYard(world, a) : undefined;
  if (!yard) {
    if (a.service) delete a.service;
    return;
  }
  if (!a.service || a.service.depot !== yard.id) a.service = { depot: yard.id, timer: 0 };
  const svc = a.service;
  const k = world.rules.constants;
  if (++svc.timer < k.depotRepairStepTicks) return;
  svc.timer = 0;
  const p = world.state.players[a.owner];
  const def = world.rules.unitById[a.defId];
  if (!p || !def) return;
  const after = h.hp + k.unitRepairStepHp < h.max ? h.hp + k.unitRepairStepHp : h.max;
  const charge = repairCharge(def.cost, k.unitRepairCostPercent, h.max, h.hp, after);
  if (availableFunds(p) < charge) {
    // Paused, not stopped: the next step tries again.
    fundsAlert(world, p);
    return;
  }
  spendFunds(p, charge);
  h.hp = after;
  if (h.hp >= h.max) {
    delete a.service;
    world.events.push({ kind: 'unitRepaired', tick: world.state.tick, id: a.id, owner: a.owner, depot: yard.id });
  }
}
