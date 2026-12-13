/**
 * Sound effect playback (card 701): the buffers rendered at load from the
 * parameter sets, a pool with a cap on concurrent sounds per category,
 * attenuation and panning by distance from the camera center, priority so
 * interface sounds always play, and master, effects and voice volumes kept
 * in localStorage.
 *
 * Browsers start audio only after a user gesture, so the playback context
 * is created on the first key or pointer press; a sound asked for before
 * that is skipped (and counted as muted). Without Web Audio (tests, old
 * browsers) nothing plays. The pool, attenuation and volume store are
 * plain classes and functions so the tests drive them without audio.
 *
 * Card 703: the music jukebox (src/audio/music.ts) shares this engine's
 * context and master gain (`context`, `masterGain`, `whenReady`), and its
 * volume is the `music` field of the same stored volumes.
 */
import { renderSfxWebAudio, seededRandom, type SfxCategory, type SfxDef } from './synth';

/** Most sounds of one category playing at once. */
export const SFX_CAPS: Readonly<Record<SfxCategory, number>> = {
  weapon: 8,
  impact: 6,
  explosion: 5,
  death: 4,
  vehicle: 3,
  building: 3,
  ui: 4,
  ambient: 1,
  voice: 2,
};

/** Most copies of one sound playing at once (six tanks firing the same cannon in one tick sound like three). */
export const SAME_SOUND_CAP = 3;

/** Base priority by category; positional sounds scale it by their level. Interface sounds always play. */
export const SFX_PRIORITY: Readonly<Record<SfxCategory, number>> = {
  ui: 100,
  voice: 90,
  building: 60,
  explosion: 50,
  death: 40,
  weapon: 30,
  impact: 20,
  vehicle: 15,
  ambient: 5,
};

export interface ActiveSound {
  id: string;
  category: SfxCategory;
  priority: number;
  until: number;
  stop?: () => void;
}

/** Tracks what is playing and decides whether a new sound may start. */
export class SoundPool {
  private active: ActiveSound[] = [];

  constructor(private readonly caps: Readonly<Record<SfxCategory, number>> = SFX_CAPS) {}

  /** Sounds playing at `now` (ms). */
  playing(now: number, category?: SfxCategory): ActiveSound[] {
    this.active = this.active.filter((s) => s.until > now);
    return category ? this.active.filter((s) => s.category === category) : [...this.active];
  }

  /**
   * Admits a sound lasting `ms` from `now`, or refuses it. When its category
   * (or its own copies) is full it takes the slot of the oldest sound with
   * a lower priority, stopping it; interface sounds always take a slot.
   */
  admit(s: Omit<ActiveSound, 'until'>, now: number, ms: number): ActiveSound | null {
    const same = this.playing(now).filter((a) => a.id === s.id);
    const cat = this.playing(now, s.category);
    const always = s.category === 'ui';
    const full = cat.length >= this.caps[s.category] ? cat : same.length >= SAME_SOUND_CAP ? same : null;
    if (full) {
      const victim = full.find((a) => always || a.priority < s.priority);
      if (!victim) return null;
      victim.stop?.();
      this.active = this.active.filter((a) => a !== victim);
    }
    const entry: ActiveSound = { ...s, until: now + ms };
    this.active.push(entry);
    return entry;
  }
}

/** Full level within this many world pixels of the camera center (about half the 480 px view). */
export const HEAR_FULL_PX = 200;
/** Silent beyond this (one and a half views away). */
export const HEAR_MAX_PX = 720;
/** A sound this far to one side is panned as far as it goes. */
export const PAN_SPAN_PX = 320;
/** How far the pan goes (a little short of hard left and right). */
export const PAN_MAX = 0.8;

/** Level (0..1) and pan (-1 left .. 1 right) for a sound `dx`, `dy` world pixels from the camera center. */
export function spatialize(dx: number, dy: number): { gain: number; pan: number } {
  const d = Math.hypot(dx, dy);
  const t = d <= HEAR_FULL_PX ? 1 : d >= HEAR_MAX_PX ? 0 : (HEAR_MAX_PX - d) / (HEAR_MAX_PX - HEAR_FULL_PX);
  return { gain: t * t, pan: Math.max(-1, Math.min(1, dx / PAN_SPAN_PX)) * PAN_MAX };
}

export interface Volumes {
  master: number;
  sfx: number;
  voice: number;
  music: number;
}

