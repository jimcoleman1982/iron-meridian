/**
 * Commands: the only way anything outside the sim changes it (research/04
 * section 3). Player input, the AI, the command bar and replays all produce
 * these, stamped with the tick they apply on. The sim validates every
 * command itself (ownership, terrain, ...) and silently drops what fails;
 * nothing from input is trusted.
 *
 * Later cards add produce, sell and the rest.
 */
import type { ActorId, PlayerId } from '../core/ids';
import type { DamageOverride } from './rules/schema';

/**
 * Missions a command may set directly (card 303). Move and Attack come with
 * their own commands; Enter, Unload and Harvest with the cards that use them.
 */
export const ORDERABLE_MISSIONS = ['guard', 'areaGuard', 'hunt', 'sticky', 'sleep'] as const;
export type OrderableMission = (typeof ORDERABLE_MISSIONS)[number];

export type Command =
  /**
   * Puts a unit on the map. Scenario setup and tests; the player bar will
   * not offer it. The unit starts on `mission` (default guard, card 303)
   * with its guard point where it stands. With a structure def (card 401)
   * it sets the structure down finished, its footprint's top-left at
   * `cell`: the cells must pass canPlace, but no adjacency is asked.
   */
  | { t: 'spawn'; def: string; owner: PlayerId; cell: number; facing?: number; mission?: OrderableMission }
  /** Orders units to drive to one cell (every unit aims at the same cell). */
  | { t: 'move'; ids: ActorId[]; cell: number }
  /**
   * Group move (card 203): each unit gets its own goal cell spiraling out
   * from `cell`, so a group spreads out at the goal. What a left click on
   * the ground sends.
   */
  | { t: 'moveGroup'; ids: ActorId[]; cell: number }
  /**
   * Attack (card 302): each armed unit closes to range of the target actor
   * and fires on cooldown, or fires on a cell (force fire) when `cell` is
   * given instead. Any actor may be the target, own units included (force
   * fire). A later order replaces it (card 303: the Attack mission).
   */
  | { t: 'attack'; ids: ActorId[]; target?: ActorId; cell?: number }
  /**
   * Sets a mission (card 303): guard or area guard around `cell` (the units
   * walk there; default where each stands), hunt, sticky or sleep. What
   * Ctrl + Alt + click (area guard) and the AI send.
   */
  | { t: 'mission'; ids: ActorId[]; mission: OrderableMission; cell?: number }
  /**
   * Places a structure (card 401) with its footprint's top-left at `cell`.
   * Valid when the player's structure production slot holds a finished
   * item of that def (card 403) or, until then, when the rules allow debug
   * commands; and when canPlace passes. The structure starts its build-up.
   */
  | { t: 'placeStructure'; def: string; cell: number }
  /** Deploy (D key, or a click on the selected MCV itself, card 401): the MCV becomes its construction yard. */
  | { t: 'deploy'; id: ActorId }
  /** Stop (S key, card 303): drop the target and the move, guard where each unit stands. */
  | { t: 'stop'; ids: ActorId[] }
  /** Scatter (X key, card 303): each unit steps into a free neighboring cell. */
  | { t: 'scatter'; ids: ActorId[] }
  /**
   * Debug only (card 301): one hit on one actor through applyDamage. The sim
   * refuses it unless the rules have `debugCommands` on, which only tests
   * and debug builds do. `distance` defaults to 0 (a direct hit), `source`
   * to none, `override` to none.
   */
  | { t: 'damage'; id: ActorId; amount: number; warhead: string; distance?: number; source?: ActorId; override?: DamageOverride };

export type CommandType = Command['t'];

/** A command as handed to `world.enqueue`. */
export interface CommandInput {
  /** Tick the command applies on; must not be in the past. */
  tick: number;
  /** Player issuing it; the sim checks ownership against this. */
  player: PlayerId;
  cmd: Command;
}

/** A command in the queue, with the sequence number that orders it inside its tick. */
export interface ScheduledCommand extends CommandInput {
  seq: number;
}

/** Sort order inside the queue: tick, then player, then sequence. */
export function compareScheduled(a: ScheduledCommand, b: ScheduledCommand): number {
  return a.tick - b.tick || a.player - b.player || a.seq - b.seq;
}
