/**
 * Map analysis for the AI (card 1101, research/05 "What this means" items
 * 4 and 5). Computed once per world the first time an AI module asks, and
 * cached beside the world (a WeakMap keyed by the world state, so a loaded
 * save gets its own). It is derived from the map, so it is neither saved
 * nor hashed. Every list is in a fixed, documented order.
 *
 * - Regions: connected areas per movement layer (LOCO code: foot, wheel,
 *   track, float, wing), from the map's terrain alone, without structures,
 *   so they describe the land rather than the bases on it.
 * - Ore and gem clusters: 8-connected cells of one resource type, with
 *   their harvestable value (analyze.ts cellYield), the cell nearest their
 *   centroid, the nearest start and the compass direction from it.
 * - Water reachability: for every pair of starts, whether both have a
 *   body of water within the naval yard radius that is the same body.
 * - Chokepoints: the map's `ai.chokepoints` hints, plus narrow passable
 *   bands found on the track layer. A band cell is passable with a width
 *   (the shortest passable run through it across four directions,
 *   diagonals counted at 1.4 cells per step) of at most CHOKE_MAX_WIDTH
 *   cells, and a run across that at least twice as long plus two, so a
 *   pocket is not a band. Band cells are grouped 8-connected; a group is a
 *   chokepoint when taking it away splits the ground around it (within
 *   CHOKE_WINDOW cells) into two or more pieces of CHOKE_MIN_SIDE cells or
 *   more. A computed one near a hint is dropped (the hint wins).
 * - Expansion sites per start: the map's `ai.expansions` hints (by their
 *   `near` slot, else the nearest start) plus the ore clusters within
 *   EXPANSION_RADIUS cells of the start. A cluster with a hint near it is
 *   folded into that hint.
 * - Base estimate per player (`baseOf`): the cost-weighted centroid of its
 *   live structures, as the original placed buildings (research/05 section
 *   1.4): weight cost / 1000 + 1 (kept integer as cost + 1000), radius the
 *   mean distance of the structures from the center, at least
 *   MIN_BASE_RADIUS. With no structures: its MCVs, then its units, then
 *   its start. It is a pure function of the state, memoized per tick, so a
 *   reader (the AI on its own cadence, or the F7 overlay every frame) can
 *   never change what another reader sees.
 *
 * Integers only, no randomness. Reads the world; never writes it.
 */
import { idiv, isqrt } from '../../core/fixed';
import type { PlayerId } from '../../core/ids';
import type { Dir } from '../../shared/command-schema';
import { compassOf } from '../landmarks';
import { cellYield, type ResourceValues } from '../map/analyze';
import { LOCO, LOCO_COUNT, RES, type GameMap, type ZoneSet } from '../map/types';
import { buildZones, zoneOf } from '../map/zones';
import type { Rules } from '../rules/load';
import type { WorldState } from '../types';
import type { World } from '../world';

/** Widest band, in cells, that still counts as a chokepoint. */
export const CHOKE_MAX_WIDTH = 4;
/** Cells around a band group searched for the pieces it separates. */
export const CHOKE_WINDOW = 6;
/** Smallest piece on each side of a chokepoint, in cells. */
export const CHOKE_MIN_SIDE = 8;
/** A computed chokepoint within a hint's radius plus this many cells is dropped. */
export const CHOKE_HINT_MARGIN = 3;
/** Ore clusters within this many cells of a start are its expansion sites. */
export const EXPANSION_RADIUS = 32;
/** A map expansion hint within this many cells of a cluster's center stands for it. */
export const EXPANSION_MERGE = 8;
/** Smallest base radius in cells (research/05 section 1.4). */
export const MIN_BASE_RADIUS = 2;
/** Structure weight is cost + this, the original's cost / 1000 + 1 scaled by 1000. */
export const BASE_WEIGHT_OFFSET = 1000;

/** Tenths of a cell per step: straight and diagonal. */
const STEP_STRAIGHT = 10;
const STEP_DIAGONAL = 14;

