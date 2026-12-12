import { describe, expect, it } from 'vitest';
import { CELL_PX } from '../../src/core/fixed';
import { clearAssetUrlCache } from '../../src/game/assetUrls';
import { mapSourceFromQuery, mapUrlFromQuery } from '../../src/game/session';
import { LAND_COLORS, buildPlaceholderTileset, darker, displayLand, dotCount } from '../../src/render/placeholderTiles';
import { LAND, LAND_COUNT, LAND_IDS, MAX_STAGE } from '../../src/sim/map/types';

const img = buildPlaceholderTileset();
const rgbAt = (x: number, y: number): number => {
  const i = (y * img.width + x) * 4;
  return (img.pixels[i]! << 16) | (img.pixels[i + 1]! << 8) | img.pixels[i + 2]!;
};
const alphaAt = (x: number, y: number): number => img.pixels[(y * img.width + x) * 4 + 3]!;

describe('placeholder tileset', () => {
  it('has a 24 x 24 tile for every land code with a darker 1 px edge', () => {
    expect(img.land).toHaveLength(LAND_COUNT);
    for (let code = 0; code < LAND_COUNT; code++) {
      const f = img.land[code]!;
      const fill = LAND_COLORS[LAND_IDS[code]!];
      expect([f.w, f.h]).toEqual([CELL_PX, CELL_PX]);
      expect(rgbAt(f.x + 12, f.y + 12)).toBe(fill);
      expect(rgbAt(f.x + 1, f.y + 1)).toBe(fill);
      expect(rgbAt(f.x, f.y + 5)).toBe(darker(fill));
      expect(rgbAt(f.x + 23, f.y + 23)).toBe(darker(fill));
      expect(alphaAt(f.x + 12, f.y + 12)).toBe(255);
    }
    expect(new Set(Object.values(LAND_COLORS)).size).toBe(LAND_COUNT);
  });

  it('has one ore overlay per ore stage and one gem overlay per gem stage, dots growing', () => {
    expect(img.ore).toHaveLength(MAX_STAGE.ore + 1);
    expect(img.gems).toHaveLength(MAX_STAGE.gems + 1);
    const opaque = (f: { x: number; y: number; w: number; h: number }): number => {
      let n = 0;
      for (let y = 0; y < f.h; y++) for (let x = 0; x < f.w; x++) if (alphaAt(f.x + x, f.y + y) === 255) n++;
      return n;
    };
    for (const frames of [img.ore, img.gems]) {
      let last = 0;
      for (const f of frames) {
        const n = opaque(f);
        expect(n).toBeGreaterThan(last);
        expect(n).toBeLessThan(CELL_PX * CELL_PX);
        last = n;
      }
    }
    expect(dotCount('ore', 0)).toBe(1);
    expect(dotCount('gems', MAX_STAGE.gems)).toBe(12);
  });

  it('frames never overlap and fit inside the atlas', () => {
    const all = [...img.land, ...img.ore, ...img.gems];
    const keys = new Set(all.map((f) => `${f.x},${f.y}`));
    expect(keys.size).toBe(all.length);
    for (const f of all) {
      expect(f.x + f.w).toBeLessThanOrEqual(img.width);
      expect(f.y + f.h).toBeLessThanOrEqual(img.height);
    }
  });

  it('draws ore cells with the ground under them', () => {
    expect(displayLand(LAND.ore, LAND.clear)).toBe(LAND.clear);
    expect(displayLand(LAND.water, LAND.water)).toBe(LAND.water);
  });
});

describe('session map URL', () => {
  const noManifest = (): Promise<Response> => Promise.resolve(new Response('', { status: 404 }));
  const withManifest = (): Promise<Response> =>
    Promise.resolve(new Response(JSON.stringify({ version: 1, maps: { 'dev-flat': 'assets/maps/dev-flat.0123456789.json' } })));

  it('defaults to the dev map and accepts ids and relative json paths only', async () => {
    clearAssetUrlCache();
    expect(await mapUrlFromQuery('', '/', noManifest)).toBe('/assets/maps/dev-flat.json');
    expect(await mapUrlFromQuery('?map=river-crossing', '/', noManifest)).toBe('/assets/maps/river-crossing.json');
    expect(await mapUrlFromQuery('?map=assets/maps/test.json', '/', noManifest)).toBe('/assets/maps/test.json');
    expect(await mapUrlFromQuery('?map=https://evil.example/x.json', '/', noManifest)).toBe('/assets/maps/dev-flat.json');
    expect(await mapUrlFromQuery('?map=../secret.json', '/', noManifest)).toBe('/assets/maps/dev-flat.json');
    expect(mapSourceFromQuery('?map=../secret.json')).toEqual({ kind: 'id', id: 'dev-flat' });
  });

  it('loads the content-hashed map file named by the manifest', async () => {
    clearAssetUrlCache();
    expect(await mapUrlFromQuery('', '/', withManifest)).toBe('/assets/maps/dev-flat.0123456789.json');
    expect(await mapUrlFromQuery('?map=other', '/', withManifest)).toBe('/assets/maps/other.json');
    clearAssetUrlCache();
  });
});
