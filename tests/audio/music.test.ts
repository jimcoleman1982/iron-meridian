import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import * as v from 'valibot';
import { CROSSFADE_MS, DUCK_LEVEL, Ducker, Jukebox, musicGain, Shuffler, type MusicHost } from '../../src/audio/music';
import { ACCEPTED_LICENSES, MusicManifestSchema, type MusicManifest } from '../../src/audio/musicManifest';
import { DEFAULT_VOLUMES, loadVolumes, SfxEngine, VOLUME_KEY, type Volumes } from '../../src/audio/sfx';
import { clearAssetUrlCache, resolveAssetUrl } from '../../src/game/assetUrls';
import { buildAssetManifest } from '../../tools/asset-manifest';
import { contentHash } from '../../tools/map-manifest';
import { buildManifest, creditsDoc, creditsMarkdown, TRACKS, withMusicSection } from '../../tools/music-prep';

const ROOT = join(import.meta.dirname, '../..');
const MUSIC = join(ROOT, 'public/audio/music');
const manifest: MusicManifest = v.parse(MusicManifestSchema, JSON.parse(readFileSync(join(MUSIC, 'manifest.json'), 'utf8')));

describe('music manifest (card 703)', () => {
  it('lists six tracks: one menu, four in game, one sting, with unique slugs', () => {
    expect(manifest.tracks).toHaveLength(6);
    const roles = manifest.tracks.map((t) => t.role);
    expect(roles.filter((r) => r === 'menu')).toHaveLength(1);
    expect(roles.filter((r) => r === 'game')).toHaveLength(4);
    expect(roles.filter((r) => r === 'sting')).toHaveLength(1);
    expect(new Set(manifest.tracks.map((t) => t.slug)).size).toBe(6);
  });

  it('carries accepted licenses only (CC0, CC-BY, OGA-BY), never NC, ND or SA', () => {
    for (const t of manifest.tracks) {
      expect(ACCEPTED_LICENSES, t.slug).toContain(t.license);
      expect(t.license, t.slug).not.toMatch(/NC|ND|SA|GPL/);
      expect(t.source, t.slug).toMatch(/^https:\/\/opengameart\.org\/content\//);
      expect(t.attribution, t.slug).toContain(t.author);
      expect(t.attribution, t.slug).toContain(t.license);
      expect(t.attribution, t.slug).toContain(t.source);
    }
    expect(() => v.parse(MusicManifestSchema, { version: 1, tracks: [{ ...manifest.tracks[0], license: 'CC-BY-SA 3.0' }] })).toThrow();
  });

  it('has a prepared mp3 for every slug, a few MB at most, and a sting that is short', () => {
    for (const t of manifest.tracks) {
      const file = join(ROOT, 'public', t.file);
      expect(existsSync(file), t.file).toBe(true);
      expect(t.file).toBe(`audio/music/${t.slug}.mp3`);
      const bytes = readFileSync(file);
      const mp3 = bytes.subarray(0, 3).toString('latin1') === 'ID3' || (bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0);
      expect(mp3, t.file).toBe(true);
      expect(statSync(file).size, t.file).toBeLessThan(5_000_000);
    }
    const sting = manifest.tracks.find((t) => t.role === 'sting')!;
    expect(sting.duration).toBeLessThan(20);
  });

  it('matches what tools/music-prep.ts would write from its track table', () => {
    const durations = Object.fromEntries(manifest.tracks.map((t) => [t.slug, t.duration]));
    expect(buildManifest(durations)).toEqual(manifest);
    expect(TRACKS.map((t) => t.slug)).toEqual(manifest.tracks.map((t) => t.slug));
  });

  it('is recorded in assets/music/SOURCES.md, page by page', () => {
    const sources = readFileSync(join(ROOT, 'assets/music/SOURCES.md'), 'utf8');
    for (const t of manifest.tracks) {
      expect(sources, t.slug).toContain(t.source);
      expect(sources, t.slug).toContain(`| ${t.slug} |`);
      expect(sources, t.slug).toContain(`| ${t.author} | ${t.license} |`);
      expect(sources, t.slug).toContain(TRACKS.find((s) => s.slug === t.slug)!.raw);
    }
  });
});

describe('credits (card 703)', () => {
  it('CREDITS.md lists every track with its author, license and exact attribution line, and keeps the fonts', () => {
    const md = readFileSync(join(ROOT, 'CREDITS.md'), 'utf8');
    for (const t of manifest.tracks) {
      expect(md, t.slug).toContain(t.attribution);
      expect(md, t.slug).toContain(`by ${t.author}. License: ${t.license}.`);
    }
    expect(md).toContain('m5x7');
    expect(md).toContain('Press Start 2P');
    expect(withMusicSection(md, creditsMarkdown(manifest))).toBe(md);
  });

  it('public/credits.json is what the tool writes, music once per work plus the fonts', () => {
    const doc = JSON.parse(readFileSync(join(ROOT, 'public/credits.json'), 'utf8')) as { sections: { heading: string; entries: { title: string; author: string; attribution: string }[] }[] };
    expect(doc).toEqual(creditsDoc(manifest));
    const musicEntries = doc.sections.find((s) => s.heading === 'Music')!.entries;
    expect(musicEntries).toHaveLength(5);
    expect(new Set(musicEntries.map((e) => e.author))).toEqual(new Set(manifest.tracks.map((t) => t.author)));
    expect(doc.sections.find((s) => s.heading === 'Fonts')!.entries.map((e) => e.title)).toEqual(['m5x7', 'Press Start 2P']);
  });
});

describe('shuffle (card 703)', () => {
  const slugs = ['a', 'b', 'c', 'd'];

  it('picks the same order from the same seed and a different one from another', () => {
    const run = (seed: number): string[] => {
      const s = new Shuffler(slugs, seed);
      return Array.from({ length: 12 }, () => s.next()!);
    };
    expect(run(7)).toEqual(run(7));
    expect(run(7)).not.toEqual(run(8));
  });

  it('never plays the track just played and plays every track once per round', () => {
    for (let seed = 0; seed < 200; seed++) {
      const s = new Shuffler(slugs, seed);
      const picks = Array.from({ length: 40 }, () => s.next()!);
      for (let i = 1; i < picks.length; i++) expect(picks[i], `seed ${seed} pick ${i}`).not.toBe(picks[i - 1]);
      for (let r = 0; r < 10; r++) expect(new Set(picks.slice(r * 4, r * 4 + 4)).size).toBe(4);
    }
  });

  it('copes with one track or none', () => {
    expect(new Shuffler(['solo'], 1).next()).toBe('solo');
    expect(new Shuffler([], 1).next()).toBeNull();
  });
});

describe('ducking (card 703)', () => {
  it('drops to 40% while a line plays and recovers after it', () => {
    const d = new Ducker();
    expect(d.factor(0)).toBe(1);
    expect(d.duck(1000, 1000)).toBe(2000);
    expect(d.factor(1500)).toBe(DUCK_LEVEL);
    expect(DUCK_LEVEL).toBe(0.4);
    expect(d.factor(2000)).toBe(1);
  });

  it('a line during a line extends the duck, never shortens it', () => {
    const d = new Ducker();
    d.duck(0, 3000);
    expect(d.duck(500, 1000)).toBe(3000);
    expect(d.duck(2500, 1000)).toBe(3500);
  });

  it('the bus gain is the music volume times the duck, clamped', () => {
    expect(musicGain(0.6, 1)).toBeCloseTo(0.6);
    expect(musicGain(0.6, DUCK_LEVEL)).toBeCloseTo(0.24);
    expect(musicGain(2, 1)).toBe(1);
    expect(musicGain(-1, 1)).toBe(0);
    expect(musicGain(Number.NaN, 1)).toBe(0);
  });
});

function memoryStore(): Pick<Storage, 'getItem' | 'setItem'> & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, val) => void data.set(k, val) };
}

