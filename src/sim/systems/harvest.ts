/**
 * Harvesters, refineries and the two money pools (card 404), written from
 * research/01 sections 1.3 and 1.6 and "What this means" items 1 and 9.
 *
 * The Harvest mission is a small state machine on the harvester component:
 *
 * - seek: looks for ore. First within harvesterNearScanCells (6) of the
 *   last cell it scooped (or of itself), then within harvesterFarScanCells
 *   (48) of itself. Gems are preferred over ore, then the nearest cell,
 *   then the lower cell index. A cell counts when it holds ore or gems, a
 *   track can reach it from where the harvester stands (same zone) and no
 *   other vehicle holds it. When the near scan around the last cell finds
 *   nothing the field is exhausted: oreDepleted fires and a part load
 *   goes home to be dumped. With nothing found at all the harvester idles
 *   (harvesterIdle) and looks again every harvesterIdleRetryTicks.
 * - toOre: drives to the chosen cell. One that stops short (another unit
 *   in the way) scoops where it stands if that cell holds ore, else waits
 *   harvesterRetryTicks and seeks again.
 * - scoop: every scoopTicksPerBale (9) ticks one scoop: ore gives 1 bale,
 *   gems gemBalesPerScoop (4) bales (never past capacity), and the cell
 *   loses one stage (the last scoop empties it). Full at the def's
 *   capacity (28 bales).
 * - toRefinery: drives to the dock cell of its nearest own finished
 *   refinery (by distance to the dock cell, then id). Blocked short of
 *   the dock (another harvester docked) it waits and asks again.
 * - dock: turns to face west (dockFacing) on the dock cell.
 * - dump: dumpTicks (22) ticks, then the whole load is credited at once:
 *   ore bales x oreValuePerBale plus gem bales x gemValuePerBale, into the
 *   owner's stored ore (see depositOre). Then it seeks again.
 *
 * Simplification (ours): every scoop pays, so an ore cell at stage s pays
 * s + 1 bales, the engine's own estimate of a cell's worth. The original
 * paid nothing for the scoop that empties a cell (research/01 section 1.2).
 *
 * A harvester never answers fire or scatters by itself (the Harvest
 * mission's flags); it flees only when ordered. Every hit on one emits
 * harvesterAttacked for the AI (missions.ts onDamaged).
 *
 * Money. `credits` is uncapped; `ore` (stored ore) is capped by the owner's
 * storage, the summed `storage` of its finished refineries (2000) and silos
 * (1500), recomputed every tick by updateStorage. Harvest income goes to
 * stored ore; what does not fit is lost and silosNeeded fires (also when
 * free storage drops under silosNeededFreeBelow with capacity over
 * silosNeededMinCapacity), at most once per silosNeededAlertTicks. Stored
 * ore above a shrunken capacity (a storage building destroyed) is lost.
 * Spending and refunds are availableFunds, spendFunds and refundFunds in
 * production.ts: ore first, refunds to credits.
 *
 * A refinery (a structure with storage and a dock slot) delivers its
 * bundled harvester when its build-up ends, on the dock cell (or the first
 * free cell around the building), already on the Harvest mission. With no
 * free cell the harvester's price is refunded to credits. Scenario setup
 * (spawnStructure) sets refineries down finished and delivers nothing.
 */
import { cellCenterLepton, distSq, idiv, turnToward } from '../../core/fixed';
import { NO_ACTOR, type ActorId, type PlayerId } from '../../core/ids';
import { RES } from '../map/types';
import { zoneOf } from '../map/zones';
import type { Rules, StructureRules } from '../rules/load';
import { MISSION } from '../rules/schema';
import type { Command } from '../commands';
import type { Actor, HarvesterState, PlayerState, WorldState } from '../types';
import type { World } from '../world';
import { getActor } from '../world';
import { isMoving, setMission } from './missions';
import { orderMove } from './movement';
import { changeResource } from './ore';
import { exitCellsOf, refundFunds } from './production';
import { canSpawnAt, spawnUnit } from './spawn';

/** Harvester states (`HarvesterState.state`). */
export const HARVEST_STATE = { idle: 0, seek: 1, toOre: 2, scoop: 3, toRefinery: 4, dock: 5, dump: 6 } as const;

