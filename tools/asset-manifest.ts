/**
 * Content-hashes the sprite atlas and its sheets (card 109), the same way
 * tools/map-manifest.ts hashes maps (card 108). `/assets/*` is cached as
 * immutable, so `public/assets/atlas.json` is copied to
 * `atlas.<hash>.json` and every sheet the atlas names,
 * `sheets/<id>.png`, to `sheets/<id>.<hash>.png` (first 10 hex digits of
 * the SHA-256 of the bytes). Stale hashed copies are removed and
 * `public/assets/manifest.json` maps each plain path to its hashed one.
 * netlify.toml serves that manifest with no-cache. The hashed copies and
 * the manifest are build output (gitignored); the game finds them through
 * `resolveAssetUrl` in src/game/assetUrls.ts.
 *
 * Card 703: the music under `public/audio/music/` (a sibling of the assets
 * folder) is hashed into the same manifest: its `manifest.json` and every
 * track it lists, as `audio/music/<name>.<hash>.<ext>`. netlify.toml
 * caches `/audio/*` as immutable, so a retouched track gets a new name.
 *
 * Run: npm run assets:manifest (also part of npm run prebuild)
 */
import { copyFileSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as v from 'valibot';
import { MusicManifestSchema } from '../src/audio/musicManifest';
import { AssetManifestSchema, type AssetManifest } from '../src/game/assetUrls';
import { AtlasSchema } from '../src/render/atlasData';
import { contentHash } from './map-manifest';

export const ASSETS_DIR = fileURLToPath(new URL('../public/assets/', import.meta.url));
export const ASSET_MANIFEST_FILE = 'manifest.json';
const HASHED_ATLAS = /^atlas\.[0-9a-f]{8,}\.json$/;
const HASHED_SHEET = /^[a-z][a-z0-9_]*\.[0-9a-f]{8,}\.png$/;
const HASHED_MUSIC = /^(manifest|[a-z0-9][a-z0-9-]*)\.[0-9a-f]{8,}\.(json|mp3)$/;

function hashedName(plain: string, bytes: Buffer): string {
  const dot = plain.lastIndexOf('.');
  return `${plain.slice(0, dot)}.${contentHash(bytes)}${plain.slice(dot)}`;
}

/**
 * Hashes the music manifest and every track it lists in `musicDir`, adding
 * them to `files` keyed `audio/music/<file>`, and drops stale copies.
 */
function hashMusic(musicDir: string, files: Record<string, string>): void {
  const manifestFile = join(musicDir, 'manifest.json');
  if (!existsSync(manifestFile)) return;
  const bytes = readFileSync(manifestFile);
  const music = v.parse(MusicManifestSchema, JSON.parse(bytes.toString('utf8')));
  const keep = new Set<string>();
  const add = (name: string, data: Buffer): void => {
    const hashed = hashedName(name, data);
    copyFileSync(join(musicDir, name), join(musicDir, hashed));
    keep.add(hashed);
    files[`audio/music/${name}`] = `audio/music/${hashed}`;
  };
  add('manifest.json', bytes);
  for (const t of [...music.tracks].sort((a, b) => (a.file < b.file ? -1 : 1))) {
    const name = t.file.slice('audio/music/'.length);
    if (!files[`audio/music/${name}`]) add(name, readFileSync(join(musicDir, name)));
  }
  for (const f of readdirSync(musicDir)) if (HASHED_MUSIC.test(f) && !keep.has(f)) rmSync(join(musicDir, f));
}

/**
 * Writes hashed copies of the atlas and its sheets into `dir` (and of the
 * music in `musicDir`, by default `../audio/music` beside it) and the
 * manifest; returns the manifest.
 */
export function buildAssetManifest(dir: string = ASSETS_DIR, musicDir: string = join(dir, '..', 'audio', 'music')): AssetManifest {
  const atlasBytes = readFileSync(join(dir, 'atlas.json'));
  const atlas = v.parse(AtlasSchema, JSON.parse(atlasBytes.toString('utf8'))); // refuse to publish a broken atlas
  const files: Record<string, string> = {};
  const keepAtlas = hashedName('atlas.json', atlasBytes);
  copyFileSync(join(dir, 'atlas.json'), join(dir, keepAtlas));
  files['atlas.json'] = `assets/${keepAtlas}`;

  const keepSheets = new Set<string>();
  for (const sheet of [...atlas.sheets].sort((a, b) => (a.file < b.file ? -1 : 1))) {
    const bytes = readFileSync(join(dir, sheet.file));
    const hashed = hashedName(sheet.file, bytes);
    copyFileSync(join(dir, sheet.file), join(dir, hashed));
    keepSheets.add(hashed.slice('sheets/'.length));
    files[sheet.file] = `assets/${hashed}`;
  }

  for (const f of readdirSync(dir)) if (HASHED_ATLAS.test(f) && f !== keepAtlas) rmSync(join(dir, f));
  for (const f of readdirSync(join(dir, 'sheets'))) if (HASHED_SHEET.test(f) && !keepSheets.has(f)) rmSync(join(dir, 'sheets', f));
  hashMusic(musicDir, files);

  const manifest = v.parse(AssetManifestSchema, { version: 1, files });
  writeFileSync(join(dir, ASSET_MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const m = buildAssetManifest();
  console.log(`Asset manifest written: ${Object.keys(m.files).length} file(s), atlas -> ${m.files['atlas.json']}.`);
}
