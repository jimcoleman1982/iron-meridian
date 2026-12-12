/**
 * Save slots in the browser (research/04 section 11, card 204). A slot is
 * keyed by name and holds the sim save (src/sim/serialize.ts), the replay
 * recorded so far (so a loaded game can still export a replay from tick 0),
 * the camera position (UI state, not sim state), the map id, the tick and
 * when it was saved. Slots live in IndexedDB, which has room for long
 * games; the store is behind an interface so tests use a memory store.
 *
 * Quick save (F5) writes the slot named "quick"; quick load (F9) reads it.
 * The save and load UI with named slots is card 1303.
 */
import { deserialize, serialize, type SaveBlob } from '../sim/serialize';
import type { Rules } from '../sim/rules/load';
import { worldFromState, type World } from '../sim/world';
import { ReplayRecorder, type Replay } from './replay';

export const QUICK_SLOT = 'quick';

export interface CameraState {
  /** Top left of the tactical view in world pixels. */
  x: number;
  y: number;
}

export interface SaveSlot {
  name: string;
  mapId: string;
  tick: number;
  /** Milliseconds since 1970 when saved (UI only, never read by the sim). */
  savedAt: number;
  blob: SaveBlob;
  replay: Replay;
  camera: CameraState;
}

/** What a slot list shows, without the save itself. */
export type SaveSlotInfo = Pick<SaveSlot, 'name' | 'mapId' | 'tick' | 'savedAt'>;

export interface SaveStore {
  put(slot: SaveSlot): Promise<void>;
  get(name: string): Promise<SaveSlot | undefined>;
  list(): Promise<SaveSlotInfo[]>;
  remove(name: string): Promise<void>;
}

/** The parts of a running game a save needs. */
export interface SavableGame {
  readonly world: World;
  readonly recorder: ReplayRecorder;
}

/** Builds a slot from a running game, between ticks. */
export function makeSlot(name: string, game: SavableGame, camera: CameraState, savedAt: number): SaveSlot {
  const state = game.world.state;
  return {
    name,
    mapId: state.map.id,
    tick: state.tick,
    savedAt,
    blob: serialize(state, game.world.rules),
    replay: game.recorder.snapshot(),
    camera: { x: camera.x, y: camera.y },
  };
}

export interface LoadedGame {
  world: World;
  recorder: ReplayRecorder;
  camera: CameraState;
}

/** Restores a slot into a new world and recorder. Throws SaveError when the save cannot be used with these rules. */
export function restoreSlot(slot: SaveSlot, rules: Rules): LoadedGame {
  const state = deserialize(slot.blob, rules);
  return { world: worldFromState(rules, state), recorder: ReplayRecorder.resume(slot.replay), camera: { ...slot.camera } };
}

export async function quickSave(store: SaveStore, game: SavableGame, camera: CameraState, now: number): Promise<SaveSlot> {
  const slot = makeSlot(QUICK_SLOT, game, camera, now);
  await store.put(slot);
  return slot;
}

/** The quick save restored, or null when there is none. */
export async function quickLoad(store: SaveStore, rules: Rules): Promise<LoadedGame | null> {
  const slot = await store.get(QUICK_SLOT);
  return slot ? restoreSlot(slot, rules) : null;
}

const info = (s: SaveSlot): SaveSlotInfo => ({ name: s.name, mapId: s.mapId, tick: s.tick, savedAt: s.savedAt });

/** Slots in memory, for tests. Stores JSON text so a slot comes back as a copy, as from IndexedDB. */
export class MemorySaveStore implements SaveStore {
  private readonly slots = new Map<string, string>();

  put(slot: SaveSlot): Promise<void> {
    this.slots.set(slot.name, JSON.stringify(slot));
    return Promise.resolve();
  }

  get(name: string): Promise<SaveSlot | undefined> {
    const text = this.slots.get(name);
    return Promise.resolve(text === undefined ? undefined : (JSON.parse(text) as SaveSlot));
  }

  list(): Promise<SaveSlotInfo[]> {
    const out = [...this.slots.values()].map((t) => info(JSON.parse(t) as SaveSlot));
    return Promise.resolve(out.sort((a, b) => b.savedAt - a.savedAt));
  }

  remove(name: string): Promise<void> {
    this.slots.delete(name);
    return Promise.resolve();
  }
}

const DB_NAME = 'iron-meridian';
const DB_VERSION = 1;
const STORE = 'saves';

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

/** Slots in the browser's IndexedDB (database "iron-meridian", store "saves", keyed by slot name). */
export class IndexedDbSaveStore implements SaveStore {
  private db: Promise<IDBDatabase> | null = null;

  constructor(private readonly factory: IDBFactory = indexedDB) {}

  private open(): Promise<IDBDatabase> {
    this.db ??= new Promise((resolve, reject) => {
      const req = this.factory.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: 'name' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('could not open the save database'));
    });
    return this.db;
  }

  private async store(mode: IDBTransactionMode): Promise<IDBObjectStore> {
    return (await this.open()).transaction(STORE, mode).objectStore(STORE);
  }

  async put(slot: SaveSlot): Promise<void> {
    await request((await this.store('readwrite')).put(slot));
  }

  async get(name: string): Promise<SaveSlot | undefined> {
    return (await request((await this.store('readonly')).get(name))) as SaveSlot | undefined;
  }

  async list(): Promise<SaveSlotInfo[]> {
    const all = (await request((await this.store('readonly')).getAll())) as SaveSlot[];
    return all.map(info).sort((a, b) => b.savedAt - a.savedAt);
  }

  async remove(name: string): Promise<void> {
    await request((await this.store('readwrite')).delete(name));
  }
}
