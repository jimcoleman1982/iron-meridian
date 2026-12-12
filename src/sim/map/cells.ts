/**
 * Per-cell layers of the live world beside the map's land (research/04
 * section 5, research/07 "What this means" item 3): overlays (ore, gems,
 * walls with a damage level, crates), smudges (bibs, craters), and the
 * occupancy layers for buildings, vehicles and infantry spots. All typed
 * arrays indexed by cell, so state stays plain data.
 *
 * Changing terrain goes through `markCellChanged`, which recomputes the
 * cell's land and schedules a zone rebuild for the end of the tick, so a
 * fallen bridge, a dead tree or a changed wall is seen by every path search
 * from the next tick on.
 */
import { LEPTONS_PER_CELL } from '../../core/fixed';
import { LOCO, LOCO_COUNT, RES, type BlockedGrid, type GameMap } from './types';
import { effectiveLand } from './load';
import { rebuild } from './zones';
import type { Rules } from '../rules/load';
import type { WorldState } from '../types';

/** Overlay codes in `WorldState.overlay`. */
export const OVERLAY = { none: 0, ore: 1, gems: 2, wall: 3, crate: 4 } as const;
/** Smudge codes in `WorldState.smudge`. Scorch marks come from card 304 (burned out buildings). */
export const SMUDGE = { none: 0, bib: 1, crater: 2, scorch: 3 } as const;
/** Art variants of a crater or scorch mark, picked into `smudgeLevel` (ours: six of each). */
export const SMUDGE_VARIANTS = 6;
/** Infantry spots per cell (research/02 section 5.5). */
export const INFANTRY_SPOTS = 5;
/**
 * Lepton offset of each infantry spot from the cell's top left corner, in
 * spot order: center, top left, top right, bottom left, bottom right
 * (research/02 section 5.5, source ra1-code). Spot 0 is the cell center,
 * which is also where a vehicle stands.
 */
export const SPOT_OFFSET_X: readonly number[] = [128, 64, 192, 64, 192];
export const SPOT_OFFSET_Y: readonly number[] = [128, 64, 64, 192, 192];
/** The spot a vehicle "stands on": the center. */
export const CENTER_SPOT = 0;

/** World lepton position of a spot in a cell. */
export function spotLeptonX(w: number, cell: number, spot: number): number {
  return (cell % w) * LEPTONS_PER_CELL + (SPOT_OFFSET_X[spot] ?? LEPTONS_PER_CELL / 2);
}

export function spotLeptonY(w: number, cell: number, spot: number): number {
  const x = cell % w;
  return ((cell - x) / w) * LEPTONS_PER_CELL + (SPOT_OFFSET_Y[spot] ?? LEPTONS_PER_CELL / 2);
}

/**
 * The free spot of a cell nearest a lepton point (the original's closest
 * free spot), ties to the lower spot index; -1 when all five are taken.
 * A spot held by `self` counts as free.
 */
export function nearestFreeSpot(state: Pick<WorldState, 'infantrySpots' | 'map'>, cell: number, x: number, y: number, self = 0): number {
  const w = state.map.w;
  let best = -1;
  let bestD = 0;
  for (let s = 0; s < INFANTRY_SPOTS; s++) {
    const id = state.infantrySpots[cell * INFANTRY_SPOTS + s] ?? 0;
    if (id !== 0 && id !== self) continue;
    const dx = spotLeptonX(w, cell, s) - x;
    const dy = spotLeptonY(w, cell, s) - y;
    const d = dx * dx + dy * dy;
    if (best < 0 || d < bestD) {
      best = s;
      bestD = d;
    }
  }
  return best;
}

/** Infantry in a cell, not counting `self`. */
export function infantryIn(state: Pick<WorldState, 'infantrySpots'>, cell: number, self = 0): number {
  let n = 0;
  for (let s = 0; s < INFANTRY_SPOTS; s++) {
    const id = state.infantrySpots[cell * INFANTRY_SPOTS + s] ?? 0;
    if (id !== 0 && id !== self) n++;
  }
  return n;
}

/** The per-cell arrays a new world starts with, empty. */
export function createCellLayers(n: number): Pick<
  WorldState,
  'vehicleAt' | 'buildingAt' | 'infantrySpots' | 'overlay' | 'overlayType' | 'overlayLevel' | 'smudge' | 'smudgeLevel'
> {
  return {
    vehicleAt: new Int32Array(n),
    buildingAt: new Int32Array(n),
    infantrySpots: new Int32Array(n * INFANTRY_SPOTS),
    overlay: new Uint8Array(n),
    overlayType: new Uint8Array(n),
    overlayLevel: new Uint8Array(n),
    smudge: new Uint8Array(n),
    smudgeLevel: new Uint8Array(n),
  };
}

function wallCrushable(rules: Rules, typeIndex: number): boolean {
  return rules.structures[typeIndex]?.wall?.crushable === true;
}