/** Structure states that count as finished (STRUCTURE_STATE idle; repeated to avoid an import cycle through structures.ts). */
const STRUCTURE_IDLE = 2;
const STRUCTURE_SELLING = 3;

/** A harvester component, empty and idle. */
export function newHarvester(): HarvesterState {
  return { state: HARVEST_STATE.idle, cargo: 0, gems: 0, timer: 0, field: -1, target: -1, refinery: NO_ACTOR };
}

/** Bales a harvester holds when full: its def's capacity, else the rules default. */
export function harvesterCapacity(rules: Rules, a: Actor): number {
  return rules.unitById[a.defId]?.special?.harvester?.capacityBales ?? rules.constants.harvesterCapacityBales;
}

/** Credits a load is worth: ore bales at oreValuePerBale, gem bales at gemValuePerBale. */
export function loadValue(rules: Pick<Rules, 'constants'>, h: Pick<HarvesterState, 'cargo' | 'gems'>): number {
  const k = rules.constants;
  return (h.cargo - h.gems) * k.oreValuePerBale + h.gems * k.gemValuePerBale;
}

/** A refinery: stores ore and has a dock for harvesters. */
export function isRefinery(def: Pick<StructureRules, 'storage' | 'dockSlots'> | undefined): boolean {
  return def !== undefined && def.storage > 0 && (def.dockSlots ?? 0) > 0;
}

/** The dock cell of a refinery: refineryDockOffsetX, Y from the top-left of its footprint. */
export function dockCell(state: WorldState, rules: Pick<Rules, 'constants'>, refinery: Actor): number {
  const w = state.map.w;
  const origin = refinery.structure?.origin ?? -1;
  if (origin < 0) return -1;
  return origin + rules.constants.refineryDockOffsetY * w + rules.constants.refineryDockOffsetX;
}

/** True when the cell holds ore or gems: a left click there with a harvester selected sends `harvest` (card 502). */
export function isHarvestable(state: WorldState, cell: number): boolean {
  return Number.isInteger(cell) && cell >= 0 && cell < state.map.w * state.map.h && state.map.resType[cell] !== RES.none;
}

function finishedRefinery(world: World, a: Actor | undefined, owner: PlayerId): a is Actor {
  return a !== undefined && !a.dead && a.owner === owner && a.structure?.state === STRUCTURE_IDLE && isRefinery(world.rules.structureById[a.defId]);
}

// ---- Storage and income ----

/** Storage a player has now: the summed storage of its live, finished (or selling) structures. */
export function storageCapacity(state: WorldState, rules: Rules, player: PlayerId): number {
  let cap = 0;
  for (const a of state.actors) {
    if (a.owner !== player || a.dead || !a.structure) continue;
    if (a.structure.state !== STRUCTURE_IDLE && a.structure.state !== STRUCTURE_SELLING) continue;
    cap += rules.structureById[a.defId]?.storage ?? 0;
  }
  return cap;
}

function silosAlert(world: World, p: PlayerState): void {
  const tick = world.state.tick;
  if (p.silosAlertTick >= 0 && tick - p.silosAlertTick < world.rules.constants.silosNeededAlertTicks) return;
  p.silosAlertTick = tick;
  world.events.push({ kind: 'silosNeeded', tick, player: p.id });
}

/**
 * Harvest income: as much as fits under the player's storage goes into
 * stored ore, the rest is lost. Raises silosNeeded (rate limited) when
 * something was lost or free storage runs low. Returns what was stored and lost.
 */
export function depositOre(world: World, p: PlayerState, amount: number): { stored: number; lost: number } {
  const k = world.rules.constants;
  const room = p.oreCapacity > p.ore ? p.oreCapacity - p.ore : 0;
  const stored = amount < room ? amount : room;
  p.ore += stored;
  const lost = amount - stored;
  if (lost > 0 || (p.oreCapacity > k.silosNeededMinCapacity && p.oreCapacity - p.ore < k.silosNeededFreeBelow)) silosAlert(world, p);
  return { stored, lost };
}

/** Houses phase: every player's storage from its structures; stored ore above it is lost. */
export function updateStorage(world: World): void {
  for (const p of world.state.players) {
    p.oreCapacity = storageCapacity(world.state, world.rules, p.id);
    if (p.ore > p.oreCapacity) p.ore = p.oreCapacity;
  }
}

