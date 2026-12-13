/**
 * Entering structures (card 405): engineer capture, engineer damage,
 * engineer renovation, and docking at a service depot. Written from
 * research/03 section 6e and research/10 section 1.2.
 *
 * `enterAction` is the one place that says what a unit would do on
 * entering a structure, shared by the enter command, the Enter mission (it
 * asks again on arrival, since hit points may have changed on the way) and
 * the cursor resolver (card 502):
 * - an engineer at an enemy structure whose def is `capturable` (defenses,
 *   the kennel, the missile silo, walls and mines are not): capture at or
 *   below `engineerCaptureHpPercent` (25) of max HP, damage above it; with
 *   the engineerCaptureThreshold flag off it captures at any health;
 * - an engineer at an own or allied damaged, repairable structure: renovate
 *   (mend to full, the original's behavior);
 * - a damaged vehicle at an own or allied service depot: depot (repair.ts);
 * - anything else: none. Only finished (idle) structures can be entered.
 *
 * On arrival (next to a solid cell of the structure) an engineer acts and
 * is used up either way (retireActor: it simply goes, no death):
 * - capture: the structure changes owner and keeps its hit points; its
 *   wrench goes off, it is marked captured (a later sale lets out half the
 *   survivors), the new owner's units that were attacking it drop it, and
 *   `structureCaptured` fires. Power, storage, the tech tree, factories
 *   and primary factories all follow from the owner on the next pass of
 *   their own systems: the old owner's item cancels with a refund if this
 *   was its last factory of that kind, the new owner gains whatever the
 *   structure unlocks (newOptions);
 * - damage: max HP / engineerDamageDivisor (3) comes off, never the last
 *   hit point, with `damaged` and `structureDamagedByEngineer`. From full
 *   health that is 67%, 33%, 1 HP, then the fourth engineer captures;
 * - renovate: back to full HP, with `structureRenovated`.
 *
 * Not modelled: docked units transferring with a captured structure, the
 * capture cancelling the old owner's production at once (it is cancelled
 * one phase later in the same tick), the gap generator effect dropping.
 */
import { idiv } from '../../core/fixed';
import type { PlayerId } from '../../core/ids';
import type { Actor } from '../types';
import type { World } from '../world';
import { retireActor } from './death';
import { depotCanService, stopRepair } from './repair';
import { isAllied, transferObject } from './victory';
import { clearTarget } from './weapons';

/** Structure state idle (STRUCTURE_STATE in structures.ts; repeated to avoid an import cycle). */
const IDLE = 2;

/** What a unit would do on entering a structure. */
export type EnterAction = 'none' | 'capture' | 'damage' | 'renovate' | 'depot';

/** Is the structure at or below the engineer capture threshold? */
export function capturableNow(world: World, t: Actor): boolean {
  const h = t.health;
  if (!h) return false;
  if (!world.rules.flags.engineerCaptureThreshold) return true;
  return h.hp * 100 <= h.max * world.rules.constants.engineerCaptureHpPercent;
}

/** What `unit` would do on entering `target` (see the file header). */
export function enterAction(world: World, unit: Actor, target: Actor | undefined): EnterAction {
  if (!target || unit === target || unit.dead || !unit.pos || !unit.mobile) return 'none';
  if (target.dead || target.structure?.state !== IDLE || !target.health) return 'none';
  const rules = world.rules;
  const def = rules.structureById[target.defId];
  const udef = rules.unitById[unit.defId];
  if (!def || !udef) return 'none';
  if (udef.infantry?.engineer) {
    if (isAllied(world.state, unit.owner, target.owner)) {
      return def.repairable && def.wall === undefined && target.health.hp < target.health.max ? 'renovate' : 'none';
    }
    if (!def.capturable) return 'none';
    return capturableNow(world, target) ? 'capture' : 'damage';
  }
  return depotCanService(world, unit, target) ? 'depot' : 'none';
}

/** The structure changes hands (see the file header). */
export function captureStructure(world: World, t: Actor, to: PlayerId, engineer: Actor): void {
  const state = world.state;
  const from = t.owner;
  if (from === to || !state.players[to]) return;
  stopRepair(world, t, 'captured');
  transferObject(world, t, to);
  t.owner = to;
  t.structure!.captured = true;
  for (const a of state.actors) {
    if (a.dead || a.mission?.target !== t.id || !isAllied(state, a.owner, to)) continue;
    clearTarget(a.mission);
  }
  world.events.push({ kind: 'structureCaptured', tick: state.tick, id: t.id, defId: t.defId, from, to, engineer: engineer.id });
}

/** An engineer next to a structure acts on it and is used up. Returns false (and does nothing) when there is nothing to do. */
export function engineerEnter(world: World, eng: Actor, t: Actor): boolean {
  const action = enterAction(world, eng, t);
  const state = world.state;
  const h = t.health!;
  switch (action) {
    case 'capture':
      captureStructure(world, t, eng.owner, eng);
      break;
    case 'damage': {
      const hit = idiv(h.max, world.rules.constants.engineerDamageDivisor);
      const after = h.hp - hit > 1 ? h.hp - hit : 1;
      const amount = h.hp - after;
      h.hp = after;
      if (amount > 0) world.events.push({ kind: 'damaged', tick: state.tick, victim: t.id, attacker: eng.id, amount });
      world.events.push({ kind: 'structureDamagedByEngineer', tick: state.tick, id: t.id, owner: t.owner, engineer: eng.id, by: eng.owner, amount });
      break;
    }
    case 'renovate':
      h.hp = h.max;
      world.events.push({ kind: 'structureRenovated', tick: state.tick, id: t.id, owner: t.owner, engineer: eng.id });
      break;
    default:
      return false;
  }
  retireActor(world, eng);
  return true;
}
