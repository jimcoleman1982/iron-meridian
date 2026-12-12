/**
 * A play session: fetches a map JSON by URL, loads it through the headless
 * map loader (card 105) with the terrain content, and builds a game on it
 * (card 201). The map comes from `?map=` (a map id such as `dev-flat`, or a
 * relative `.json` path on this site), else the dev map. Map ids resolve
 * through the build's map manifest (card 108) to the content-hashed file,
 * so a changed map is never served stale from the immutable asset cache.
 */
import type { PlayerId } from '../core/ids';
import { FACING_EAST, FACING_WEST } from '../core/fixed';
import type { Command, CommandInput } from '../sim/commands';
import { SimEventBus } from '../sim/events';
import { INFANTRY_SPOTS } from '../sim/map/cells';
import { zoneOf } from '../sim/map/zones';
import { spreadDestinations } from '../sim/path/groupDest';
import { loadMap } from '../sim/map/load';
import type { GameMap } from '../sim/map/types';
import { defaultRules, type Rules } from '../sim/rules/load';
import { stepWorld } from '../sim/tick';
import type { World } from '../sim/world';
import { resolveMapUrl } from './assetUrls';
import { newSkirmishWorld, ReplayRecorder, type Replay } from './replay';

export const DEFAULT_MAP_ID = 'dev-flat';
const MAP_ID = /^[a-z0-9][a-z0-9-]*$/;
const RELATIVE_JSON = /^[A-Za-z0-9._/-]+\.json$/;

/** What `?map=` names: a map id, or a same-site relative JSON path. Anything else means the dev map. */
export type MapSource = { kind: 'id'; id: string } | { kind: 'path'; path: string };

export function mapSourceFromQuery(search: string): MapSource {
  const raw = new URLSearchParams(search).get('map')?.trim() ?? '';
  if (MAP_ID.test(raw)) return { kind: 'id', id: raw };
  if (RELATIVE_JSON.test(raw) && !raw.includes('..') && !raw.startsWith('/')) return { kind: 'path', path: raw };
  return { kind: 'id', id: DEFAULT_MAP_ID };
}

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

/**
 * Map URL for a page query string, relative to the site base: an id goes
 * through the manifest to its hashed file (plain `<id>.json` when there is
 * no manifest, as on the dev server); a relative path is used as given.
 */
export async function mapUrlFromQuery(search: string, base: string, fetcher?: Fetcher): Promise<string> {
  const source = mapSourceFromQuery(search);
  const root = base.endsWith('/') ? base : `${base}/`;
  if (source.kind === 'path') return `${root}${source.path}`;
  return fetcher ? resolveMapUrl(source.id, root, fetcher) : resolveMapUrl(source.id, root);
}

/**
 * Ticks between issuing a command and the tick it applies on (research/04
 * section 3: 1 in single player, more for lockstep multiplayer later).
 */
export const INPUT_DELAY_TICKS = 1;
/** Fixed game seed until the skirmish setup screen (card 1302) picks one. */
export const DEFAULT_SEED = 0x1996;

/**
 * A running game: the world, the event bus the UI, audio and AI listen on,
 * the local player's way to give orders, and the replay recorder that logs
 * every command and a world hash every 30 ticks (card 204). Loading a save
 * swaps in a new world and recorder (`replace`).
 */
export class Game {
  readonly bus = new SimEventBus();
  private current: World;
  private rec: ReplayRecorder;

  constructor(
    world: World,
    readonly localPlayer: PlayerId = 0,
    recorder?: ReplayRecorder,
  ) {
    this.current = world;
    this.rec = recorder ?? new ReplayRecorder(world.state.map.id, 0, world.rules.hash);
  }

  get world(): World {
    return this.current;
  }

  get recorder(): ReplayRecorder {
    return this.rec;
  }

  /** Queues a command for its tick and records it for the replay. Returns false when the tick has passed. */
  enqueue(input: CommandInput): boolean {
    const ok = this.current.enqueue(input);
    if (ok) this.rec.record(input);
    return ok;
  }

  /** Queues a command from the local player for the next tick it can apply on. */
  issue(cmd: Command): void {
    this.enqueue({ tick: this.current.state.tick + INPUT_DELAY_TICKS, player: this.localPlayer, cmd });
  }

  /** Runs one tick and publishes its events. */
  step(): void {
    const events = stepWorld(this.current);
    this.rec.afterTick(this.current.state);
    this.bus.publish(events);
  }

  /** Replaces the world and its replay, after a load. */
  replace(world: World, recorder: ReplayRecorder): void {
    this.current = world;
    this.rec = recorder;
  }

