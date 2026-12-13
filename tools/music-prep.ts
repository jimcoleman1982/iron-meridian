/**
 * Prepares the licensed music (card 703). Reads the original downloads in
 * `assets/music/raw/` (gitignored; where each came from, its license and
 * the notice on its page are recorded in `assets/music/SOURCES.md`) and,
 * with the ffmpeg in ~/bin (or FFMPEG / on PATH):
 *
 * - trims leading and trailing silence,
 * - normalizes loudness to about -16 LUFS (two-pass loudnorm, linear),
 * - encodes mp3 at 128 kbps with the source's channel count,
 *
 * into `public/audio/music/<slug>.mp3`, then writes
 * `public/audio/music/manifest.json` (slug, role, title, author, license,
 * attribution, duration), `public/credits.json` for the in-game Credits
 * screen (card 1302) and the music section of `CREDITS.md`.
 *
 * A track whose raw file is missing keeps its prepared mp3 (so a fresh
 * clone can rerun this to refresh the manifest and credits).
 *
 * Run: npm run music
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as v from 'valibot';
import { MusicManifestSchema, type MusicLicense, type MusicManifest, type TrackRole } from '../src/audio/musicManifest';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
export const RAW_DIR = join(ROOT, 'assets/music/raw');
export const OUT_DIR = join(ROOT, 'public/audio/music');
export const CREDITS_JSON = join(ROOT, 'public/credits.json');
export const CREDITS_MD = join(ROOT, 'CREDITS.md');

const LICENSE_URL: Record<MusicLicense, string> = {
  CC0: 'https://creativecommons.org/publicdomain/zero/1.0/',
  'CC-BY 3.0': 'https://creativecommons.org/licenses/by/3.0/',
  'CC-BY 4.0': 'https://creativecommons.org/licenses/by/4.0/',
  'OGA-BY 3.0': 'https://static.opengameart.org/OGA-BY-3.0.txt',
  'OGA-BY 4.0': 'https://static.opengameart.org/OGA-BY-4.0.txt',
};

export interface TrackSource {
  slug: string;
  role: TrackRole;
  title: string;
  author: string;
  /** Where the author asks to be found (from the notice on the page), if anywhere. */
  authorUrl?: string;
  license: MusicLicense;
  source: string;
  /** Original file name in assets/music/raw/. */
  raw: string;
  /** Keep only the first seconds, fading out over the last `fadeS` (the sting). */
  cutS?: number;
  fadeS?: number;
}

/** The six tracks, as recorded in assets/music/SOURCES.md (pages opened 2026-12-12). */
export const TRACKS: readonly TrackSource[] = [
  { slug: 'heart-of-machine', role: 'menu', title: 'Heart of Machine', author: 'Alexandr Zhelanov', authorUrl: 'https://soundcloud.com/alexandr-zhelanov', license: 'CC-BY 3.0', source: 'https://opengameart.org/content/heart-of-machine', raw: 'Heart of Machine.mp3' },
  { slug: 'act-of-war', role: 'game', title: 'Act of War', author: 'Alexandr Zhelanov', authorUrl: 'https://soundcloud.com/alexandr-zhelanov', license: 'CC-BY 3.0', source: 'https://opengameart.org/content/act-of-war', raw: 'Act of War.mp3' },
  { slug: 'countdown', role: 'game', title: 'Countdown', author: 'Alexandr Zhelanov', authorUrl: 'https://soundcloud.com/alexandr-zhelanov', license: 'CC-BY 3.0', source: 'https://opengameart.org/content/countdown-0', raw: 'Countdown.mp3' },
  { slug: 'machine-march', role: 'game', title: 'Machine March', author: 'FoxSynergy', license: 'CC-BY 3.0', source: 'https://opengameart.org/content/machine-march', raw: 'FoxSynergy - Machine March.mp3' },
  { slug: 'open-warfare', role: 'game', title: 'Open Warfare', author: 'Ruskerdax', authorUrl: 'https://soundcloud.com/ruskerdax', license: 'CC0', source: 'https://opengameart.org/content/open-warfare', raw: 'ruskerdax_-_open_warfare.mp3' },
  { slug: 'open-warfare-sting', role: 'sting', title: 'Open Warfare (opening cut)', author: 'Ruskerdax', authorUrl: 'https://soundcloud.com/ruskerdax', license: 'CC0', source: 'https://opengameart.org/content/open-warfare', raw: 'ruskerdax_-_open_warfare.mp3', cutS: 12, fadeS: 3 },
];

