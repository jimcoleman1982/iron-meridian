/**
 * Per-tick path budget (research/04 section 6, "Path budget"). A unit that
 * needs a path joins `state.pathQueue`; at the start of the objects phase
 * at most `pathBudgetPerTick` requests are served, in order of request tick
 * then actor id, and the rest wait for the next tick. The queue is plain
 * state, so a save or replay serves the same requests on the same ticks.
 *
 * A unit asks at most once at a time (`mobile.pathPending`). A newer order
 * keeps its place in the queue; the search reads the goal when it runs.
 */
import type { Actor, WorldState } from '../types';
import type { World } from '../world';
import { getActor } from '../world';

/** Puts a unit in the path queue unless it is already waiting. */
export function requestPath(state: WorldState, a: Actor): void {
  const m = a.mobile;
  if (!m || m.pathPending) return;
  m.pathPending = true;
  const q = state.pathQueue;
  const tick = state.tick;
  let i = q.length;
  while (i > 0) {
    const prev = q[i - 1]!;
    if (prev.tick < tick || (prev.tick === tick && prev.id < a.id)) break;
    i--;
  }
  q.splice(i, 0, { id: a.id, tick });
}

/**
 * Serves up to the budget of waiting requests with `plan`, which computes
 * the path. Entries whose actor died or no longer
 * waits are dropped without using the budget.
 */
export function servePathRequests(world: World, plan: (world: World, a: Actor) => void): void {
  const state = world.state;
  const q = state.pathQueue;
  let budget = world.rules.constants.pathBudgetPerTick;
  let used = 0;
  while (used < q.length && budget > 0) {
    const req = q[used++]!;
    const a = getActor(state, req.id);
    if (!a?.mobile?.pathPending || a.dead) continue;
    a.mobile.pathPending = false;
    plan(world, a);
    budget--;
  }
  if (used > 0) q.splice(0, used);
}