export interface Region {
  /** LOCO code of the layer. */
  loco: number;
  /** Zone id in `MapAnalysis.zones` for that layer (1 and up). */
  id: number;
  cells: number;
  /** Bounding box in cells, inclusive. */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface OreCluster {
  /** Index in `MapAnalysis.clusters`. */
  id: number;
  type: 'ore' | 'gems';
  /** Cell indices, ascending. */
  cells: number[];
  /** Harvestable credits when the analysis was made (clusterValue gives the live value). */
  value: number;
  /** The cluster cell nearest its centroid. */
  x: number;
  y: number;
  /** Index into map.starts of the nearest start (ties to the lower), -1 when the map has none. */
  nearestStart: number;
  /** Squared distance in cells from that start. */
  startDistSq: number;
  /** Compass direction from that start, undefined when on it. */
  dir?: Dir;
}

export interface Chokepoint {
  x: number;
  y: number;
  /** Radius in cells the chokepoint covers. */
  r: number;
  /** Narrowest passable width in cells (0 for a map hint, which gives none). */
  width: number;
  source: 'map' | 'computed';
  /** Index into map.starts of the nearest start, -1 when none. */
  nearestStart: number;
  startDistSq: number;
}

export interface ExpansionSite {
  x: number;
  y: number;
  source: 'map' | 'cluster';
  /** The ore cluster it stands for, -1 when none. */
  cluster: number;
  /** That cluster's value at analysis time, 0 when none. */
  value: number;
  /** Squared distance in cells from the start. */
  distSq: number;
}

export interface BaseEstimate {
  player: PlayerId;
  x: number;
  y: number;
  radius: number;
  source: 'structures' | 'mcv' | 'units' | 'start' | 'none';
}

export interface MapAnalysis {
  /** Terrain-only connectivity per zone kind (structures ignored). */
  zones: ZoneSet;
  /** Regions per layer, indexed by LOCO code; regions[loco][id - 1] is zone `id`. */
  regions: Region[][];
  clusters: OreCluster[];
  /** waterReach[i][j]: starts i and j share a body of water within the naval yard radius (i === j: start i has water). */
  waterReach: boolean[][];
  /** Map hints first (map order), then computed ones by cell. */
  chokepoints: Chokepoint[];
  /** Per start (index into map.starts), nearest first. */
  expansions: ExpansionSite[][];
}

// ---------------------------------------------------------------- helpers

function distSqXY(ax: number, ay: number, bx: number, by: number): number {
  return (ax - bx) * (ax - bx) + (ay - by) * (ay - by);
}

/** Index of the start nearest (x, y), ties to the lower index; -1 with no starts. */
function nearestStart(map: GameMap, x: number, y: number): { index: number; distSq: number } {
  let index = -1;
  let distSq = 0;
  map.starts.forEach((s, i) => {
    const d = distSqXY(s.x, s.y, x, y);
    if (index < 0 || d < distSq) {
      index = i;
      distSq = d;
    }
  });
  return { index, distSq };
}

/** The cell of a list nearest the list's centroid (ties to the lower cell). */
function centerCell(w: number, cells: readonly number[]): { x: number; y: number } {
  let sx = 0;
  let sy = 0;
  for (const c of cells) {
    sx += c % w;
    sy += idiv(c, w);
  }
  const mx = idiv(sx, cells.length);
  const my = idiv(sy, cells.length);
  let bx = 0;
  let by = 0;
  let bd = -1;
  for (const c of cells) {
    const x = c % w;
    const y = idiv(c, w);
    const d = distSqXY(x, y, mx, my);
    if (bd < 0 || d < bd) {
      bx = x;
      by = y;
      bd = d;
    }
  }
  return { x: bx, y: by };
}

export function resourceValues(rules: Rules): ResourceValues {
  return {
    oreValuePerBale: rules.constants.oreValuePerBale,
    gemValuePerBale: rules.constants.gemValuePerBale,
    gemBalesPerScoop: rules.constants.gemBalesPerScoop,
  };
}

// ---------------------------------------------------------------- regions

function regionsOf(map: GameMap, zones: ZoneSet): Region[][] {
  const out: Region[][] = [];
  for (let loco = 0; loco < LOCO_COUNT; loco++) {
    const count = zones.counts[loco] ?? 0;
    const list: Region[] = [];
    for (let id = 1; id <= count; id++) list.push({ loco, id, cells: 0, x0: map.w, y0: map.h, x1: -1, y1: -1 });
    const ids = zones.ids[loco]!;
    for (let c = 0; c < map.w * map.h; c++) {
      const z = ids[c]!;
      if (z === 0) continue;
      const r = list[z - 1]!;
      const x = c % map.w;
      const y = (c - x) / map.w;
      r.cells++;
      if (x < r.x0) r.x0 = x;
      if (y < r.y0) r.y0 = y;
      if (x > r.x1) r.x1 = x;
      if (y > r.y1) r.y1 = y;
    }
    out.push(list);
  }
  return out;
}

// ---------------------------------------------------------------- clusters

function clustersOf(map: GameMap, values: ResourceValues): OreCluster[] {
  const n = map.w * map.h;
  const seen = new Uint8Array(n);
  const out: OreCluster[] = [];
  const stack: number[] = [];
  for (let start = 0; start < n; start++) {
    const type = map.resType[start]!;
    if (type === RES.none || seen[start]) continue;
    const cells: number[] = [];
    seen[start] = 1;
    stack.push(start);
    while (stack.length > 0) {
      const c = stack.pop()!;
      cells.push(c);
      const x = c % map.w;
      const y = (c - x) / map.w;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= map.w || ny >= map.h) continue;
          const nc = ny * map.w + nx;
          if (seen[nc] || map.resType[nc] !== type) continue;
          seen[nc] = 1;
          stack.push(nc);
        }
      }
    }
    cells.sort((a, b) => a - b);
    let value = 0;
    for (const c of cells) value += cellYield(type, map.resStage[c]!, values);
    const at = centerCell(map.w, cells);
    const near = nearestStart(map, at.x, at.y);
    const cluster: OreCluster = {
      id: out.length,
      type: type === RES.ore ? 'ore' : 'gems',
      cells,
      value,
      x: at.x,
      y: at.y,
      nearestStart: near.index,
      startDistSq: near.distSq,
    };
    const s = map.starts[near.index];
    const dir = s ? compassOf(at.x - s.x, at.y - s.y) : undefined;
    if (dir) cluster.dir = dir;
    out.push(cluster);
  }
  return out;
}

