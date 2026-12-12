/**
 * Content-hashed asset URLs. `/assets/*` is cached as immutable on Netlify,
 * so files that change without a new name would be served stale. At build
 * time tools/map-manifest.ts copies each compiled map to
 * `assets/maps/<id>.<hash>.json` and writes `assets/maps/manifest.json`
 * (served no-cache) mapping id to hashed path. `resolveMapUrl` reads that
 * manifest once and falls back to the plain `assets/maps/<id>.json` when
 * there is no manifest (the dev server) or the id is not in it.
 */
import * as v from 'valibot';

export const MAP_MANIFEST_PATH = 'assets/maps/manifest.json';

export const MapManifestSchema = v.strictObject({
  version: v.literal(1),
  maps: v.record(v.pipe(v.string(), v.regex(/^[a-z0-9][a-z0-9-]*$/)), v.pipe(v.string(), v.regex(/^assets\/maps\/[a-z0-9][a-z0-9-]*\.[0-9a-f]{8,}\.json$/))),
});
export type MapManifest = v.InferOutput<typeof MapManifestSchema>;

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

const manifests = new Map<string, Promise<MapManifest | null>>();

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

/** Forgets cached manifests (tests, or after a hot reload). */
export function clearAssetUrlCache(): void {
  manifests.clear();
}
