/**
 * The card 1201 test base on the dev map (dev-flat): player 0 (Concord,
 * start at 5,10) with a construction yard, a refinery west of it and a
 * power plant east of it, four tanks next to the refinery and one far
 * away, plus a rifleman, a harvester, an MCV, an engineer and an APC.
 * Player 1 (Directorate, start at 26,25) has a construction yard and a
 * power plant on the east side, out of player 0's sight.
 */
import { newSkirmishWorld } from '../../src/game/replay';
import type { Command } from '../../src/sim/commands';
import { defaultRules, type Rules } from '../../src/sim/rules/load';
import { runTicks } from '../../src/sim/tick';
import type { World } from '../../src/sim/world';
import { loadCompiledMap } from '../helpers/golden';

export const SEED = 0x1996;

/** Cells of the test base: [x, y] (structures by footprint top-left). */
export const BASE = {
  yard: [6, 8],
  refinery: [2, 8],
  power: [10, 9],
  enemyYard: [27, 20],
  enemyPower: [27, 17],
} as const;

/** Tanks next to the refinery (center 3,9) and one far from it. */
export const NEAR_TANKS = [
  ['medium_tank', 2, 13],
  ['medium_tank', 3, 13],
  ['medium_tank', 4, 13],
  ['light_tank', 3, 14],
] as const;
export const FAR_TANK = ['medium_tank', 12, 20] as const;
/** Other own units: not tanks; only the rifleman is in the army. */
export const OTHERS = [
  ['rifle_infantry', 7, 13],
  ['harvester', 8, 14],
  ['mcv', 10, 14],
  ['engineer', 7, 15],
  ['apc', 11, 13],
] as const;

export interface Fixture {
  world: World;
  /** Ids by role, in spawn order. */
  yard: number;
  refinery: number;
  power: number;
  enemyYard: number;
  enemyPower: number;
  nearTanks: number[];
  farTank: number;
  others: Record<(typeof OTHERS)[number][0], number>;
}

/** Builds the base and runs `ticks` ticks (at least 1, so the spawns and the first vision pass happen). */
export function buildFixture(ticks = 2, rules: Rules = defaultRules()): Fixture {
  const world = newSkirmishWorld(loadCompiledMap('dev-flat'), rules, SEED);
  const w = world.state.map.w;
  const cell = (x: number, y: number): number => y * w + x;
  const spawns: { cmd: Command }[] = [];
  const add = (player: number, def: string, x: number, y: number): number => {
    spawns.push({ cmd: { t: 'spawn', def, owner: player, cell: cell(x, y) } });
    return spawns.length;
  };
  const yard = add(0, 'construction_yard', ...BASE.yard);
  const refinery = add(0, 'refinery', ...BASE.refinery);
  const power = add(0, 'power_plant', ...BASE.power);
  const enemyYard = add(1, 'construction_yard', ...BASE.enemyYard);
  const enemyPower = add(1, 'power_plant', ...BASE.enemyPower);
  const nearTanks = NEAR_TANKS.map(([def, x, y]) => add(0, def, x, y));
  const farTank = add(0, FAR_TANK[0], FAR_TANK[1], FAR_TANK[2]);
  const others = Object.fromEntries(OTHERS.map(([def, x, y]) => [def, add(0, def, x, y)])) as Fixture['others'];
  // Spawns are setup commands: all sent as player 0 so they apply (and take ids) in this order.
  for (const s of spawns) world.enqueue({ tick: 0, player: 0, cmd: s.cmd });
  runTicks(world, Math.max(1, ticks));
  return { world, yard, refinery, power, enemyYard, enemyPower, nearTanks, farTank, others };
}
