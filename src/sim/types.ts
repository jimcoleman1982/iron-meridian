/**
 * Simulation state types (research/04 section 4). State is plain data: no
 * methods, no class instances, no references between actors except numeric
 * ids. Static definitions live in Rules (src/sim/rules/load.ts) and are
 * looked up by `defId`; nothing here copies them.
 *
 * Positions are integer leptons (256 per cell), facings 0..255 with 0 north
 * and clockwise, cells are `y * map.w + x`.
 */
import type { RngState } from '../core/rng';
import type { ActorId, PlayerId } from '../core/ids';
import type { GameMap } from './map/types';
import type { ScheduledCommand } from './commands';

export type { ActorId, PlayerId };

/** Position component: the actor's center in leptons and the cell it holds. */
export interface Position {
  x: number;
  y: number;
  /** Cell the actor stands in (for a mover, the cell it left until it reaches the next center). */
  cell: number;
}

export interface Health {
  hp: number;
  max: number;
}

/**
 * Ground and naval cell-to-cell movement (research/02 section 5, research/04
 * section 6). A mover always holds its current cell; before it drives into
 * the next cell it claims that one too, and it lets go of the old one when
 * it reaches the new center.
 */
export interface Mobile {
  /** Map movement class (LOCO code). */
  loco: number;
  /** Goal cell, -1 when idle. */
  dest: number;
  /** Remaining cells to visit, the next one last (pop from the end). */
  path: number[];
  /** Claimed cell being driven into, -1 when standing on a cell center. */
  nextCell: number;
  /** Leptons travelled from the current cell center toward nextCell's center. */
  progress: number;
  /** Center-to-center distance of the current step: 256 straight, 362 diagonal. */
  stepLength: number;
  /** Speed remainder carried between ticks, in 1/256 leptons (0..255). */
  sub: number;
}

/** One thing in the world. Optional components mark what it can do. */
export interface Actor {
  id: ActorId;
  /** Key into Rules (units for now; structures from card 401). */
  defId: string;
  /** Index of the def in its Rules list, mixed into the world hash. */
  typeIndex: number;
  owner: PlayerId;
  pos?: Position;
  /** Body facing, 0..255. */
  facing?: number;
  health?: Health;
  mobile?: Mobile;
}

export interface PlayerState {
  id: PlayerId;
  /** Faction id from factions.json. */
  faction: string;
  credits: number;
  /** Stored ore, the capped money pool (card 404). */
  ore: number;
}

/**
 * The whole simulation state. `tick` counts completed ticks, so it is also
 * the number of the next tick to run. `actors` is kept in ascending id
 * order with dead actors removed, and every system walks it in that order.
 */
export interface WorldState {
  version: 1;
  tick: number;
  rng: RngState;
  map: GameMap;
  /**
   * Vehicle occupancy and reservation per cell: the id of the actor that
   * holds or has claimed the cell, 0 when free. Card 202 adds the building
   * and infantry spot layers beside it.
   */
  vehicleAt: Int32Array;
  players: PlayerState[];
  actors: Actor[];
  nextId: ActorId;
  /** Next sequence number for enqueued commands (orders commands within a tick). */
  nextSeq: number;
  /** Commands waiting for their tick, sorted by (tick, player, seq). */
  pending: ScheduledCommand[];
}