// ---- The refinery's free harvester ----

/**
 * A refinery's build-up ended: its bundled harvester (for the owner's
 * faction) appears on the dock cell, or the first free cell around the
 * building, on the Harvest mission. Refunds the harvester's price when no
 * cell is free. Does nothing for other structures.
 */
export function deliverFreeHarvester(world: World, structure: Actor): void {
  const state = world.state;
  const def = world.rules.structureById[structure.defId];
  const p = state.players[structure.owner];
  if (!def || !p || !isRefinery(def)) return;
  const unitId = def.bundledUnit?.[p.faction];
  const unitDef = unitId ? world.rules.unitById[unitId] : undefined;
  if (!unitDef) return;
  const dock = dockCell(state, world.rules, structure);
  const cells = [dock, ...exitCellsOf(state, world.rules, structure).filter((c) => c !== dock)];
  for (const c of cells) {
    if (c < 0 || !canSpawnAt(world, unitDef.id, p.id, c)) continue;
    const unit = spawnUnit(world, unitDef.id, p.id, c, { facing: world.rules.constants.dockFacing, mission: MISSION.harvest, home: -1 });
    if (!unit) continue;
    startHarvest(world, unit);
    return;
  }
  refundFunds(p, unitDef.cost);
}

// ---- The Harvest mission ----

/** Puts a harvester on the Harvest mission: to `cell` when it holds ore and can be reached, else seeking. */
export function startHarvest(world: World, a: Actor, cell?: number): void {
  const h = a.harvester;
  if (!h) return;
  setMission(a, MISSION.harvest);
  h.timer = 0;
  h.target = -1;
  h.refinery = NO_ACTOR;
  h.state = HARVEST_STATE.seek;
  if (cell === undefined || !isHarvestable(world.state, cell)) return;
  h.field = cell;
  if (!reachable(world, a, cell)) return;
  h.target = cell;
  h.state = HARVEST_STATE.toOre;
  orderMove(world, a, cell);
}

/** The cell the harvester stands on, or the one it is driving into. */
function standCell(a: Actor): number {
  const m = a.mobile;
  return m && m.nextCell >= 0 ? m.nextCell : a.pos!.cell;
}

function reachable(world: World, a: Actor, cell: number): boolean {
  const m = a.mobile;
  if (!m) return false;
  const zones = world.state.map.zones;
  const zone = zoneOf(zones, m.loco, standCell(a));
  return zone !== 0 && zoneOf(zones, m.loco, cell) === zone;
}

/**
 * The best ore cell within `radius` cells (a square) of (cx, cy): gems
 * before ore, then nearest to the harvester, then the lower cell index.
 * -1 when there is none.
 */
export function findOre(world: World, a: Actor, cx: number, cy: number, radius: number): number {
  const state = world.state;
  const map = state.map;
  const m = a.mobile;
  if (!m) return -1;
  const here = standCell(a);
  const hx = here % map.w;
  const hy = (here - hx) / map.w;
  const zone = zoneOf(map.zones, m.loco, here);
  if (zone === 0) return -1;
  const x0 = cx - radius < 0 ? 0 : cx - radius;
  const y0 = cy - radius < 0 ? 0 : cy - radius;
  const x1 = cx + radius >= map.w ? map.w - 1 : cx + radius;
  const y1 = cy + radius >= map.h ? map.h - 1 : cy + radius;
  let best = -1;
  let bestGem = false;
  let bestD = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const c = y * map.w + x;
      const type = map.resType[c];
      if (type === RES.none) continue;
      const gem = type === RES.gems;
      if (best >= 0 && bestGem && !gem) continue;
      if (zoneOf(map.zones, m.loco, c) !== zone) continue;
      const v = state.vehicleAt[c] ?? NO_ACTOR;
      if (v !== NO_ACTOR && v !== a.id) continue;
      const dx = x - hx;
      const dy = y - hy;
      const d = dx * dx + dy * dy;
      if (best < 0 || (gem && !bestGem) || d < bestD) {
        best = c;
        bestGem = gem;
        bestD = d;
      }
    }
  }
  return best;
}

