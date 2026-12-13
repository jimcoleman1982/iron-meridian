/**
 * Commands: the only way anything outside the sim changes it (research/04
 * section 3). Player input, the AI, the command bar and replays all produce
 * these, stamped with the tick they apply on. The sim validates every
 * command itself (ownership, terrain, ...) and silently drops what fails;
 * nothing from input is trusted.
 *
 * Card 403 adds the production commands; card 405 sell, repair and enter;
 * card 801 unload (and the aircraft meanings of move, stop, enter and deploy);
 * card 802 firePower.
 */
import type { ActorId, PlayerId } from '../core/ids';
import type { DamageOverride } from './rules/schema';

/**
 * Missions a command may set directly (card 303). Move and Attack come with
 * their own commands, Harvest with the harvest command (card 404), Enter
 * with the enter command (card 405); Unload with the card that uses it.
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
  /**
   * Production (card 403): start building a unit or structure in its
   * category's slot, or resume it when the slot holds the same def on hold.
   * Refused (buildRefused) when the slot is busy, the tech tree forbids it,
   * or the first step cannot be paid.
   */
  | { t: 'queueBuild'; def: string }
  /** Puts the category's building item on hold; the money spent stays spent. */
  | { t: 'holdBuild'; category: string }
  /**
   * Cancels the category's item and refunds everything spent on it. As the
   * original's right click: a building item is put on hold first and a
   * second cancel ends it; a held or ready item ends at once. `now` ends
   * any item at once (the AI and the command bar).
   */
  | { t: 'cancelBuild'; category: string; now?: boolean }
  /** Makes a finished factory the primary one of its category: produced units leave from it (double click, card 403). */
  | { t: 'setPrimary'; id: ActorId }
  /**
   * Harvest (card 404): each listed own harvester goes on the Harvest
   * mission, to `cell` when it holds ore or gems, else seeking the nearest.
   * What a left click on ore with harvesters selected sends; a right click
   * on ore is never an order (right click only cancels).
   */
  | { t: 'harvest'; ids: ActorId[]; cell?: number }
  /**
   * Sell (card 405): the player's own finished structure plays its build-up
   * backwards and is removed, refunding sellRefundPercent of its
   * valueForRefund into credits (stored ore that no longer fits moves to
   * credits first); crewed structures let survivors out. Refused silently
   * when the structure is not the player's, not idle, or not sellable.
   * What the sell cursor's left click sends (cards 406 and 502).
   */
  | { t: 'sellStructure'; id: ActorId }
  /**
   * Repair toggle (card 405): turns the wrench on (a damaged, repairable,
   * idle own structure) or off. What the repair cursor's left click sends.
   */
  | { t: 'toggleRepair'; id: ActorId }
  /**
   * Enter (card 405): each listed own unit goes on the Enter mission against
   * `target`, walks next to it and acts: an engineer captures an enemy
   * structure at or below the capture threshold, damages it above, or mends
   * an own or allied damaged one (consumed in every case); a damaged vehicle
   * docks at an own or allied service depot and is mended. Units with
   * nothing to do there are left alone (enterAction in
   * src/sim/systems/capture.ts says what each would do, for the cursor).
   */
  | { t: 'enter'; ids: ActorId[]; target: ActorId }
  /**
   * Deploy (D key, or a click on the selected MCV itself, card 401): the MCV becomes its construction yard.
   * Card 801: on a transport helicopter carrying passengers it unloads them where it is.
   */
  | { t: 'deploy'; id: ActorId }
  /**
   * Unload (card 801): each listed own transport with passengers lands at `cell` (default where it is),
   * on the nearest open ground, and lets them out one by one, first aboard first out.
   */
  | { t: 'unload'; ids: ActorId[]; cell?: number }
  /**
   * Fire a support power (card 802, src/sim/systems/supportPowers.ts): the player's charged power
   * `power` at a cell (`cell`), a unit (`target`), or both (a unit then a cell), as its targeting mode
   * asks; nothing for a power that needs no target. Refused silently when the power is not held, not
   * charged, or the target does not fit.
   */
  | { t: 'firePower'; power: string; cell?: number; target?: ActorId }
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
