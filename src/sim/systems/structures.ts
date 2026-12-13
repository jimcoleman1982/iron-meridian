/**
 * Structures on the map (card 401), written from research/01 sections 4.1
 * to 4.3 and research/03 sections 2 and 7.
 *
 * Footprints are cell masks (the def's `footprint.cells`): `X` cells are
 * solid and hold the structure's id in `buildingAt`, so movement, zones and
 * explosions see the building there; `o` cells carry only art and stay
 * passable; a def with `bib` adds one row below the building, marked
 * SMUDGE.bib in the smudge layer, which units drive over but nothing may be
 * built on. The placement footprint is the whole w x h box plus the bib row.
 *
 * `canPlace` is the one placement check, pure, shared by the placement
 * ghost, the placeStructure command, MCV deploy, the AI and the command
 * bar. Every placement cell must be inside the playable area and hold no
 * structure, no unit, no overlay (ore, gems, walls and crates all block),
 * no bib, no map object (trees) and buildable land (Clear or Road from
 * terrain.json); a water-bound def (naval yard, sub pen) needs water a ship
 * can float on instead, read from the terrain speed table so a new naval
 * def needs no code. Then the base check: some placement cell within
 * `buildAdjacencyCells` (2, Chebyshev) of a solid cell or bib cell of one
 * of the player's own live anchor structures (`placement.anchorsBase`,
 * defenses included, walls and naval yards not). A def with its own
 * `placement.adjacency` (the naval yards' 8) uses the long-range rule
 * instead: within that many cells of an anchor's center cell, less half
 * the anchor's width plus height (research/03 section 7 item 3; the exact
 * distance measure is ours). Shroud (card 501) is not checked yet.
 *
 * A placed structure plays its build-up animation (state building) for
 * `buildupTicks` ticks, then goes idle. An idle structure runs its wrench
 * (card 405, repair.ts); a selling one its reversed build-up (sell.ts).
 * MCV deploy puts a construction yard on the 3 x 3 box whose center is the
 * MCV (top-left at the cell north-west of it) with no adjacency check,
 * and removes the MCV. There is no undeploy.
 */
import { idiv, leptonToCell, LEPTONS_PER_CELL } from '../../core/fixed';
import { NO_ACTOR, type ActorId, type PlayerId } from '../../core/ids';
import { INFANTRY_SPOTS, markCellChanged, OVERLAY, SMUDGE } from '../map/cells';
import { LOCO, LOCO_COUNT } from '../map/types';
import type { Rules, StructureRules } from '../rules/load';
import { MISSION } from '../rules/schema';
import type { Command } from '../commands';
import { bucketAdd, bucketRemove, inBuckets } from '../spatial';
import type { Actor, StructureState, WorldState } from '../types';
import type { World } from '../world';
import { addActor, getActor } from '../world';
import { releaseOccupancy } from './damage';
import { deliverFreeHarvester } from './harvest';
import { newMission } from './missions';
import { deliverFreeAircraft, isPadDef, newPad, updatePad } from './pads';
import { consumeReadyStructure, structureReadyInSlot } from './production';
import { updateRepair } from './repair';
import { updateSelling } from './sell';
import { objectLost } from './victory';
import { isTurretedDefense, newDefenseWeapon } from './weapons';

/**
 * Structure states (`StructureState.state`). placing names a finished
 * structure waiting in the production slot for a spot (card 403 keeps it
 * there; no actor is ever in it); building is the build-up animation;
 * idle is a finished structure; selling is card 405's reversed build-up.
 */
export const STRUCTURE_STATE = { placing: 0, building: 1, idle: 2, selling: 3 } as const;

/**
 * Frames in a structure's build-up animation and the rate the atlas plays
 * them at (card 602's `build` anim: 14 frames at 12 per second). The sim
 * keeps the build-up exactly that long. Read from these constants until
 * the atlas length moves into content; research/03 section 6c gives the
 * original's BuildupTime as 54 ticks, which card 405's sell may use.
 */
