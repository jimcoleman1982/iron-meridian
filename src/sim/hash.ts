/**
 * World hash for desync detection, replay checks and save/load tests.
 *
 * The hash covers an explicit field list, never "whatever is on the object",
 * so adding a cosmetic field cannot change it and forgetting a gameplay
 * field is a visible decision. Actors are visited in ascending id order and
 * the function refuses input that is out of order.
 *
 * Later cards extend ACTOR_HASH_FIELDS and HashableWorld as state grows.
 */
import { fnvBigInt, fnvBool, fnvInit, fnvInt, type Fnv } from '../core/hash';
import type { RngState } from '../core/rng';
import type { Actor, WorldState } from './types';

/** Actor fields mixed into the hash, in this order. */
export const ACTOR_HASH_FIELDS = ['id', 'typeIndex', 'owner', 'x', 'y', 'facing', 'hp'] as const;

export type HashedActorField = (typeof ACTOR_HASH_FIELDS)[number];

/** Movement fields mixed in, in this order, for actors that can move (card 201). */
export const MOVE_HASH_FIELDS = ['dest', 'nextCell', 'progress', 'sub', 'pathLength'] as const;
export type HashedMoveField = (typeof MOVE_HASH_FIELDS)[number];

export type HashableActor = Readonly<Record<HashedActorField, number>> & {
  /** Present for movers. */
  readonly move?: Readonly<Record<HashedMoveField, number>>;
};

export interface HashablePlayer {
  readonly id: number;
  readonly credits: number;
  /** Stored ore, the capped money pool. */
  readonly ore: number;
}

export interface HashableWorld {
  readonly tick: number;
  readonly rng: Readonly<RngState>;
  /** In ascending id order. */
  readonly players: readonly HashablePlayer[];
  /** In ascending id order. */
  readonly actors: readonly HashableActor[];
  /** Ore and gem density per map cell, row-major. */
  readonly ore: ArrayLike<number>;
}

function assertAscending(kind: string, ids: readonly { id: number }[]): void {
  for (let i = 1; i < ids.length; i++) {
    const prev = ids[i - 1];
    const cur = ids[i];
    if (prev && cur && cur.id <= prev.id) {
      throw new Error(`hashWorld: ${kind} not in ascending id order at index ${i} (${prev.id} then ${cur.id})`);
    }
  }
}

export function hashWorld(w: HashableWorld): number {
  assertAscending('players', w.players);
  assertAscending('actors', w.actors);

  let h: Fnv = fnvInit();
  h = fnvBigInt(h, w.tick);
  h = fnvInt(h, w.rng.seed | 0);

  h = fnvInt(h, w.players.length);
  for (const p of w.players) {
    h = fnvInt(h, p.id);
    h = fnvBigInt(h, p.credits);
    h = fnvBigInt(h, p.ore);
  }

  h = fnvInt(h, w.actors.length);
  for (const a of w.actors) {
    for (const field of ACTOR_HASH_FIELDS) h = fnvInt(h, a[field]);
    h = fnvBool(h, a.move !== undefined);
    if (a.move) for (const field of MOVE_HASH_FIELDS) h = fnvInt(h, a.move[field]);
  }

  h = fnvInt(h, w.ore.length);
  for (let i = 0; i < w.ore.length; i++) h = fnvInt(h, w.ore[i] ?? 0);

  return h;
}

/** The hashable view of one actor. Absent components hash as zero. */
export function hashableActor(a: Actor): HashableActor {
  const m = a.mobile;
  return {
    id: a.id,
    typeIndex: a.typeIndex,
    owner: a.owner,
    x: a.pos?.x ?? 0,
    y: a.pos?.y ?? 0,
    facing: a.facing ?? 0,
    hp: a.health?.hp ?? 0,
    ...(m ? { move: { dest: m.dest, nextCell: m.nextCell, progress: m.progress, sub: m.sub, pathLength: m.path.length } } : {}),
  };
}

/**
 * Hash of a live world state: tick, RNG, players and actors in id order, and
 * the ore layer. Equal states give equal hashes on every machine.
 */
export function hashWorldState(state: WorldState): number {
  return hashWorld({
    tick: state.tick,
    rng: state.rng,
    players: state.players,
    actors: state.actors.map(hashableActor),
    ore: state.map.resStage,
  });
}
