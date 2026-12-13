/**
 * One simulation tick. The phase order mirrors the original's per-tick
 * logic (research/12 section 2.3): triggers, teams (AI), every object,
 * map logic (ore), factories, houses, then the victory check. Commands for
 * the tick are applied first, so an order given for tick N acts on tick N.
 *
 * Phases that have no system yet are empty functions kept in place so later
 * cards slot in without reordering anything.
 */
import { flushMapChanges } from './map/cells';
import { servePathRequests } from './path/pathQueue';
import { applyCommands } from './systems/orders';
import { updateAircraft } from './systems/aircraft';
import { updateDeaths } from './systems/death';
import { updateStorage } from './systems/harvest';
import { updateStructureMemory } from './systems/structureMemory';
import { updateMission } from './systems/missions';
import { moveActor, planPath } from './systems/movement';
import { updateOre } from './systems/ore';
import { updateProjectile } from './systems/projectiles';
import { updatePower } from './systems/power';
import { updateProduction } from './systems/production';
import { updateStructure } from './systems/structures';
import { updateLoaner } from './systems/loaners';
import { updateSupportPowers } from './systems/supportPowers';
import { updateVictory } from './systems/victory';
import { radarEvents, radarSnapshot, updateVision } from './systems/vision';
import { updateWeapon } from './systems/weapons';
import type { SimEvent } from './events';
import type { World } from './world';

/** Time and global triggers. Skirmish has none yet. */
function triggersPhase(_world: World): void {}

/** Team and skirmish AI (Phase 11). */
function teamsPhase(_world: World): void {}

/**
 * Every actor's own logic, in ascending id order. Waiting path requests are
 * served first, up to the per-tick budget, so an order given for this tick
 * usually starts moving this tick. A unit runs its mission (card 303:
 * fear, targets, scans, walking home), then its weapons, then its movement
 * (card 302); a projectile flies; a structure runs its build-up (card
 * 401), and an armed one then its mission and weapon (card 407: defenses
 * scan, turn and fire). Card 801: an aircraft runs its own flight, mission
 * and weapon logic (aircraft.ts) and a carried passenger does nothing.
 * Projectiles fired this tick join the
 * list behind everyone and first move next tick.
 */
function objectsPhase(world: World): void {
  servePathRequests(world, planPath);
  const list = world.state.actors;
  const n = list.length;
  for (let i = 0; i < n; i++) {
    const a = list[i]!;
    if (a.dead) continue;
    if (a.projectile) {
      updateProjectile(world, a);
      continue;
    }
    if (a.structure) {
      // Card 401: build-up, wrench and sale. Card 407: an armed structure then runs its mission and weapon.
      updateStructure(world, a);
      if (a.weapon && !a.dead) {
        updateMission(world, a);
        updateWeapon(world, a);
      }
      continue;
    }
    // Card 801: a carried passenger takes no part in play; an aircraft flies by its own system.
    if (a.carrier !== undefined) continue;
    // Card 802: a support power's loaner flies its run and nothing else.
    if (a.loaner) {
      updateLoaner(world, a);
      continue;
    }
    if (a.air) {
      updateAircraft(world, a);
      continue;
    }
    updateMission(world, a);
    updateWeapon(world, a);
    if (!a.dead) moveActor(world, a);
  }
}

/** Ore growth and spread (card 404): one slice of the scan, and the ore mines. */
function mapPhase(world: World): void {
  updateOre(world);
}

/**
 * Production queues (card 403): access checks and refunds, the
 * pay-as-you-go steps, finished units leaving their factory, the
 * producing flags and the options events, player by player.
 */
function factoriesPhase(world: World): void {
  updateProduction(world);
}

/**
 * House economy, power and support power timers (cards 402 and 1002).
 * Card 402: every player's power is recomputed from the live structures,
 * with the power events, and each structure's active flag is set. Card
 * 404: every player's ore storage is recomputed.
 */
function housesPhase(world: World): void {
  // Card 501: the power pass decides radarOnline; its changes become radarOnline and radarOffline events.
  const radarBefore = radarSnapshot(world.state);
  updatePower(world);
  radarEvents(world, radarBefore);
  // Card 404: storage from the refineries and silos; stored ore above it is lost.
  updateStorage(world);
  // Card 802: support powers follow the owned structures, charge (paused in low power when they need it) and auto-fire.
  updateSupportPowers(world);
}

/**
 * Defeat and victory (card 405): this tick's new objects are counted, a
 * player left with nothing is defeated, and the game ends once the
 * survivors are all allied.
 */
function victoryPhase(world: World): void {
  updateVictory(world);
}

/** Advances the world one tick and returns the events it produced (valid until the next call). */
export function stepWorld(world: World): readonly SimEvent[] {
  world.events.length = 0;
  applyCommands(world);
  triggersPhase(world);
  teamsPhase(world);
  objectsPhase(world);
  mapPhase(world);
  factoriesPhase(world);
  housesPhase(world);
  victoryPhase(world);
  // Card 304: dying actors age; those whose death has played out leave the world and let their survivors out.
  updateDeaths(world);
  // Card 501: sight reveals the shroud, after removals so a removed actor's look is taken away.
  updateVision(world);
  // Card 1201: each player remembers the enemy structures it has now seen (the command bar's enemy base).
  updateStructureMemory(world);
  // Terrain changed this tick (bridge, tree, wall): rebuild zones once.
  flushMapChanges(world.state);
  world.state.tick++;
  return world.events;
}

/** Runs `count` ticks, for tests and fast-forward. */
export function runTicks(world: World, count: number): void {
  for (let i = 0; i < count; i++) stepWorld(world);
}