/** 1 when a crusher may cross this wall cell: a crushable wall over land a track can drive. */
function crushableAt(state: WorldState, rules: Rules, cell: number): number {
  const map = state.map;
  if (state.overlay[cell] !== OVERLAY.wall || !wallCrushable(rules, state.overlayType[cell]!)) return 0;
  return (map.speed[map.baseLand[cell]! * LOCO_COUNT + LOCO.track] ?? 0) > 0 ? 1 : 0;
}

/**
 * Fills the overlay layer from a freshly loaded map: ore and gems from the
 * resource layer, walls from the map's wall objects. Walls then live in the
 * overlay only (their land is Wall), so `objectAt` keeps trees, mines and
 * civilian buildings. Rebuilds the crusher zones, which need the wall rules.
 */
export function initCellLayers(state: WorldState, rules: Rules): void {
  const map = state.map;
  const n = map.w * map.h;
  for (let c = 0; c < n; c++) {
    const res = map.resType[c];
    if (res === RES.ore) state.overlay[c] = OVERLAY.ore;
    else if (res === RES.gems) state.overlay[c] = OVERLAY.gems;
  }
  map.objects.forEach((o, index) => {
    if (o.kind !== 'wall') return;
    const def = rules.structureById[o.type];
    for (const c of o.cells) {
      state.overlay[c] = OVERLAY.wall;
      state.overlayType[c] = def ? def.index : 0;
      state.overlayLevel[c] = 0;
      if (map.objectAt[c] === index) map.objectAt[c] = -1;
    }
  });
  rebuildDerivedLayers(state, rules);
}

/** The map's zone grid with the world's structure layer, so zones treat structures as blocked (card 401). */
export function zoneGrid(state: WorldState): BlockedGrid {
  return { ...state.map, buildingAt: state.buildingAt };
}

/**
 * Recomputes everything on the map that follows from saved state: the
 * effective land of every cell (base land, resources, walls), the crusher
 * flags and the zones. Used for a new world and after loading a save
 * (src/sim/serialize.ts), which stores only the sources.
 */
export function rebuildDerivedLayers(state: WorldState, rules: Rules): void {
  const map = state.map;
  const n = map.w * map.h;
  for (let c = 0; c < n; c++) {
    map.land[c] = landOf(map, state, c);
    map.crushable[c] = crushableAt(state, rules, c);
  }
  rebuild(map.zones, zoneGrid(state));
}

function landOf(map: GameMap, state: WorldState, cell: number): number {
  return effectiveLand(map.baseLand[cell]!, map.resType[cell]!, state.overlay[cell] === OVERLAY.wall ? 1 : 0);
}

/**
 * Call after anything that can change how a cell is crossed: a bridge falls
 * or is repaired (map.baseLand), a tree or other object dies (map.objectAt),
 * a wall is built, damaged or destroyed (overlay), ore appears or runs out,
 * a structure is placed or removed (buildingAt, card 401).
 * Recomputes the cell's land and crusher flag now and rebuilds every zone
 * kind once at the end of the tick.
 */
export function markCellChanged(state: WorldState, rules: Rules, x: number, y: number): void {
  const map = state.map;
  if (x < 0 || y < 0 || x >= map.w || y >= map.h) return;
  const c = y * map.w + x;
  map.land[c] = landOf(map, state, c);
  map.crushable[c] = crushableAt(state, rules, c);
  state.zonesDirty = true;
}

/** End of tick: rebuilds the zones if any cell changed. */
export function flushMapChanges(state: WorldState): void {
  if (!state.zonesDirty) return;
  rebuild(state.map.zones, zoneGrid(state));
  state.zonesDirty = false;
}

/** True when some locomotor can cross one land code and not the other. */
function passabilityDiffers(map: GameMap, a: number, b: number): boolean {
  for (let l = 0; l < LOCO_COUNT; l++) {
    if ((map.speed[a * LOCO_COUNT + l] ?? 0) > 0 !== (map.speed[b * LOCO_COUNT + l] ?? 0) > 0) return true;
  }
  return false;
}

/**
 * The one writer for resources (card 404 harvests and grows ore through
 * it): sets type and stage in the map's resource layer and keeps the
 * overlay code in step. A wall cell keeps its wall. When the type changes
 * the cell's land is recomputed (ore land moves slower than clear); the
 * zones are rebuilt only if that changes whether some locomotor can cross
 * the cell, so a scoop or a growth step costs no zone rebuild.
 */
export function setResource(state: WorldState, rules: Rules, cell: number, type: number, stage: number): void {
  const map = state.map;
  const before = map.resType[cell];
  map.resType[cell] = type;
  map.resStage[cell] = type === RES.none ? 0 : stage;
  if (state.overlay[cell] !== OVERLAY.wall && state.overlay[cell] !== OVERLAY.crate) {
    state.overlay[cell] = type === RES.ore ? OVERLAY.ore : type === RES.gems ? OVERLAY.gems : OVERLAY.none;
  }
  if (before === type) return;
  const oldLand = map.land[cell]!;
  map.land[cell] = landOf(map, state, cell);
  map.crushable[cell] = crushableAt(state, rules, cell);
  if (passabilityDiffers(map, oldLand, map.land[cell]!)) state.zonesDirty = true;
}