/** A cluster's harvestable value now, from the live resource layer (ore that spread outside it is not counted). */
export function clusterValue(state: WorldState, rules: Rules, cluster: OreCluster): number {
  const map = state.map;
  const values = resourceValues(rules);
  let v = 0;
  for (const c of cluster.cells) v += cellYield(map.resType[c]!, map.resStage[c]!, values);
  return v;
}

// ---------------------------------------------------------------- water

function waterZonesNear(map: GameMap, zones: ZoneSet, slot: number, radius: number): number[] {
  const s = map.starts[slot];
  if (!s) return [];
  const found: number[] = [];
  for (let y = s.y - radius; y <= s.y + radius; y++) {
    for (let x = s.x - radius; x <= s.x + radius; x++) {
      if (x < 0 || y < 0 || x >= map.w || y >= map.h) continue;
      const z = zoneOf(zones, LOCO.float, y * map.w + x);
      if (z !== 0 && !found.includes(z)) found.push(z);
    }
  }
  return found.sort((a, b) => a - b);
}

function waterReachOf(map: GameMap, zones: ZoneSet, radius: number): boolean[][] {
  const near = map.starts.map((_, i) => waterZonesNear(map, zones, i, radius));
  return near.map((a) => near.map((b) => a.some((z) => b.includes(z))));
}

// ---------------------------------------------------------------- chokepoints

