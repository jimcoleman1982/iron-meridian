/**
 * Save and restore the whole simulation state (research/04 section 11,
 * card 204). `serialize` turns a WorldState into plain JSON; `deserialize`
 * builds a fresh, independent WorldState from it. A world restored mid-game
 * keeps running exactly as the original would: same hashes every tick.
 *
 * What is saved: the tick, the RNG, the map (minus what is rebuilt), every
 * per-cell layer, the actors with every component, the players, the next id
 * and sequence number, the commands still waiting for their tick, and the
 * path queue backlog as it stands (it is not drained first; the waiting
 * requests are served on the same ticks after a load).
 *
 * What is rebuilt on load, with the same functions a new world uses: the
 * map's effective land, crusher flags and zones (rebuildDerivedLayers), the
 * speed and buildable tables (from the rules' terrain), and the spatial
 * buckets (from the actors' cells, card 303).
 *
 * Typed arrays are stored run-length encoded: `{ n, runs: [value, count,
 * value, count, ...] }`. Most layers are almost all zeros (occupancy,
 * overlays, smudges), so this stays small and readable without a binary
 * codec, and decoding checks the length and every value's range.
 *
 * A save carries a format name, a version and the rules hash. A save from
 * another format, version or content is refused with a SaveError that says
 * why. Key order in the output is fixed, so serialize, deserialize and
 * serialize again gives byte-identical JSON.
 *
 * Registering new state: STATE_FIELDS and MAP_FIELDS below are typed to
 * cover every WorldState and GameMap field, so a new field fails the
 * typecheck until it is placed here. Actor components, players, commands
 * and path requests are copied generically (any plain JSON data), so a new
 * component is saved without changes here; it must still be listed in
 * src/sim/hash.ts. Card 403's production state (queues, primaries, tech
 * level, build biases, options, funds alert) lives on the players and is
 * saved that way; PLAYER_HASH_COVERAGE and PRODUCTION_ITEM_HASH_COVERAGE in
 * hash.ts list it. Card 404's money pools and storage live on the players,
 * the harvester state on its actor component, and the ore scan in its own
 * field (oreScan). Card 405's alliances, object counts and defeat flags
 * live on the players, the wrench and depot service on actor components,
 * and the victory bookkeeping in its own field (victory). Card 407's
 * defenses carry the unit components (weapon with its charge timer,
 * mission, turret facing) on the structure actor, saved the same way.
 * Card 801's flight state, pad reservations and queues, transport cargo
 * and carried passengers (which have no position) are actor components
 * and fields, saved the same way and listed in hash.ts. Card 901 adds no
 * state: a ship mended beside its yard carries the depot service
 * component. Card 902's submarine dive state (`stealth`) is an actor
 * component, and the transport ship carries card 801's `cargo` (its
 * passengers keep `carrier`), saved the same way and listed in hash.ts.
 */
import { createRng } from '../core/rng';
import { INFANTRY_SPOTS, rebuildDerivedLayers } from './map/cells';
import { buildMovementTable } from './map/load';
import type { GameMap } from './map/types';
import { createZones } from './map/zones';
import { createBuckets, rebuildBuckets } from './spatial';
import { createVisibilityLayers } from './map/visibility';
import { rebuildVision } from './systems/vision';
import type { Rules } from './rules/load';
import type { Actor, OreScanState, PathRequest, PlayerState, VictoryState, WorldState } from './types';
import type { ScheduledCommand } from './commands';

export const SAVE_FORMAT = 'iron-meridian-save';
export const SAVE_VERSION = 1;

/** A typed array, run-length encoded: values and counts alternate. */
export interface PackedArray {
  n: number;
  runs: number[];
}

/** JSON-safe data: what actor components, players and commands are made of. */
export type Plain = null | boolean | number | string | Plain[] | { [key: string]: Plain };

export interface SavedMap {
  id: string;
  name: string;
  author: string;
  description: string;
  theater: string;
  players: Plain;
  seed: number;
  rules: Plain;
  w: number;
  h: number;
  bounds: Plain;
  baseLand: PackedArray;
  resType: PackedArray;
  resStage: PackedArray;
  objectAt: PackedArray;
  bridgeAt: PackedArray;
  objects: Plain;
  bridges: Plain;
  starts: Plain;
  waypoints: Plain;
  ai: Plain;
}