export const VOLUME_KEY = 'iron-meridian.volume';
export const DEFAULT_VOLUMES: Readonly<Volumes> = { master: 0.8, sfx: 0.8, voice: 1, music: 0.6 };

type Store = Pick<Storage, 'getItem' | 'setItem'>;

const clamp01 = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : d);

/** Volumes from storage, defaults for anything missing or broken. */
export function loadVolumes(store: Store | null): Volumes {
  try {
    const raw = JSON.parse(store?.getItem(VOLUME_KEY) ?? '{}') as Partial<Volumes>;
    return {
      master: clamp01(raw.master, DEFAULT_VOLUMES.master),
      sfx: clamp01(raw.sfx, DEFAULT_VOLUMES.sfx),
      voice: clamp01(raw.voice, DEFAULT_VOLUMES.voice),
      music: clamp01(raw.music, DEFAULT_VOLUMES.music),
    };
  } catch {
    return { ...DEFAULT_VOLUMES };
  }
}

export function saveVolumes(store: Store | null, v: Volumes): void {
  try {
    store?.setItem(VOLUME_KEY, JSON.stringify(v));
  } catch {
    // Private mode or a full store: the volume still applies for this session.
  }
}

function defaultStore(): Store | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export interface PlayOptions {
  /** World pixels, for attenuation and pan. */
  x?: number;
  y?: number;
  /** Playback rate (pitch); weapons, impacts and deaths vary a little by themselves. */
  rate?: number;
  /** Loop the buffer for this long. */
  loopMs?: number;
}

/** Categories that get a small random pitch per play, so repeats do not sound stamped. */
const VARIED = new Set<SfxCategory>(['weapon', 'impact', 'explosion', 'death']);

