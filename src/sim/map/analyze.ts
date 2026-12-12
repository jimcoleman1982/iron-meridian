/**
 * Map checks shared by the map compiler, tests and (later) the AI's map
 * analysis: can every start reach every other start, and how much ore and
 * gem value lies nearest each start.
 */
import { GROUND_LOCOMOTORS, LOCO, MAP_LOCOMOTORS, RES, type GameMap } from './types';
import { zoneOf } from './zones';

export interface ResourceValues {
  /** Credits per ore bale (rules.json oreValuePerBale). */
  oreValuePerBale: number;
  /** Credits per gem bale (rules.json gemValuePerBale). */
  gemValuePerBale: number;
  /** Bales per gem scoop (rules.json gemBalesPerScoop). */
  gemBalesPerScoop: number;
}

/**
 * Credits a harvester actually collects from one cell (research/01 section
 * 1.2, ra1-code): each scoop removes one stage. The last ore scoop (stage 0
 * to empty) yields nothing, so ore at stage N pays N bales. Every gem scoop
 * pays the bonus, but the last one has no base bale, so gems at stage N pay
 * N x perScoop + (perScoop - 1) bales.
 */
export function cellYield(type: number, stage: number, values: ResourceValues): number {
  if (type === RES.ore) return stage * values.oreValuePerBale;
  if (type === RES.gems) return (stage * values.gemBalesPerScoop + values.gemBalesPerScoop - 1) * values.gemValuePerBale;
  return 0;
}

export interface OreReport {
  /** Credits on the whole map. */
  total: number;
  oreCells: number;
  gemCells: number;
  /** Credits nearest each start, indexed like map.starts. */
  perStart: number[];
}

/**
 * Sums resource value and assigns each cell to its nearest start by squared
 * straight-line distance (ties go to the lower slot).
 */
export function oreReport(map: GameMap, values: ResourceValues): OreReport {
  const perStart = map.starts.map(() => 0);
  let total = 0;
  let oreCells = 0;
  let gemCells = 0;
  for (let c = 0; c < map.w * map.h; c++) {
    const type = map.resType[c]!;
    if (type === RES.none) continue;
    if (type === RES.ore) oreCells++;
    else gemCells++;
    const credits = cellYield(type, map.resStage[c]!, values);
    total += credits;
    const x = c % map.w;
    const y = (c - x) / map.w;
    let best = -1;
    let bestD = 0;
    map.starts.forEach((s, i) => {
      const d = (s.x - x) * (s.x - x) + (s.y - y) * (s.y - y);
      if (best < 0 || d < bestD) {
        best = i;
        bestD = d;
      }
    });
    if (best >= 0) perStart[best] = (perStart[best] ?? 0) + credits;
  }
  return { total, oreCells, gemCells, perStart };
}

/**
 * Float zones a start can use: zones of water cells within `radius` cells
 * (square ring) of the start. A naval yard has to sit near its base.
 */
export function startWaterZones(map: GameMap, slotIndex: number, radius: number): number[] {
  const s = map.starts[slotIndex];
  if (!s) return [];
  const found = new Set<number>();
  for (let y = s.y - radius; y <= s.y + radius; y++) {
    for (let x = s.x - radius; x <= s.x + radius; x++) {
      if (x < 0 || y < 0 || x >= map.w || y >= map.h) continue;
      const z = zoneOf(map.zones, LOCO.float, y * map.w + x);
      if (z !== 0) found.add(z);
    }
  }
  return [...found].sort((a, b) => a - b);
}

/**
 * Checks that every pair of starts can reach each other: by every ground
 * locomotor on land maps, by water on naval maps (each pair must share a
 * float zone within `navalRadius` of both starts). Returns problems as text;
 * an empty list means the map passes.
 */
export function checkStartsReachable(map: GameMap, navalRadius: number): string[] {
  const problems: string[] = [];
  const starts = map.starts;
  if (map.rules.naval) {
    const zones = starts.map((_, i) => startWaterZones(map, i, navalRadius));
    zones.forEach((z, i) => {
      if (z.length === 0) problems.push(`start ${starts[i]!.slot} has no water within ${navalRadius} cells`);
    });
    for (let i = 0; i < starts.length; i++) {
      for (let j = i + 1; j < starts.length; j++) {
        const a = zones[i]!;
        const b = zones[j]!;
        if (a.length > 0 && b.length > 0 && !a.some((z) => b.includes(z))) {
          problems.push(`starts ${starts[i]!.slot} and ${starts[j]!.slot} share no body of water`);
        }
      }
    }
    return problems;
  }
  for (const loco of GROUND_LOCOMOTORS) {
    for (let i = 0; i < starts.length; i++) {
      for (let j = i + 1; j < starts.length; j++) {
        const za = zoneOf(map.zones, loco, starts[i]!.cell);
        const zb = zoneOf(map.zones, loco, starts[j]!.cell);
        if (za === 0 || za !== zb) {
          problems.push(`starts ${starts[i]!.slot} and ${starts[j]!.slot} cannot reach each other by ${MAP_LOCOMOTORS[loco]}`);
        }
      }
    }
  }
  return problems;
}