export interface SavedState {
  version: number;
  tick: number;
  rng: { seed: number };
  map: SavedMap;
  vehicleAt: PackedArray;
  buildingAt: PackedArray;
  infantrySpots: PackedArray;
  overlay: PackedArray;
  overlayType: PackedArray;
  overlayLevel: PackedArray;
  smudge: PackedArray;
  smudgeLevel: PackedArray;
  /** Card 501: the per-player revealed bits. */
  revealed: PackedArray;
  pathQueue: Plain;
  /** Card 404: the ore scan and ore mine timers. */
  oreScan: Plain;
  /** Card 405: the defeat and victory bookkeeping. */
  victory: Plain;
  players: Plain;
  actors: Plain;
  nextId: number;
  nextSeq: number;
  pending: Plain;
}

export interface SaveBlob {
  format: typeof SAVE_FORMAT;
  version: number;
  /** Rules.hash of the content the save was made with. */
  rulesHash: number;
  mapId: string;
  /** Completed ticks when saved (also state.tick). */
  tick: number;
  state: SavedState;
}

/** A save that cannot be loaded, with the reason in the message. */
export class SaveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SaveError';
  }
}

// ---- Field registries: every WorldState and GameMap key, placed. ----

type Placement = 'saved' | 'rebuilt';

/** How each WorldState field is stored. A new WorldState field fails the typecheck here until placed. */
const STATE_FIELDS: { readonly [K in keyof WorldState]-?: Placement } = {
  version: 'saved',
  tick: 'saved',
  rng: 'saved',
  map: 'saved',
  vehicleAt: 'saved',
  buildingAt: 'saved',
  infantrySpots: 'saved',
  overlay: 'saved',
  overlayType: 'saved',
  overlayLevel: 'saved',
  smudge: 'saved',
  smudgeLevel: 'saved',
  // Always false between ticks; a save is only ever taken between ticks.
  zonesDirty: 'rebuilt',
  pathQueue: 'saved',
  // Card 404.
  oreScan: 'saved',
  // Card 405.
  victory: 'saved',
  // Card 303: follows from the actors' cells; rebuilt on load.
  buckets: 'rebuilt',
  // Card 501: the revealed bits are saved; the visibleNow counts and the looks follow from the actors.
  revealed: 'saved',
  visibleNow: 'rebuilt',
  looks: 'rebuilt',
  players: 'saved',
  actors: 'saved',
  nextId: 'saved',
  nextSeq: 'saved',
  pending: 'saved',
};

/** How each GameMap field is stored. A new GameMap field fails the typecheck here until placed. */
const MAP_FIELDS: { readonly [K in keyof GameMap]-?: Placement } = {
  id: 'saved',
  name: 'saved',
  author: 'saved',
  description: 'saved',
  theater: 'saved',
  players: 'saved',
  seed: 'saved',
  rules: 'saved',
  w: 'saved',
  h: 'saved',
  bounds: 'saved',
  baseLand: 'saved',
  land: 'rebuilt',
  resType: 'saved',
  resStage: 'saved',
  objectAt: 'saved',
  bridgeAt: 'saved',
  speed: 'rebuilt',
  buildable: 'rebuilt',
  crushable: 'rebuilt',
  objects: 'saved',
  bridges: 'saved',
  starts: 'saved',
  waypoints: 'saved',
  ai: 'saved',
  zones: 'rebuilt',
};

function checkKeys(what: string, obj: object, known: object): void {
  for (const key of Object.keys(obj)) {
    if (!(key in known)) {
      throw new SaveError(`serialize: ${what} has a field "${key}" that serialize.ts does not know; register it in serialize.ts and hash.ts`);
    }
  }
}

// ---- Typed arrays ----

type IntArray = Uint8Array | Int16Array | Uint16Array | Int32Array;
type IntArrayCtor = Uint8ArrayConstructor | Int16ArrayConstructor | Uint16ArrayConstructor | Int32ArrayConstructor;

