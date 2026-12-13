/**
 * Support powers (card 802; the remaining powers are card 1002), written
 * from research/10 section 3 and its "What this means" items 1, 2 and 9,
 * and research/08 section 1.3.
 *
 * One record shape for every power (`SupportPowerRecord`): charge ticks
 * (the content stores them already converted from game minutes at 900
 * ticks a minute), the needs-power flag (charging pauses while the owner's
 * `supportPowerPaused` is set, card 402), the source structure type, the
 * one-shot flag, the auto-fire flag and a targeting mode (none, cell, own
 * unit then cell, any unit). The static half comes from the structures'
 * `supportPowers` in the content and TARGETING_BY_POWER below; the state
 * that changes in play is a list per player (`PlayerState.supportPowers`,
 * one SupportPowerState per power, in SUPPORT_POWERS order).
 *
 * Every tick, in the houses phase after the power pass (`updateSupportPowers`):
 * - each player's list is derived again from the finished structures it
 *   owns: a structure gives each of its powers that the player's tech
 *   level reaches, that skirmish allows (parabombs do not), and that has a
 *   handler here. Several structures giving the same power give one record
 *   (the original keeps one per house); its `source` is the lowest-id one.
 *   A power whose last source is lost (destroyed, sold, captured) leaves
 *   the list at once with its charge; a new one starts empty. A one-shot
 *   record that has fired stays (spent, not charging) until then, so a
 *   second structure of the type does not hand it out again;
 * - each record charges one tick unless it needs power and the owner is
 *   short of it; reaching full charge emits `supportPowerReady` once;
 * - an auto-fire power fires itself when charged (card 1002's satellite).
 *
 * `firePower` (the command of the same name, and auto-fire) checks the
 * power is held and charged and that the target fits its targeting mode,
 * then runs the power's handler. On success the charge restarts from 0 (a
 * one-shot power is marked spent) and `supportPowerFired` is emitted.
 *
 * Card 802 implements the two airfield powers, both through the off-map
 * loaner helper (loaners.ts): the spy plane (one photo, a 9-cell disc
 * revealed for good at the target, research/08 section 1.1) and the
 * paratroopers (a cargo plane dropping 5 riflemen of the owner near the
 * target cell). The loaner enters at the map edge nearest the power's
 * source structure (the original sent them in from the house's side).
 * Nuke, curtain, chrono shift and the satellite are card 1002's: their
 * targeting modes are already in the table, and a power appears in the
 * list only once it has a handler, so no dead button shows meanwhile.
 * A captured airfield gives its powers to the new owner (the original
 * checks the house's buildings, not its side).
 */
import { cellCenterLepton, idiv } from '../../core/fixed';
import { NO_ACTOR, type ActorId, type PlayerId } from '../../core/ids';
import type { Command } from '../commands';
import type { Rules } from '../rules/load';
import { SUPPORT_POWERS, type StructureDef } from '../rules/schema';
import type { Actor, PlayerState, SupportPowerState } from '../types';
import type { World } from '../world';
import { getActor } from '../world';
import { spawnLoaner } from './loaners';

export type SupportPowerId = (typeof SUPPORT_POWERS)[number];
/** One `supportPowers` entry of a structure def in the content. */
export type SupportPowerDef = StructureDef['supportPowers'][number];

/**
 * How a power is aimed (research/10 "What this means" item 2): none (fires
 * at once or by itself), a cell, an own unit then a cell (the chrono
 * shift), or a unit (the curtain; card 1002 limits it to own units).
 */
export type TargetingMode = 'none' | 'cell' | 'unitThenCell' | 'unit';

/** Targeting mode per power (research/10 sections 3.2 to 3.7, research/08 section 1.3). */
export const TARGETING_BY_POWER: { readonly [K in SupportPowerId]: TargetingMode } = {
  nuke: 'cell',
  curtain: 'unit',
  chrono: 'unitThenCell',
  gps: 'none',
  spy_plane: 'cell',
  paratroopers: 'cell',
  parabombs: 'cell',
  sonar_pulse: 'none',
};

/** The generic record: the static facts of one power, from the content and the targeting table. */
export interface SupportPowerRecord {
  readonly id: SupportPowerId;
  /** Ticks to charge (game minutes x 900, converted in the content). */
  readonly chargeTicks: number;
  /** Charging pauses while the owner is short of power. */
  readonly requiresPower: boolean;
  /** The structure type that gives it. */
  readonly source: string;
  readonly oneShot: boolean;
  readonly autoFire: boolean;
  readonly targeting: TargetingMode;
  /** The content entry, for the power's own numbers (radius, aircraft, payload). */
  readonly def: SupportPowerDef;
}

