/**
 * Which sound a game event makes (card 701). Pure functions over sim events
 * and read-only sim state, so the tests check the whole table without
 * audio: weapon id to its firing sound, warhead and surface to the impact,
 * death kind to the death, structure, production and power events to base
 * and interface sounds, and the ambient pick for what the view shows.
 *
 * Positions come back in world pixels for the engine's attenuation; sounds
 * without a position (the local player's interface and base news) play at
 * full level in the middle.
 */
import { CELL_PX, LEPTONS_PER_CELL } from '../core/fixed';
import type { ActorId, PlayerId } from '../core/ids';
import type { Surface } from '../render/spriteLookup';
import type { SimEvent } from '../sim/events';
import { LAND, RES } from '../sim/map/types';
import type { Rules } from '../sim/rules/load';
import { DEATH } from '../sim/systems/death';
import type { WorldState } from '../sim/types';
import { getActor } from '../sim/world';

/** The firing sound or sounds of every weapon in weapons.json (a test checks the list is complete). */
export const WEAPON_FIRE_SFX: Readonly<Record<string, readonly string[]>> = {
  rifle_carbine: ['rifle_burst'],
  grenade: ['grenade_toss'],
  anti_tank_rocket: ['rocket_launch'],
  anti_air_rocket: ['rocket_launch'],
  flamethrower: ['flame_whoosh'],
  commando_pistol: ['pistol'],
  medic_heal: ['heal'],
  dog_bite: ['dog_bite'],
  sidearm_pistol: ['pistol'],
  light_cannon: ['cannon_light'],
  medium_cannon: ['cannon_light'],
  heavy_cannon: ['cannon_heavy'],
  super_heavy_cannon: ['cannon_heavy'],
  tusk_missiles: ['rocket_launch'],
  howitzer_shell: ['howitzer'],
  heavy_rocket: ['rocket_launch', 'rocket_hiss'],
  machine_gun: ['machine_gun'],
  heavy_machine_gun: ['machine_gun'],
  turret_cannon: ['cannon_heavy'],
  fireball_launcher: ['flame_whoosh'],
  arc_zap: ['arc_discharge'],
  flak_cannon: ['flak'],
  sam_missile: ['rocket_launch', 'rocket_hiss'],
  heli_missile: ['rocket_launch'],
  chain_gun: ['machine_gun'],
  jet_missile: ['rocket_launch'],
  para_bomb: ['bomb_whistle'],
  recon_camera: ['camera_shutter'],
  torpedo_tube: ['torpedo_launch'],
  ship_missile: ['rocket_launch'],
  depth_charge_rack: ['depth_charge'],
  naval_gun_heavy: ['howitzer'],
  naval_gun_light: ['cannon_light'],
};

/** Firing sounds for a weapon; an unknown weapon falls back to the light cannon so nothing fires silently. */
export function fireSounds(weapon: string): readonly string[] {
  return WEAPON_FIRE_SFX[weapon] ?? ['cannon_light'];
}

/**
 * The sound of a landed shot by warhead, projectile and what it struck:
 * bullets kick dirt or ricochet off armor, armor-piercing shells thud or
 * clang, blast warheads explode by damage, everything splashes in water,
 * the arc crackles, healing and bites are silent (the firing sound covers
 * them).
 */
export function impactSound(warhead: string, projectile: string, damage: number, surface: Surface): string | null {
  if (warhead === 'organic' || damage === 0) return null;
  if (warhead === 'super') return 'arc_hit';
  if (projectile === 'flak') return 'explosion_small';
  if (surface === 'water') return damage >= 80 ? 'depth_charge' : 'impact_water';
  switch (warhead) {
    case 'small_arms':
    case 'hollow_point':
      return surface === 'armor' ? 'ricochet' : 'impact_dirt';
    case 'armor_piercing':
      if (damage >= 80) return 'explosion_small';
      return surface === 'armor' ? 'impact_armor' : 'impact_shell';
    case 'fire':
      return 'explosion_small';
    default:
      return damage <= 75 ? 'explosion_small' : damage <= 300 ? 'explosion_medium' : 'explosion_large';
  }
}

const INFANTRY_DEATHS = ['death_infantry_1', 'death_infantry_2', 'death_infantry_3'] as const;

/** The death sound for a death kind (DEATH in src/sim/systems/death.ts); soldiers vary by actor id. */
export function deathSound(kind: number, victim: ActorId): string {
  switch (kind) {
    case DEATH.crushed:
      return 'death_crushed';
    case DEATH.explosion:
      return 'explosion_medium';
    case DEATH.bigExplosion:
      return 'explosion_large';
    case DEATH.collapse:
      return 'building_collapse';
    default:
      return INFANTRY_DEATHS[victim % INFANTRY_DEATHS.length]!;
  }
}

/** Heavy vehicles get the deep engine. */
const HEAVY_ENGINES = new Set(['medium_tank', 'heavy_tank', 'super_heavy_tank', 'artillery', 'rocket_launcher', 'harvester', 'mcv', 'minelayer']);

/** Engine sounds when an own vehicle is ordered to move: the engine, plus a track squeak on tracks. */
export function moveSounds(defId: string, kind: string, locomotor: string): string[] {
  if (kind !== 'vehicle') return [];
  const out = [HEAVY_ENGINES.has(defId) ? 'engine_heavy' : 'engine_light'];
  if (locomotor === 'track') out.push('track_squeak');
  return out;
}