/** Run-length encodes an integer typed array. */
export function packArray(a: ArrayLike<number>): PackedArray {
  const runs: number[] = [];
  const n = a.length;
  let i = 0;
  while (i < n) {
    const value = a[i]!;
    let j = i + 1;
    while (j < n && a[j] === value) j++;
    runs.push(value, j - i);
    i = j;
  }
  return { n, runs };
}

/** Decodes a packed array into a new typed array of the given type, checking length and value ranges. */
export function unpackArray<T extends IntArray>(Ctor: IntArrayCtor, packed: unknown, n: number, what: string): T {
  const p = packed as Partial<PackedArray> | null;
  if (!p || typeof p !== 'object' || p.n !== n || !Array.isArray(p.runs) || p.runs.length % 2 !== 0) {
    throw new SaveError(`save: ${what} is not a packed array of length ${n}`);
  }
  const out = new Ctor(n) as T;
  let at = 0;
  for (let r = 0; r < p.runs.length; r += 2) {
    const value = p.runs[r];
    const count = p.runs[r + 1];
    if (!Number.isInteger(value) || !Number.isInteger(count) || count! <= 0 || at + count! > n) {
      throw new SaveError(`save: ${what} has a bad run at ${r / 2}`);
    }
    out.fill(value!, at, at + count!);
    if (out[at] !== value) throw new SaveError(`save: ${what} value ${value} is out of range`);
    at += count!;
  }
  if (at !== n) throw new SaveError(`save: ${what} runs cover ${at} cells, expected ${n}`);
  return out;
}

// ---- Plain data ----

/**
 * Deep copy of JSON-safe data, refusing anything that would not survive a
 * JSON round trip unchanged: typed arrays, functions, class instances,
 * NaN and infinities. Object fields set to undefined are dropped, as JSON
 * drops them, so an optional component field reads the same after a load.
 */
export function copyPlain(value: unknown, path: string): Plain {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new SaveError(`serialize: ${path} is ${value}`);
    return value;
  }
  if (Array.isArray(value)) return value.map((v, i) => copyPlain(v, `${path}[${i}]`));
  if (typeof value === 'object') {
    const proto = Object.getPrototypeOf(value) as unknown;
    if (proto !== Object.prototype && proto !== null) throw new SaveError(`serialize: ${path} is not plain data`);
    const out: { [key: string]: Plain } = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined) continue;
      out[k] = copyPlain(v, `${path}.${k}`);
    }
    return out;
  }
  throw new SaveError(`serialize: ${path} is a ${typeof value}`);
}

// ---- Serialize ----

function serializeMap(map: GameMap): SavedMap {
  checkKeys('the map', map, MAP_FIELDS);
  return {
    id: map.id,
    name: map.name,
    author: map.author,
    description: map.description,
    theater: map.theater,
    players: copyPlain(map.players, 'map.players'),
    seed: map.seed,
    rules: copyPlain(map.rules, 'map.rules'),
    w: map.w,
    h: map.h,
    bounds: copyPlain(map.bounds, 'map.bounds'),
    baseLand: packArray(map.baseLand),
    resType: packArray(map.resType),
    resStage: packArray(map.resStage),
    objectAt: packArray(map.objectAt),
    bridgeAt: packArray(map.bridgeAt),
    objects: copyPlain(map.objects, 'map.objects'),
    bridges: copyPlain(map.bridges, 'map.bridges'),
    starts: copyPlain(map.starts, 'map.starts'),
    waypoints: copyPlain(map.waypoints, 'map.waypoints'),
    ai: copyPlain(map.ai, 'map.ai'),
  };
}

/**
 * Snapshot of a world state as plain JSON data. Take it between ticks (the
 * session saves between frames, never inside stepWorld). The result shares
 * nothing with the live state.
 */