/** Where a power is aimed: a cell (-1 for none) and a unit (0 for none). */
export interface PowerTarget {
  cell: number;
  unit: ActorId;
}

/** A power's effect: true when it fired (the charge is used), false when it could not. */
type PowerHandler = (world: World, player: PlayerId, rec: SupportPowerRecord, source: Actor | undefined, target: PowerTarget) => { ok: boolean; aircraft: ActorId };

/** The loaner powers: send the record's aircraft to the target cell (loaners.ts acts there). */
const sendLoaner: PowerHandler = (world, player, rec, source, target) => {
  const aircraft = rec.def.aircraft;
  if (!aircraft) return { ok: false, aircraft: NO_ACTOR };
  const plane = spawnLoaner(world, player, aircraft, rec.id, target.cell, source, rec.id === 'paratroopers' ? (rec.def.payloadCount ?? 0) : 0);
  return { ok: plane !== undefined, aircraft: plane?.id ?? NO_ACTOR };
};

/**
 * Handlers by power. A power without one is not handed out (card 1002 adds
 * nuke, curtain, chrono and gps here).
 */
const HANDLERS: { readonly [K in SupportPowerId]?: PowerHandler } = {
  spy_plane: sendLoaner,
  paratroopers: sendLoaner,
};

const recordCache = new WeakMap<Rules, ReadonlyMap<string, SupportPowerRecord>>();

/** Every power the content defines, by id: the first structure listing it is its source type. Cached per rules. */
export function supportPowerRecords(rules: Pick<Rules, 'structures'>): ReadonlyMap<string, SupportPowerRecord> {
  const key = rules as Rules;
  let map = recordCache.get(key);
  if (!map) {
    const m = new Map<string, SupportPowerRecord>();
    for (const s of rules.structures) {
      for (const def of s.supportPowers) {
        if (m.has(def.power)) continue;
        m.set(def.power, {
          id: def.power,
          chargeTicks: def.rechargeTicks,
          requiresPower: def.requiresPower,
          source: s.id,
          oneShot: def.oneShot,
          autoFire: def.autoFire,
          targeting: TARGETING_BY_POWER[def.power],
          def,
        });
      }
    }
    map = m;
    recordCache.set(key, map);
  }
  return map;
}

/** The record of one power, or undefined for an id the content does not define. */
export function supportPowerRecord(rules: Pick<Rules, 'structures'>, power: string): SupportPowerRecord | undefined {
  return supportPowerRecords(rules).get(power);
}

/** True when the sim can fire this power (it has a handler). */
export function powerImplemented(power: string): boolean {
  return (HANDLERS as Record<string, PowerHandler | undefined>)[power] !== undefined;
}

/** A power's place in SUPPORT_POWERS, the list order. */
function order(power: string): number {
  return (SUPPORT_POWERS as readonly string[]).indexOf(power);
}

/** True when the state's charge is full and it is not spent: it may fire. */
export function powerReady(rules: Pick<Rules, 'structures'>, sp: SupportPowerState): boolean {
  const rec = supportPowerRecord(rules, sp.power);
  return rec !== undefined && !sp.spent && sp.charge >= rec.chargeTicks;
}

/** The player's record of a power, if it holds it. */
export function heldPower(p: PlayerState | undefined, power: string): SupportPowerState | undefined {
  return p?.supportPowers?.find((sp) => sp.power === power);
}

/**
 * Charge as a fraction in 1/`steps` parts, rounded down (the sidebar's
 * clock wipe uses 54): `steps` when ready, 0 when spent.
 */
export function chargeStep(rules: Pick<Rules, 'structures'>, sp: SupportPowerState, steps: number): number {
  const rec = supportPowerRecord(rules, sp.power);
  if (!rec || sp.spent) return 0;
  if (sp.charge >= rec.chargeTicks) return steps;
  return idiv(sp.charge * steps, rec.chargeTicks);
}

/** Structure state idle (STRUCTURE_STATE in structures.ts). */
const IDLE = 2;

/**
 * The houses-phase support power pass (see the file header): derive each
 * player's list from its finished structures, charge, announce, auto-fire.
 */
