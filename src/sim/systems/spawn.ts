/**
 * Putting a unit on the map: the spawn command (scenario setup and tests,
 * card 201) and survivors climbing out of a destroyed vehicle or building
 * (card 304) both come through `spawnUnit`, so a new unit always gets the
 * same components, occupancy and bucket entry.
 */
import { normFacing } from '../../core/fixed';
import { NO_ACTOR, type PlayerId } from '../../core/ids';
import { CENTER_SPOT, INFANTRY_SPOTS, infantryIn, spotLeptonX, spotLeptonY } from '../map/cells';
import { isPassable } from '../map/zones';
import { bucketAdd } from '../spatial';
import type { Actor } from '../types';
import type { World } from '../world';
import { addActor, getActor } from '../world';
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
 * Adds a unit of `defId` for `owner` on `cell` and emits `spawned`.
 * Returns the new actor, or undefined (and changes nothing) when the def
 * or owner is unknown or the cell cannot take it (canSpawnAt).
 */
export function spawnUnit(world: World, defId: string, owner: PlayerId, cell: number, opts: SpawnOptions): Actor | undefined {
  const state = world.state;
  const def = world.rules.unitById[defId];
  if (!def || !state.players[owner] || !canSpawnAt(world, defId, owner, cell)) return undefined;
  const infantry = def.kind === 'infantry';
  const spot = infantry ? spawnSpot(world, cell, owner) : CENTER_SPOT;
  const w = state.map.w;
  const hp = opts.hp === undefined ? def.hp : opts.hp < 1 ? 1 : opts.hp > def.hp ? def.hp : opts.hp;
  const actor = addActor(state, {
    defId: def.id,
    typeIndex: def.index,
    owner,
    pos: {
      x: spotLeptonX(w, cell, spot),
      y: spotLeptonY(w, cell, spot),
      cell,
      ...(infantry ? { spot } : {}),
      height: 0,
    },
    facing: normFacing(Number.isInteger(opts.facing) ? (opts.facing ?? 0) : 0),
    health: { hp, max: def.hp },
  });
  if (def.turret) actor.turretFacing = actor.facing;
  const weapon = newWeapon(def);
  if (weapon) actor.weapon = weapon;
  actor.mission = newMission(opts.mission, opts.home);
  if (infantry) actor.infantry = { fear: 0, prone: false };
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
  if (infantry) state.infantrySpots[cell * INFANTRY_SPOTS + spot] = actor.id;
  else state.vehicleAt[cell] = actor.id;
  bucketAdd(state, actor.id, cell);
  world.events.push({ kind: 'spawned', tick: state.tick, id: actor.id, defId: def.id, owner, cell });
  return actor;
}
