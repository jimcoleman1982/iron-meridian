/**
 * The power model (card 402), written from research/01 section 3 and
 * research/03 section 6f.
 *
 * Power is house wide. Each structure on the map counts from the tick it
 * is placed (build-up included) until it dies or leaves: a producer (def
 * power above 0) adds `power x hp / maxHp`, rounded down per plant, so a
 * half-dead plant makes half its power; a consumer (power below 0) drains
 * its full amount whatever its health. A dead (dying) structure counts for
 * nothing. Capture (card 405) changes the owner, so the structure simply
 * counts for its new owner.
 *
 * When: `updatePower` runs in the houses phase at the end of every tick
 * and recomputes every player from the live structures in id order. That
 * one pass covers placement, the end of build-up, sell, destruction,
 * capture, and every change to a plant's hit points (damage or repair)
 * without a hook in each of those systems. A consumer that acts during the
 * objects phase therefore sees the state as of the end of the previous
 * tick (one tick of lag, 1/15 s).
 *
 * The power fraction (`PlayerState.powerFraction`) is output over drain as
 * a whole percent, capped at 100: 100 means fully powered (output at or
 * above drain, or nothing drains), 50 means half the demand is met, 0
 * means no output at all. Low power is any fraction under 100 (output
 * strictly below drain). Its effects, all switched at once:
 * - production runs slower by `productionSpeedFactor` (the card 4 clamp:
 *   1.33x from 75% up to 100%, 1 / fraction between 50% and 75%, 2x under
 *   50%; the stacked code curve only with the harshLowPowerCurve flag),
 * - structures whose def has `requiresPower` stop working: powered
 *   defenses do not acquire or fire (`structurePowered`, checked by the
 *   targeting and weapon systems; flag lowPowerStopsPoweredDefenses),
 * - radar goes down (`radarOnline`; flag lowPowerDisablesRadar),
 * - support powers that need power pause (`supportPowerPaused`, card 1002),
 * - helipad and airfield reload slows (`padReloadPercent`, card 801).
 *
 * The `active` anim (StructureState.active) follows the same state: power
 * plants always, defenses while powered, factories while producing (card
 * 403 sets `producing`), everything else while the house is not in low
 * power. Only idle structures are active; build-up and sell play their own
 * anims.
 *
 * Events: `powerChanged` whenever output or drain changes. The advisor
 * events use a latch with a little hysteresis: `lowPower` fires when the
 * house drops into low power and the latch (`powerAlert`) is clear, and
 * sets it; `powerRestored` fires only after the house has stayed fully
 * powered for `powerRestoredDelayTicks` ticks in a row, and clears it. A
 * dip back into low power before that resets the count and fires nothing,
 * so a plant flickering across the line gives one lowPower and, once it
 * settles, one powerRestored.
 *
 * Not modelled (no card asks for it yet): the original's trickle damage,
 * where every draining building above half health loses 1 HP a minute
 * while the house is in low power (research/03 section 6f).
 */
import { idiv } from '../../core/fixed';
import type { Rules, StructureRules } from '../rules/load';
import type { Actor, PlayerState } from '../types';
import type { World } from '../world';

/** Structure states, as STRUCTURE_STATE in structures.ts (repeated here to keep this module free of an import cycle through world.ts). */
const BUILDING = 1;
const IDLE = 2;

/** A production time multiplier as an exact ratio: time x num / den, num at or above den. */
export interface SpeedFactor {
  num: number;
  den: number;
}

function gcd(a: number, b: number): number {
  while (b !== 0) {
    const t = a % b;
    a = b;
    b = t;
  }
  return a;
}

/** Output over drain as a whole percent, 0..100, rounded down; 100 when fully powered. */
export function powerFractionOf(output: number, drain: number): number {
  if (drain <= 0 || output >= drain) return 100;
  return idiv(output * 100, drain);
}

/**
 * The production time multiplier for a player's power state (card 403
 * applies it on top of the base build time). Exact integer ratio, never
 * below 1. With full power {1, 1}. Otherwise the power fraction is clamped
 * to lowPowerFloorPercent..lowPowerCeilingPercent (50..75) and time is
 * divided by it: 1.33x anywhere from 75% up to 100%, 1 / fraction from 50%
 * to 75%, 2x under 50%. With the harshLowPowerCurve flag the original
 * code's second, linear factor is stacked on top: time is also divided by
 * the fraction floored at 1 / harshLowPowerMinDivisor (so x4 at 50%, x32
 * at no output; research/01 section 2.2).
 */
export function productionSpeedFactor(rules: Pick<Rules, 'constants' | 'flags'>, player: Pick<PlayerState, 'powerOutput' | 'powerDrain'>): SpeedFactor {
  const out = player.powerOutput;
  const drain = player.powerDrain;
  if (drain <= 0 || out >= drain) return { num: 1, den: 1 };
  const k = rules.constants;
  // The clamped fraction as en / ed.
  let en: number;
  let ed: number;
  if (out * 100 >= k.lowPowerCeilingPercent * drain) {
    en = k.lowPowerCeilingPercent;
    ed = 100;
  } else if (out * 100 < k.lowPowerFloorPercent * drain) {
    en = k.lowPowerFloorPercent;
    ed = 100;
  } else {
    en = out;
    ed = drain;
  }
  let num = ed;
  let den = en;
  if (rules.flags.harshLowPowerCurve) {
    const d = k.harshLowPowerMinDivisor;
    if (out * d < drain) num *= d;
    else {
      num *= drain;
      den *= out;
    }
  }
  const g = gcd(num, den);
  return { num: idiv(num, g), den: idiv(den, g) };
}

