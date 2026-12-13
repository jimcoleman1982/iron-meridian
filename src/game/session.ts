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
import { placementCells } from '../sim/systems/structures';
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
 * The card 203 test force, in spawn (and so id) order: 10 medium tanks, 10
 * light tanks, 10 riflemen. The golden group move replay and the movement
 * tests use it; the session gives player 0 START_FORCE instead (card 401).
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
 * Card 401: player 0 starts with an MCV on its start cell, ready to deploy,
 * and this smaller test force a few cells south of it, clear of the yard.
 */
export const START_UNIT = 'mcv';
export const START_FORCE: readonly { def: string; count: number }[] = [
  { def: 'medium_tank', count: 4 },
  { def: 'light_tank', count: 4 },
  { def: 'rifle_infantry', count: 5 },
];
/** Where the start force gathers, from the start cell: 6 cells south. */
const START_FORCE_OFFSET = { x: 0, y: 6 };

/**
 * Card 401: structures set down finished at player 1's forward post (top
 * left cell, as an offset from the post's center) so there are buildings to
 * shoot at: a power plant north of the post and a pillbox by the ford.
 */
export const OUTPOST_STRUCTURES: readonly { def: string; dx: number; dy: number }[] = [
  { def: 'power_plant', dx: -1, dy: -2 },
  { def: 'pillbox', dx: -1, dy: 3 },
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
 * five riflemen per cell), so the force starts packed and tidy. Cells in
 * `keepClear` (a structure's footprint, card 401) get nobody.
 */
export function forceSpawnCommands(
  world: World,
  owner: PlayerId,
  center: number,
  force = TEST_FORCE,
  facing = FACING_EAST,
  keepClear: ReadonlySet<number> = new Set(),
): Command[] {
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
    room: (cell) => (keepClear.has(cell) ? { vehicle: false, infantry: 0 } : { vehicle: true, infantry: INFANTRY_SPOTS }),
  });
  const out: Command[] = [];
  list.forEach((u, i) => {
    const cell = cells[i] ?? -1;
    if (cell >= 0) out.push({ t: 'spawn', def: u.def, owner, cell, facing });
  });
  return out;
}

/** The cell at an offset from another, or -1 off the map. */
function offsetCell(map: GameMap, cell: number, dx: number, dy: number): number {
  const x = (cell % map.w) + dx;
  const y = Math.floor(cell / map.w) + dy;
  return x >= 0 && y >= 0 && x < map.w && y < map.h ? y * map.w + x : -1;
}

/**
 * A game on a map with one player per start (factions alternate west and
 * east), each with the default credits. Card 401 setup: player 0 gets an
 * MCV on its start and a small test force south of it, kept off the yard's
 * footprint. Card 302: player 1 gets the enemy force around the second
 * start. Card 303: player 1 also gets a forward post across the river from
 * player 0, which card 401 gives a power plant and a pillbox. Card 406:
 * player 1 also gets an MCV, spawned last (so every earlier id is
 * unchanged) on its start, which the enemy force keeps clear of.
 */
