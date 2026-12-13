/**
 * Alliances, defeat and victory (card 405), written from research/03
 * section 6g and research/10 section 5.
 *
 * Alliances are a symmetric table on the players (`PlayerState.alliedWith`):
 * everyone is an enemy by default, a skirmish setup may put players on a
 * team (PlayerSetup.team in world.ts), and `setAlliance` changes a pair on
 * both sides at once. `isAllied` is the one answer every system uses
 * (targeting's isAlly reads it).
 *
 * Defeat. A player is defeated the first tick after tick 0 on which it owns
 * no live combat-relevant objects: units and structures, leaving out walls
 * (overlays, never actors), mines and the passive props listed in the
 * defeatIgnoredDefs flag (barrels). With the shortGame flag on only
 * structures count. The original counted every owned object, walls and
 * mines likely included; research/10 rules them out so nobody hides a
 * sandbag to stay alive. A defeated player stays defeated; whatever props
 * it still owns stay on the map.
 *
 * The counts (`PlayerState.liveObjects`) are kept incrementally, never
 * rebuilt by a full scan during play:
 * - a new actor is counted in the victory phase of the tick it appeared:
 *   actors with an id above `victory.counted` are new, and since ids only
 *   grow they sit at the end of the id-ordered list, so the phase walks
 *   only those;
 * - an object that stops being live takes itself off at once: a death
 *   (killActor), a sale or an engineer entering a building (retireActor),
 *   an MCV deploying (structures.ts) all call `objectLost` while the actor
 *   is still alive. One that appears and goes within the same tick was
 *   never counted and is not taken off;
 * - a capture moves one object from the old owner to the new (`transferObject`).
 * `recountObjects` rebuilds the counts from scratch, for tests that check
 * the incremental bookkeeping.
 *
 * Victory. Once at least one player is defeated, the game ends the first
 * tick on which every surviving player is allied with every other one
 * (allied teams win together): `gameOver` fires once, naming the
 * survivors. A game with one player never ends by itself, as in the
 * original, where the check only ran when someone was defeated.
 */
import { NO_ACTOR, type PlayerId } from '../../core/ids';
import type { Rules } from '../rules/load';
import type { Actor, PlayerState, VictoryState, WorldState } from '../types';
import type { World } from '../world';

/** Victory bookkeeping for a new game: nothing counted, not over. */
export function newVictory(): VictoryState {
  return { counted: NO_ACTOR, over: false, winner: -1 };
}

/** Who each player is allied with for a setup's teams: players sharing a team number are allied (undefined means no team). */
export function alliancesFromTeams(teams: readonly (number | undefined)[]): PlayerId[][] {
  return teams.map((team, id) => {
    const out: PlayerId[] = [];
    if (team === undefined) return out;
    teams.forEach((other, j) => {
      if (j !== id && other === team) out.push(j);
    });
    return out;
  });
}

/** Are two players on the same side? A player is always allied with itself. */
export function isAllied(state: WorldState, a: PlayerId, b: PlayerId): boolean {
  if (a === b) return true;
  const allied = state.players[a]?.alliedWith;
  return allied !== undefined && allied.includes(b);
}

function setOne(p: PlayerState, other: PlayerId, allied: boolean): void {
  const i = p.alliedWith.indexOf(other);
  if (allied && i < 0) {
    p.alliedWith.push(other);
    p.alliedWith.sort((x, y) => x - y);
  } else if (!allied && i >= 0) p.alliedWith.splice(i, 1);
}

/** Makes two players allied or enemies, on both sides of the table. */
export function setAlliance(state: WorldState, a: PlayerId, b: PlayerId, allied: boolean): void {
  const pa = state.players[a];
  const pb = state.players[b];
  if (!pa || !pb || a === b) return;
  setOne(pa, b, allied);
  setOne(pb, a, allied);
}

/** Does this actor keep its owner in the game? Units (unless shortGame) and structures that are not walls, mines or props. Liveness is the caller's check. */
export function countsForDefeat(rules: Pick<Rules, 'unitById' | 'structureById' | 'flags'>, a: Actor): boolean {
  if (a.projectile) return false;
  if (rules.unitById[a.defId]) return !rules.flags.shortGame;
  const def = rules.structureById[a.defId];
  if (!def || !a.structure) return false;
  return def.wall === undefined && def.mine === undefined && !rules.flags.defeatIgnoredDefs.includes(def.id);
}

function adjust(state: WorldState, owner: PlayerId, delta: number): void {
  const p = state.players[owner];
  if (p) p.liveObjects += delta;
}

/** True when the actor was counted already (it existed at the last victory phase). */
function counted(state: WorldState, a: Actor): boolean {
  return a.id <= state.victory.counted;
}

/**
 * A live object is leaving play (it dies, is sold, deploys or is used up):
 * its owner's count drops by one. Call it while the actor is still alive.
 */
export function objectLost(world: World, a: Actor): void {
  if (a.dead || !counted(world.state, a) || !countsForDefeat(world.rules, a)) return;
  adjust(world.state, a.owner, -1);
}

/** A live object changes hands (capture): call it before the owner changes, with the new owner. */
export function transferObject(world: World, a: Actor, to: PlayerId): void {
  if (a.dead || a.owner === to || !counted(world.state, a) || !countsForDefeat(world.rules, a)) return;
  adjust(world.state, a.owner, -1);
  adjust(world.state, to, 1);
}

/** Every player's count rebuilt from the live actors (tests compare it with the incremental counts). */
export function recountObjects(state: WorldState, rules: Rules): number[] {
  const out = state.players.map(() => 0);
  for (const a of state.actors) {
    if (a.dead || !countsForDefeat(rules, a)) continue;
    if (a.owner >= 0 && a.owner < out.length) out[a.owner]!++;
  }
  return out;
}

/**
 * The victory phase, every tick: count this tick's new actors, defeat every
 * player left with nothing (after tick 0), then end the game once the
 * survivors are all allied.
 */
export function updateVictory(world: World): void {
  const state = world.state;
  const rules = world.rules;
  const v = state.victory;
  const list = state.actors;
  let i = list.length;
  while (i > 0 && list[i - 1]!.id > v.counted) i--;
  for (; i < list.length; i++) {
    const a = list[i]!;
    if (!a.dead && countsForDefeat(rules, a)) adjust(state, a.owner, 1);
  }
  // Every id handed out so far is now accounted for: counted, or already gone.
  v.counted = state.nextId - 1;
  if (state.tick < 1) return;
  for (const p of state.players) {
    if (p.defeated || p.liveObjects > 0) continue;
    p.defeated = true;
    world.events.push({ kind: 'playerDefeated', tick: state.tick, player: p.id });
  }
  if (v.over || !state.players.some((p) => p.defeated)) return;
  const alive = state.players.filter((p) => !p.defeated);
  for (const a of alive) for (const b of alive) if (!isAllied(state, a.id, b.id)) return;
  v.over = true;
  v.winner = alive[0]?.id ?? -1;
  world.events.push({ kind: 'gameOver', tick: state.tick, winner: v.winner, winners: alive.map((p) => p.id) });
}
