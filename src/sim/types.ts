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
  /**
   * Infantry only: the sub-cell spot (0..4, research/02 section 5.5) held in
   * `cell` through `WorldState.infantrySpots`. Absent for vehicles, which
   * hold the whole cell through `WorldState.vehicleAt`.
   */
  spot?: number;
  /**
   * Leptons above the ground: 0 for everything on the ground or water.
   * Flying aircraft (card 801) set it; a target with height above 0 takes
   * half damage and is not hit by ground explosions (card 301).
   */
  height: number;
}

/** Hit points (card 301). Every actor has one, filled from its def's hp at spawn. */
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
  /**
   * Goal cell, -1 when idle. When the cell asked for cannot be reached this
   * is the nearest reachable cell the pathfinder picked instead.
   */
  dest: number;
  /** Remaining cells to visit, the next one last (pop from the end). */
  path: number[];
  /** True while a path request waits in the queue (state.pathQueue). */
  pathPending: boolean;
  /** True when the path stops short of dest (search limit); the unit asks again at its end. */
  partial: boolean;
  /** Ticks spent waiting behind another unit for the next cell. */
  blockedTicks: number;
  /** Re-paths around blocking units since the last finished step. */
  repaths: number;
  /** Cell the next search treats as blocked (the unit it gave up waiting for), -1 for none. */
  avoid: number;
  /** Claimed cell being driven into, -1 when standing on a cell center (or an infantry spot). */
  nextCell: number;
  /** Infantry only: the spot claimed in nextCell, -1 otherwise. */
  nextSpot: number;
  /** Leptons travelled from the current cell center toward nextCell's center. */
  progress: number;
  /** Center-to-center distance of the current step: 256 straight, 362 diagonal. */
  stepLength: number;
  /** Speed remainder carried between ticks, in 1/256 leptons (0..255). */
  sub: number;
}

/** A queued path search (src/sim/path/pathQueue.ts). */
export interface PathRequest {
  id: ActorId;
  tick: number;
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
  /**
   * Set when the actor is destroyed (hp reached 0). It stays in the list,
   * ignored by every system, until the end of the tick, when it is removed
   * from occupancy and from the actor list (src/sim/systems/damage.ts).
   * Never present between ticks. Death effects are card 304.
   */
  dead?: true;
}

export interface PlayerState {
  id: PlayerId;
  /** Faction id from factions.json. */
  faction: string;
  credits: number;
  /** Stored ore, the capped money pool (card 404). */
  ore: number;
  /**
   * House damage bias in percent, 100 normal (research/02 section 3.4):
   * damage this player's units deal is multiplied by it. Country and
   * difficulty values are set by later cards.
   */
  firepowerPercent: number;
  /** House armor bias in percent, 100 normal: damage this player's units take is divided by it. */
  armorPercent: number;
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
  // ---- Per-cell layers, indexed by cell (y * map.w + x). Land is map.land. ----
  /**
   * Vehicle occupancy and reservation per cell: the id of the actor that
   * holds or has claimed the cell, 0 (NO_ACTOR) when free.
   */
  vehicleAt: Int32Array;
  /** Building covering each cell (its footprint), 0 when none. Filled from card 401. */
  buildingAt: Int32Array;
  /**
   * Infantry per sub-cell spot: `infantrySpots[cell * 5 + spot]` holds an
   * actor id, 0 when the spot is free. Spot order: center, top left, top
   * right, bottom left, bottom right (research/02 section 5.5). Infantry
   * never use `vehicleAt`; vehicles never use these spots (card 203).
   */
  infantrySpots: Int32Array;
  /** OVERLAY code per cell: ore, gems, wall or crate (src/sim/map/cells.ts). */
  overlay: Uint8Array;
  /** For a wall, the structure index of its type; for a crate, the crate kind. */
  overlayType: Uint8Array;
  /** Wall damage level, 0 undamaged. Ore and gem stages stay in map.resStage. */
  overlayLevel: Uint8Array;
  /** SMUDGE code per cell: bib or crater. */
  smudge: Uint8Array;
  /** Crater size or bib piece. */
  smudgeLevel: Uint8Array;
  /** Set by markCellChanged; zones are rebuilt at the end of the tick. */
  zonesDirty: boolean;
  /** Waiting path requests in service order (request tick, then actor id). */
  pathQueue: PathRequest[];
  players: PlayerState[];
  actors: Actor[];
  nextId: ActorId;
  /** Next sequence number for enqueued commands (orders commands within a tick). */
  nextSeq: number;
  /** Commands waiting for their tick, sorted by (tick, player, seq). */
  pending: ScheduledCommand[];
}
