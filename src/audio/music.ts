/**
 * The music jukebox (card 703). Six licensed tracks (assets/music/SOURCES.md,
 * public/audio/music/manifest.json): one for the title screen, four that
 * rotate in game in a shuffled order, and a short sting at the end of a
 * game.
 *
 * - Shares the effects engine's AudioContext and master gain, so the
 *   master volume covers it; its own bus carries the music volume (the
 *   `music` field of the stored volumes) times the advisor duck.
 * - Tracks stream through media elements (a decoded four-minute track
 *   would hold tens of megabytes) into a gain per track, so a change of
 *   track crossfades over about a second.
 * - In game: the next track comes from a seeded shuffle bag that never
 *   plays the same track twice in a row; N skips, and a track that ends
 *   crossfades into the next. The title screen (card 1302 calls
 *   `playMenu`) loops the menu track. `sting` plays once on game over.
 * - While the advisor speaks the bus drops to 40% and recovers after the
 *   line (`duck`, fed the line length from the advisor's LineSink).
 * - Nothing starts before the first user gesture: a mode asked for earlier
 *   waits for the effects engine to unlock.
 *
 * The shuffle and the duck are plain classes so the tests drive them
 * without audio.
 */
import * as v from 'valibot';
import { resolveAssetUrl } from '../game/assetUrls';
import { MUSIC_MANIFEST_PATH, MusicManifestSchema, type MusicManifest, type Track } from './musicManifest';
import { seededRandom } from './synth';
import type { Volumes } from './sfx';

/** Crossfade between tracks, ms. */
export const CROSSFADE_MS = 1000;
/** Music level while the advisor speaks, as a share of the music volume. */
export const DUCK_LEVEL = 0.4;
/** Ramp down into the duck, ms. */
export const DUCK_ATTACK_MS = 150;
/** Ramp back up after the line, ms. */
export const DUCK_RELEASE_MS = 400;

/**
 * A seeded shuffle bag: every track once in a random order, then a new
 * order, never starting a new round with the track that just played.
 */
export class Shuffler {
  private bag: string[] = [];
  private lastPlayed: string | null = null;
  private readonly rnd: () => number;

  constructor(
    private readonly slugs: readonly string[],
    seed: number,
  ) {
    this.rnd = seededRandom(seed);
  }

  get last(): string | null {
    return this.lastPlayed;
  }

  next(): string | null {
    if (this.slugs.length === 0) return null;
    if (this.slugs.length === 1) return (this.lastPlayed = this.slugs[0]!);
    if (this.bag.length === 0) {
      const bag = [...this.slugs];
      for (let i = bag.length - 1; i > 0; i--) {
        const j = Math.floor(this.rnd() * (i + 1));
        [bag[i], bag[j]] = [bag[j]!, bag[i]!];
      }
      // Tracks are taken from the end: keep the one just played away from it.
      if (bag[bag.length - 1] === this.lastPlayed) [bag[0], bag[bag.length - 1]] = [bag[bag.length - 1]!, bag[0]!];
      this.bag = bag;
    }
    return (this.lastPlayed = this.bag.pop()!);
  }
}

/** When the advisor is speaking, in real ms; the music is ducked until then. */
export class Ducker {
  private until = Number.NEGATIVE_INFINITY;

  constructor(readonly level = DUCK_LEVEL) {}

  /** A line of `ms` starts at `now`; returns the time the duck ends. */
  duck(now: number, ms: number): number {
    this.until = Math.max(this.until, now + Math.max(0, ms));
    return this.until;
  }

  /** 1 when the advisor is quiet, `level` while a line plays. */
  factor(now: number): number {
    return now < this.until ? this.level : 1;
  }

  get endsAt(): number {
    return this.until;
  }
}

/** The music bus gain for a music volume and a duck factor. */
export function musicGain(volume: number, duck: number): number {
  const vol = Number.isFinite(volume) ? Math.max(0, Math.min(1, volume)) : 0;
  return vol * duck;
}

/** What the jukebox needs from the effects engine. */
export interface MusicHost {
  readonly context: AudioContext | null;
  readonly masterGain: GainNode | null;
  readonly volumes: Volumes;
  whenReady(fn: () => void): void;
  setMusicVolume(v: number): void;
  onVolumeChange(fn: (v: Volumes) => void): void;
}

export type MusicMode = 'off' | 'menu' | 'game' | 'sting';

export interface JukeboxOptions {
  /** Seed for the in-game shuffle. */
  seed: number;
  /** Real ms. */
  now?: () => number;
  /** Loads and checks the music manifest; null when there is none. */
  loadManifest?: () => Promise<MusicManifest | null>;
  /** URL of a track file (content-hashed in a build). */
  resolveUrl?: (path: string) => Promise<string>;
  createAudio?: (url: string) => HTMLAudioElement;
}