export function updateSupportPowers(world: World): void {
  const state = world.state;
  const rules = world.rules;
  const records = supportPowerRecords(rules);
  const players = state.players;
  const n = players.length;
  const kinds = SUPPORT_POWERS.length;
  // Lowest-id source structure per player and power, 0 for none. Actors are in ascending id order.
  const sources = new Array<number>(n * kinds).fill(NO_ACTOR);
  for (const a of state.actors) {
    if (!a.structure || a.dead || a.structure.state !== IDLE || a.owner < 0 || a.owner >= n) continue;
    const def = rules.structureById[a.defId];
    if (!def || def.supportPowers.length === 0) continue;
    const p = players[a.owner]!;
    for (const sp of def.supportPowers) {
      if (!sp.skirmish || sp.grantedTo !== 'owner' || p.techLevel < (sp.techLevel ?? 0) || !powerImplemented(sp.power)) continue;
      const i = a.owner * kinds + order(sp.power);
      if (sources[i] === NO_ACTOR) sources[i] = a.id;
    }
  }
  for (let id = 0; id < n; id++) {
    const p = players[id]!;
    const old = p.supportPowers;
    if (!old) {
      let any = false;
      for (let k = 0; k < kinds; k++) if (sources[id * kinds + k] !== NO_ACTOR) any = true;
      if (!any) continue;
    }
    const next: SupportPowerState[] = [];
    for (let k = 0; k < kinds; k++) {
      const source = sources[id * kinds + k]!;
      if (source === NO_ACTOR) continue;
      const power = SUPPORT_POWERS[k]!;
      const prev = old?.find((sp) => sp.power === power);
      if (prev) {
        prev.source = source;
        next.push(prev);
      } else next.push({ power, source, charge: 0, spent: false });
    }
    p.supportPowers = next;
    for (const sp of next) {
      const rec = records.get(sp.power);
      if (!rec || sp.spent || sp.charge >= rec.chargeTicks) continue;
      if (rec.requiresPower && p.supportPowerPaused) continue;
      sp.charge++;
      if (sp.charge >= rec.chargeTicks) world.events.push({ kind: 'supportPowerReady', tick: state.tick, player: id, power: sp.power });
    }
    for (const sp of [...next]) {
      const rec = records.get(sp.power);
      if (rec?.autoFire && powerReady(rules, sp)) firePower(world, id, sp.power, { cell: -1, unit: NO_ACTOR });
    }
  }
}

/** Does the target fit the mode? Cells must be on the map; units must exist and live. */
function targetFits(world: World, mode: TargetingMode, target: PowerTarget): boolean {
  const state = world.state;
  const cellOk = Number.isInteger(target.cell) && target.cell >= 0 && target.cell < state.map.w * state.map.h;
  const unit = Number.isInteger(target.unit) && target.unit !== NO_ACTOR ? getActor(state, target.unit) : undefined;
  const unitOk = unit !== undefined && !unit.dead && !unit.structure && !unit.projectile && unit.pos !== undefined;
  switch (mode) {
    case 'none':
      return true;
    case 'cell':
      return cellOk;
    case 'unit':
      return unitOk;
    case 'unitThenCell':
      return unitOk && cellOk;
  }
}

/**
 * Fires a held, charged power at a target (see the file header). Returns
 * true when it fired. Used by the firePower command and by auto-fire.
 */
export function firePower(world: World, player: PlayerId, power: string, target: PowerTarget): boolean {
  const p = world.state.players[player];
  if (!p || p.defeated) return false;
  const sp = heldPower(p, power);
  const rec = supportPowerRecord(world.rules, power);
  const handler = (HANDLERS as Record<string, PowerHandler | undefined>)[power];
  if (!sp || !rec || !handler || !powerReady(world.rules, sp) || !targetFits(world, rec.targeting, target)) return false;
  const source = sp.source !== NO_ACTOR ? getActor(world.state, sp.source) : undefined;
  const result = handler(world, player, rec, source, target);
  if (!result.ok) return false;
  sp.charge = 0;
  if (rec.oneShot) sp.spent = true;
  world.events.push({ kind: 'supportPowerFired', tick: world.state.tick, player, power, cell: target.cell, target: target.unit, aircraft: result.aircraft });
  return true;
}

/** The firePower command (orders.ts): validates the raw fields, then fires. */
export function firePowerCommand(world: World, player: PlayerId, cmd: Extract<Command, { t: 'firePower' }>): void {
  if (typeof cmd.power !== 'string') return;
  const cell = cmd.cell === undefined ? -1 : cmd.cell;
  const unit = cmd.target === undefined ? NO_ACTOR : cmd.target;
  if (!Number.isInteger(cell) || !Number.isInteger(unit)) return;
  firePower(world, player, cmd.power, { cell, unit });
}

/** The center of a cell in leptons. */
export function cellPoint(w: number, cell: number): { x: number; y: number } {
  const x = cell % w;
  return { x: cellCenterLepton(x), y: cellCenterLepton((cell - x) / w) };
}