export const BUILDUP_FRAMES = 14;
export const BUILDUP_FPS = 12;

/** Build-up length in ticks: the animation's frames at its rate, rounded up (18 at 15 ticks per second). */
export function buildupTicks(rules: Pick<Rules, 'constants'>): number {
  return idiv(BUILDUP_FRAMES * rules.constants.ticksPerSecond + BUILDUP_FPS - 1, BUILDUP_FPS);
}

/** A placement cell's verdict, from canPlace. */
export type CellVerdict = 'ok' | 'bounds' | 'building' | 'unit' | 'overlay' | 'bib' | 'object' | 'terrain' | 'water';
/**
 * Why a placement fails: the first blocked cell's verdict, or adjacency (no
 * own anchor near), radius (a naval yard too far from the base), unknown
 * (no such placeable def), notReady (the production slot holds no finished
 * item of the def), or ok.
 */
export type PlaceReason = CellVerdict | 'adjacency' | 'radius' | 'unknown' | 'notReady';

/** What a footprint cell is: solid (blocks, holds the id), art (passable, drawn over) or bib. */
export type FootprintKind = 'solid' | 'art' | 'bib';

export interface FootprintCell {
  dx: number;
  dy: number;
  kind: FootprintKind;
}

/** The placement footprint of a def, row by row: the w x h box (`.` cells count as art), then the bib row. */
export function footprintOf(def: Pick<StructureRules, 'footprint'>): FootprintCell[] {
  const f = def.footprint;
  const out: FootprintCell[] = [];
  for (let dy = 0; dy < f.h; dy++) {
    const row = f.cells[dy] ?? '';
    for (let dx = 0; dx < f.w; dx++) out.push({ dx, dy, kind: row[dx] === 'X' ? 'solid' : 'art' });
  }
  if (f.bib) for (let dx = 0; dx < f.w; dx++) out.push({ dx, dy: f.h, kind: 'bib' });
  return out;
}

export interface PlaceCell {
  /** Cell index, -1 when off the map. */
  cell: number;
  x: number;
  y: number;
  kind: FootprintKind;
  verdict: CellVerdict;
}

export interface PlaceResult {
  ok: boolean;
  reason: PlaceReason;
  /** True when the base check passed (or was skipped). */
  near: boolean;
  /** Every placement cell, in footprint order; empty for an unknown def. */
  cells: PlaceCell[];
}

export interface PlaceOptions {
  /** An actor that does not block its own cell: the deploying MCV. */
  ignore?: ActorId;
  /** Skip the base check: MCV deploy and scenario setup. */
  skipAdjacency?: boolean;
}

/** A def the placement rules handle: a structure that is not a wall (an overlay) or a mine. */
export function placeableDef(rules: Pick<Rules, 'structureById' | 'unitById'>, defId: string): StructureRules | undefined {
  const def = rules.structureById[defId];
  if (!def || rules.unitById[defId] || def.wall || def.mine) return undefined;
  return def;
}

