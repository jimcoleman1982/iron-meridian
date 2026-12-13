/**
 * Putting a unit on the map: the spawn command (scenario setup and tests,
 * card 201) and survivors climbing out of a destroyed vehicle or building
 * (card 304) both come through `spawnUnit`, so a new unit always gets the
 * same components, occupancy and bucket entry. Card 801: aircraft come
 * through `spawnAircraft` (production onto a pad, the helipad's free
 * helicopter), which shares the components.
 */
import { clamp, leptonToCell, LEPTONS_PER_CELL, normFacing } from '../../core/fixed';
import { NO_ACTOR, type PlayerId } from '../../core/ids';
import { CENTER_SPOT, INFANTRY_SPOTS, infantryIn, spotLeptonX, spotLeptonY } from '../map/cells';
import { LOCO } from '../map/types';
import { isPassable } from '../map/zones';
import type { UnitRules } from '../rules/load';
import { MISSION } from '../rules/schema';
import { bucketAdd } from '../spatial';
import type { Actor, Position } from '../types';
import type { World } from '../world';
import { addActor, getActor } from '../world';
import { AIR_STATE, newAirState } from './aircraft';
import { newHarvester } from './harvest';
import { newMission } from './missions';
import { newWeapon } from './weapons';

/**
 * Room for a new infantry in a cell: the first free spot in spot order
 * (center first), or -1 when the cell is full or holds another side's
 * infantry.
 */
export function spawnSpot(world: World, cell: number, owner: number): number {
  const state = world.state;
  let free = -1;
  for (let s = 0; s < INFANTRY_SPOTS; s++) {
    const id = state.infantrySpots[cell * INFANTRY_SPOTS + s] ?? NO_ACTOR;
    if (id === NO_ACTOR) {
      if (free < 0) free = s;
    } else if (getActor(state, id)?.owner !== owner) return -1;
  }
  return free;
}

/** True when a unit of this def could be put on the cell now. */
export function canSpawnAt(world: World, defId: string, owner: PlayerId, cell: number): boolean {
  const state = world.state;
  const def = world.rules.unitById[defId];
  if (!def || !Number.isInteger(cell) || cell < 0 || cell >= state.map.w * state.map.h) return false;
  if (!isPassable(state.map, def.loco, cell) || state.vehicleAt[cell] !== NO_ACTOR || state.buildingAt[cell] !== NO_ACTOR) return false;
  if (def.kind === 'infantry') return spawnSpot(world, cell, owner) >= 0;
  return infantryIn(state, cell) === 0;
}

export interface SpawnOptions {
  /** Body facing 0..255 (default 0, north). */
  facing?: number;
  /** Mission code (MISSION); default guard. */
  mission: number;
  /** Guard point of the mission, -1 for none. */
  home: number;
  /** Starting hit points (default full); clamped to 1..max. */
  hp?: number;
}

/**
 * The components every new unit gets, around a position already chosen:
 * facing, health, turret, weapon, mission, infantry morale, harvester
 * state, movement, and (card 801) flight and cargo. Adds the actor, puts it
 * in the spatial buckets and emits `spawned`; the caller claims any
 * occupancy.
 */
function addUnit(world: World, def: UnitRules, owner: PlayerId, pos: Position, opts: SpawnOptions): Actor {
  const state = world.state;
  const hp = opts.hp === undefined ? def.hp : opts.hp < 1 ? 1 : opts.hp > def.hp ? def.hp : opts.hp;
  const actor = addActor(state, {
    defId: def.id,
    typeIndex: def.index,
    owner,
    pos,
    facing: normFacing(Number.isInteger(opts.facing) ? (opts.facing ?? 0) : 0),
    health: { hp, max: def.hp },
  });
  if (def.turret) actor.turretFacing = actor.facing;
  const weapon = newWeapon(def);
  if (weapon) actor.weapon = weapon;
  actor.mission = newMission(opts.mission, opts.home);
  if (def.kind === 'infantry') actor.infantry = { fear: 0, prone: false };
  // Card 404: harvesters carry their load and harvest state.
  if (def.special?.harvester) actor.harvester = newHarvester();
  if (def.maxSpeed > 0) {
    actor.mobile = {
      loco: def.loco,
      dest: -1,
      path: [],
      pathPending: false,
      partial: false,
      blockedTicks: 0,
      repaths: 0,
      avoid: -1,
      nextCell: -1,
      nextSpot: -1,
      progress: 0,
      stepLength: 0,
      sub: 0,
    };
  }
  // Card 801: transports carry a passenger list (aircraft get their flight state from the caller).
  if (def.cargo) actor.cargo = [];
  bucketAdd(state, actor.id, pos.cell);
  world.events.push({ kind: 'spawned', tick: state.tick, id: actor.id, defId: def.id, owner, cell: pos.cell });
  return actor;
}

