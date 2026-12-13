/**
 * Content-hashed asset URLs. `/assets/*` is cached as immutable on Netlify,
 * so files that change without a new name would be served stale. At build
 * time tools/map-manifest.ts copies each compiled map to
 * `assets/maps/<id>.<hash>.json` and writes `assets/maps/manifest.json`
 * (served no-cache) mapping id to hashed path. `resolveMapUrl` reads that
 * manifest once and falls back to the plain `assets/maps/<id>.json` when
 * there is no manifest (the dev server) or the id is not in it.
 *
 * Map previews for the skirmish setup screen (card 1301) ride in the same
 * manifest under `previews`: `assets/maps/previews/<id>.<hash>.png`, found
 * through `resolveMapPreviewUrl`.
 *
 * Card 109 does the same for the sprite atlas: tools/asset-manifest.ts
 * copies `assets/atlas.json` and each `assets/sheets/<id>.png` to hashed
 * names and writes `assets/manifest.json` (also no-cache) keyed by the
 * plain path under `assets/`. `resolveAssetUrl` reads it the same way.
 *
 * Card 703 adds the music: `audio/music/manifest.json` and each
 * `audio/music/<slug>.mp3` get hashed copies in the same manifest, keyed
 * by their path from the site root (they live outside `assets/`).
 */
import * as v from 'valibot';

export const MAP_MANIFEST_PATH = 'assets/maps/manifest.json';

export const MapManifestSchema = v.strictObject({
  version: v.literal(1),
  maps: v.record(v.pipe(v.string(), v.regex(/^[a-z0-9][a-z0-9-]*$/)), v.pipe(v.string(), v.regex(/^assets\/maps\/[a-z0-9][a-z0-9-]*\.[0-9a-f]{8,}\.json$/))),
  previews: v.optional(
    v.record(v.pipe(v.string(), v.regex(/^[a-z0-9][a-z0-9-]*$/)), v.pipe(v.string(), v.regex(/^assets\/maps\/previews\/[a-z0-9][a-z0-9-]*\.[0-9a-f]{8,}\.png$/))),
    () => ({}),
  ),
});
export type MapManifest = v.InferOutput<typeof MapManifestSchema>;

export const ASSET_MANIFEST_PATH = 'assets/manifest.json';

/** Plain paths that get hashed copies: the atlas and its sheets (under `assets/`), the music and its manifest (from the root). */
export const HASHED_ASSET = /^(atlas\.json|sheets\/[a-z][a-z0-9_]*\.png|audio\/music\/(manifest\.json|[a-z0-9][a-z0-9-]*\.mp3))$/;

export const AssetManifestSchema = v.strictObject({
  version: v.literal(1),
  files: v.record(
    v.pipe(v.string(), v.regex(HASHED_ASSET)),
    v.pipe(v.string(), v.regex(/^(assets\/(atlas\.[0-9a-f]{8,}\.json|sheets\/[a-z][a-z0-9_]*\.[0-9a-f]{8,}\.png)|audio\/music\/(manifest|[a-z0-9][a-z0-9-]*)\.[0-9a-f]{8,}\.(json|mp3))$/)),
  ),
});
export type AssetManifest = v.InferOutput<typeof AssetManifestSchema>;

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

const manifests = new Map<string, Promise<MapManifest | null>>();
const assetManifests = new Map<string, Promise<AssetManifest | null>>();

function rootOf(base: string): string {
  return base.endsWith('/') ? base : `${base}/`;
}

async function fetchManifest(root: string, fetcher: Fetcher): Promise<MapManifest | null> {
  try {
    const res = await fetcher(`${root}${MAP_MANIFEST_PATH}`, { cache: 'no-cache' });
    if (!res.ok) return null;
    const parsed = v.safeParse(MapManifestSchema, await res.json());
    return parsed.success ? parsed.output : null;
  } catch {
    return null;
  }
}

/** URL of a map by id, relative to the site base, hashed when the manifest has it. */
export async function resolveMapUrl(id: string, base = '/', fetcher: Fetcher = (u, i) => fetch(u, i)): Promise<string> {
  const root = rootOf(base);
  let pending = manifests.get(root);
  if (!pending) {
    pending = fetchManifest(root, fetcher);
    manifests.set(root, pending);
  }
  const manifest = await pending;
  const hashed = manifest?.maps[id];
  return hashed ? `${root}${hashed}` : `${root}assets/maps/${id}.json`;
}

/** URL of a map's setup screen preview PNG (2 px per cell), hashed when the manifest lists it. */
export async function resolveMapPreviewUrl(id: string, base = '/', fetcher: Fetcher = (u, i) => fetch(u, i)): Promise<string> {
  const root = rootOf(base);
  let pending = manifests.get(root);
  if (!pending) {
    pending = fetchManifest(root, fetcher);
    manifests.set(root, pending);
  }
  const manifest = await pending;
  const hashed = manifest?.previews[id];
  return hashed ? `${root}${hashed}` : `${root}assets/maps/previews/${id}.png`;
}

async function fetchAssetManifest(root: string, fetcher: Fetcher): Promise<AssetManifest | null> {
  try {
    const res = await fetcher(`${root}${ASSET_MANIFEST_PATH}`, { cache: 'no-cache' });
    if (!res.ok) return null;
    const parsed = v.safeParse(AssetManifestSchema, await res.json());
    return parsed.success ? parsed.output : null;
  } catch {
    return null;
  }
}

/**
 * URL of an asset by its plain path under `assets/` (such as `atlas.json`
 * or `sheets/terrain_snow0.png`), or from the root for audio (such as
 * `audio/music/countdown.mp3`), hashed when the asset manifest lists it,
 * else the plain path (dev server, or a file the build did not hash).
 */
export async function resolveAssetUrl(path: string, base = '/', fetcher: Fetcher = (u, i) => fetch(u, i)): Promise<string> {
  const root = rootOf(base);
  let pending = assetManifests.get(root);
  if (!pending) {
    pending = fetchAssetManifest(root, fetcher);
    assetManifests.set(root, pending);
  }
  const manifest = await pending;
  const hashed = manifest?.files[path];
  if (hashed) return `${root}${hashed}`;
  return path.startsWith('audio/') ? `${root}${path}` : `${root}assets/${path}`;
}

/** Forgets cached manifests (tests, or after a hot reload). */
export function clearAssetUrlCache(): void {
  manifests.clear();
  assetManifests.clear();
}
