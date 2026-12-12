import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as v from 'valibot';
import { describe, expect, it } from 'vitest';
import { AtlasSchema, resolveFrameIndex, type AtlasDoc } from '../../src/render/atlasData';
import {
  BLOB_COUNT,
  BLOB_FULL,
  BLOB_MASKS,
  E,
  N,
  NE,
  S,
  W,
  allTileIds,
  autotile,
  blobIndex,
  bridgeTile,
  cellTiles,
  reduceBlob,
  roadMask,
  tallAt,
  tileFrames,
  type IndexedFamily,
  type TerrainView,
} from '../../src/render/tileset';
import { LAND, LAND_IDS, RES, THEATERS, type GameMap } from '../../src/sim/map/types';
import { loadMap } from '../../src/sim/map/load';
import { OUT_DIR, readMapContent } from '../../tools/compile-map';
import { cellAt, mapFromAscii } from '../helpers/mapFromAscii';

const ATLAS_FILE = fileURLToPath(new URL('../../public/assets/atlas.json', import.meta.url));
const atlas: AtlasDoc = v.parse(AtlasSchema, JSON.parse(readFileSync(ATLAS_FILE, 'utf8')));
const content = readMapContent();
const loadCompiled = (id: string): GameMap => loadMap(JSON.parse(readFileSync(`${OUT_DIR}${id}.json`, 'utf8')), content.terrain);

/** Every tile and tall sprite the autotiler picks exists in the atlas with the frame it asks for. */
function missingTiles(map: TerrainView): string[] {
  const missing: string[] = [];
  const plan = autotile(map, (ids) => ids.find((id) => id in atlas.sprites) ?? null);
  const check = (id: string, step: number): void => {
    const sp = atlas.sprites[id];
    if (!sp) missing.push(id);
    else {
      const i = resolveFrameIndex(sp, 'idle', 0, step);
      if (i < 0 || i >= sp.frames.length) missing.push(`${id}#${step}`);
    }
  };
  for (const c of plan.cells) {
    for (const t of [c.base, ...c.overlays]) {
      if (t.animated) for (let f = 0; f < 4; f++) check(t.id, f);
      else check(t.id, t.step);
    }
  }
  for (const t of plan.tall) {
    check(t.id, t.step);
    if (t.shadow) check(t.shadow, t.step);
  }
  return missing;
}

describe('blob masks', () => {
  it('reduces 256 neighbor masks to the 47 blob shapes, full last', () => {
    expect(BLOB_COUNT).toBe(47);
    expect(BLOB_MASKS[0]).toBe(0);
    expect(BLOB_MASKS[BLOB_FULL]).toBe(255);
    for (let m = 0; m < 256; m++) {
      const i = blobIndex(m);
      expect(i).toBeGreaterThanOrEqual(0);
      expect(i).toBeLessThan(47);
      expect(BLOB_MASKS[i]).toBe(reduceBlob(m));
    }
  });

  it('ignores a diagonal unless both cardinals beside it are set', () => {
    expect(reduceBlob(NE)).toBe(0);
    expect(reduceBlob(N | NE)).toBe(N);
    expect(reduceBlob(N | NE | E)).toBe(N | NE | E);
    expect(blobIndex(N | NE | S)).toBe(blobIndex(N | S));
  });

  it('every one of the 47 masks resolves to a frame in every blob family and theater', () => {
    for (const theater of THEATERS) {
      for (const family of ['shore', 'river', 'ford', 'sand', 'cliff', 'fringe'] as const) {
        for (let i = 0; i < BLOB_COUNT; i++) {
          const sp = atlas.sprites[`terrain.${theater}.${family}.${i}`];
          expect(sp, `${theater} ${family} ${i}`).toBeDefined();
          expect(sp!.frames.length).toBe(tileFrames(family));
          // The fringe for the full mask is empty on purpose (no water or beach nearby; never drawn).
          if (family !== 'fringe' || i !== BLOB_FULL) for (const f of sp!.frames) expect(f.w * f.h, `${theater} ${family} ${i}`).toBeGreaterThan(0);
        }
      }
    }
  });
});

describe('tile coverage', () => {
  it('the atlas holds every terrain tile of both theaters, with its frame count', () => {
    for (const theater of THEATERS) {
      for (const id of allTileIds(theater)) {
        const sp = atlas.sprites[id];
        expect(sp, id).toBeDefined();
        const family = id.split('.')[2] as IndexedFamily | 'bridge' | 'treeshadow';
        expect(sp!.frames.length, id).toBe(family === 'treeshadow' ? 1 : tileFrames(family));
        expect(sp!.sheet).toBe(`terrain_${theater}0`);
      }
    }
  });

  it('every land code gets a tile in both theaters', () => {
    // One map holding every land code the authoring format can place, plus ore, gems, a wall and trees.
    const picture = `
      . . , , = = ~ ~ r r
      . T . , = . ~ ~ f r
      . . . . # . b b r r
      ^ ^ . . = . b b . w
      ^ ^ . o o . * * C .
      . . . o o . * * . .`;
    for (const theater of THEATERS) {
      const map = mapFromAscii(picture, { extra: '[bridges]\nmid 4 2' });
      map.theater = theater;
      const seen = new Set<number>();
      for (let c = 0; c < map.w * map.h; c++) seen.add(map.land[c]!);
      for (const code of [LAND.clear, LAND.rough, LAND.road, LAND.ore, LAND.beach, LAND.water, LAND.rock, LAND.wall, LAND.river, LAND.ford, LAND.bridge]) {
        expect(seen.has(code), `${LAND_IDS[code]} in the test map`).toBe(true);
      }
      expect(missingTiles(map)).toEqual([]);
    }
  });
});