describe('music volume (card 703)', () => {
  it('defaults, loads and clamps the music field with the others', () => {
    const store = memoryStore();
    expect(loadVolumes(store).music).toBe(DEFAULT_VOLUMES.music);
    store.setItem(VOLUME_KEY, JSON.stringify({ master: 0.5, sfx: 0.5, voice: 0.5 }));
    expect(loadVolumes(store)).toEqual({ master: 0.5, sfx: 0.5, voice: 0.5, music: DEFAULT_VOLUMES.music });
    store.setItem(VOLUME_KEY, JSON.stringify({ music: 7 }));
    expect(loadVolumes(store).music).toBe(1);
  });

  it('persists through the effects engine and tells listeners', () => {
    const store = memoryStore();
    const engine = new SfxEngine([], undefined, undefined, store);
    const seen: Volumes[] = [];
    engine.onVolumeChange((vols) => seen.push(vols));
    engine.setMusicVolume(0.3);
    expect(JSON.parse(store.data.get(VOLUME_KEY)!)).toMatchObject({ music: 0.3 });
    expect(seen.at(-1)?.music).toBe(0.3);
    expect(new SfxEngine([], undefined, undefined, store).volumes.music).toBe(0.3);
  });
});

// A small stand-in for Web Audio and media elements, enough to watch the jukebox.
class FakeParam {
  value = 1;
  events: [string, number, number][] = [];
  setValueAtTime(val: number, t: number): void {
    this.value = val;
    this.events.push(['set', val, t]);
  }
  linearRampToValueAtTime(val: number, t: number): void {
    this.events.push(['ramp', val, t]);
  }
  cancelScheduledValues(): void {
    this.events = [];
  }
}
class FakeNode {
  gain = new FakeParam();
  connect<T>(n: T): T {
    return n;
  }
  disconnect(): void {}
}
class FakeAudio {
  paused = true;
  ended = false;
  currentTime = 0;
  duration = 100;
  loop = false;
  preload = '';
  private listeners = new Map<string, (() => void)[]>();
  constructor(readonly src: string) {}
  addEventListener(k: string, fn: () => void): void {
    this.listeners.set(k, [...(this.listeners.get(k) ?? []), fn]);
  }
  emit(k: string): void {
    for (const fn of this.listeners.get(k) ?? []) fn();
  }
  play(): Promise<void> {
    this.paused = false;
    return Promise.resolve();
  }
  pause(): void {
    this.paused = true;
  }
  removeAttribute(): void {}
  load(): void {}
}

