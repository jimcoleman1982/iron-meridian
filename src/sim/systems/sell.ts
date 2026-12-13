/**
 * Selling structures (card 405), written from research/01 section 2.4 and
 * research/03 section 6c.
 *
 * `sellStructure` puts an own, finished, sellable structure into the
 * selling state: it plays its build-up backwards for `sellTicks` ticks
 * (the same length as our build-up; the original's is 54 ticks), still on
 * the map and still counting for power, storage and the tech tree, and it
 * can still be shot. Its wrench goes off. When the time is up the sale
 * completes, in this order:
 * 1. Stored ore that no longer fits the owner's storage without this
 *    building (a silo or refinery) moves into credits (research/01 section
 *    1.6: sold storage refunds the overflow; destroyed storage loses it).
 * 2. The refund goes into credits: `sellRefundPercent` (50) of the def's
 *    `valueForRefund` (cost less any bundled unit, so a refinery refunds
 *    300 of its 600), whatever the structure's health. A computer player
 *    gets the whole value back with the aiFullSellRefund flag (the
 *    original's quirk).
 * 3. The structure leaves the world at the end of the tick (retireActor:
 *    no explosion, no crater, no structureLost) and its survivors walk out
 *    on its footprint as in the death path. A sale lets the full crew out
 *    (maxSurvivors: crewCount, else cost x 40% over a rifleman's cost,
 *    clamped 1 to 5) at full HP, halved (rounded down) for a structure that
 *    was ever captured; only crewed defs have survivors.
 * Power and storage follow by themselves (recomputed from the live
 * structures every tick), and a factory that was the last of its kind
 * cancels its item with a full refund on the factories phase of the same
 * tick (card 403's rule).
 *
 * Not modelled: the construction yard's 25% chance per survivor of an
 * engineer, the kennel's dogs and the civilian survivors of weaponless
 * buildings (every survivor is the def's crewType or a rifleman, as in the
 * death path); a service depot or airfield sold with a unit on it selling
 * the unit instead; walls, which are overlays without an owner here (see
 * the card 405 report).
 */
import { idiv } from '../../core/fixed';
import { type PlayerId } from '../../core/ids';
import type { Command } from '../commands';
import type { Rules, StructureRules } from '../rules/load';
import type { Actor, PlayerState, WorldState } from '../types';
import type { World } from '../world';
import { getActor } from '../world';
import { maxSurvivors, retireActor, SURVIVOR_DEF } from './death';
import { storageCapacity } from './harvest';
import { refundFunds } from './production';
import { stopRepair } from './repair';

/** Structure states (STRUCTURE_STATE idle and selling in structures.ts; repeated to avoid an import cycle). */
const IDLE = 2;
const SELLING = 3;

/** What selling a def refunds the player: sellRefundPercent of its valueForRefund, or all of it for a computer player with aiFullSellRefund. */
export function sellRefund(rules: Pick<Rules, 'constants' | 'flags'>, p: Pick<PlayerState, 'ai'>, def: Pick<StructureRules, 'cost' | 'valueForRefund'>): number {
  const value = def.valueForRefund ?? def.cost;
  if (p.ai && rules.flags.aiFullSellRefund) return value;
  return idiv(value * rules.constants.sellRefundPercent, 100);
}

/** May `player` sell this actor now? Its own finished structure, alive, with a sellable def (not a wall or a mine). The sell cursor asks this. */
export function canSell(state: WorldState, rules: Rules, player: PlayerId, a: Actor | undefined): boolean {
  if (!a || a.dead || a.owner !== player || a.structure?.state !== IDLE || !state.players[player]) return false;
  const def = rules.structureById[a.defId];
  return def !== undefined && def.sellable && def.wall === undefined && def.mine === undefined;
}

/** Survivors' hit points for a sale: the full crew at full HP, halved when the structure was captured. */
export function sellSurvivors(rules: Rules, def: StructureRules, captured: boolean): number[] {
  if (!def.crewed) return [];
  const survivor = rules.unitById[def.crewType ?? SURVIVOR_DEF] ?? rules.unitById[SURVIVOR_DEF];
  if (!survivor) return [];
  let n = maxSurvivors(rules, def);
  if (captured) n = idiv(n, rules.constants.capturedSurvivorDivisor);
  return Array.from({ length: n }, () => survivor.hp);
}

/** The sellStructure command (see commands.ts). */
export function sellCommand(world: World, player: PlayerId, cmd: Extract<Command, { t: 'sellStructure' }>): void {
  if (!Number.isInteger(cmd.id)) return;
  const a = getActor(world.state, cmd.id);
  if (!canSell(world.state, world.rules, player, a)) return;
  const s = a!.structure!;
  stopRepair(world, a!, 'sold');
  s.state = SELLING;
  s.progress = 0;
}

/** One tick of a selling structure: the reversed build-up runs, then the sale completes. */
export function updateSelling(world: World, a: Actor): void {
  const s = a.structure!;
  s.progress++;
  if (s.progress >= world.rules.constants.sellTicks) completeSale(world, a);
}

/** The sale ends: overflow ore to credits, the refund, the structure out, survivors queued. */
function completeSale(world: World, a: Actor): void {
  const state = world.state;
  const rules = world.rules;
  const def = rules.structureById[a.defId];
  const p = state.players[a.owner];
  let ore = 0;
  let refund = 0;
  if (p && def) {
    if (def.storage > 0) {
      const left = storageCapacity(state, rules, p.id) - def.storage;
      const keep = left > 0 ? left : 0;
      if (p.ore > keep) {
        ore = p.ore - keep;
        p.ore = keep;
        refundFunds(p, ore);
      }
    }
    refund = sellRefund(rules, p, def);
    refundFunds(p, refund);
  }
  const crew = def ? sellSurvivors(rules, def, a.structure!.captured === true) : [];
  retireActor(world, a, crew);
  world.events.push({ kind: 'structureSold', tick: state.tick, id: a.id, owner: a.owner, defId: a.defId, refund, ore });
}