/**
 * Adds a unit of `defId` for `owner` on `cell` and emits `spawned`.
 * Returns the new actor, or undefined (and changes nothing) when the def
 * or owner is unknown or the cell cannot take it (canSpawnAt).
 *
 * Card 801: an aircraft is put on the cell through spawnAircraft: a
 * helicopter landed on it when it is open ground a tracked vehicle could
 * stand on (holding the cell), else hovering over it; a jet always flying
 * over it.
 */
export function spawnUnit(world: World, defId: string, owner: PlayerId, cell: number, opts: SpawnOptions): Actor | undefined {
  const state = world.state;
  const def = world.rules.unitById[defId];
  if (!def || !state.players[owner] || !canSpawnAt(world, defId, owner, cell)) return undefined;
  const w = state.map.w;
  if (def.kind === 'aircraft') {
    const landed = def.locomotor === 'rotor' && landingCellClear(world, cell, 0);
    return spawnAircraft(world, def.id, owner, spotLeptonX(w, cell, CENTER_SPOT), spotLeptonY(w, cell, CENTER_SPOT), { ...opts, landed, cell });
  }
  const infantry = def.kind === 'infantry';
  const spot = infantry ? spawnSpot(world, cell, owner) : CENTER_SPOT;
  const actor = addUnit(world, def, owner, { x: spotLeptonX(w, cell, spot), y: spotLeptonY(w, cell, spot), cell, ...(infantry ? { spot } : {}), height: 0 }, opts);
  if (infantry) state.infantrySpots[cell * INFANTRY_SPOTS + spot] = actor.id;
  else state.vehicleAt[cell] = actor.id;
  return actor;
}

/**
 * Card 801: open ground an aircraft may land on (research/08 section 2.2):
 * a cell a tracked vehicle could stand on (so not water, rock, trees or a
 * structure) with no unit holding it. `self` is ignored as a holder.
 */
export function landingCellClear(world: World, cell: number, self: number): boolean {
  const state = world.state;
  if (cell < 0 || cell >= state.map.w * state.map.h) return false;
  if (!isPassable(state.map, LOCO.track, cell) || state.buildingAt[cell] !== NO_ACTOR) return false;
  const v = state.vehicleAt[cell] ?? NO_ACTOR;
  if (v !== NO_ACTOR && v !== self) return false;
  return infantryIn(state, cell, self) === 0;
}

export interface AircraftSpawnOptions {
  /** Body facing 0..255 (default 0, north). */
  facing?: number;
  /** Mission code (MISSION); default guard. */
  mission?: number;
  /** Guard point; default -1. */
  home?: number;
  hp?: number;
  /** Landed (height 0) rather than in the air at its flight level. Jets are always put in the air unless landing on a pad. */
  landed: boolean;
  /** A ground cell to land on and hold (vehicleAt); omitted when landing on a pad. Only with `landed`. */
  cell?: number;
}

/**
 * Card 801: puts an aircraft at a lepton point, landed or at its flight
 * level, with its flight state (src/sim/systems/aircraft.ts). A flying
 * aircraft holds no cell; a landed one holds `opts.cell` when given (open
 * ground), else nothing (it stands on a pad, which the caller assigns).
 */
export function spawnAircraft(world: World, defId: string, owner: PlayerId, x: number, y: number, opts: AircraftSpawnOptions): Actor | undefined {
  const state = world.state;
  const def = world.rules.unitById[defId];
  const map = state.map;
  if (!def || def.kind !== 'aircraft' || !state.players[owner]) return undefined;
  const px = clamp(x, 0, map.w * LEPTONS_PER_CELL - 1);
  const py = clamp(y, 0, map.h * LEPTONS_PER_CELL - 1);
  const under = leptonToCell(py) * map.w + leptonToCell(px);
  const ground = opts.landed && opts.cell !== undefined ? opts.cell : -1;
  const landed = opts.landed && (def.locomotor === 'rotor' || ground < 0);
  const height = landed ? 0 : (def.air?.cruiseHeightLeptons ?? LEPTONS_PER_CELL);
  const actor = addUnit(world, def, owner, { x: px, y: py, cell: ground >= 0 ? ground : under, height }, {
    facing: opts.facing,
    mission: opts.mission ?? MISSION.guard,
    home: opts.home ?? -1,
    hp: opts.hp,
  });
  actor.air = newAirState(landed ? AIR_STATE.landed : AIR_STATE.flying, landed ? ground : -1, px, py);
  if (landed && ground >= 0) state.vehicleAt[ground] = actor.id;
  return actor;
}