describe('autotiler', () => {
  it('is deterministic and pure', () => {
    const map = loadCompiled('dev-flat');
    const a = JSON.stringify(autotile(map));
    const b = JSON.stringify(autotile(map));
    expect(a).toBe(b);
  });

  it('picks variants by map seed, but transitions only by neighbors', () => {
    const map = loadCompiled('dev-flat');
    const first = autotile(map).cells.map((c) => c.base.id);
    map.seed = 999;
    const second = autotile(map).cells.map((c) => c.base.id);
    expect(second).not.toEqual(first);
    const transitions = (ids: string[]): string[] => ids.filter((id) => /\.(shore|river|ford|sand|cliff|road)\./.test(id));
    expect(transitions(second)).toEqual(transitions(first));
  });

  it('reads masks and pieces from the dev map', () => {
    const map = loadCompiled('dev-flat');
    // Lake interior is open water, its north west corner a shore piece, the beach ring sand.
    expect(cellTiles(map, 24, 4).base.id).toMatch(/^terrain\.temperate\.water\.[0-3]$/);
    expect(cellTiles(map, 24, 4).base.animated).toBe(true);
    expect(cellTiles(map, 21, 2).base.id).toBe(`terrain.temperate.shore.${blobIndex(E | S | 8)}`);
    // The east-west road, its junction with the north spur at (5, 16), and the bridge deck.
    expect(roadMask(map, 3, 16)).toBe(2 | 8);
    expect(roadMask(map, 5, 16)).toBe(1 | 2 | 8);
    expect(cellTiles(map, 5, 16).base.id).toBe('terrain.temperate.road.11');
    expect(bridgeTile(map, 15, 16)).toEqual({ orientation: 'h', piece: 'single', state: 'intact' });
    expect(cellTiles(map, 15, 16).base.id).toBe(`terrain.temperate.river.${blobIndex(N | S)}`);
    // Ore and gem overlays by stage.
    const ore = cellTiles(map, 4, 4).overlays.find((o) => o.id.includes('.ore.'));
    expect(ore?.id).toBe(`terrain.temperate.ore.${map.resStage[cellAt(map, 4, 4)]}`);
    expect(map.resType[cellAt(map, 17, 8)]).toBe(RES.gems);
    expect(cellTiles(map, 17, 8).overlays.some((o) => /\.gems\.[0-2]$/.test(o.id))).toBe(true);
    // Trees from map objects, walls with their connection mask.
    expect(tallAt(map, 11, 3)[0]?.kind).toBe('tree');
    expect(tallAt(map, 23, 22)[0]).toMatchObject({ kind: 'wall', id: 'shared.sandbag.body', step: 2 | 8 });
    const resolved = tallAt(map, 23, 22, (ids) => ids.find((id) => id in atlas.sprites) ?? null)[0];
    expect(resolved?.id).toBe('concord.sandbag.body');
  });

  it('shows bridge damage and a fallen deck', () => {
    const map = loadCompiled('dev-flat');
    const bridge = map.bridges[0]!;
    bridge.hp = 400;
    expect(bridgeTile(map, 15, 16)?.state).toBe('damaged');
    bridge.hp = 0;
    map.land[cellAt(map, 15, 16)] = LAND.river;
    map.baseLand[cellAt(map, 15, 16)] = LAND.river;
    expect(bridgeTile(map, 15, 16)?.state).toBe('destroyed');
    expect(cellTiles(map, 15, 16).base.id).toBe(`terrain.temperate.river.${blobIndex(N | S)}`);
    expect(missingTiles(map)).toEqual([]);
  });

  it('runs headless on an ASCII map', () => {
    const map = mapFromAscii(`
      . . . .
      . ~ ~ .
      . ~ ~ .
      . . . .`);
    const plan = autotile(map);
    // The top-left water cell has water east, south and south east.
    expect(plan.cells[cellAt(map, 1, 1)]!.base.id).toBe(`terrain.temperate.shore.${blobIndex(E | S | 8)}`);
    // Grass next to water carries the sand fringe; grass far from it does not.
    expect(plan.cells[cellAt(map, 0, 1)]!.overlays.some((o) => o.id.includes('.fringe.'))).toBe(true);
    expect(plan.cells[cellAt(map, 1, 0)]!.overlays.some((o) => o.id.includes('.fringe.'))).toBe(true);
    expect(blobIndex(W | S)).not.toBe(BLOB_FULL);
  });

  it('the dev maps render with no missing tile in both theaters', () => {
    const flat = loadCompiled('dev-flat');
    const snow = loadCompiled('dev-snow');
    expect(flat.theater).toBe('temperate');
    expect(snow.theater).toBe('snow');
    expect(missingTiles(flat)).toEqual([]);
    expect(missingTiles(snow)).toEqual([]);
    expect(autotile(snow).cells.every((c) => c.base.id.startsWith('terrain.snow.'))).toBe(true);
  });
});