/** The credit line we ship for a track (CC-BY asks for title, author, license and changes). */
export function attributionFor(t: TrackSource): string {
  const who = t.authorUrl ? `${t.author}, ${t.authorUrl}` : t.author;
  const changed = t.cutS ? 'transcoded, normalized, silence trimmed, cut to its opening with a fade out' : 'transcoded, normalized, silence trimmed';
  return `"${t.title}" by ${who}. License: ${t.license} (${LICENSE_URL[t.license]}). Source: ${t.source}. Changed: ${changed}.`;
}

export const LOUDNESS = { I: -16, TP: -1.5, LRA: 11 };
const TRIM = 'silenceremove=start_periods=1:start_threshold=-50dB:start_silence=0.05:detection=peak';
const SILENCE_TRIM = `${TRIM},areverse,${TRIM},areverse`;

function ffmpegBin(name: 'ffmpeg' | 'ffprobe'): string {
  const env = process.env[name.toUpperCase()];
  if (env) return env;
  const local = join(homedir(), 'bin', name);
  return existsSync(local) ? local : name;
}

function probe(file: string): { duration: number; channels: number } {
  const out = execFileSync(ffmpegBin('ffprobe'), ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=channels:format=duration', '-of', 'json', file], { encoding: 'utf8' });
  const j = JSON.parse(out) as { streams: { channels: number }[]; format: { duration: string } };
  return { duration: Math.round(Number(j.format.duration) * 10) / 10, channels: j.streams[0]?.channels ?? 2 };
}

function shapeFilter(t: TrackSource): string {
  const cut = t.cutS ? `atrim=0:${t.cutS},afade=t=out:st=${t.cutS - (t.fadeS ?? 2)}:d=${t.fadeS ?? 2},` : '';
  return `${cut}${SILENCE_TRIM}`;
}

function prepare(t: TrackSource, out: string): void {
  const raw = join(RAW_DIR, t.raw);
  const { channels } = probe(raw);
  const ff = ffmpegBin('ffmpeg');
  const norm = `loudnorm=I=${LOUDNESS.I}:TP=${LOUDNESS.TP}:LRA=${LOUDNESS.LRA}`;
  const measure = spawnSync(ff, ['-hide_banner', '-nostats', '-i', raw, '-af', `${shapeFilter(t)},${norm}:print_format=json`, '-f', 'null', '-'], { encoding: 'utf8' });
  if (measure.status !== 0) throw new Error(`ffmpeg could not measure ${t.raw}: ${measure.stderr.slice(-500)}`);
  const res = measure.stderr; // loudnorm prints its measurement on stderr
  const json = res.slice(res.lastIndexOf('{'), res.lastIndexOf('}') + 1);
  const m = JSON.parse(json) as { input_i: string; input_tp: string; input_lra: string; input_thresh: string; target_offset: string };
  const second = `${norm}:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true`;
  execFileSync(
    ff,
    ['-hide_banner', '-loglevel', 'error', '-y', '-i', raw, '-af', `${shapeFilter(t)},${second},aresample=44100`, '-map_metadata', '-1', '-vn', '-c:a', 'libmp3lame', '-b:a', '128k', '-ac', String(channels), '-fflags', '+bitexact', '-flags:a', '+bitexact', out],
    { stdio: 'inherit' },
  );
}

export function buildManifest(durations: Record<string, number>): MusicManifest {
  return v.parse(MusicManifestSchema, {
    version: 1,
    tracks: TRACKS.map((t) => ({
      slug: t.slug,
      role: t.role,
      title: t.title,
      author: t.author,
      license: t.license,
      licenseUrl: LICENSE_URL[t.license],
      source: t.source,
      attribution: attributionFor(t),
      file: `audio/music/${t.slug}.mp3`,
      duration: durations[t.slug] ?? 0,
    })),
  });
}

/** Fonts already credited in CREDITS.md (card 501 and the font tool). */
export const FONT_CREDITS = [
  { title: 'm5x7', author: 'Daniel Linssen', license: 'CC0', licenseUrl: LICENSE_URL.CC0, source: 'https://managore.itch.io/m5x7', attribution: 'm5x7 by Daniel Linssen, https://managore.itch.io/m5x7. License: CC0.' },
  { title: 'Press Start 2P', author: 'The Press Start 2P Project Authors', license: 'SIL Open Font License 1.1', licenseUrl: 'https://openfontlicense.org/', source: 'https://fonts.google.com/specimen/Press+Start+2P', attribution: 'Press Start 2P by The Press Start 2P Project Authors (cody@zone38.net), https://fonts.google.com/specimen/Press+Start+2P. License: SIL Open Font License 1.1.' },
] as const;

export function creditsDoc(m: MusicManifest): unknown {
  // The sting is a cut of an in-game track: credit the work once.
  const music = m.tracks.filter((t) => t.role !== 'sting' || !m.tracks.some((o) => o.role !== 'sting' && o.source === t.source));
  return {
    version: 1,
    sections: [
      { heading: 'Music', entries: music.map(({ title, author, license, licenseUrl, source, attribution }) => ({ title, author, license, licenseUrl, source, attribution })) },
      { heading: 'Fonts', entries: FONT_CREDITS },
    ],
  };
}

const START = '<!-- music:start (written by tools/music-prep.ts) -->';
const END = '<!-- music:end -->';

export function creditsMarkdown(m: MusicManifest): string {
  const lines = [START, '## Music', '', 'Six tracks from OpenGameArt, each page opened and its license copied on 2026-12-12 (`assets/music/SOURCES.md`). No track uses, imitates or references any original game soundtrack.', ''];
  for (const t of m.tracks) lines.push(`- **${t.title}** (${t.role === 'game' ? 'in-game' : t.role}) by ${t.author}. License: ${t.license}. Attribution: ${t.attribution}`);
  lines.push('', END);
  return lines.join('\n');
}

export function withMusicSection(md: string, section: string): string {
  const a = md.indexOf(START);
  const b = md.indexOf(END);
  if (a >= 0 && b > a) return `${md.slice(0, a)}${section}${md.slice(b + END.length)}`;
  const fonts = md.indexOf('## Fonts');
  return fonts >= 0 ? `${md.slice(0, fonts)}${section}\n\n${md.slice(fonts)}` : `${md.trimEnd()}\n\n${section}\n`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  mkdirSync(OUT_DIR, { recursive: true });
  const durations: Record<string, number> = {};
  for (const t of TRACKS) {
    const out = join(OUT_DIR, `${t.slug}.mp3`);
    if (existsSync(join(RAW_DIR, t.raw))) {
      prepare(t, out);
      console.log(`prepared ${t.slug}`);
    } else if (!existsSync(out)) throw new Error(`${t.raw} is not in assets/music/raw/ and ${t.slug}.mp3 was never prepared (see assets/music/SOURCES.md)`);
    durations[t.slug] = probe(out).duration;
  }
  const manifest = buildManifest(durations);
  writeFileSync(join(OUT_DIR, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  writeFileSync(CREDITS_JSON, `${JSON.stringify(creditsDoc(manifest), null, 2)}\n`);
  writeFileSync(CREDITS_MD, withMusicSection(readFileSync(CREDITS_MD, 'utf8'), creditsMarkdown(manifest)));
  console.log(`Music manifest written: ${manifest.tracks.length} tracks, ${manifest.tracks.reduce((s, t) => s + t.duration, 0).toFixed(0)} s.`);
}