function cellVerdict(state: WorldState, def: StructureRules, x: number, y: number, ignore: ActorId): { cell: number; verdict: CellVerdict } {
  const map = state.map;
  if (x < 0 || y < 0 || x >= map.w || y >= map.h) return { cell: -1, verdict: 'bounds' };
  const c = y * map.w + x;
  const b = map.bounds;
  if (x < b.x || y < b.y || x >= b.x + b.w || y >= b.y + b.h) return { cell: c, verdict: 'bounds' };
  if (state.buildingAt[c] !== NO_ACTOR) return { cell: c, verdict: 'building' };
  const v = state.vehicleAt[c] ?? NO_ACTOR;
  if (v !== NO_ACTOR && v !== ignore) return { cell: c, verdict: 'unit' };
  for (let s = 0; s < INFANTRY_SPOTS; s++) {
    const id = state.infantrySpots[c * INFANTRY_SPOTS + s] ?? NO_ACTOR;
    if (id !== NO_ACTOR && id !== ignore) return { cell: c, verdict: 'unit' };
  }
  if (state.overlay[c] !== OVERLAY.none) return { cell: c, verdict: 'overlay' };
  if (state.smudge[c] === SMUDGE.bib) return { cell: c, verdict: 'bib' };
  if ((map.objectAt[c] ?? -1) >= 0) return { cell: c, verdict: 'object' };
  const land = map.land[c] ?? 0;
  if (def.placement.terrain === 'water') {
    // Data-driven: water is any land a ship can float on (terrain.json speeds), never a bridge deck.
    const floats = (map.speed[land * LOCO_COUNT + LOCO.float] ?? 0) > 0;
    return { cell: c, verdict: floats && (map.bridgeAt[c] ?? -1) < 0 ? 'ok' : 'water' };
  }
  if (map.buildable[land] !== 1 || (map.bridgeAt[c] ?? -1) >= 0) return { cell: c, verdict: 'terrain' };
  return { cell: c, verdict: 'ok' };
}

/** Chebyshev distance from a cell to a rectangle of cells (0 inside it). */
function rectDistance(x: number, y: number, x0: number, y0: number, x1: number, y1: number): number {
  const dx = x < x0 ? x0 - x : x > x1 ? x - x1 : 0;
  const dy = y < y0 ? y0 - y : y > y1 ? y - y1 : 0;
  return dx > dy ? dx : dy;
}

/** The player's live anchor structures (they extend the build area), in id order. */
function anchors(state: WorldState, rules: Rules, player: PlayerId): { a: Actor; def: StructureRules }[] {
  const out: { a: Actor; def: StructureRules }[] = [];
  for (const a of state.actors) {
    if (a.owner !== player || a.dead || !a.structure) continue;
    const def = rules.structureById[a.defId];
    if (def?.placement.anchorsBase) out.push({ a, def });
  }
  return out;
}

/** The base check for a placement box (x0, y0) to (x1, y1), bib row included. */
function nearBase(state: WorldState, rules: Rules, def: StructureRules, player: PlayerId, x0: number, y0: number, x1: number, y1: number): boolean {
  const w = state.map.w;
  const radius = def.placement.adjacency ?? (def.placement.terrain === 'water' ? rules.constants.navalYardRadiusCells : undefined);
  for (const { a, def: ad } of anchors(state, rules, player)) {
    const origin = a.structure!.origin;
    const ax = origin % w;
    const ay = (origin - ax) / w;
    if (radius !== undefined) {
      // Long range (naval yards): from the anchor's center cell, less half its width plus height.
      const d = rectDistance(ax + (ad.footprint.w >> 1), ay + (ad.footprint.h >> 1), x0, y0, x1, y1);
      if (d - idiv(ad.footprint.w + ad.footprint.h, 2) <= radius) return true;
      continue;
    }
    const reach = rules.constants.buildAdjacencyCells;
    for (const f of footprintOf(ad)) {
      if (f.kind === 'art') continue;
      if (rectDistance(ax + f.dx, ay + f.dy, x0, y0, x1, y1) <= reach) return true;
    }
  }
  return false;
}

/**
 * Can `player` put a `defId` with its footprint's top-left at `originCell`?
 * Pure: reads the state and rules, changes nothing. Returns every
 * placement cell with its verdict, whether the base check passed, and the
 * overall reason (see the file header for the rules).
 */