export function serialize(state: WorldState, rules: Pick<Rules, 'hash'>): SaveBlob {
  checkKeys('the world state', state, STATE_FIELDS);
  if (state.zonesDirty) throw new SaveError('serialize: zones are being rebuilt; save between ticks');
  const saved: SavedState = {
    version: state.version,
    tick: state.tick,
    rng: { seed: state.rng.seed },
    map: serializeMap(state.map),
    vehicleAt: packArray(state.vehicleAt),
    buildingAt: packArray(state.buildingAt),
    infantrySpots: packArray(state.infantrySpots),
    overlay: packArray(state.overlay),
    overlayType: packArray(state.overlayType),
    overlayLevel: packArray(state.overlayLevel),
    smudge: packArray(state.smudge),
    smudgeLevel: packArray(state.smudgeLevel),
    revealed: packArray(state.revealed),
    pathQueue: copyPlain(state.pathQueue, 'pathQueue'),
    oreScan: copyPlain(state.oreScan, 'oreScan'),
    victory: copyPlain(state.victory, 'victory'),
    players: copyPlain(state.players, 'players'),
    actors: copyPlain(state.actors, 'actors'),
    nextId: state.nextId,
    nextSeq: state.nextSeq,
    pending: copyPlain(state.pending, 'pending'),
  };
  return { format: SAVE_FORMAT, version: SAVE_VERSION, rulesHash: rules.hash, mapId: state.map.id, tick: state.tick, state: saved };
}

// ---- Deserialize ----

function need(ok: boolean, message: string): void {
  if (!ok) throw new SaveError(`save: ${message}`);
}

const isInt = (v: unknown): v is number => Number.isInteger(v);

/** Checks the blob's envelope: format, version and rules hash. Throws SaveError with the reason. */
export function checkSaveBlob(blob: unknown, rules: Pick<Rules, 'hash'>): asserts blob is SaveBlob {
  const b = blob as Partial<SaveBlob> | null;
  if (!b || typeof b !== 'object' || b.format !== SAVE_FORMAT) throw new SaveError('This is not an Iron Meridian save file.');
  if (b.version !== SAVE_VERSION) {
    throw new SaveError(`This save is format version ${String(b.version)}; this build reads version ${SAVE_VERSION} only.`);
  }
  if (b.rulesHash !== rules.hash) {
    throw new SaveError(
      `This save was made with different game content (rules hash ${String(b.rulesHash)}, this build has ${rules.hash}), so it would not play out the same. It cannot be loaded.`,
    );
  }
  if (!b.state || typeof b.state !== 'object') throw new SaveError('save: the state is missing');
}

function clonePlain<T>(value: unknown, what: string): T {
  need(value !== undefined, `${what} is missing`);
  return structuredCloneJson(value) as T;
}

/** A deep copy through JSON, so the restored state never shares objects with the blob. */
function structuredCloneJson(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value)) as unknown;
}

function deserializeMap(m: SavedMap, rules: Rules): GameMap {
  need(!!m && typeof m === 'object', 'the map is missing');
  need(isInt(m.w) && isInt(m.h) && m.w > 0 && m.h > 0, 'the map size is bad');
  const n = m.w * m.h;
  const { speed, buildable } = buildMovementTable(rules.terrain);
  const map: GameMap = {
    id: String(m.id),
    name: String(m.name),
    author: String(m.author),
    description: String(m.description),
    theater: clonePlain(m.theater, 'map.theater'),
    players: clonePlain(m.players, 'map.players'),
    seed: m.seed,
    rules: clonePlain(m.rules, 'map.rules'),
    w: m.w,
    h: m.h,
    bounds: clonePlain(m.bounds, 'map.bounds'),
    baseLand: unpackArray(Uint8Array, m.baseLand, n, 'map.baseLand'),
    land: new Uint8Array(n),
    resType: unpackArray(Uint8Array, m.resType, n, 'map.resType'),
    resStage: unpackArray(Uint8Array, m.resStage, n, 'map.resStage'),
    objectAt: unpackArray(Int16Array, m.objectAt, n, 'map.objectAt'),
    bridgeAt: unpackArray(Int16Array, m.bridgeAt, n, 'map.bridgeAt'),
    speed,
    buildable,
    crushable: new Uint8Array(n),
    objects: clonePlain(m.objects, 'map.objects'),
    bridges: clonePlain(m.bridges, 'map.bridges'),
    starts: clonePlain(m.starts, 'map.starts'),
    waypoints: clonePlain(m.waypoints, 'map.waypoints'),
    ai: clonePlain(m.ai, 'map.ai'),
    zones: createZones(m.w, m.h),
  };
  return map;
}

