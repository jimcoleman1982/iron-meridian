/**
 * Support power icons in the sidebar (card 802, research/10 section 3.1:
 * the original lists its specials in the right-hand column, one cameo
 * each, with the charge shown on the icon). UI only: reads the world
 * state, never changes it.
 *
 * The right build strip lists the player's support powers first, as
 * `power:<id>` entries, in SUPPORT_POWERS order, then the unit icons. Each
 * shows its charge as the clock wipe (54 steps, like a build) and blinks
 * "ready" once charged. A left click on a ready power that needs a target
 * starts targeting (`sidebar.modes.target`); one that needs none fires at
 * once; anything else is refused. A right click does nothing.
 */
import type { Command } from '../sim/commands';
import type { Rules } from '../sim/rules/load';
import { chargeStep, powerImplemented, powerReady, supportPowerRecord } from '../sim/systems/supportPowers';
import type { PlayerState, SupportPowerState } from '../sim/types';

/** Strip id prefix for a support power. */
export const POWER_PREFIX = 'power:';
/** Clock wipe steps (the build clock's 54). */
export const POWER_STEPS = 54;

/** True for a strip id that names a support power. */
export function isPowerId(id: string): boolean {
  return id.startsWith(POWER_PREFIX);
}

/** The power id in a strip id. */
export function powerOf(id: string): string {
  return id.slice(POWER_PREFIX.length);
}

/** The player's support powers as strip ids, in list order (only those the sim can fire). */
export function powerStripIds(p: Pick<PlayerState, 'supportPowers'> | undefined): string[] {
  return (p?.supportPowers ?? []).filter((sp) => powerImplemented(sp.power)).map((sp) => `${POWER_PREFIX}${sp.power}`);
}

/** Display names (ours, card 1 naming; no proper names from the original). */
const POWER_NAMES: Readonly<Record<string, string>> = {
  spy_plane: 'Recon Flight',
  paratroopers: 'Airborne Drop',
};

export function powerName(power: string): string {
  return POWER_NAMES[power] ?? power.replace(/_/g, ' ');
}

/** What a power icon shows: the clock step (-1 when charged or spent), ready, spent. */
export interface PowerView {
  step: number;
  ready: boolean;
  spent: boolean;
}

export function powerView(rules: Pick<Rules, 'structures'>, sp: SupportPowerState | undefined): PowerView {
  if (!sp) return { step: -1, ready: false, spent: true };
  const ready = powerReady(rules, sp);
  const step = sp.spent || ready ? -1 : chargeStep(rules, sp, POWER_STEPS);
  return { step, ready, spent: sp.spent };
}

/** Whole game seconds left to charge (15 ticks a second), 0 when charged. */
export function secondsLeft(rules: Pick<Rules, 'structures'>, sp: SupportPowerState): number {
  const rec = supportPowerRecord(rules, sp.power);
  if (!rec || sp.charge >= rec.chargeTicks) return 0;
  return Math.ceil((rec.chargeTicks - sp.charge) / 15);
}

/** Tooltip text: the name, then ready or the time left as m:ss. */
export function powerTooltip(rules: Pick<Rules, 'structures'>, sp: SupportPowerState): string {
  const name = powerName(sp.power);
  if (sp.spent) return `${name}  used`;
  const s = secondsLeft(rules, sp);
  if (s === 0) return `${name}  ready`;
  return `${name}  ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** The targeting a power asks for, as the sidebar starts it. */
export interface PowerTargeting {
  power: string;
  picked: number | null;
}

/** What a left click on a power icon does. */
export type PowerAction = { kind: 'target'; target: PowerTargeting } | { kind: 'command'; cmd: Command } | { kind: 'refused' };

export function powerLeftClick(rules: Pick<Rules, 'structures'>, sp: SupportPowerState | undefined): PowerAction {
  if (!sp || !powerReady(rules, sp)) return { kind: 'refused' };
  const rec = supportPowerRecord(rules, sp.power);
  if (!rec) return { kind: 'refused' };
  if (rec.targeting === 'none') return { kind: 'command', cmd: { t: 'firePower', power: sp.power } };
  return { kind: 'target', target: { power: sp.power, picked: null } };
}
