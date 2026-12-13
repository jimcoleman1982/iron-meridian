/**
 * Executes queued commands at the start of their tick. Every command is
 * checked here, inside the sim: unknown ids, actors the player does not own
 * and impossible cells are dropped without effect.
 */
import { NO_ACTOR } from '../../core/ids';
import { INFANTRY_SPOTS } from '../map/cells';
import { zoneOf } from '../map/zones';
import { spreadDestinations, type CellRoom, type DestUnit } from '../path/groupDest';
import { ORDERABLE_MISSIONS, type Command, type OrderableMission, type ScheduledCommand } from '../commands';
import type { Actor } from '../types';
import type { World } from '../world';
import { DAMAGE_OVERRIDES, MISSION } from '../rules/schema';
import { getActor } from '../world';
import { enterAction } from './capture';
import { applyDamage } from './damage';
import { harvestCommand } from './harvest';
import { cancelBuildCommand, holdBuildCommand, queueBuildCommand, setPrimaryCommand } from './production';
import { assignAttack, scatterUnit, setMission, standUp } from './missions';
import { haltMove, isInfantry, orderMove } from './movement';
import { toggleRepairCommand } from './repair';
import { sellCommand } from './sell';
import { spawnUnit } from './spawn';
import { deployCommand, placeStructureCommand, spawnStructure } from './structures';
import { placementInShroud } from './vision';

function inGrid(world: World, cell: number): boolean {
  return Number.isInteger(cell) && cell >= 0 && cell < world.state.map.w * world.state.map.h;
}

function spawn(world: World, cmd: Extract<Command, { t: 'spawn' }>): void {
  if (!inGrid(world, cmd.cell)) return;
  if (typeof cmd.def === 'string' && !world.rules.unitById[cmd.def] && world.rules.structureById[cmd.def]) {
    // Card 401: a structure, set down finished with its top-left at the cell.
    spawnStructure(world, cmd.def, cmd.owner, cmd.cell);
    return;
  }
  const mission = isOrderable(cmd.mission) ? cmd.mission : 'guard';
  spawnUnit(world, cmd.def, cmd.owner, cmd.cell, { facing: cmd.facing, mission: MISSION[mission], home: mission === 'hunt' ? -1 : cmd.cell });
}

function move(world: World, player: number, cmd: Extract<Command, { t: 'move' }>): void {
  if (!inGrid(world, cmd.cell) || !Array.isArray(cmd.ids)) return;
  const ids = [...new Set(cmd.ids)].filter((id) => Number.isInteger(id)).sort((a, b) => a - b);
  for (const id of ids) {
    const a = getActor(world.state, id);
    if (!a || a.dead || a.owner !== player || !a.mobile) continue;
    setMission(a, MISSION.move);
    standUp(a);
    orderMove(world, a, cmd.cell);
  }
}

/**
 * A group move (research/04 section 6, "Group moves"): every unit gets its
 * own goal cell, handed out in ascending id order by the walking-distance
 * spiral from the clicked cell (spreadDestinations in groupDest.ts), so the
 * group spreads out instead of piling on one cell. Each unit then asks the
 * budgeted path queue for its own path.
 */
function moveGroup(world: World, player: number, cmd: Extract<Command, { t: 'moveGroup' }>): void {
  if (!inGrid(world, cmd.cell) || !Array.isArray(cmd.ids)) return;
  const state = world.state;
  const ids = [...new Set(cmd.ids)].filter((id) => Number.isInteger(id)).sort((a, b) => a - b);
  const movers: Actor[] = [];
  for (const id of ids) {
    const a = getActor(state, id);
    if (a && !a.dead && a.owner === player && a.mobile && a.pos) movers.push(a);
  }
  if (movers.length === 0) return;
  const inGroup = new Set(movers.map((a) => a.id));
  const map = state.map;
  const units: DestUnit[] = movers.map((a) => {
    const m = a.mobile!;
    return { infantry: isInfantry(world, a), kind: m.loco, zone: zoneOf(map.zones, m.loco, m.nextCell >= 0 ? m.nextCell : a.pos!.cell) };
  });
  const dests = spreadDestinations({
    grid: map,
    buildingAt: state.buildingAt,
    goal: cmd.cell,
    radius: world.rules.constants.retargetRadiusCells,
    units,
    room: (cell) => cellRoom(world, player, inGroup, cell),
  });
  movers.forEach((a, i) => {
    const dest = dests[i] ?? -1;
    if (dest < 0) return;
    setMission(a, MISSION.move);
    standUp(a);
    orderMove(world, a, dest);
  });
}

