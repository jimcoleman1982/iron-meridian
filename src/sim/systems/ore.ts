/**
 * The ore layer in play (card 404), written from research/01 sections 1.2,
 * 1.4 and 1.5 and research/07 section 3.
 *
 * Each cell has a resource type (none, ore, gems) and a stage in the map's
 * resource layer (map.resType and map.resStage): ore runs 0 to 11, gems 0
 * to 2. Every change goes through `changeResource`, which writes through
 * setResource (src/sim/map/cells.ts) and emits `resourceChanged` so the
 * renderer can redraw that one cell.
 *
 * Growth and spread. The map is scanned a slice at a time: tick `phase` of
 * a scan covers cells up to n x (phase + 1) / interval, so the whole map is
 * scanned once every oreGrowthIntervalTicks (2 game minutes) whatever its
 * size. While scanning, ore below its top stage is a growth candidate and
 * ore at oreSpreadMinStage (7) or more is a spread candidate; each kind is
 * kept by reservoir sampling in a list of at most oreScanCandidates (64)
 * cells, so the cost per tick is flat. When the scan completes every
 * growth candidate that is still ore below the top gains a stage, then
 * every spread candidate that is still ore at 7 or more seeds one
 * neighbor: the eight neighbors are tried starting at a random direction,
 * and the first that can take ore (see `canGerminate`) gets ore at stage 0.
 * Gems never grow or spread. Growth needs the map rule oreGrows, spread
 * the map rule oreSpreads.
 *
 * Ore mines. Each oreMine map object has a timer; every
 * oreGrowthIntervalTicks it force-spreads from its own cell (no stage
 * check): one neighbor that can take ore gets ore at stage 0. Mines need
 * oreSpreads.
 *
 * Every random pick uses the sim RNG, so growth replays exactly.
 */
import { idiv } from '../../core/fixed';
import { rngRange } from '../../core/rng';
import { NO_ACTOR } from '../../core/ids';
import { OVERLAY, setResource } from '../map/cells';
import { MAX_STAGE, RES, type GameMap } from '../map/types';
import type { Rules } from '../rules/load';
import type { OreScanState, WorldState } from '../types';
import type { World } from '../world';

/** The eight neighbor steps, clockwise from north. */
const NX = [0, 1, 1, 1, 0, -1, -1, -1] as const;
const NY = [-1, -1, 0, 1, 1, 1, 0, -1] as const;

/** Highest stage for a resource type code. */
export function maxStage(type: number): number {
  return type === RES.ore ? MAX_STAGE.ore : type === RES.gems ? MAX_STAGE.gems : 0;
}

/** A fresh scan at phase 0, with every ore mine's timer full. */
export function newOreScan(map: GameMap, rules: Pick<Rules, 'constants'>): OreScanState {
  const interval = rules.constants.oreGrowthIntervalTicks;
  const mineTimers: number[] = [];
  for (const o of map.objects) if (o.kind === 'oreMine') mineTimers.push(interval);
  return { phase: 0, cursor: 0, growth: [], growthSeen: 0, spread: [], spreadSeen: 0, mineTimers };
}

/**
 * Writes a resource cell (type RES code, stage clamped to the type's top)
 * and emits resourceChanged. The only way play changes ore.
 */
export function changeResource(world: World, cell: number, type: number, stage: number): void {
  const top = maxStage(type);
  const s = stage < 0 ? 0 : stage > top ? top : stage;
  setResource(world.state, world.rules, cell, type, s);
  world.events.push({ kind: 'resourceChanged', tick: world.state.tick, cell, type, stage: type === RES.none ? 0 : s });
}

/**
 * Can new ore appear on this cell? Inside the playable bounds, not a
 * bridge deck, no structure, no map object (tree, mine, civilian
 * building), no overlay (ore, gems, wall, crate) and buildable base land
 * (Clear or Road, from terrain.json). Units standing there do not stop it.
 */
export function canGerminate(state: WorldState, cell: number): boolean {
  const map = state.map;
  const x = cell % map.w;
  const y = (cell - x) / map.w;
  const b = map.bounds;
  if (x < b.x || y < b.y || x >= b.x + b.w || y >= b.y + b.h) return false;
  if ((map.bridgeAt[cell] ?? -1) >= 0 || (map.objectAt[cell] ?? -1) >= 0) return false;
  if (state.buildingAt[cell] !== NO_ACTOR || state.overlay[cell] !== OVERLAY.none) return false;
  return map.buildable[map.baseLand[cell]!] === 1;
}