/** Ticks scaled by a speed factor, rounded down (the original truncates). */
export function scaleTicks(ticks: number, f: SpeedFactor): number {
  return idiv(ticks * f.num, f.den);
}

/** Build ticks under the player's power: `scaleTicks(ticks, productionSpeedFactor(rules, player))`. */
export function lowPowerBuildTicks(rules: Pick<Rules, 'constants' | 'flags'>, player: Pick<PlayerState, 'powerOutput' | 'powerDrain'>, ticks: number): number {
  return scaleTicks(ticks, productionSpeedFactor(rules, player));
}

/** True while a structure counts for power: on the map and not dead. */
function counts(a: Actor): boolean {
  return a.structure !== undefined && !a.dead;
}

/** A producer's output at its current health: power x hp / maxHp, rounded down. 0 for consumers. */
export function plantOutput(def: Pick<StructureRules, 'power'>, a: Actor): number {
  if (def.power <= 0) return 0;
  const h = a.health;
  if (!h || h.max <= 0) return def.power;
  return idiv(def.power * h.hp, h.max);
}

/**
 * Is this structure working as far as power goes? False only for a
 * structure whose def has `requiresPower`, while its owner is in low
 * power and the lowPowerStopsPoweredDefenses flag is on. True for every
 * non-structure.
 */
export function structurePowered(world: World, a: Actor): boolean {
  if (!a.structure) return true;
  const def = world.rules.structureById[a.defId];
  if (!def?.requiresPower || !world.rules.flags.lowPowerStopsPoweredDefenses) return true;
  return world.state.players[a.owner]?.lowPower !== true;
}

/** Whether an idle structure plays its active anim (see the file header). */
function isActive(world: World, a: Actor, def: StructureRules, player: PlayerState | undefined): boolean {
  if (a.dead || a.structure!.state !== IDLE) return false;
  if (def.power > 0) return true;
  if (def.weapons.length > 0) return structurePowered(world, a);
  if (def.produces) return a.structure!.producing === true;
  return player?.lowPower !== true;
}

/**
 * The houses-phase power pass: recomputes every player's output, drain,
 * fraction, low power and the hooks from the live structures, emits the
 * power events, then sets each structure's `active` flag.
 */
export function updatePower(world: World): void {
  const state = world.state;
  const rules = world.rules;
  const players = state.players;
  const n = players.length;
  const output = new Array<number>(n).fill(0);
  const drain = new Array<number>(n).fill(0);
  const radar = new Array<boolean>(n).fill(false);
  for (const a of state.actors) {
    if (!counts(a)) continue;
    const def = rules.structureById[a.defId];
    if (!def || a.owner < 0 || a.owner >= n) continue;
    if (def.power > 0) output[a.owner]! += plantOutput(def, a);
    else if (def.power < 0) drain[a.owner]! -= def.power;
    if (def.providesRadar && a.structure!.state !== BUILDING) radar[a.owner] = true;
  }
  const k = rules.constants;
  for (let id = 0; id < n; id++) {
    const p = players[id]!;
    const out = output[id]!;
    const dr = drain[id]!;
    if (out !== p.powerOutput || dr !== p.powerDrain) {
      p.powerOutput = out;
      p.powerDrain = dr;
      world.events.push({ kind: 'powerChanged', tick: state.tick, player: id, output: out, drain: dr });
    }
    p.powerFraction = powerFractionOf(out, dr);
    p.lowPower = p.powerFraction < 100;
    p.radarOnline = radar[id]! && (!p.lowPower || !rules.flags.lowPowerDisablesRadar);
    p.supportPowerPaused = p.lowPower;
    const pf = p.powerFraction > k.padReloadMinPowerPercent ? p.powerFraction : k.padReloadMinPowerPercent;
    p.padReloadPercent = idiv(100 * 100, pf);
    if (p.lowPower) {
      p.powerSteadyTicks = 0;
      if (!p.powerAlert) {
        p.powerAlert = true;
        world.events.push({ kind: 'lowPower', tick: state.tick, player: id });
      }
    } else if (p.powerAlert) {
      p.powerSteadyTicks++;
      if (p.powerSteadyTicks >= k.powerRestoredDelayTicks) {
        p.powerAlert = false;
        p.powerSteadyTicks = 0;
        world.events.push({ kind: 'powerRestored', tick: state.tick, player: id });
      }
    }
  }
  for (const a of state.actors) {
    const s = a.structure;
    if (!s) continue;
    const def = rules.structureById[a.defId];
    s.active = def !== undefined && isActive(world, a, def, players[a.owner]);
  }
}
