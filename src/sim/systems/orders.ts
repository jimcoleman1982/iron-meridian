/**
 * Executes queued commands at the start of their tick. Every command is
 * checked here, inside the sim: unknown ids, actors the player does not own
 * and impossible cells are dropped without effect.
 */
import { cellCenterLepton, normFacing } from '../../core/fixed';
import { NO_ACTOR } from '../../core/ids';
import { isPassable } from '../map/zones';
import type { Command, ScheduledCommand } from '../commands';
import type { World } from '../world';
import { addActor, getActor } from '../world';
import { orderMove } from './movement';

function inGrid(world: World, cell: number): boolean {
  return Number.isInteger(cell) && cell >= 0 && cell < world.state.map.w * world.state.map.h;
}

function spawn(world: World, cmd: Extract<Command, { t: 'spawn' }>): void {
  const state = world.state;
  const def = world.rules.unitById[cmd.def];
  if (!def || !state.players[cmd.owner] || !inGrid(world, cmd.cell)) return;
  if (!isPassable(state.map, def.loco, cmd.cell) || state.vehicleAt[cmd.cell] !== NO_ACTOR || state.buildingAt[cmd.cell] !== NO_ACTOR) return;
  const w = state.map.w;
  const x = cmd.cell % w;
  const actor = addActor(state, {
    defId: def.id,
    typeIndex: def.index,
    owner: cmd.owner,
    pos: { x: cellCenterLepton(x), y: cellCenterLepton((cmd.cell - x) / w), cell: cmd.cell },
    facing: normFacing(Number.isInteger(cmd.facing) ? (cmd.facing ?? 0) : 0),
    health: { hp: def.hp, max: def.hp },
  });
  if (def.maxSpeed > 0) {
    actor.mobile = {
      loco: def.loco,
      dest: -1,
      path: [],
      pathPending: false,
      partial: false,
      blockedTicks: 0,
      avoid: -1,
      nextCell: -1,
      progress: 0,
      stepLength: 0,
      sub: 0,
    };
  }
  state.vehicleAt[cmd.cell] = actor.id;
  world.events.push({ kind: 'spawned', tick: state.tick, id: actor.id, defId: def.id, owner: cmd.owner, cell: cmd.cell });
}

function move(world: World, player: number, cmd: Extract<Command, { t: 'move' }>): void {
  if (!inGrid(world, cmd.cell) || !Array.isArray(cmd.ids)) return;
  const ids = [...new Set(cmd.ids)].filter((id) => Number.isInteger(id)).sort((a, b) => a - b);
  for (const id of ids) {
    const a = getActor(world.state, id);
    if (!a || a.owner !== player || !a.mobile) continue;
    orderMove(world, a, cmd.cell);
  }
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
