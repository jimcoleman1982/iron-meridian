/**
 * Commands: the only way anything outside the sim changes it (research/04
 * section 3). Player input, the AI, the command bar and replays all produce
 * these, stamped with the tick they apply on. The sim validates every
 * command itself (ownership, terrain, ...) and silently drops what fails;
 * nothing from input is trusted.
 *
 * Later cards add attack, guard, stop, produce, place, sell and the rest.
 */
import type { ActorId, PlayerId } from '../core/ids';
import type { DamageOverride } from './rules/schema';

export type Command =
  /** Puts a unit on the map. Scenario setup and tests; the player bar will not offer it. */
  | { t: 'spawn'; def: string; owner: PlayerId; cell: number; facing?: number }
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
   * given instead. A later move order cancels it.
   */
  | { t: 'attack'; ids: ActorId[]; target?: ActorId; cell?: number }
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