  /** The replay from tick 0 to now, for export (F6). */
  exportReplay(description?: string): Replay {
    return this.rec.snapshot(description);
  }
}

/**
 * The card 203 test force for player 0, in spawn (and so id) order: 10
 * medium tanks, 10 light tanks, 10 riflemen. Player 1 gets nothing yet.
 */
export const TEST_FORCE: readonly { def: string; count: number }[] = [
  { def: 'medium_tank', count: 10 },
  { def: 'light_tank', count: 10 },
  { def: 'rifle_infantry', count: 10 },
];

/**
 * The card 302 enemy for player 1 on the dev map, across the river around
 * the second start, so a fight can be ordered: 6 light tanks, 6 riflemen.
 * Since card 303 every unit spawns on Guard, so they shoot back, and as an
 * AI player's units they chase whoever hurts them.
 */
export const ENEMY_FORCE: readonly { def: string; count: number }[] = [
  { def: 'light_tank', count: 6 },
  { def: 'rifle_infantry', count: 6 },
];

/**
 * Card 303: a forward post for player 1 just across the river from player
 * 0, guarding the ford, so crossing there (or attacking it) starts a real
 * fight: 2 heavy tanks, 4 grenadiers, 3 riflemen on Guard.
 */
export const ENEMY_OUTPOST: readonly { def: string; count: number }[] = [
  { def: 'heavy_tank', count: 2 },
  { def: 'grenadier', count: 4 },
  { def: 'rifle_infantry', count: 3 },
];

/** Cell offset of the outpost from the first start: 13 cells east, 7 north (east of the dev map's ford). */
const OUTPOST_OFFSET = { x: 13, y: -7 };

/**
 * Spawn commands for a force arranged around a cell: each unit gets its
 * cell from the same spread a group move uses (a whole cell per vehicle,
 * five riflemen per cell), so the force starts packed and tidy.
 */
export function forceSpawnCommands(world: World, owner: PlayerId, center: number, force = TEST_FORCE, facing = FACING_EAST): Command[] {
  const rules = world.rules;
  const map = world.state.map;
  const list: { def: string; infantry: boolean; kind: number }[] = [];
  for (const f of force) {
    const def = rules.unitById[f.def];
    if (!def) continue;
    for (let i = 0; i < f.count; i++) list.push({ def: def.id, infantry: def.kind === 'infantry', kind: def.loco });
  }
  const cells = spreadDestinations({
    grid: map,
    buildingAt: world.state.buildingAt,
    goal: center,
    radius: rules.constants.retargetRadiusCells,
    units: list.map((u) => ({ infantry: u.infantry, kind: u.kind, zone: zoneOf(map.zones, u.kind, center) })),
    room: () => ({ vehicle: true, infantry: INFANTRY_SPOTS }),
  });
  const out: Command[] = [];
  list.forEach((u, i) => {
    const cell = cells[i] ?? -1;
    if (cell >= 0) out.push({ t: 'spawn', def: u.def, owner, cell, facing });
  });
  return out;
}

/**
 * A game on a map with one player per start (factions alternate west and
 * east). Card 203 setup: player 0 gets the test force around its start.
 * Card 302: player 1 gets the enemy force around the second start. Card
 * 303: player 1 also gets a forward post across the river from player 0.
 */
export function createGame(map: GameMap, rules: Rules = defaultRules(), seed = DEFAULT_SEED): Game {
  const world = newSkirmishWorld(map, rules, seed);
  const game = new Game(world, 0, new ReplayRecorder(map.id, seed, rules.hash));
  const start = map.starts[0];
  if (start) for (const cmd of forceSpawnCommands(world, 0, start.cell)) game.enqueue({ tick: 0, player: 0, cmd });
  const enemy = map.starts[1];
  if (enemy && world.state.players[1]) {
    for (const cmd of forceSpawnCommands(world, 1, enemy.cell, ENEMY_FORCE, FACING_WEST)) game.enqueue({ tick: 0, player: 1, cmd });
    if (start) {
      const x = (start.cell % map.w) + OUTPOST_OFFSET.x;
      const y = Math.floor(start.cell / map.w) + OUTPOST_OFFSET.y;
      if (x >= 0 && y >= 0 && x < map.w && y < map.h) {
        for (const cmd of forceSpawnCommands(world, 1, y * map.w + x, ENEMY_OUTPOST, FACING_WEST)) game.enqueue({ tick: 0, player: 1, cmd });
      }
    }
  }
  return game;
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