/** One sound to play: world pixel position for attenuation, or none for full level. */
export interface SfxCue {
  id: string;
  x?: number;
  y?: number;
  /** Plays the (looping) buffer for this long. */
  loopMs?: number;
}

export interface SfxContext {
  readonly player: PlayerId;
  readonly state: WorldState;
  readonly rules: Rules;
  surface(cell: number): Surface;
}

const px = (leptons: number): number => (leptons * CELL_PX) / LEPTONS_PER_CELL;

function actorCue(ctx: SfxContext, id: ActorId, sound: string): SfxCue[] {
  const a = getActor(ctx.state, id);
  return a?.pos ? [{ id: sound, x: px(a.pos.x), y: px(a.pos.y) }] : [{ id: sound }];
}

function cellCue(ctx: SfxContext, cell: number, sound: string): SfxCue {
  const w = ctx.state.map.w;
  return { id: sound, x: (cell % w) * CELL_PX + CELL_PX / 2, y: Math.floor(cell / w) * CELL_PX + CELL_PX / 2 };
}

/** Sounds for one sim event. */
export function sfxCuesFor(e: SimEvent, ctx: SfxContext): SfxCue[] {
  const me = ctx.player;
  switch (e.kind) {
    case 'fired':
      return fireSounds(e.weapon).map((id) => ({ id, x: px(e.x), y: px(e.y) }));
    case 'arcCharging':
      return actorCue(ctx, e.id, 'arc_charge');
    case 'impact': {
      const w = ctx.rules.weaponById[e.weapon];
      if (!w) return [];
      const cx = Math.floor(e.x / LEPTONS_PER_CELL);
      const cy = Math.floor(e.y / LEPTONS_PER_CELL);
      const inside = cx >= 0 && cy >= 0 && cx < ctx.state.map.w && cy < ctx.state.map.h;
      const id = impactSound(w.warhead, w.projectile, w.damage, ctx.surface(inside ? cy * ctx.state.map.w + cx : -1));
      return id ? [{ id, x: px(e.x), y: px(e.y) }] : [];
    }
    case 'destroyed': {
      const a = getActor(ctx.state, e.victim);
      if (!a?.dying) return [];
      return actorCue(ctx, a.id, deathSound(a.dying.kind, a.id));
    }
    case 'structurePlaced':
      // Scenario setup places the starting bases on the first ticks: no thunks for those.
      if (e.tick <= 1) return [];
      return e.owner === me ? [cellCue(ctx, e.cell, 'place_thunk'), { ...cellCue(ctx, e.cell, 'construction_loop'), loopMs: 1500 }] : [cellCue(ctx, e.cell, 'place_thunk')];
    case 'structureSold':
      return e.owner === me ? [{ id: 'sell_cash' }] : [];
    case 'oreDelivered':
      return e.player === me ? actorCue(ctx, e.id, 'harvester_unload') : [];
    case 'buildStarted':
      return e.player === me ? [{ id: e.resumed ? 'ui_click' : 'build_start' }] : [];
    case 'structureReady':
      return e.owner === me ? [{ id: 'ready_chime' }] : [];
    case 'unitProduced':
      return e.owner === me ? [{ id: 'ready_chime' }] : [];
    case 'productionHeld':
    case 'productionCancelled':
      return e.player === me ? [{ id: 'ui_click' }] : [];
    case 'buildRefused':
    case 'placementRefused':
    case 'insufficientFunds':
      return e.player === me ? [{ id: 'cannot_buzz' }] : [];
    case 'deployRefused':
      return e.owner === me ? [{ id: 'cannot_buzz' }] : [];
    case 'lowPower':
      return e.player === me ? [{ id: 'power_down' }] : [];
    case 'powerRestored':
      return e.player === me ? [{ id: 'power_up' }] : [];
    case 'radarOnline':
    case 'radarOffline':
      return e.player === me ? [{ id: 'radar_static' }] : [];
    default:
      return [];
  }
}

/**
 * An ambient sound for what the view shows (world pixel rectangle): water
 * lapping when a sixth of the sampled cells are water, else an ore sparkle
 * when some are ore or gems, else nothing. `pick` (0..1) chooses when both fit.
 */
export function ambientCue(state: Pick<WorldState, 'map'>, view: { x: number; y: number; w: number; h: number }, pick: number): SfxCue | null {
  const m = state.map;
  let water = 0;
  let ore = 0;
  let n = 0;
  for (let y = view.y + CELL_PX / 2; y < view.y + view.h; y += CELL_PX * 2) {
    for (let x = view.x + CELL_PX / 2; x < view.x + view.w; x += CELL_PX * 2) {
      const cx = Math.floor(x / CELL_PX);
      const cy = Math.floor(y / CELL_PX);
      if (cx < 0 || cy < 0 || cx >= m.w || cy >= m.h) continue;
      const c = cy * m.w + cx;
      n++;
      if (m.land[c] === LAND.water) water++;
      if (m.resType[c] !== RES.none) ore++;
    }
  }
  if (n === 0) return null;
  const wet = water * 6 >= n;
  const shiny = ore > 0;
  const cx = view.x + view.w / 2;
  const cy = view.y + view.h / 2;
  if (wet && (!shiny || pick < 0.5)) return { id: 'water_lap', x: cx, y: cy };
  return shiny ? { id: 'ore_sparkle', x: cx, y: cy } : null;
}
