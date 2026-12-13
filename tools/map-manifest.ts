/**
 * Content-hashes the compiled maps (card 108). `/assets/*` is cached as
 * immutable, so every compiled map `public/assets/maps/<id>.json` is copied
 * to `<id>.<hash>.json` (first 10 hex digits of its SHA-256), stale hashed
 * copies are removed, and `public/assets/maps/manifest.json` maps id to the
 * hashed path. netlify.toml serves the manifest itself with no-cache. The
 * hashed copies and the manifest are build output (gitignored); the game
 * finds maps through `resolveMapUrl` in src/game/assetUrls.ts.
 *
 * Map previews (card 1301) get the same treatment: each
 * `previews/<id>.png` (written by tools/map-preview.ts) is copied to
 * `previews/<id>.<hash>.png` and listed under `previews` in the manifest,
 * found through `resolveMapPreviewUrl`.
 *
 * Run: npm run maps:manifest (also part of npm run prebuild)
 */
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as v from 'valibot';
import { MapManifestSchema, type MapManifest } from '../src/game/assetUrls';

export const MAPS_DIR = fileURLToPath(new URL('../public/assets/maps/', import.meta.url));
export const MANIFEST_FILE = 'manifest.json';
const HASH_LENGTH = 10;
const PLAIN = /^([a-z0-9][a-z0-9-]*)\.json$/;
const HASHED = /^[a-z0-9][a-z0-9-]*\.[0-9a-f]{8,}\.json$/;
export const PREVIEWS_SUBDIR = 'previews';
const PLAIN_PNG = /^([a-z0-9][a-z0-9-]*)\.png$/;
const HASHED_PNG = /^[a-z0-9][a-z0-9-]*\.[0-9a-f]{8,}\.png$/;

export function contentHash(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex').slice(0, HASH_LENGTH);
}

/** Writes hashed copies and the manifest into `dir`; returns the manifest. */
export function buildMapManifest(dir: string = MAPS_DIR): MapManifest {
  const files = readdirSync(dir).sort();
  const maps: Record<string, string> = {};
  const keep = new Set<string>();
  for (const f of files) {
    const m = PLAIN.exec(f);
    if (!m || f === MANIFEST_FILE || HASHED.test(f)) continue;
    const id = m[1]!;
    const bytes = readFileSync(join(dir, f));
    JSON.parse(bytes.toString('utf8')); // refuse to publish a broken map
    const hashed = `${id}.${contentHash(bytes)}.json`;
    copyFileSync(join(dir, f), join(dir, hashed));
    keep.add(hashed);
    maps[id] = `assets/maps/${hashed}`;
  }
  for (const f of files) if (HASHED.test(f) && !keep.has(f)) rmSync(join(dir, f));

  const previews: Record<string, string> = {};
  const previewDir = join(dir, PREVIEWS_SUBDIR);
  if (existsSync(previewDir)) {
    const pngs = readdirSync(previewDir).sort();
    const keepPng = new Set<string>();
    for (const f of pngs) {
      const m = PLAIN_PNG.exec(f);
      if (!m || HASHED_PNG.test(f)) continue;
      const id = m[1]!;
      const hashed = `${id}.${contentHash(readFileSync(join(previewDir, f)))}.png`;
      copyFileSync(join(previewDir, f), join(previewDir, hashed));
      keepPng.add(hashed);
      previews[id] = `assets/maps/${PREVIEWS_SUBDIR}/${hashed}`;
    }
    for (const f of pngs) if (HASHED_PNG.test(f) && !keepPng.has(f)) rmSync(join(previewDir, f));
  }
  const manifest = v.parse(MapManifestSchema, { version: 1, maps, previews });
  writeFileSync(join(dir, MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const m = buildMapManifest();
  console.log(`Map manifest written: ${Object.entries(m.maps).map(([id, p]) => `${id} -> ${p}`).join(', ') || 'no maps'}.`);
}