/**
 * Builds a fresh WorldState from a save. Refuses (SaveError) a save of
 * another format, version or rules hash, and one whose arrays do not match
 * the map size or whose actors are out of id order. Derived map data is
 * rebuilt here. Wrap the result with `worldFromState(rules, state)`.
 */
export function deserialize(blob: unknown, rules: Rules): WorldState {
  checkSaveBlob(blob, rules);
  const s = blob.state;
  need(s.version === 1, `the state version ${String(s.version)} is not 1`);
  need(isInt(s.tick) && s.tick >= 0, 'the tick is bad');
  need(isInt(s.nextId) && s.nextId >= 1 && isInt(s.nextSeq) && s.nextSeq >= 0, 'the id counters are bad');
  need(!!s.rng && isInt(s.rng.seed), 'the RNG state is bad');
  const map = deserializeMap(s.map, rules);
  const n = map.w * map.h;
  const actors = clonePlain<Actor[]>(s.actors, 'actors');
  need(Array.isArray(actors), 'actors is not a list');
  for (let i = 0; i < actors.length; i++) {
    const a = actors[i]!;
    need(isInt(a.id) && a.id > 0 && a.id < s.nextId, `actor ${i} has a bad id`);
    need(i === 0 || a.id > actors[i - 1]!.id, `actors are not in ascending id order at ${i}`);
  }
  const pending = clonePlain<ScheduledCommand[]>(s.pending, 'pending');
  const pathQueue = clonePlain<PathRequest[]>(s.pathQueue, 'pathQueue');
  const players = clonePlain<PlayerState[]>(s.players, 'players');
  const oreScan = clonePlain<OreScanState>(s.oreScan, 'oreScan');
  need(
    !!oreScan && isInt(oreScan.phase) && isInt(oreScan.cursor) && Array.isArray(oreScan.growth) && Array.isArray(oreScan.spread) && Array.isArray(oreScan.mineTimers),
    'the ore scan is bad',
  );
  need(Array.isArray(pending) && Array.isArray(pathQueue) && Array.isArray(players), 'pending, pathQueue or players is not a list');
  const victory = clonePlain<VictoryState>(s.victory, 'victory');
  need(!!victory && isInt(victory.counted) && typeof victory.over === 'boolean' && isInt(victory.winner), 'the victory state is bad');
  const state: WorldState = {
    version: 1,
    tick: s.tick,
    rng: createRng(s.rng.seed),
    map,
    vehicleAt: unpackArray(Int32Array, s.vehicleAt, n, 'vehicleAt'),
    buildingAt: unpackArray(Int32Array, s.buildingAt, n, 'buildingAt'),
    infantrySpots: unpackArray(Int32Array, s.infantrySpots, n * INFANTRY_SPOTS, 'infantrySpots'),
    overlay: unpackArray(Uint8Array, s.overlay, n, 'overlay'),
    overlayType: unpackArray(Uint8Array, s.overlayType, n, 'overlayType'),
    overlayLevel: unpackArray(Uint8Array, s.overlayLevel, n, 'overlayLevel'),
    smudge: unpackArray(Uint8Array, s.smudge, n, 'smudge'),
    smudgeLevel: unpackArray(Uint8Array, s.smudgeLevel, n, 'smudgeLevel'),
    zonesDirty: false,
    pathQueue,
    oreScan,
    victory,
    buckets: createBuckets(map.w, map.h),
    ...createVisibilityLayers(n, players.length),
    revealed: unpackArray(Uint8Array, s.revealed, n, 'revealed'),
    players,
    actors,
    nextId: s.nextId,
    nextSeq: s.nextSeq,
    pending,
  };
  rebuildDerivedLayers(state, rules);
  rebuildBuckets(state);
  rebuildVision(state, rules);
  return state;
}