export function createGame(map: GameMap, rules: Rules = defaultRules(), seed = DEFAULT_SEED): Game {
  const world = newSkirmishWorld(map, rules, seed);
  const game = new Game(world, 0, new ReplayRecorder(map.id, seed, rules.hash));
  /** The start cell and the yard footprint an MCV deploying there takes, kept clear of the start forces. */
  const yardCells = (cell: number): Set<number> => {
    const yard = rules.structureById[rules.unitById[START_UNIT]?.deploysTo ?? ''];
    const keep = new Set<number>(yard ? placementCells(world.state, yard, offsetCell(map, cell, -1, -1)) : []);
    keep.add(cell);
    return keep;
  };
  const start = map.starts[0];
  if (start) {
    game.enqueue({ tick: 0, player: 0, cmd: { t: 'spawn', def: START_UNIT, owner: 0, cell: start.cell } });
    const keep = yardCells(start.cell);
    const at = offsetCell(map, start.cell, START_FORCE_OFFSET.x, START_FORCE_OFFSET.y);
    if (at >= 0) for (const cmd of forceSpawnCommands(world, 0, at, START_FORCE, FACING_EAST, keep)) game.enqueue({ tick: 0, player: 0, cmd });
  }
  const enemy = map.starts[1];
  if (enemy && world.state.players[1]) {
    const enemyKeep = yardCells(enemy.cell);
    for (const cmd of forceSpawnCommands(world, 1, enemy.cell, ENEMY_FORCE, FACING_WEST, enemyKeep)) game.enqueue({ tick: 0, player: 1, cmd });
    const post = start ? offsetCell(map, start.cell, OUTPOST_OFFSET.x, OUTPOST_OFFSET.y) : -1;
    if (post >= 0) {
      const keep = new Set<number>();
      for (const s of OUTPOST_STRUCTURES) {
        const def = rules.structureById[s.def];
        const origin = offsetCell(map, post, s.dx, s.dy);
        if (!def || origin < 0) continue;
        game.enqueue({ tick: 0, player: 1, cmd: { t: 'spawn', def: s.def, owner: 1, cell: origin } });
        for (const c of placementCells(world.state, def, origin)) keep.add(c);
      }
      for (const cmd of forceSpawnCommands(world, 1, post, ENEMY_OUTPOST, FACING_WEST, keep)) game.enqueue({ tick: 0, player: 1, cmd });
    }
    game.enqueue({ tick: 0, player: 1, cmd: { t: 'spawn', def: START_UNIT, owner: 1, cell: enemy.cell } });
  }
  return game;
}

/**
 * Card 802 (and card 801's live check): air units for the dev session, as
 * offsets from the first start (player 0) and from player 1's forward post.
 * Player 0 gets a helipad with an attack helicopter and a transport
 * helicopter beside it, and an airfield by its yard so both airfield
 * support powers come up; player 1 gets an airfield with a strike jet and
 * a SAM site at the outpost. Placed on the dev map's open ground; on other
 * maps a spawn that does not fit is dropped by the sim.
 */
export const AIR_DEMO_FROM_START: readonly { def: string; dx: number; dy: number }[] = [
  { def: 'helipad', dx: 3, dy: -9 },
  { def: 'attack_heli_west', dx: 6, dy: -9 },
  { def: 'transport_heli', dx: 7, dy: -8 },
  { def: 'airfield', dx: 3, dy: 1 },
];
export const AIR_DEMO_FROM_OUTPOST: readonly { def: string; dx: number; dy: number }[] = [
  { def: 'airfield', dx: 2, dy: 6 },
  { def: 'sam_site', dx: -1, dy: 7 },
  { def: 'fighter_heavy', dx: 3, dy: 9 },
];

/** The card 802 air demo spawns for a game made by createGame, all on tick 0 after its own (so earlier ids stay). */
export function airDemoCommands(map: GameMap): CommandInput[] {
  const out: CommandInput[] = [];
  const start = map.starts[0];
  if (!start) return out;
  for (const s of AIR_DEMO_FROM_START) {
    const cell = offsetCell(map, start.cell, s.dx, s.dy);
    if (cell >= 0) out.push({ tick: 0, player: 0, cmd: { t: 'spawn', def: s.def, owner: 0, cell } });
  }
  const post = offsetCell(map, start.cell, OUTPOST_OFFSET.x, OUTPOST_OFFSET.y);
  if (post < 0 || map.starts.length < 2) return out;
  for (const s of AIR_DEMO_FROM_OUTPOST) {
    const cell = offsetCell(map, post, s.dx, s.dy);
    if (cell >= 0) out.push({ tick: 0, player: 1, cmd: { t: 'spawn', def: s.def, owner: 1, cell } });
  }
  return out;
}

/**
 * The rules the browser session plays with: the bundled content as
 * shipped, so `debugCommands` is off and every structure goes through
 * production and the sidebar (card 406). Card 401's free B key placement
 * is gone with it.
 */
export function devSessionRules(): Rules {
  return defaultRules();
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
  const rules = devSessionRules();
  const map = loadMap(json, rules.terrain);
  const game = createGame(map, rules);
  // Card 802: the air units and both airfields for the browser session (tests keep createGame's set).
  for (const c of airDemoCommands(map)) game.enqueue(c);
  return { url, map, game };
}