export function canPlace(state: WorldState, rules: Rules, defId: string, originCell: number, playerId: PlayerId, opts: PlaceOptions = {}): PlaceResult {
  const def = placeableDef(rules, defId);
  const map = state.map;
  if (!def || !Number.isInteger(originCell) || originCell < 0 || originCell >= map.w * map.h) {
    return { ok: false, reason: 'unknown', near: false, cells: [] };
  }
  const ox = originCell % map.w;
  const oy = (originCell - ox) / map.w;
  const ignore = opts.ignore ?? NO_ACTOR;
  const cells: PlaceCell[] = [];
  let reason: PlaceReason = 'ok';
  for (const f of footprintOf(def)) {
    const x = ox + f.dx;
    const y = oy + f.dy;
    const { cell, verdict } = cellVerdict(state, def, x, y, ignore);
    cells.push({ cell, x, y, kind: f.kind, verdict });
    if (reason === 'ok' && verdict !== 'ok') reason = verdict;
  }
  const rows = def.footprint.h + (def.footprint.bib ? 1 : 0);
  const near = opts.skipAdjacency === true || nearBase(state, rules, def, playerId, ox, oy, ox + def.footprint.w - 1, oy + rows - 1);
  if (reason === 'ok' && !near) reason = def.placement.adjacency !== undefined || def.placement.terrain === 'water' ? 'radius' : 'adjacency';
  return { ok: reason === 'ok', reason, near, cells };
}

/** Lepton center of a def's w x h box (bib row not included) at a top-left cell. */
function centerOf(def: StructureRules, w: number, origin: number): { x: number; y: number } {
  const ox = origin % w;
  const oy = (origin - ox) / w;
  return {
    x: ox * LEPTONS_PER_CELL + def.footprint.w * (LEPTONS_PER_CELL >> 1),
    y: oy * LEPTONS_PER_CELL + def.footprint.h * (LEPTONS_PER_CELL >> 1),
  };
}

/**
 * Adds a structure actor with its footprint at `origin` (already checked)
 * and full hit points: solid cells into buildingAt (marked changed, so the
 * zones close them), the bib row into the smudge layer (smudgeLevel is the
 * bib piece's column), its id into the spatial buckets at its center cell.
 * Emits structurePlaced.
 */
export function createStructure(world: World, def: StructureRules, owner: PlayerId, origin: number, buildState: number): Actor {
  const state = world.state;
  const map = state.map;
  const w = map.w;
  const ox = origin % w;
  const oy = (origin - ox) / w;
  const center = centerOf(def, w, origin);
  // Card 402: active is set by the power pass at the end of the tick; producing by card 403.
  // Card 405: the wrench is off, and nobody has captured it.
  const structure: StructureState = { origin, state: buildState, progress: 0, active: false, producing: false, repairing: false, repairTimer: 0, captured: false };
  const actor = addActor(state, {
    defId: def.id,
    typeIndex: def.index,
    owner,
    pos: { x: center.x, y: center.y, cell: leptonToCell(center.y) * w + leptonToCell(center.x), height: 0 },
    health: { hp: def.hp, max: def.hp },
    structure,
  });
  let firstSolid = -1;
  for (const f of footprintOf(def)) {
    const x = ox + f.dx;
    const y = oy + f.dy;
    const c = y * w + x;
    if (f.kind === 'solid') {
      state.buildingAt[c] = actor.id;
      if (firstSolid < 0) firstSolid = c;
      markCellChanged(state, world.rules, x, y);
    } else if (f.kind === 'bib') {
      state.smudge[c] = SMUDGE.bib;
      state.smudgeLevel[c] = f.dx;
    }
  }
  // The center cell is solid for every footprint in the content; keep the position on a solid cell regardless.
  if (state.buildingAt[actor.pos!.cell] !== actor.id && firstSolid >= 0) actor.pos!.cell = firstSolid;
  armStructure(actor, def);
  // Card 801: a helipad or airfield is a reservation resource for one aircraft.
  if (isPadDef(def)) actor.pad = newPad();
  bucketAdd(state, actor.id, actor.pos!.cell);
  world.events.push({ kind: 'structurePlaced', tick: state.tick, id: actor.id, owner, defId: def.id, cell: origin });
  return actor;
}

/**
 * Card 407: an armed structure (a defense) gets a weapon component from its
 * def, a Guard mission with its own cell as the guard point, and, when its
 * def has a turret (`turretRot`), a turret facing that starts north. An
 * unarmed structure gets nothing. The components stay with the structure
 * through a capture, so it simply fights for its new owner: its old
 * target, now an ally, fails the targeting rules and is dropped on the
 * next tick.
 */