export class SfxEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private buses: { sfx: GainNode; voice: GainNode } | null = null;
  private readonly buffers = new Map<string, AudioBuffer>();
  private readonly defs = new Map<string, SfxDef>();
  private readonly rnd = seededRandom(0x701);
  readonly pool = new SoundPool();
  /** What happened to every request, for the debug readout and the browser check. */
  readonly stats = { played: 0, muted: 0, dropped: 0, byId: {} as Record<string, number> };
  /** Camera center in world pixels, or null when there is no map. */
  listener: (() => { x: number; y: number } | null) | null = null;
  volumes: Volumes;
  loaded: Promise<void> = Promise.resolve();
  private readonly readyWaiters: (() => void)[] = [];
  private readonly volumeListeners: ((v: Volumes) => void)[] = [];

  constructor(
    defs: readonly SfxDef[],
    private readonly audioCtor: typeof AudioContext | undefined = globalThis.AudioContext,
    private readonly offlineCtor: typeof OfflineAudioContext | undefined = globalThis.OfflineAudioContext,
    private readonly store: Store | null = defaultStore(),
    private readonly now: () => number = () => performance.now(),
  ) {
    for (const d of defs) this.defs.set(d.id, d);
    this.volumes = loadVolumes(store);
  }

  /** Renders every def into a buffer (no gesture needed for offline rendering). */
  load(): Promise<void> {
    const Offline = this.offlineCtor;
    if (!Offline) return this.loaded;
    this.loaded = Promise.all(
      [...this.defs.values()].map(async (d) => {
        try {
          this.buffers.set(d.id, await renderSfxWebAudio(d, Offline));
        } catch (err) {
          console.warn(`[sfx] could not render ${d.id}`, err);
        }
      }),
    ).then(() => undefined);
    return this.loaded;
  }

  get bufferCount(): number {
    return this.buffers.size;
  }

  /** True once playback has been allowed by a user gesture. */
  get ready(): boolean {
    return this.ctx !== null && this.ctx.state === 'running';
  }

  /** The playback context once a gesture created it (the music shares it). */
  get context(): AudioContext | null {
    return this.ctx;
  }

  /** The master gain every bus feeds (the music bus connects here too). */
  get masterGain(): GainNode | null {
    return this.master;
  }

  /** Runs `fn` once playback is allowed (now, if it already is). */
  whenReady(fn: () => void): void {
    if (this.ready) fn();
    else this.readyWaiters.push(fn);
  }

  /** Called with the new volumes whenever one changes. */
  onVolumeChange(fn: (v: Volumes) => void): void {
    this.volumeListeners.push(fn);
  }

  private flushReady(): void {
    if (!this.ready) return;
    for (const fn of this.readyWaiters.splice(0)) fn();
  }

  /** Creates or resumes the playback context; call from a key or pointer handler. */
  unlock(): void {
    if (!this.audioCtor) return;
    try {
      if (!this.ctx) {
        const ctx = new this.audioCtor();
        this.master = ctx.createGain();
        this.master.connect(ctx.destination);
        this.buses = { sfx: ctx.createGain(), voice: ctx.createGain() };
        this.buses.sfx.connect(this.master);
        this.buses.voice.connect(this.master);
        this.ctx = ctx;
        this.applyVolumes();
      }
      if (this.ctx.state === 'suspended') void this.ctx.resume().then(() => this.flushReady());
      this.flushReady();
    } catch {
      this.ctx = null;
    }
  }

  /** Unlocks on the first pointer or key press on `target`. */
  unlockOnGesture(target: Pick<Window, 'addEventListener' | 'removeEventListener'> = window): void {
    const fn = (): void => {
      this.unlock();
      if (this.ready) {
        target.removeEventListener('pointerdown', fn);
        target.removeEventListener('keydown', fn);
      }
    };
    target.addEventListener('pointerdown', fn);
    target.addEventListener('keydown', fn);
  }

  setMasterVolume(v: number): void {
    this.setVolume('master', v);
  }

  setSfxVolume(v: number): void {
    this.setVolume('sfx', v);
  }

  setVoiceVolume(v: number): void {
    this.setVolume('voice', v);
  }

  setMusicVolume(v: number): void {
    this.setVolume('music', v);
  }

  private setVolume(which: keyof Volumes, v: number): void {
    this.volumes = { ...this.volumes, [which]: clamp01(v, this.volumes[which]) };
    saveVolumes(this.store, this.volumes);
    this.applyVolumes();
    for (const fn of this.volumeListeners) fn(this.volumes);
  }

  private applyVolumes(): void {
    if (this.master) this.master.gain.value = this.volumes.master;
    if (this.buses) {
      this.buses.sfx.gain.value = this.volumes.sfx;
      this.buses.voice.gain.value = this.volumes.voice;
    }
  }

  /** Plays a sound. Returns true when it started. */
  play(id: string, opts: PlayOptions = {}): boolean {
    const ctx = this.ctx;
    const def = this.defs.get(id);
    if (!ctx || ctx.state !== 'running' || !this.master || !this.buses) {
      this.stats.muted++;
      return false;
    }
    const buf = this.buffers.get(id);
    if (!def || !buf) {
      this.stats.dropped++;
      return false;
    }
    let level = 1;
    let pan = 0;
    const at = this.listener?.();
    if (opts.x !== undefined && opts.y !== undefined && at && def.category !== 'ui' && def.category !== 'voice') {
      ({ gain: level, pan } = spatialize(opts.x - at.x, opts.y - at.y));
      if (level < 0.02) {
        this.stats.dropped++;
        return false;
      }
    }
    const rate = opts.rate ?? (VARIED.has(def.category) ? 0.94 + this.rnd() * 0.12 : 1);
    const ms = opts.loopMs ?? (buf.duration / rate) * 1000;
    const src = ctx.createBufferSource();
    const entry = this.pool.admit({ id, category: def.category, priority: SFX_PRIORITY[def.category] * (0.5 + level / 2), stop: () => src.stop() }, this.now(), ms);
    if (!entry) {
      this.stats.dropped++;
      return false;
    }
    src.buffer = buf;
    src.playbackRate.value = rate;
    const gain = ctx.createGain();
    gain.gain.value = level;
    let node: AudioNode = src.connect(gain);
    if (pan !== 0 && typeof ctx.createStereoPanner === 'function') {
      const p = ctx.createStereoPanner();
      p.pan.value = pan;
      node = node.connect(p);
    }
    node.connect(def.category === 'voice' ? this.buses.voice : this.buses.sfx);
    if (opts.loopMs !== undefined) {
      src.loop = true;
      gain.gain.setValueAtTime(level, ctx.currentTime + Math.max(0, opts.loopMs / 1000 - 0.08));
      gain.gain.linearRampToValueAtTime(0, ctx.currentTime + opts.loopMs / 1000);
      src.start();
      src.stop(ctx.currentTime + opts.loopMs / 1000);
    } else src.start();
    this.stats.played++;
    this.stats.byId[id] = (this.stats.byId[id] ?? 0) + 1;
    return true;
  }
}
