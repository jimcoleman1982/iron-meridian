import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { clearAssetUrlCache, resolveMapUrl } from '../../src/game/assetUrls';
import { buildMapManifest, contentHash } from '../../tools/map-manifest';

const dirs: string[] = [];
function tempMaps(): string {
  const dir = mkdtempSync(join(tmpdir(), 'im-maps-'));
  dirs.push(dir);
  writeFileSync(join(dir, 'alpha.json'), '{"id":"alpha"}\n');
  writeFileSync(join(dir, 'twin-rivers.json'), '{"id":"twin-rivers"}\n');
  writeFileSync(join(dir, '.gitkeep'), '');
  return dir;
}

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  clearAssetUrlCache();
});

describe('map-manifest', () => {
  it('copies each map to a content-hashed name and writes the manifest', () => {
    const dir = tempMaps();
    const m = buildMapManifest(dir);
    const hash = contentHash(Buffer.from('{"id":"alpha"}\n'));
    expect(m.maps.alpha).toBe(`assets/maps/alpha.${hash}.json`);
    expect(Object.keys(m.maps)).toEqual(['alpha', 'twin-rivers']);
    expect(readFileSync(join(dir, `alpha.${hash}.json`), 'utf8')).toBe('{"id":"alpha"}\n');
    expect(JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'))).toEqual(m);
  });

  it('changes the name when a map changes, drops stale copies, and is stable on a rerun', () => {
    const dir = tempMaps();
    const first = buildMapManifest(dir);
    expect(buildMapManifest(dir)).toEqual(first);
    writeFileSync(join(dir, 'alpha.json'), '{"id":"alpha","edited":true}\n');
    const second = buildMapManifest(dir);
    expect(second.maps.alpha).not.toBe(first.maps.alpha);
    expect(second.maps['twin-rivers']).toBe(first.maps['twin-rivers']);
    expect(existsSync(join(dir, first.maps.alpha!.replace('assets/maps/', '')))).toBe(false);
    expect(readdirSync(dir).filter((f) => /^alpha\.[0-9a-f]+\.json$/.test(f)).length).toBe(1);
  });

  it('refuses a map that is not JSON', () => {
    const dir = tempMaps();
    writeFileSync(join(dir, 'broken.json'), '{nope');
    expect(() => buildMapManifest(dir)).toThrow();
  });
});

describe('resolveMapUrl', () => {
  const manifest = { version: 1, maps: { 'dev-flat': 'assets/maps/dev-flat.0123456789.json' } };
  const ok = (body: unknown): Promise<Response> => Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));

  it('returns the hashed path from the manifest, fetched once with no-cache', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const fetcher = (url: string, init?: RequestInit): Promise<Response> => {
      calls.push({ url, init });
      return ok(manifest);
    };
    expect(await resolveMapUrl('dev-flat', '/', fetcher)).toBe('/assets/maps/dev-flat.0123456789.json');
    expect(await resolveMapUrl('other', '/', fetcher)).toBe('/assets/maps/other.json');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('/assets/maps/manifest.json');
    expect(calls[0]!.init?.cache).toBe('no-cache');
  });

  it('falls back to the plain path without a manifest (dev server) or on a bad one', async () => {
    expect(await resolveMapUrl('dev-flat', '/game', () => Promise.resolve(new Response('', { status: 404 })))).toBe('/game/assets/maps/dev-flat.json');
    clearAssetUrlCache();
    expect(await resolveMapUrl('dev-flat', '/', () => ok({ version: 9 }))).toBe('/assets/maps/dev-flat.json');
    clearAssetUrlCache();
    expect(await resolveMapUrl('dev-flat', '/', () => Promise.reject(new Error('offline')))).toBe('/assets/maps/dev-flat.json');
  });
});