/**
 * What a cell can take before a group moves in, ignoring the group's own
 * members (they are leaving): a vehicle only when no other unit is there;
 * infantry up to the free spots when no vehicle and no other side's
 * infantry is there.
 */
function cellRoom(world: World, player: number, inGroup: ReadonlySet<number>, cell: number): CellRoom {
  const state = world.state;
  const v = state.vehicleAt[cell] ?? NO_ACTOR;
  if (v !== NO_ACTOR && !inGroup.has(v)) return { vehicle: false, infantry: 0 };
  let others = 0;
  for (let s = 0; s < INFANTRY_SPOTS; s++) {
    const id = state.infantrySpots[cell * INFANTRY_SPOTS + s] ?? NO_ACTOR;
    if (id === NO_ACTOR || inGroup.has(id)) continue;
    if (getActor(state, id)?.owner !== player) return { vehicle: false, infantry: 0 };
    others++;
  }
  return { vehicle: others === 0, infantry: INFANTRY_SPOTS - others };
}

/**
 * Attack (card 302): an actor target or a cell (force fire), not both. Each
 * listed armed unit the player owns gets the order; a unit never attacks
 * itself. The target may be anyone's, as force fire allows.
 */
function attack(world: World, player: number, cmd: Extract<Command, { t: 'attack' }>): void {
  if (!Array.isArray(cmd.ids)) return;
  const state = world.state;
  const hasTarget = cmd.target !== undefined;
  if (hasTarget === (cmd.cell !== undefined)) return;
  let target = NO_ACTOR;
  let cell = -1;
  if (hasTarget) {
    if (!Number.isInteger(cmd.target)) return;
    const t = getActor(state, cmd.target!);
    if (!t?.pos || !t.health || t.dead || t.projectile) return;
    target = t.id;
  } else {
    if (!inGrid(world, cmd.cell!)) return;
    cell = cmd.cell!;
  }
  const ids = [...new Set(cmd.ids)].filter((id) => Number.isInteger(id)).sort((a, b) => a - b);
  for (const id of ids) {
    const a = getActor(state, id);
    if (!a || a.dead || a.owner !== player || !a.weapon || a.id === target) continue;
    assignAttack(a, target, cell);
    standUp(a);
  }
}

const isOrderable = (v: unknown): v is OrderableMission => (ORDERABLE_MISSIONS as readonly unknown[]).includes(v);

/** The player's live units among the ids, in ascending id order. */
function ownUnits(world: World, player: number, ids: unknown): Actor[] {
  if (!Array.isArray(ids)) return [];
  const out: Actor[] = [];
  const sorted = [...new Set(ids)].filter((id): id is number => Number.isInteger(id)).sort((a, b) => a - b);
  for (const id of sorted) {
    const a = getActor(world.state, id);
    if (a && !a.dead && a.owner === player && a.mission && a.pos) out.push(a);
  }
  return out;
}

/**
 * Sets a mission (card 303). Guard and Area Guard take `cell` as the guard
 * point (the units walk there), else the cell each unit stands on; Sticky
 * stops where it is; Hunt and Sleep have no guard point.
 */
function setMissionCommand(world: World, player: number, cmd: Extract<Command, { t: 'mission' }>): void {
  if (!isOrderable(cmd.mission)) return;
  if (cmd.cell !== undefined && !inGrid(world, cmd.cell)) return;
  const kind = MISSION[cmd.mission];
  for (const a of ownUnits(world, player, cmd.ids)) {
    standUp(a);
    if (cmd.mission === 'hunt' || cmd.mission === 'sleep') {
      if (cmd.mission === 'sleep') haltMove(a);
      setMission(a, kind);
      continue;
    }
    haltMove(a);
    const here = a.mobile && a.mobile.nextCell >= 0 ? a.mobile.nextCell : a.pos!.cell;
    const home = cmd.mission !== 'sticky' && cmd.cell !== undefined && a.mobile ? cmd.cell : here;
    setMission(a, kind, home);
  }
}

/** Stop (card 303): drop the target and the move; guard where each unit stands (or the cell it is stepping into). */
function stop(world: World, player: number, cmd: Extract<Command, { t: 'stop' }>): void {
  for (const a of ownUnits(world, player, cmd.ids)) {
    standUp(a);
    haltMove(a);
    const here = a.mobile && a.mobile.nextCell >= 0 ? a.mobile.nextCell : a.pos!.cell;
    setMission(a, MISSION.guard, here);
  }
}