/** Passable runs through every cell in one direction (dx, dy), in tenths of a cell; 0 where impassable. */
function runs(map: GameMap, open: Uint8Array, dx: number, dy: number): Int32Array {
  const out = new Int32Array(map.w * map.h);
  const step = dx !== 0 && dy !== 0 ? STEP_DIAGONAL : STEP_STRAIGHT;
  const inside = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < map.w && y < map.h;
  for (let c = 0; c < map.w * map.h; c++) {
    if (!open[c] || out[c] !== 0) continue;
    // Walk back to the start of this run, then forward to its end.
    let x = c % map.w;
    let y = (c - x) / map.w;
    while (inside(x - dx, y - dy) && open[(y - dy) * map.w + x - dx]) {
      x -= dx;
      y -= dy;
    }
    const cells: number[] = [];
    while (inside(x, y) && open[y * map.w + x]) {
      cells.push(y * map.w + x);
      x += dx;
      y += dy;
    }
    const len = cells.length * step;
    for (const k of cells) out[k] = len;
  }
  return out;
}

/** Splits the ground around a band group: how many pieces of CHOKE_MIN_SIDE or more cells its neighbors fall into. */
function sidesAround(map: GameMap, open: Uint8Array, group: readonly number[], inGroup: Uint8Array): number {
  let x0 = map.w;
  let y0 = map.h;
  let x1 = -1;
  let y1 = -1;
  for (const c of group) {
    const x = c % map.w;
    const y = (c - x) / map.w;
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
  }
  x0 = Math.max(0, x0 - CHOKE_WINDOW);
  y0 = Math.max(0, y0 - CHOKE_WINDOW);
  x1 = Math.min(map.w - 1, x1 + CHOKE_WINDOW);
  y1 = Math.min(map.h - 1, y1 + CHOKE_WINDOW);
  const ww = x1 - x0 + 1;
  const mark = new Uint8Array(ww * (y1 - y0 + 1));
  const ok = (x: number, y: number): boolean => x >= x0 && y >= y0 && x <= x1 && y <= y1 && open[y * map.w + x] === 1 && inGroup[y * map.w + x] === 0;
  let pieces = 0;
  const stack: number[] = [];
  for (const c of group) {
    const gx = c % map.w;
    const gy = (c - gx) / map.w;
    for (let k = 0; k < 4; k++) {
      const sx = gx + (k === 0 ? -1 : k === 1 ? 1 : 0);
      const sy = gy + (k === 2 ? -1 : k === 3 ? 1 : 0);
      if (!ok(sx, sy) || mark[(sy - y0) * ww + sx - x0]) continue;
      // Flood one piece (4-neighbor, as the zones are).
      let size = 0;
      mark[(sy - y0) * ww + sx - x0] = 1;
      stack.push(sx, sy);
      while (stack.length > 0) {
        const py = stack.pop()!;
        const px = stack.pop()!;
        size++;
        const nbrs = [px - 1, py, px + 1, py, px, py - 1, px, py + 1];
        for (let i = 0; i < 8; i += 2) {
          const nx = nbrs[i]!;
          const ny = nbrs[i + 1]!;
          if (!ok(nx, ny) || mark[(ny - y0) * ww + nx - x0]) continue;
          mark[(ny - y0) * ww + nx - x0] = 1;
          stack.push(nx, ny);
        }
      }
      if (size >= CHOKE_MIN_SIDE) pieces++;
    }
  }
  return pieces;
}