function goIdle(world: World, a: Actor, h: HarvesterState, reason: 'noOre' | 'noRefinery', quiet: boolean): void {
  const was = h.state;
  h.state = HARVEST_STATE.idle;
  h.timer = 0;
  h.target = -1;
  h.refinery = NO_ACTOR;
  if (!quiet || was !== HARVEST_STATE.idle) world.events.push({ kind: 'harvesterIdle', tick: world.state.tick, id: a.id, owner: a.owner, reason });
}

/** The owner's nearest finished refinery by distance to its dock cell (ties to the lower id), or undefined. */
export function nearestRefinery(world: World, a: Actor): Actor | undefined {
  const state = world.state;
  const w = state.map.w;
  const pos = a.pos!;
  let best: Actor | undefined;
  let bestD = 0;
  for (const r of state.actors) {
    if (!finishedRefinery(world, r, a.owner)) continue;
    const dock = dockCell(state, world.rules, r);
    const dx = cellCenterLepton(dock % w) - pos.x;
    const dy = cellCenterLepton(idiv(dock - (dock % w), w)) - pos.y;
    const d = distSq(dx, dy);
    if (!best || d < bestD) {
      best = r;
      bestD = d;
    }
  }
  return best;
}

function goHome(world: World, a: Actor, h: HarvesterState, quiet: boolean): void {
  const r = nearestRefinery(world, a);
  if (!r) {
    goIdle(world, a, h, 'noRefinery', quiet);
    return;
  }
  h.state = HARVEST_STATE.toRefinery;
  h.refinery = r.id;
  h.target = -1;
  h.timer = 0;
  const dock = dockCell(world.state, world.rules, r);
  if (a.pos!.cell !== dock || (a.mobile?.nextCell ?? -1) >= 0) orderMove(world, a, dock);
}

function goToOre(world: World, a: Actor, h: HarvesterState, cell: number): void {
  h.state = HARVEST_STATE.toOre;
  h.target = cell;
  h.timer = 0;
  if (a.pos!.cell === cell && (a.mobile?.nextCell ?? -1) < 0) {
    h.state = HARVEST_STATE.scoop;
    return;
  }
  orderMove(world, a, cell);
}

/** Seek: near scan, far scan, or home with a part load, or idle. `quiet` keeps a repeated idle from firing again. */
function seek(world: World, a: Actor, h: HarvesterState, quiet: boolean): void {
  const rules = world.rules;
  const k = rules.constants;
  const w = world.state.map.w;
  if (h.cargo >= harvesterCapacity(rules, a)) {
    goHome(world, a, h, quiet);
    return;
  }
  const here = standCell(a);
  const center = h.field >= 0 ? h.field : here;
  const near = findOre(world, a, center % w, idiv(center - (center % w), w), k.harvesterNearScanCells);
  if (near >= 0) {
    goToOre(world, a, h, near);
    return;
  }
  if (h.field >= 0) {
    world.events.push({ kind: 'oreDepleted', tick: world.state.tick, cell: h.field, id: a.id, owner: a.owner });
    h.field = -1;
  }
  if (h.cargo > 0) {
    goHome(world, a, h, quiet);
    return;
  }
  const far = findOre(world, a, here % w, idiv(here - (here % w), w), k.harvesterFarScanCells);
  if (far >= 0) {
    goToOre(world, a, h, far);
    return;
  }
  goIdle(world, a, h, 'noOre', quiet);
}

/** One scoop from the cell under the harvester. */
function scoop(world: World, a: Actor, h: HarvesterState): void {
  const map = world.state.map;
  const k = world.rules.constants;
  const c = a.pos!.cell;
  const type = map.resType[c]!;
  const cap = harvesterCapacity(world.rules, a);
  const room = cap - h.cargo;
  const bales = type === RES.gems ? (k.gemBalesPerScoop < room ? k.gemBalesPerScoop : room) : 1;
  h.cargo += bales;
  if (type === RES.gems) h.gems += bales;
  const stage = map.resStage[c]!;
  if (stage <= 0) changeResource(world, c, RES.none, 0);
  else changeResource(world, c, type, stage - 1);
  h.field = c;
}