/** Scatter (card 303): every listed unit standing on a cell steps into a free neighbor. */
function scatter(world: World, player: number, cmd: Extract<Command, { t: 'scatter' }>): void {
  for (const a of ownUnits(world, player, cmd.ids)) {
    standUp(a);
    scatterUnit(world, a);
  }
}

/**
 * Enter (card 405): every listed own unit with something to do at the
 * target (enterAction) stops what it was doing and goes on the Enter
 * mission against it. The others ignore the order.
 */
function enter(world: World, player: number, cmd: Extract<Command, { t: 'enter' }>): void {
  if (!Number.isInteger(cmd.target)) return;
  const t = getActor(world.state, cmd.target);
  if (!t || t.dead) return;
  for (const a of ownUnits(world, player, cmd.ids)) {
    if (enterAction(world, a, t) === 'none') continue;
    standUp(a);
    haltMove(a);
    setMission(a, MISSION.enter);
    a.mission!.target = t.id;
  }
}

const isOverride = (v: unknown): v is (typeof DAMAGE_OVERRIDES)[number] => (DAMAGE_OVERRIDES as readonly unknown[]).includes(v);

/** The debug damage command: refused unless the rules allow debug commands. */
function debugDamage(world: World, cmd: Extract<Command, { t: 'damage' }>): void {
  if (!world.rules.flags.debugCommands) return;
  const distance = cmd.distance ?? 0;
  const override = cmd.override ?? 'none';
  const source = cmd.source ?? null;
  if (!Number.isInteger(cmd.id) || !Number.isInteger(cmd.amount) || !Number.isInteger(distance) || distance < 0) return;
  if (source !== null && !Number.isInteger(source)) return;
  if (typeof cmd.warhead !== 'string' || !world.rules.warheadById[cmd.warhead] || !isOverride(override)) return;
  applyDamage(world, cmd.id, cmd.amount, cmd.warhead, source, distance, override);
}

export function executeCommand(world: World, sc: ScheduledCommand): void {
  const cmd = sc.cmd;
  switch (cmd.t) {
    case 'spawn':
      spawn(world, cmd);
      break;
    case 'move':
      move(world, sc.player, cmd);
      break;
    case 'moveGroup':
      moveGroup(world, sc.player, cmd);
      break;
    case 'attack':
      attack(world, sc.player, cmd);
      break;
    case 'mission':
      setMissionCommand(world, sc.player, cmd);
      break;
    case 'stop':
      stop(world, sc.player, cmd);
      break;
    case 'scatter':
      scatter(world, sc.player, cmd);
      break;
    case 'damage':
      debugDamage(world, cmd);
      break;
    case 'placeStructure':
      // Card 501: every placement cell must be revealed for the placing player.
      if (placementInShroud(world, sc.player, cmd)) {
        world.events.push({ kind: 'placementRefused', tick: world.state.tick, player: sc.player, defId: cmd.def, cell: cmd.cell, reason: 'shroud' });
      } else placeStructureCommand(world, sc.player, cmd);
      break;
    case 'deploy':
      deployCommand(world, sc.player, cmd);
      break;
    case 'queueBuild':
      queueBuildCommand(world, sc.player, cmd);
      break;
    case 'holdBuild':
      holdBuildCommand(world, sc.player, cmd);
      break;
    case 'cancelBuild':
      cancelBuildCommand(world, sc.player, cmd);
      break;
    case 'setPrimary':
      setPrimaryCommand(world, sc.player, cmd);
      break;
    case 'harvest':
      harvestCommand(world, sc.player, cmd);
      break;
    case 'sellStructure':
      sellCommand(world, sc.player, cmd);
      break;
    case 'toggleRepair':
      toggleRepairCommand(world, sc.player, cmd);
      break;
    case 'enter':
      enter(world, sc.player, cmd);
      break;
  }
}

/** Runs every command queued for the current tick, in queue order, and drops them. */
export function applyCommands(world: World): void {
  const state = world.state;
  let n = 0;
  while (n < state.pending.length && state.pending[n]!.tick <= state.tick) n++;
  if (n === 0) return;
  const due = state.pending.splice(0, n);
  for (const sc of due) executeCommand(world, sc);
}