export function armStructure(a: Actor, def: StructureRules): void {
  const weapon = newDefenseWeapon(def);
  if (!weapon) return;
  a.weapon = weapon;
  a.mission = newMission(MISSION.guard, a.pos!.cell);
  if (isTurretedDefense(def)) a.turretFacing = 0;
}

/**
 * True when the player's structure production slot holds a finished item
 * of this def (card 403). Without it only `rules.flags.debugCommands` lets
 * placeStructure through (free placement for tests and the dev session).
 */
export function structureReady(state: WorldState, player: PlayerId, defId: string): boolean {
  return structureReadyInSlot(state.players[player], defId);
}

/** Takes an actor out of the world at once (an MCV that deployed): occupancy, buckets, list, path queue. */
function removeNow(world: World, a: Actor): void {
  const state = world.state;
  // Card 405: it leaves play, so its owner's live object count drops.
  objectLost(world, a);
  releaseOccupancy(world, a);
  if (inBuckets(a)) bucketRemove(state, a.id, a.pos!.cell);
  const i = state.actors.indexOf(a);
  if (i >= 0) state.actors.splice(i, 1);
  const q = state.pathQueue;
  let kept = 0;
  for (const r of q) if (r.id !== a.id) q[kept++] = r;
  q.length = kept;
  world.events.push({ kind: 'removed', tick: state.tick, id: a.id });
}

/** The placeStructure command (see commands.ts). */
export function placeStructureCommand(world: World, player: PlayerId, cmd: Extract<Command, { t: 'placeStructure' }>): void {
  const state = world.state;
  if (!state.players[player] || typeof cmd.def !== 'string') return;
  const refuse = (reason: PlaceReason): void => {
    world.events.push({ kind: 'placementRefused', tick: state.tick, player, defId: cmd.def, cell: cmd.cell, reason });
  };
  const def = placeableDef(world.rules, cmd.def);
  if (!def) return refuse('unknown');
  const fromSlot = structureReady(state, player, def.id);
  if (!fromSlot && !world.rules.flags.debugCommands) return refuse('notReady');
  const result = canPlace(state, world.rules, def.id, cmd.cell, player);
  if (!result.ok) return refuse(result.reason);
  createStructure(world, def, player, cmd.cell, STRUCTURE_STATE.building);
  // Card 403: placing takes the finished structure out of the slot, which frees it for the next build.
  if (fromSlot) consumeReadyStructure(world, player);
}

/** Top-left cell of the construction yard an MCV standing on `cell` deploys into, or -1 off the map. */
export function deployOrigin(state: WorldState, def: StructureRules, cell: number): number {
  const w = state.map.w;
  const x = (cell % w) - ((def.footprint.w - 1) >> 1);
  const y = idiv(cell - (cell % w), w) - ((def.footprint.h - 1) >> 1);
  return x < 0 || y < 0 ? -1 : y * w + x;
}

/**
 * Where a deployable unit would put its structure and whether it may:
 * null when the actor cannot deploy at all (not a deployer, dead, not
 * owned). Shared by the deploy command and the UI.
 */
export function deployCheck(state: WorldState, rules: Rules, a: Actor, player: PlayerId): { def: StructureRules; origin: number; result: PlaceResult } | null {
  if (a.dead || a.owner !== player || !a.pos || !a.mobile) return null;
  const into = rules.unitById[a.defId]?.deploysTo;
  const def = into ? placeableDef(rules, into) : undefined;
  if (!def) return null;
  const origin = deployOrigin(state, def, a.pos.cell);
  const result: PlaceResult =
    origin < 0 ? { ok: false, reason: 'bounds', near: true, cells: [] } : canPlace(state, rules, def.id, origin, player, { ignore: a.id, skipAdjacency: true });
  return { def, origin, result };
}