function fakeHost(): MusicHost & { unlock(): void; ctx: { state: string; currentTime: number } } {
  const ctx = { state: 'suspended', currentTime: 0, createGain: () => new FakeNode(), createMediaElementSource: () => new FakeNode() };
  const waiters: (() => void)[] = [];
  let unlocked = false;
  const volumes: Volumes = { ...DEFAULT_VOLUMES };
  const listeners: ((v: Volumes) => void)[] = [];
  return {
    ctx,
    get context() {
      return unlocked ? (ctx as unknown as AudioContext) : null;
    },
    get masterGain() {
      return unlocked ? (new FakeNode() as unknown as GainNode) : null;
    },
    volumes,
    whenReady: (fn) => (unlocked ? fn() : waiters.push(fn)),
    setMusicVolume: (val) => {
      volumes.music = val;
      for (const fn of listeners) fn(volumes);
    },
    onVolumeChange: (fn) => listeners.push(fn),
    unlock() {
      unlocked = true;
      ctx.state = 'running';
      for (const fn of waiters.splice(0)) fn();
    },
  };
}

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe('jukebox (card 703)', () => {
  function makeJukebox(): { box: Jukebox; host: ReturnType<typeof fakeHost>; audios: FakeAudio[]; clock: { t: number } } {
    const host = fakeHost();
    const audios: FakeAudio[] = [];
    const clock = { t: 0 };
    const box = new Jukebox(host, {
      seed: 42,
      now: () => clock.t,
      loadManifest: () => Promise.resolve(manifest),
      resolveUrl: (p) => Promise.resolve(`/${p}`),
      createAudio: (url) => {
        const a = new FakeAudio(url);
        audios.push(a);
        return a as unknown as HTMLAudioElement;
      },
    });
    return { box, host, audios, clock };
  }

  it('waits for the first gesture, then plays the in-game rotation', async () => {
    const { box, host, audios } = makeJukebox();
    box.playGame();
    await flush();
    expect(audios).toHaveLength(0);
    host.unlock();
    await flush();
    expect(audios).toHaveLength(1);
    expect(box.state.playing).toBe(true);
    expect(box.current?.role).toBe('game');
  });

  it('N skips to a different in-game track, the same sequence as the seeded shuffle', async () => {
    const { box, host } = makeJukebox();
    host.unlock();
    box.playGame();
    await box.loaded;
    await flush();
    for (let i = 0; i < 9; i++) {
      box.next();
      await flush();
    }
    const shuffle = new Shuffler(manifest.tracks.filter((t) => t.role === 'game').map((t) => t.slug), 42);
    expect(box.history).toEqual(Array.from({ length: 10 }, () => shuffle.next()));
    for (let i = 1; i < box.history.length; i++) expect(box.history[i]).not.toBe(box.history[i - 1]);
  });

  it('moves on a second before a track ends, loops the menu, and plays the sting once', async () => {
    const { box, host, audios } = makeJukebox();
    host.unlock();
    box.playGame();
    await box.loaded;
    await flush();
    const first = audios[0]!;
    first.currentTime = first.duration - CROSSFADE_MS / 1000 / 2;
    first.emit('timeupdate');
    first.emit('ended');
    await flush();
    expect(audios).toHaveLength(2);
    box.playMenu();
    await flush();
    expect(box.current?.role).toBe('menu');
    expect(audios.at(-1)!.loop).toBe(true);
    box.sting();
    await flush();
    expect(box.current?.role).toBe('sting');
    expect(audios.at(-1)!.loop).toBe(false);
    audios.at(-1)!.emit('ended');
    expect(box.current).toBeNull();
  });

  it('ducks the bus to 40% of the music volume for the line and ramps back', async () => {
    const { box, host } = makeJukebox();
    host.unlock();
    box.playGame();
    await box.loaded;
    await flush();
    box.duck(1000);
    expect(box.state.duck).toBe(DUCK_LEVEL);
    const bus = (box as unknown as { bus: FakeNode }).bus;
    const ramps = bus.gain.events.filter((e) => e[0] === 'ramp').map((e) => e[1]);
    expect(ramps[0]).toBeCloseTo(DEFAULT_VOLUMES.music * DUCK_LEVEL);
    expect(ramps.at(-1)).toBeCloseTo(DEFAULT_VOLUMES.music);
    box.setVolume(0.5);
    expect(host.volumes.music).toBe(0.5);
  });
});

