import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { clearAssetUrlCache, resolveAssetUrl } from '../../src/game/assetUrls';
import { SpriteAtlas } from '../../src/render/atlas';
import { buildAssetManifest } from '../../tools/asset-manifest';
import { contentHash } from '../../tools/map-manifest';

const KEYS = Array.from({ length: 16 }, (_, i) => `#${(64 + 12 * i).toString(16).padStart(2, '0')}${(4 * i).toString(16).padStart(2, '0')}${(64 + 12 * i).toString(16).padStart(2, '0')}`.toUpperCase());

function atlasDoc(sheets: string[]): unknown {
  return {
    version: 1,
    cell: 24,
    palette: 'assets/palette/palette.json',
    remapKey: { start: 16, length: 16, keyColors: KEYS },
    sheets: sheets.map((id) => ({ id, file: `sheets/${id}.png`, w: 1, h: 1, remappable: false })),
    sprites: Object.fromEntries(sheets.map((id) => [`terrain.${id}.tile`, { sheet: id, canvas: [1, 1], pivot: [0, 0], anims: { idle: { start: 0, length: 1, fps: 0 } }, frames: [{ x: 0, y: 0, w: 1, h: 1, ox: 0, oy: 0 }] }])),
  };
}

const dirs: string[] = [];
function tempAssets(): string {
  const dir = mkdtempSync(join(tmpdir(), 'im-assets-'));
  dirs.push(dir);
  mkdirSync(join(dir, 'sheets'));
  writeFileSync(join(dir, 'atlas.json'), JSON.stringify(atlasDoc(['alpha0', 'beta0'])));
  writeFileSync(join(dir, 'sheets', 'alpha0.png'), 'alpha bytes');
  writeFileSync(join(dir, 'sheets', 'beta0.png'), 'beta bytes');
  return dir;
}

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  clearAssetUrlCache();
});

describe('asset-manifest', () => {
  it('copies the atlas and each sheet to content-hashed names and lists them', () => {
    const dir = tempAssets();
    const m = buildAssetManifest(dir);
    const atlasHash = contentHash(readFileSync(join(dir, 'atlas.json')));
    expect(m.files['atlas.json']).toBe(`assets/atlas.${atlasHash}.json`);
    expect(m.files['sheets/alpha0.png']).toBe(`assets/sheets/alpha0.${contentHash(Buffer.from('alpha bytes'))}.png`);
    expect(readFileSync(join(dir, `atlas.${atlasHash}.json`), 'utf8')).toBe(readFileSync(join(dir, 'atlas.json'), 'utf8'));
    expect(JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'))).toEqual(m);
  });

  it('renames only what changed, drops stale copies, and is stable on a rerun', () => {
    const dir = tempAssets();
    const first = buildAssetManifest(dir);
    expect(buildAssetManifest(dir)).toEqual(first);
    writeFileSync(join(dir, 'sheets', 'beta0.png'), 'beta bytes, redrawn');
    const second = buildAssetManifest(dir);
    expect(second.files['sheets/beta0.png']).not.toBe(first.files['sheets/beta0.png']);
    expect(second.files['sheets/alpha0.png']).toBe(first.files['sheets/alpha0.png']);
    expect(existsSync(join(dir, first.files['sheets/beta0.png']!.replace('assets/', '')))).toBe(false);
    expect(readdirSync(join(dir, 'sheets')).filter((f) => /^beta0\.[0-9a-f]+\.png$/.test(f))).toHaveLength(1);
  });

  it('refuses an atlas that does not validate', () => {
    const dir = tempAssets();
    writeFileSync(join(dir, 'atlas.json'), '{"version":2}');
    expect(() => buildAssetManifest(dir)).toThrow();
  });
});

describe('resolveAssetUrl and SpriteAtlas.load', () => {
  const manifest = {
    version: 1,
    files: { 'atlas.json': 'assets/atlas.0123456789.json', 'sheets/alpha0.png': 'assets/sheets/alpha0.abcdef0123.png', 'sheets/beta0.png': 'assets/sheets/beta0.abcdef0124.png' },
  };

  it('resolves through the manifest, fetched once with no-cache, and falls back to the plain path', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const fetcher = (url: string, init?: RequestInit): Promise<Response> => {
      calls.push({ url, init });
      return Promise.resolve(new Response(JSON.stringify(manifest), { status: 200 }));
    };
    expect(await resolveAssetUrl('atlas.json', '/', fetcher)).toBe('/assets/atlas.0123456789.json');
    expect(await resolveAssetUrl('sheets/other0.png', '/', fetcher)).toBe('/assets/sheets/other0.png');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('/assets/manifest.json');
    expect(calls[0]!.init?.cache).toBe('no-cache');
    clearAssetUrlCache();
    expect(await resolveAssetUrl('atlas.json', '/game/', () => Promise.resolve(new Response('', { status: 404 })))).toBe('/game/assets/atlas.json');
  });

  it('loads the atlas and only the wanted sheets through their hashed names', async () => {
    const urls: string[] = [];
    const fetcher = ((url: string) => {
      urls.push(url);
      if (url === '/assets/manifest.json') return Promise.resolve(new Response(JSON.stringify(manifest)));
      if (url === '/assets/atlas.0123456789.json') return Promise.resolve(new Response(JSON.stringify(atlasDoc(['alpha0', 'beta0']))));
      if (url.endsWith('.png')) return Promise.resolve(new Response('png'));
      return Promise.resolve(new Response('', { status: 404 }));
    }) as typeof fetch;
    const decode = (): Promise<ImageBitmap> => Promise.resolve({ width: 1, height: 1, close() {} } as ImageBitmap);
    const atlas = await SpriteAtlas.load('/', { fetcher, decode, sheets: (s) => s.id === 'alpha0' });
    expect(urls).toEqual(['/assets/manifest.json', '/assets/atlas.0123456789.json', '/assets/sheets/alpha0.abcdef0123.png']);
    expect(atlas.has('terrain.alpha0.tile')).toBe(true);
    expect(atlas.has('terrain.beta0.tile')).toBe(false);
  });
});