function chokepointsOf(map: GameMap, zones: ZoneSet): Chokepoint[] {
  const n = map.w * map.h;
  const open = new Uint8Array(n);
  const ids = zones.ids[LOCO.track]!;
  for (let c = 0; c < n; c++) open[c] = ids[c] !== 0 ? 1 : 0;
  // Four directions: across, down, and the two diagonals; each direction's partner is the one at right angles.
  const dirs = [runs(map, open, 1, 0), runs(map, open, 0, 1), runs(map, open, 1, 1), runs(map, open, 1, -1)];
  const partner = [1, 0, 3, 2];
  const width = new Int32Array(n);
  const band = new Uint8Array(n);
  for (let c = 0; c < n; c++) {
    if (!open[c]) continue;
    let best = 0;
    for (let d = 1; d < 4; d++) if (dirs[d]![c]! < dirs[best]![c]!) best = d;
    const wv = dirs[best]![c]!;
    const across = dirs[partner[best]!]![c]!;
    width[c] = wv;
    if (wv <= CHOKE_MAX_WIDTH * STEP_STRAIGHT && across >= 2 * wv + 2 * STEP_STRAIGHT) band[c] = 1;
  }
  const out: Chokepoint[] = [];
  for (const h of map.ai.chokepoints) {
    const near = nearestStart(map, h.x, h.y);
    out.push({ x: h.x, y: h.y, r: h.r, width: 0, source: 'map', nearestStart: near.index, startDistSq: near.distSq });
  }
  const hints = out.slice();
  const seen = new Uint8Array(n);
  const inGroup = new Uint8Array(n);
  const stack: number[] = [];
  for (let start = 0; start < n; start++) {
    if (!band[start] || seen[start]) continue;
    const group: number[] = [];
    seen[start] = 1;
    stack.push(start);
    while (stack.length > 0) {
      const c = stack.pop()!;
      group.push(c);
      const x = c % map.w;
      const y = (c - x) / map.w;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= map.w || ny >= map.h) continue;
          const nc = ny * map.w + nx;
          if (!band[nc] || seen[nc]) continue;
          seen[nc] = 1;
          stack.push(nc);
        }
      }
    }
    group.sort((a, b) => a - b);
    for (const c of group) inGroup[c] = 1;
    const pieces = sidesAround(map, open, group, inGroup);
    for (const c of group) inGroup[c] = 0;
    if (pieces < 2) continue;
    const at = centerCell(map.w, group);
    if (hints.some((h) => distSqXY(h.x, h.y, at.x, at.y) <= (h.r + CHOKE_HINT_MARGIN) * (h.r + CHOKE_HINT_MARGIN))) continue;
    let narrow = 0;
    let far = 0;
    for (const c of group) {
      if (narrow === 0 || width[c]! < narrow) narrow = width[c]!;
      const d = distSqXY(c % map.w, idiv(c, map.w), at.x, at.y);
      if (d > far) far = d;
    }
    const near = nearestStart(map, at.x, at.y);
    out.push({
      x: at.x,
      y: at.y,
      r: Math.max(1, isqrt(far)),
      width: Math.max(1, idiv(narrow + STEP_STRAIGHT - 1, STEP_STRAIGHT)),
      source: 'computed',
      nearestStart: near.index,
      startDistSq: near.distSq,
    });
  }
  return out;
}

// ---------------------------------------------------------------- expansions

function expansionsOf(map: GameMap, clusters: readonly OreCluster[]): ExpansionSite[][] {
  const out: ExpansionSite[][] = map.starts.map(() => []);
  const merge = EXPANSION_MERGE * EXPANSION_MERGE;
  const r2 = EXPANSION_RADIUS * EXPANSION_RADIUS;
  map.starts.forEach((s, i) => {
    const list = out[i]!;
    for (const h of map.ai.expansions) {
      const slot = h.near !== undefined ? map.starts.findIndex((st) => st.slot === h.near) : nearestStart(map, h.x, h.y).index;
      if (slot !== i) continue;
      // The cluster nearest the hint, if one is close enough to be what it marks.
      let cluster = -1;
      let cd = 0;
      for (const c of clusters) {
        const d = distSqXY(c.x, c.y, h.x, h.y);
        if (d <= merge && (cluster < 0 || d < cd)) {
          cluster = c.id;
          cd = d;
        }
      }
      list.push({ x: h.x, y: h.y, source: 'map', cluster, value: cluster >= 0 ? clusters[cluster]!.value : 0, distSq: distSqXY(h.x, h.y, s.x, s.y) });
    }
    for (const c of clusters) {
      const d = distSqXY(c.x, c.y, s.x, s.y);
      if (d > r2 || list.some((e) => e.cluster === c.id)) continue;
      list.push({ x: c.x, y: c.y, source: 'cluster', cluster: c.id, value: c.value, distSq: d });
    }
    list.sort((a, b) => a.distSq - b.distSq || a.y - b.y || a.x - b.x);
  });
  return out;
}

// ---------------------------------------------------------------- the analysis