/**
 * Seeds ore at stage 0 on one neighbor of `cell` that can take it,
 * starting at a random direction and going clockwise. Returns the cell
 * seeded, or -1 when no neighbor could take it.
 */
export function spreadFrom(world: World, cell: number): number {
  const state = world.state;
  const map = state.map;
  const x = cell % map.w;
  const y = (cell - x) / map.w;
  const start = rngRange(state.rng, 0, 7);
  for (let i = 0; i < 8; i++) {
    const d = (start + i) & 7;
    const nx = x + NX[d]!;
    const ny = y + NY[d]!;
    if (nx < 0 || ny < 0 || nx >= map.w || ny >= map.h) continue;
    const c = ny * map.w + nx;
    if (!canGerminate(state, c)) continue;
    changeResource(world, c, RES.ore, 0);
    return c;
  }
  return -1;
}

/** Reservoir sampling: keeps a uniform sample of at most `cap` of the cells offered. Returns the new seen count. */
function offer(world: World, list: number[], seen: number, cap: number, cell: number): number {
  const n = seen + 1;
  if (list.length < cap) list.push(cell);
  else {
    const r = rngRange(world.state.rng, 0, n - 1);
    if (r < cap) list[r] = cell;
  }
  return n;
}

/** Scans this tick's slice of cells into the candidate lists. */
function scanSlice(world: World, scan: OreScanState, grows: boolean, spreads: boolean): void {
  const state = world.state;
  const map = state.map;
  const k = world.rules.constants;
  const n = map.w * map.h;
  const end = idiv(n * (scan.phase + 1), k.oreGrowthIntervalTicks);
  const cap = k.oreScanCandidates;
  const top = MAX_STAGE.ore;
  for (let c = scan.cursor; c < end && c < n; c++) {
    if (map.resType[c] !== RES.ore) continue;
    const stage = map.resStage[c]!;
    if (grows && stage < top) scan.growthSeen = offer(world, scan.growth, scan.growthSeen, cap, c);
    if (spreads && stage >= k.oreSpreadMinStage) scan.spreadSeen = offer(world, scan.spread, scan.spreadSeen, cap, c);
  }
  if (end > scan.cursor) scan.cursor = end < n ? end : n;
}

/** The scan completed: grow, then spread, the candidates that still qualify; start the next scan. */
function finishScan(world: World, scan: OreScanState, grows: boolean, spreads: boolean): void {
  const map = world.state.map;
  const k = world.rules.constants;
  if (grows) {
    for (const c of scan.growth) {
      if (map.resType[c] === RES.ore && map.resStage[c]! < MAX_STAGE.ore) changeResource(world, c, RES.ore, map.resStage[c]! + 1);
    }
  }
  if (spreads) {
    for (const c of scan.spread) {
      if (map.resType[c] === RES.ore && map.resStage[c]! >= k.oreSpreadMinStage) spreadFrom(world, c);
    }
  }
  scan.phase = 0;
  scan.cursor = 0;
  scan.growth = [];
  scan.growthSeen = 0;
  scan.spread = [];
  scan.spreadSeen = 0;
}

/** Ore mines: each timer runs down; at 0 the mine seeds a neighbor and the timer starts again. */
function updateMines(world: World, scan: OreScanState): void {
  const map = world.state.map;
  const interval = world.rules.constants.oreGrowthIntervalTicks;
  let i = 0;
  for (const o of map.objects) {
    if (o.kind !== 'oreMine') continue;
    const left = (scan.mineTimers[i] ?? interval) - 1;
    if (left <= 0) {
      spreadFrom(world, o.y * map.w + o.x);
      scan.mineTimers[i] = interval;
    } else scan.mineTimers[i] = left;
    i++;
  }
}

/** The map phase (card 404): one slice of the growth scan, then the ore mines. Nothing runs with both map rules off. */
export function updateOre(world: World): void {
  const state = world.state;
  const rules = state.map.rules;
  const grows = rules.oreGrows;
  const spreads = rules.oreSpreads;
  if (!grows && !spreads) return;
  const scan = state.oreScan;
  scanSlice(world, scan, grows, spreads);
  scan.phase++;
  if (scan.phase >= world.rules.constants.oreGrowthIntervalTicks) finishScan(world, scan, grows, spreads);
  if (spreads) updateMines(world, scan);
}