/** One tick of the Harvest mission (from updateMission). */
export function updateHarvest(world: World, a: Actor): void {
  const h = a.harvester;
  if (!h || !a.pos || !a.mobile) {
    setMission(a, MISSION.guard, a.pos?.cell ?? -1);
    return;
  }
  const state = world.state;
  const rules = world.rules;
  const k = rules.constants;
  switch (h.state) {
    case HARVEST_STATE.idle:
      if (++h.timer >= k.harvesterIdleRetryTicks) {
        h.timer = 0;
        seek(world, a, h, true);
      }
      return;
    case HARVEST_STATE.seek:
      seek(world, a, h, false);
      return;
    case HARVEST_STATE.toOre: {
      if (isMoving(a)) return;
      const c = a.pos.cell;
      if (c === h.target || state.map.resType[c] !== RES.none) {
        h.state = HARVEST_STATE.scoop;
        h.target = c;
        h.timer = 0;
        return;
      }
      if (++h.timer >= k.harvesterRetryTicks) {
        h.timer = 0;
        seek(world, a, h, false);
      }
      return;
    }
    case HARVEST_STATE.scoop: {
      if (h.cargo >= harvesterCapacity(rules, a)) {
        goHome(world, a, h, false);
        return;
      }
      if (state.map.resType[a.pos.cell] === RES.none) {
        // Emptied under it (another harvester): look again around here.
        h.field = a.pos.cell;
        seek(world, a, h, false);
        return;
      }
      if (++h.timer < k.scoopTicksPerBale) return;
      h.timer = 0;
      scoop(world, a, h);
      if (h.cargo >= harvesterCapacity(rules, a)) goHome(world, a, h, false);
      else if (state.map.resType[a.pos.cell] === RES.none) seek(world, a, h, false);
      return;
    }
    case HARVEST_STATE.toRefinery: {
      const r = getActor(state, h.refinery);
      if (!finishedRefinery(world, r, a.owner)) {
        goHome(world, a, h, false);
        return;
      }
      if (isMoving(a)) return;
      if (a.pos.cell === dockCell(state, rules, r)) {
        h.state = HARVEST_STATE.dock;
        h.timer = 0;
        return;
      }
      if (++h.timer >= k.harvesterRetryTicks) goHome(world, a, h, false);
      return;
    }
    case HARVEST_STATE.dock:
    case HARVEST_STATE.dump: {
      const r = getActor(state, h.refinery);
      if (!finishedRefinery(world, r, a.owner) || a.pos.cell !== dockCell(state, rules, r) || isMoving(a)) {
        goHome(world, a, h, false);
        return;
      }
      if (h.state === HARVEST_STATE.dock) {
        const want = k.dockFacing;
        const facing = a.facing ?? want;
        if (facing !== want) {
          a.facing = turnToward(facing, want, rules.unitById[a.defId]?.turnRate ?? 255);
          return;
        }
        h.state = HARVEST_STATE.dump;
        h.timer = 0;
        return;
      }
      if (++h.timer < k.dumpTicks) return;
      dump(world, a, h, r.id);
      return;
    }
    default:
      h.state = HARVEST_STATE.seek;
  }
}

/** The dump ends: the whole load is credited at once, then the harvester seeks again. */
function dump(world: World, a: Actor, h: HarvesterState, refinery: ActorId): void {
  const p = world.state.players[a.owner];
  const amount = loadValue(world.rules, h);
  if (p) {
    const { stored, lost } = depositOre(world, p, amount);
    world.events.push({ kind: 'oreDelivered', tick: world.state.tick, player: p.id, id: a.id, refinery, amount, stored, lost });
  }
  h.cargo = 0;
  h.gems = 0;
  h.timer = 0;
  h.refinery = NO_ACTOR;
  h.state = HARVEST_STATE.seek;
  seek(world, a, h, false);
}

/** The harvest command: each listed own harvester goes harvesting, at `cell` when given and it holds ore. */
export function harvestCommand(world: World, player: PlayerId, cmd: Extract<Command, { t: 'harvest' }>): void {
  const state = world.state;
  if (!Array.isArray(cmd.ids)) return;
  if (cmd.cell !== undefined && !(Number.isInteger(cmd.cell) && cmd.cell >= 0 && cmd.cell < state.map.w * state.map.h)) return;
  const ids = [...new Set(cmd.ids)].filter((id): id is number => Number.isInteger(id)).sort((x, y) => x - y);
  for (const id of ids) {
    const a = getActor(state, id);
    if (!a || a.dead || a.owner !== player || !a.harvester || !a.pos || !a.mobile) continue;
    startHarvest(world, a, cmd.cell);
  }
}