interface Deck {
  track: Track;
  el: HTMLAudioElement;
  node: MediaElementAudioSourceNode;
  gain: GainNode;
}

export async function fetchMusicManifest(): Promise<MusicManifest | null> {
  try {
    const url = await resolveAssetUrl(MUSIC_MANIFEST_PATH);
    const res = await fetch(url);
    if (!res.ok) return null;
    const parsed = v.safeParse(MusicManifestSchema, await res.json());
    return parsed.success ? parsed.output : null;
  } catch {
    return null;
  }
}

export class Jukebox {
  private manifest: MusicManifest | null = null;
  readonly loaded: Promise<void>;
  private shuffler: Shuffler = new Shuffler([], 0);
  private bus: GainNode | null = null;
  private deck: Deck | null = null;
  private wanted: MusicMode = 'off';
  private playingMode: MusicMode = 'off';
  private generation = 0;
  private advancing = false;
  private errors = 0;
  readonly ducker = new Ducker();
  /** Every track started, for the debug readout and the browser check. */
  readonly history: string[] = [];
  private readonly now: () => number;
  private readonly resolveUrl: (path: string) => Promise<string>;
  private readonly createAudio: (url: string) => HTMLAudioElement;

  constructor(
    private readonly host: MusicHost,
    opts: JukeboxOptions,
  ) {
    this.now = opts.now ?? (() => performance.now());
    this.resolveUrl = opts.resolveUrl ?? ((p) => resolveAssetUrl(p));
    this.createAudio = opts.createAudio ?? ((url) => new Audio(url));
    this.loaded = (opts.loadManifest ?? fetchMusicManifest)().then((m) => {
      this.manifest = m;
      this.shuffler = new Shuffler(m ? m.tracks.filter((t) => t.role === 'game').map((t) => t.slug) : [], opts.seed);
      if (!m) console.warn('[music] no music manifest');
    });
    host.onVolumeChange(() => this.applyGain());
    host.whenReady(() => void this.loaded.then(() => this.apply()));
  }

  get tracks(): readonly Track[] {
    return this.manifest?.tracks ?? [];
  }

  get mode(): MusicMode {
    return this.playingMode;
  }

  get current(): Track | null {
    return this.deck?.track ?? null;
  }

  /** A snapshot for the debug readout and the browser check. */
  get state(): { mode: MusicMode; wanted: MusicMode; slug: string | null; playing: boolean; time: number; busGain: number; duck: number; volume: number; history: readonly string[] } {
    const el = this.deck?.el;
    return {
      mode: this.playingMode,
      wanted: this.wanted,
      slug: this.deck?.track.slug ?? null,
      playing: !!el && !el.paused && !el.ended,
      time: el ? Math.round(el.currentTime * 10) / 10 : 0,
      busGain: this.bus ? Math.round(this.bus.gain.value * 1000) / 1000 : 0,
      duck: this.ducker.factor(this.now()),
      volume: this.host.volumes.music,
      history: [...this.history],
    };
  }

  /** The title screen track, looped (card 1302 calls this). */
  playMenu(): void {
    this.want('menu');
  }

  /** The in-game rotation. */
  playGame(): void {
    this.want('game');
  }

  /** The end-of-game sting, once. */
  sting(): void {
    this.want('sting');
  }

  stop(): void {
    this.want('off');
  }

  /** Skips to the next in-game track (the N key). Returns its slug, or null when not in game. */
  next(): string | null {
    if (this.wanted !== 'game' || !this.ready) return null;
    return this.startGameTrack();
  }

  setVolume(v: number): void {
    this.host.setMusicVolume(v);
  }

  /** The advisor starts a line of `ms`: drop to the duck level and come back after it. */
  duck(ms: number): void {
    const end = this.ducker.duck(this.now(), ms);
    const ctx = this.host.context;
    const bus = this.bus;
    if (!ctx || !bus) return;
    const vol = musicGain(this.host.volumes.music, 1);
    const low = musicGain(this.host.volumes.music, this.ducker.level);
    const t = ctx.currentTime;
    const endT = t + Math.max(0, end - this.now()) / 1000;
    const p = bus.gain;
    p.cancelScheduledValues(t);
    p.setValueAtTime(p.value, t);
    p.linearRampToValueAtTime(low, Math.min(endT, t + DUCK_ATTACK_MS / 1000));
    p.setValueAtTime(low, endT);
    p.linearRampToValueAtTime(vol, endT + DUCK_RELEASE_MS / 1000);
  }

  private get ready(): boolean {
    return this.host.context !== null && this.host.context.state === 'running' && this.manifest !== null;
  }

