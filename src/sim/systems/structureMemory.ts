/**
 * Last-known enemy structures (card 1201, research/09 section 6.2 "enemy
 * base"): each player remembers the enemy structures it has seen at least
 * once, so the command bar can say "attack the enemy base" without seeing
 * through the shroud. Stored on the player as `knownStructures`, four
 * integers per entry (id, structure type index, owner, origin cell),
 * ascending by id.
 *
 * Run once a tick after the vision pass (tick.ts), so it sees this tick's
 * reveals. For each player, in player order:
 * - a remembered structure that is gone (dead or removed) is forgotten when
 *   the player can see its top-left cell now, so a structure lost under
 *   the shroud stays remembered until the player looks again; with fog off
 *   (the original) revealed cells stay seen, so it is forgotten at once,
 * - one that changed hands to the player or an ally is forgotten; to
 *   another enemy, its owner is updated,
 * - every live enemy structure the player can see (actorVisibleTo) that is
 *   not remembered yet is added.
 * Both lists are in id order, so a merge walk does it without a set. The
 * memory is never read by the sim itself; it is state because it is
 * history (a re-shroud keeps what was seen), so it is saved and hashed.
 */
import type { PlayerId } from '../../core/ids';
import { actorVisibleTo, cellVisibleTo } from '../map/visibility';
import type { Actor, PlayerState, WorldState } from '../types';
import type { World } from '../world';
import { getActor } from '../world';

/** Integers per remembered structure. */
export const MEMORY_STRIDE = 4;

/** One remembered structure, unpacked. */
export interface RememberedStructure {
  id: number;
  /** Index into Rules.structures. */
  typeIndex: number;
  owner: PlayerId;
  /** Footprint top-left cell. */
  origin: number;
}

/** The player's remembered structures, unpacked, ascending by id. */
export function rememberedStructures(p: Pick<PlayerState, 'knownStructures'> | undefined): RememberedStructure[] {
  const list = p?.knownStructures ?? [];
  const out: RememberedStructure[] = [];
  for (let i = 0; i + MEMORY_STRIDE <= list.length; i += MEMORY_STRIDE) {
    out.push({ id: list[i]!, typeIndex: list[i + 1]!, owner: list[i + 2]!, origin: list[i + 3]! });
  }
  return out;
}

function isEnemy(state: WorldState, player: PlayerId, owner: PlayerId): boolean {
  return owner !== player && !(state.players[player]?.alliedWith.includes(owner) ?? false);
}

function live(a: Actor | undefined): a is Actor {
  return a !== undefined && !a.dead && a.structure !== undefined;
}

/** Updates one player's memory (see the file header). */
function rememberFor(world: World, p: PlayerState, fog: boolean): void {
  const state = world.state;
  const old = p.knownStructures ?? [];
  const next: number[] = [];
  const actors = state.actors;
  let ai = 0;
  let oi = 0;
  const push = (id: number, typeIndex: number, owner: number, origin: number): void => {
    next.push(id, typeIndex, owner, origin);
  };
  const consider = (a: Actor): void => {
    if (!live(a) || !isEnemy(state, p.id, a.owner) || !actorVisibleTo(state, p.id, a, fog)) return;
    push(a.id, a.typeIndex, a.owner, a.structure!.origin);
  };
  while (oi + MEMORY_STRIDE <= old.length || ai < actors.length) {
    const oid = oi + MEMORY_STRIDE <= old.length ? old[oi]! : Number.MAX_SAFE_INTEGER;
    const a = ai < actors.length ? actors[ai]! : undefined;
    const aid = a ? a.id : Number.MAX_SAFE_INTEGER;
    if (aid < oid) {
      // Not remembered: remember it when it is a live enemy structure the player sees now.
      consider(a!);
      ai++;
      continue;
    }
    // Remembered (the actor, when it still exists, has the same id).
    const now = aid === oid ? a : getActor(state, oid);
    if (live(now)) {
      if (isEnemy(state, p.id, now.owner)) push(oid, old[oi + 1]!, now.owner, old[oi + 3]!);
    } else if (!cellVisibleTo(state, p.id, old[oi + 3]!, fog)) {
      // Gone, but where it stood is out of sight: keep the last-known entry.
      push(oid, old[oi + 1]!, old[oi + 2]!, old[oi + 3]!);
    }
    oi += MEMORY_STRIDE;
    if (aid === oid) ai++;
  }
  p.knownStructures = next;
}

/** Updates every player's last-known enemy structures. Run after the vision pass each tick. */
export function updateStructureMemory(world: World): void {
  const fog = world.rules.flags.fogRehides === true;
  for (const p of world.state.players) rememberFor(world, p, fog);
}
