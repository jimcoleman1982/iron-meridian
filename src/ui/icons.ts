/**
 * Build icon states and click rules (card 406, research/06 section 3 and
 * 3.1). Pure functions over the production state; the sidebar draws the
 * state and the sidebar input sends what the click rules return.
 *
 * States, from the head item of the icon's category:
 * - idle: nothing is building in the category and the player can build it,
 * - building: this def is the head item and building (the 54-step clock
 *   wipe at the item's step; `waiting` when a step is held for money),
 * - held: this def is the head item and on hold (clock frozen, "on hold"),
 * - ready: this def is the head item and finished ("ready", flashing),
 * - dark: the category is busy with another def, or the player cannot
 *   build this one (`canBuild` fails).
 *
 * Clicks (the original has no build queue):
 * - left on idle starts it (queueBuild); left on held resumes it (queueBuild
 *   of the same def); left on a ready structure enters placement; left on
 *   a building icon, or on any dark icon, is refused ("unable to comply,
 *   building in progress"),
 * - right on a building item puts it on hold (cancelBuild without `now`,
 *   which the sim reads as hold); right on a held or ready item cancels it
 *   with a full refund (cancelBuild with `now`); right on anything else
 *   does nothing.
 */
import type { Command } from '../sim/commands';
import { PRODUCTION_STATE } from '../sim/systems/production';
import type { ProductionCategory } from '../sim/systems/techTree';
import type { ProductionItem } from '../sim/types';

export type IconKind = 'idle' | 'building' | 'held' | 'ready' | 'dark';

export interface IconView {
  kind: IconKind;
  /** Steps paid so far, 0..54 (building and held). */
  step: number;
  /** Building but the next step waits for money. */
  waiting: boolean;
  /** Dark because another def holds the category (as opposed to not buildable). */
  busy: boolean;
}

/** The state an icon shows, from its category's head item and whether the player can build the def. */
export function iconState(head: Pick<ProductionItem, 'defId' | 'state' | 'step' | 'waiting'> | undefined, defId: string, buildable: boolean): IconView {
  if (head && head.defId === defId) {
    if (head.state === PRODUCTION_STATE.building) return { kind: 'building', step: head.step, waiting: head.waiting, busy: false };
    if (head.state === PRODUCTION_STATE.held) return { kind: 'held', step: head.step, waiting: false, busy: false };
    if (head.state === PRODUCTION_STATE.ready) return { kind: 'ready', step: head.step, waiting: false, busy: false };
  }
  if (head) return { kind: 'dark', step: 0, waiting: false, busy: true };
  return { kind: buildable ? 'idle' : 'dark', step: 0, waiting: false, busy: false };
}

/** What a click on an icon does. */
export type IconAction =
  | { kind: 'command'; cmd: Command }
  | { kind: 'place'; defId: string }
  | { kind: 'refused'; reason: 'busy' | 'unavailable' }
  | { kind: 'none' };

/** Left click on an icon showing `view`. */
export function iconLeftClick(view: IconView, defId: string, category: ProductionCategory): IconAction {
  switch (view.kind) {
    case 'idle':
    case 'held':
      return { kind: 'command', cmd: { t: 'queueBuild', def: defId } };
    case 'ready':
      // A ready unit leaves its factory by itself; only a structure waits to be placed.
      return category === 'structure' ? { kind: 'place', defId } : { kind: 'none' };
    case 'building':
      return { kind: 'refused', reason: 'busy' };
    case 'dark':
      return { kind: 'refused', reason: view.busy ? 'busy' : 'unavailable' };
  }
}

/** Right click on an icon showing `view`: hold first, cancel with a refund second. */
export function iconRightClick(view: IconView, category: ProductionCategory): IconAction {
  switch (view.kind) {
    case 'building':
      return { kind: 'command', cmd: { t: 'cancelBuild', category } };
    case 'held':
    case 'ready':
      return { kind: 'command', cmd: { t: 'cancelBuild', category, now: true } };
    default:
      return { kind: 'none' };
  }
}