/** The deploy command (see commands.ts). */
export function deployCommand(world: World, player: PlayerId, cmd: Extract<Command, { t: 'deploy' }>): void {
  const state = world.state;
  if (!Number.isInteger(cmd.id)) return;
  const a = getActor(state, cmd.id);
  if (!a) return;
  const check = deployCheck(state, world.rules, a, player);
  if (!check) return;
  const refuse = (reason: string): void => {
    world.events.push({ kind: 'deployRefused', tick: state.tick, id: a.id, owner: a.owner, reason });
  };
  // The MCV must stand on a cell, not be driving between two.
  if (a.mobile!.nextCell >= 0) return refuse('moving');
  if (!check.result.ok) return refuse(check.result.reason);
  removeNow(world, a);
  const yard = createStructure(world, check.def, player, check.origin, STRUCTURE_STATE.building);
  world.events.push({ kind: 'deployed', tick: state.tick, id: a.id, structure: yard.id, owner: player });
}

/**
 * Scenario setup (the spawn command with a structure def): a finished
 * structure at `origin` for `owner`, when the cells pass canPlace (no base
 * check). Returns it, or undefined when refused.
 */
export function spawnStructure(world: World, defId: string, owner: PlayerId, origin: number): Actor | undefined {
  const state = world.state;
  const def = placeableDef(world.rules, defId);
  if (!def || !state.players[owner]) return undefined;
  if (!canPlace(state, world.rules, def.id, origin, owner, { skipAdjacency: true }).ok) return undefined;
  return createStructure(world, def, owner, origin, STRUCTURE_STATE.idle);
}

/**
 * One tick of a structure: the build-up runs out into idle, and a
 * refinery then delivers its free harvester (card 404), a helipad its free
 * helicopter (card 801). A pad also keeps its reservation (card 801). Card 405: an idle
 * structure runs its wrench, a selling one its reversed build-up.
 */
export function updateStructure(world: World, a: Actor): void {
  const s = a.structure;
  if (!s) return;
  // Card 801: a pad tidies its reservation and hands itself to the next aircraft in line.
  if (a.pad) updatePad(world, a);
  if (s.state === STRUCTURE_STATE.idle) {
    updateRepair(world, a);
    return;
  }
  if (s.state === STRUCTURE_STATE.selling) {
    updateSelling(world, a);
    return;
  }
  if (s.state !== STRUCTURE_STATE.building) return;
  s.progress++;
  if (s.progress >= buildupTicks(world.rules)) {
    s.state = STRUCTURE_STATE.idle;
    s.progress = 0;
    deliverFreeHarvester(world, a);
    // Card 801: a helipad delivers its free helicopter onto itself.
    deliverFreeAircraft(world, a);
  }
}

/** Every placement cell of a def at a top-left cell, solid, art and bib: for scenario setup that must keep units off them. */
export function placementCells(state: WorldState, def: Pick<StructureRules, 'footprint'>, origin: number): number[] {
  const w = state.map.w;
  const ox = origin % w;
  const oy = (origin - ox) / w;
  return footprintOf(def).map((f) => (oy + f.dy) * w + ox + f.dx);
}

/**
 * Is `cell` next to (or on) one of the structure's solid cells? Card 405:
 * a unit on the Enter mission acts once it stands on such a cell.
 */
export function nextToStructure(state: WorldState, rules: Pick<Rules, 'structureById'>, cell: number, a: Actor): boolean {
  const def = rules.structureById[a.defId];
  const origin = a.structure?.origin;
  if (!def || origin === undefined || cell < 0) return false;
  const w = state.map.w;
  const cx = cell % w;
  const cy = (cell - cx) / w;
  const ox = origin % w;
  const oy = (origin - ox) / w;
  for (const f of footprintOf(def)) {
    if (f.kind !== 'solid') continue;
    const dx = ox + f.dx - cx;
    const dy = oy + f.dy - cy;
    if (dx >= -1 && dx <= 1 && dy >= -1 && dy <= 1) return true;
  }
  return false;
}
