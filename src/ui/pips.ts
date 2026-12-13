/**
 * Harvester load pips (card 406 with card 404's harvester state). A
 * harvester carries up to its def's capacity in bales (28); the pips show
 * that load scaled to HARVESTER_PIPS pips, ore pips first then gem pips,
 * the rest empty. Aircraft keep their ammo pips.
 */
import type { Rules } from '../sim/rules/load';
import type { Actor } from '../sim/types';
import { ammoPips, type Pip } from '../render/selectionLayer';

/** Pips drawn for a full harvester (each stands for capacity / 7 bales, 4 of 28). */
export const HARVESTER_PIPS = 7;

/** Pips for a harvester's load: filled pips are cargo out of capacity, rounded up so any load shows; gems take their share in blue. */
export function harvesterPips(capacity: number, cargo: number, gems: number, pips = HARVESTER_PIPS): Pip[] {
  if (capacity <= 0) return [];
  const load = Math.max(0, Math.min(capacity, cargo));
  const filled = Math.ceil((load * pips) / capacity);
  const gemPips = load > 0 ? Math.round((filled * Math.max(0, Math.min(load, gems))) / load) : 0;
  return Array.from({ length: pips }, (_, i) => ({ kind: i < filled - gemPips ? 'ore' : 'gems', filled: i < filled }));
}

/** The pips under a selected unit: harvester load, else aircraft ammo. */
export function unitPips(rules: Pick<Rules, 'unitById'> | null, a: Actor): Pip[] {
  const cap = rules?.unitById[a.defId]?.special?.harvester?.capacityBales;
  if (cap && a.harvester) return harvesterPips(cap, a.harvester.cargo, a.harvester.gems);
  return ammoPips(rules, a);
}