describe('hashed music (card 703)', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
    clearAssetUrlCache();
  });

  it('the asset manifest gives the music manifest and every track a content-hashed name', () => {
    const root = mkdtempSync(join(tmpdir(), 'im-music-'));
    dirs.push(root);
    const assets = join(root, 'assets');
    const music = join(root, 'audio', 'music');
    mkdirSync(join(assets, 'sheets'), { recursive: true });
    mkdirSync(music, { recursive: true });
    writeFileSync(join(assets, 'atlas.json'), readFileSync(join(ROOT, 'public/assets/atlas.json')));
    for (const sheet of (JSON.parse(readFileSync(join(assets, 'atlas.json'), 'utf8')) as { sheets: { file: string }[] }).sheets) writeFileSync(join(assets, sheet.file), sheet.file);
    writeFileSync(join(music, 'manifest.json'), JSON.stringify(manifest));
    for (const t of manifest.tracks) writeFileSync(join(root, t.file), t.slug);
    const m = buildAssetManifest(assets, music);
    expect(m.files['audio/music/manifest.json']).toBe(`audio/music/manifest.${contentHash(readFileSync(join(music, 'manifest.json')))}.json`);
    for (const t of manifest.tracks) {
      const hashed = m.files[t.file]!;
      expect(hashed).toBe(`audio/music/${t.slug}.${contentHash(Buffer.from(t.slug))}.mp3`);
      expect(readFileSync(join(root, hashed), 'utf8')).toBe(t.slug);
    }
  });

  it('resolves a track to its hashed name, or the plain root path without a manifest', async () => {
    const files = { 'audio/music/countdown.mp3': 'audio/music/countdown.0123456789.mp3' };
    const ok = (body: unknown): Promise<Response> => Promise.resolve(new Response(JSON.stringify(body)));
    expect(await resolveAssetUrl('audio/music/countdown.mp3', '/', () => ok({ version: 1, files }))).toBe('/audio/music/countdown.0123456789.mp3');
    clearAssetUrlCache();
    expect(await resolveAssetUrl('audio/music/countdown.mp3', '/', () => Promise.resolve(new Response('', { status: 404 })))).toBe('/audio/music/countdown.mp3');
  });

  it('netlify caches /audio/* for a year as immutable', () => {
    const toml = readFileSync(join(ROOT, 'netlify.toml'), 'utf8');
    expect(toml).toMatch(/for = "\/audio\/\*"\s+\[headers\.values\]\s+Cache-Control = "public, max-age=31536000, immutable"/);
  });
});
