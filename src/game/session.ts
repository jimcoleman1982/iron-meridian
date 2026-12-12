/**
 * A play session: fetches a map JSON by URL, loads it through the headless
 * map loader (card 105) with the terrain content, and builds a game on it
 * (card 201). The map comes from `?map=` (a map id such as `dev-flat`, or a
 * relative `.json` path on this site), else the dev map.
 */
import type { PlayerId } from '../core/ids';
import { FACING_EAST } from '../core/fixed';
import type { Command } from '../sim/commands';
import { SimEventBus } from '../sim/events';
import { loadMap } from '../sim/map/load';
import type { GameMap } from '../sim/map/types';
import { defaultRules, type Rules } from '../sim/rules/load';
import { stepWorld } from '../sim/tick';
import { createWorld, type World } from '../sim/world';

export const DEFAULT_MAP_PATH = 'assets/maps/dev-flat.json';
const MAP_ID = /^[a-z0-9][a-z0-9-]*$/;
const RELATIVE_JSON = /^[A-Za-z0-9._/-]+\.json$/;

/**
 * Ticks between issuing a command and the tick it applies on (research/04
 * section 3: 1 in single player, more for lockstep multiplayer later).
 */
export const INPUT_DELAY_TICKS = 1;
/** Fixed game seed until the skirmish setup screen (card 1302) picks one. */
export const DEFAULT_SEED = 0x1996;

/**
 * Map URL for a page query string, relative to the site base. Only map ids
 * and same-site relative paths are accepted; anything else falls back to
 * the dev map.
 */
export function mapUrlFromQuery(search: string, base: string): string {
  const raw = new URLSearchParams(search).get('map')?.trim() ?? '';
  const root = base.endsWith('/') ? base : `${base}/`;
  if (MAP_ID.test(raw)) return `${root}assets/maps/${raw}.json`;
  if (RELATIVE_JSON.test(raw) && !raw.includes('..') && !raw.startsWith('/')) return `${root}${raw}`;
  return `${root}${DEFAULT_MAP_PATH}`;
}

/**
 * A running game: the world, the event bus the UI, audio and AI listen on,
 * and the local player's way to give orders.
 */
export class Game {
  readonly bus = new SimEventBus();

  constructor(
    readonly world: World,
    readonly localPlayer: PlayerId = 0,
  ) {}

  /** Queues a command from the local player for the next tick it can apply on. */
  issue(cmd: Command): void {
    this.world.enqueue({ tick: this.world.state.tick + INPUT_DELAY_TICKS, player: this.localPlayer, cmd });
  }

  /** Runs one tick and publishes its events. */
  step(): void {
    this.bus.publish(stepWorld(this.world));
  }
}

/**
 * A game on a map with one player per start (factions alternate west and
 * east). Card 201 setup: player 0 gets one medium tank on its start cell.
 */
export function createGame(map: GameMap, rules: Rules = defaultRules(), seed = DEFAULT_SEED): Game {
  const factions = rules.factions.map((f) => f.id);
  const players = map.starts.map((_, i) => ({
    faction: factions[i % factions.length] ?? 'concord',
    credits: rules.flags.defaultCredits,
  }));
  if (players.length === 0) players.push({ faction: factions[0] ?? 'concord', credits: rules.flags.defaultCredits });
  const world = createWorld({ rules, map, seed, players });
  const start = map.starts[0];
  if (start) world.enqueue({ tick: 0, player: 0, cmd: { t: 'spawn', def: 'medium_tank', owner: 0, cell: start.cell, facing: FACING_EAST } });
  return new Game(world, 0);
}

export interface Session {
  url: string;
  map: GameMap;
  game: Game;
}

export async function loadSession(url: string): Promise<Session> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`could not fetch map ${url} (HTTP ${res.status})`);
  const json: unknown = await res.json();
  const rules = defaultRules();
  const map = loadMap(json, rules.terrain);
  return { url, map, game: createGame(map, rules) };
}