/** Analyzes a map for the AI (see the file header). Pure. */
export function analyzeMap(map: GameMap, rules: Rules): MapAnalysis {
  const zones = buildZones(map);
  const clusters = clustersOf(map, resourceValues(rules));
  return {
    zones,
    regions: regionsOf(map, zones),
    clusters,
    waterReach: waterReachOf(map, zones, rules.constants.navalYardRadiusCells),
    chokepoints: chokepointsOf(map, zones),
    expansions: expansionsOf(map, clusters),
  };
}

interface Cached {
  analysis: MapAnalysis;
  baseTick: number;
  bases: BaseEstimate[];
}

const cache = new WeakMap<WorldState, Cached>();

function cached(world: World): Cached {
  let c = cache.get(world.state);
  if (!c) {
    c = { analysis: analyzeMap(world.state.map, world.rules), baseTick: -1, bases: [] };
    cache.set(world.state, c);
  }
  return c;
}

/** The world's map analysis, computed on first use and cached. */
export function getMapAnalysis(world: World): MapAnalysis {
  return cached(world).analysis;
}

/** The region of a cell on a layer (LOCO code), or undefined where the layer cannot go. */
export function regionOf(analysis: MapAnalysis, loco: number, cell: number): Region | undefined {
  const z = zoneOf(analysis.zones, loco, cell);
  return z === 0 ? undefined : analysis.regions[loco]?.[z - 1];
}

// ---------------------------------------------------------------- bases

function centroid(points: readonly { x: number; y: number; w: number }[]): { x: number; y: number } | null {
  let sx = 0;
  let sy = 0;
  let sw = 0;
  for (const p of points) {
    sx += p.x * p.w;
    sy += p.y * p.w;
    sw += p.w;
  }
  return sw > 0 ? { x: idiv(sx, sw), y: idiv(sy, sw) } : null;
}

/** The base estimate of one player now (see the file header). Pure. */
export function computeBase(state: WorldState, rules: Rules, player: PlayerId): BaseEstimate {
  const structures: { x: number; y: number; w: number }[] = [];
  const mcvs: { x: number; y: number; w: number }[] = [];
  const units: { x: number; y: number; w: number }[] = [];
  const w = state.map.w;
  for (const a of state.actors) {
    if (a.owner !== player || a.dead || !a.pos || a.projectile || a.carrier) continue;
    const x = a.pos.cell % w;
    const y = (a.pos.cell - x) / w;
    if (a.structure) {
      const def = rules.structureById[a.defId];
      if (!def || def.mine || def.wall) continue;
      structures.push({ x, y, w: def.cost + BASE_WEIGHT_OFFSET });
    } else if (a.mobile) {
      if (rules.unitById[a.defId]?.deploysTo) mcvs.push({ x, y, w: 1 });
      units.push({ x, y, w: 1 });
    }
  }
  const pick = structures.length > 0 ? structures : mcvs.length > 0 ? mcvs : units;
  const source: BaseEstimate['source'] = structures.length > 0 ? 'structures' : mcvs.length > 0 ? 'mcv' : 'units';
  const c = centroid(pick);
  if (c) {
    let radius = MIN_BASE_RADIUS;
    if (source === 'structures') {
      let sum = 0;
      for (const p of pick) sum += isqrt(distSqXY(p.x, p.y, c.x, c.y));
      radius = Math.max(MIN_BASE_RADIUS, idiv(sum, pick.length));
    }
    return { player, x: c.x, y: c.y, radius, source };
  }
  const start = state.map.starts[player];
  if (start) return { player, x: start.x, y: start.y, radius: MIN_BASE_RADIUS, source: 'start' };
  return { player, x: 0, y: 0, radius: MIN_BASE_RADIUS, source: 'none' };
}

/** Every player's base estimate, memoized per tick (see the file header). Indexed by player id. */
export function basesOf(world: World): readonly BaseEstimate[] {
  const c = cached(world);
  if (c.baseTick !== world.state.tick) {
    c.bases = world.state.players.map((p) => computeBase(world.state, world.rules, p.id));
    c.baseTick = world.state.tick;
  }
  return c.bases;
}

/** One player's base estimate, memoized per tick. */
export function baseOf(world: World, player: PlayerId): BaseEstimate {
  return basesOf(world)[player] ?? computeBase(world.state, world.rules, player);
}