  private want(mode: MusicMode): void {
    if (mode === this.wanted && mode !== 'sting') return;
    this.wanted = mode;
    if (this.ready) this.apply();
  }

  private apply(): void {
    if (!this.ensureBus()) return;
    const mode = this.wanted;
    if (mode === this.playingMode && this.deck && mode !== 'sting') return;
    if (mode === 'off') {
      this.fadeOut();
      this.playingMode = 'off';
      return;
    }
    if (mode === 'game') {
      this.startGameTrack();
      return;
    }
    const track = this.tracks.find((t) => t.role === mode);
    if (track) this.start(track, mode);
  }

  private startGameTrack(): string | null {
    const slug = this.shuffler.next();
    const track = slug ? this.tracks.find((t) => t.slug === slug) : undefined;
    if (!track) return null;
    this.start(track, 'game');
    return track.slug;
  }

  private ensureBus(): boolean {
    const ctx = this.host.context;
    const master = this.host.masterGain;
    if (!ctx || !master) return false;
    if (!this.bus) {
      this.bus = ctx.createGain();
      this.bus.gain.value = musicGain(this.host.volumes.music, this.ducker.factor(this.now()));
      this.bus.connect(master);
    }
    return true;
  }

  private applyGain(): void {
    const ctx = this.host.context;
    if (!ctx || !this.bus) return;
    const p = this.bus.gain;
    p.cancelScheduledValues(ctx.currentTime);
    p.setValueAtTime(musicGain(this.host.volumes.music, this.ducker.factor(this.now())), ctx.currentTime);
    if (this.ducker.factor(this.now()) < 1) this.duck(0);
  }

  private start(track: Track, mode: MusicMode): void {
    const ctx = this.host.context;
    if (!ctx || !this.bus) return;
    const gen = ++this.generation;
    this.playingMode = mode;
    this.advancing = false;
    void this.resolveUrl(track.file).then((url) => {
      if (gen !== this.generation || !this.bus) return;
      this.fadeOut();
      const el = this.createAudio(url);
      el.preload = 'auto';
      el.loop = mode === 'menu';
      const node = ctx.createMediaElementSource(el);
      const gain = ctx.createGain();
      const t = ctx.currentTime;
      gain.gain.setValueAtTime(0, t);
      gain.gain.linearRampToValueAtTime(1, t + CROSSFADE_MS / 1000);
      node.connect(gain).connect(this.bus);
      const deck: Deck = { track, el, node, gain };
      this.deck = deck;
      this.history.push(track.slug);
      el.addEventListener('timeupdate', () => this.nearEnd(deck));
      el.addEventListener('ended', () => this.ended(deck));
      el.addEventListener('playing', () => {
        this.errors = 0;
      });
      el.addEventListener('error', () => this.failed(deck));
      console.info(`[music] ${mode}: "${track.title}" by ${track.author}`);
      el.play().catch((err: unknown) => console.warn(`[music] could not play ${track.slug}`, err));
    });
  }

  /** In game, start the crossfade into the next track a second before this one ends. */
  private nearEnd(deck: Deck): void {
    if (deck !== this.deck || this.playingMode !== 'game' || this.advancing) return;
    const left = deck.el.duration - deck.el.currentTime;
    if (Number.isFinite(left) && left <= CROSSFADE_MS / 1000) {
      this.advancing = true;
      this.startGameTrack();
    }
  }

  private ended(deck: Deck): void {
    if (deck !== this.deck) return;
    if (this.playingMode === 'game') {
      if (!this.advancing) this.startGameTrack();
    } else if (this.playingMode === 'sting') {
      this.release(deck);
      this.deck = null;
    }
  }

  private failed(deck: Deck): void {
    if (deck !== this.deck) return;
    console.warn(`[music] ${deck.track.slug} failed to load`);
    this.errors++;
    if (this.playingMode === 'game' && this.errors < this.tracks.length) this.startGameTrack();
  }

  /** Fades the current track out over the crossfade and lets it go. */
  private fadeOut(): void {
    const deck = this.deck;
    const ctx = this.host.context;
    this.deck = null;
    if (!deck || !ctx) return;
    const t = ctx.currentTime;
    deck.gain.gain.cancelScheduledValues(t);
    deck.gain.gain.setValueAtTime(deck.gain.gain.value, t);
    deck.gain.gain.linearRampToValueAtTime(0, t + CROSSFADE_MS / 1000);
    setTimeout(() => this.release(deck), CROSSFADE_MS + 50);
  }

  private release(deck: Deck): void {
    deck.el.pause();
    deck.node.disconnect();
    deck.gain.disconnect();
    deck.el.removeAttribute('src');
    deck.el.load();
  }
}
