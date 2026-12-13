/**
 * The five v1 skirmish maps (card 1301): every map compiles to the committed
 * JSON, every start reaches every other start, resources are fair, starts
 * sit on open ground, and every map has a mine per start, a central gem
 * patch and a setup screen preview.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { checkStartsReachable, oreReport } from '../../src/sim/map/analyze';
import { loadMap } from '../../src/sim/map/load';
import { GROUND_LOCOMOTORS, LAND, LOCO, MAP_LOCOMOTORS, RES, type GameMap } from '../../src/sim/map/types';
import { zoneOf } from '../../src/sim/map/zones';
import { MAPS_DIR, OUT_DIR, compileMapText, formatMapJson, readMapContent } from '../../tools/compile-map';
import { PREVIEWS_DIR, PREVIEW_PX_PER_CELL, compiledMapIds } from '../../tools/map-preview';

const content = readMapContent();

const V1_MAPS = [
  { id: 'twin-rivers', size: 64, players: { min: 2, max: 2 }, theater: 'temperate', naval: false, symmetry: 'point' },
  { id: 'long-valley', size: 96, players: { min: 2, max: 2 }, theater: 'temperate', naval: false, symmetry: 'point' },
  { id: 'inland-sea', size: 96, players: { min: 2, max: 2 }, theater: 'temperate', naval: true, symmetry: 'mirror-x' },
  { id: 'four-corners-crossing', size: 96, players: { min: 2, max: 4 }, theater: 'temperate', naval: false, symmetry: 'mirror-xy' },
  { id: 'frostline', size: 80, players: { min: 2, max: 2 }, theater: 'snow', naval: false, symmetry: 'mirror-x' },
] as const;

const source = (id: string): string => readFileSync(`${MAPS_DIR}${id}.map.txt`, 'utf8');
const load = (id: string): GameMap => loadMap(JSON.parse(readFileSync(`${OUT_DIR}${id}.json`, 'utf8')), content.terrain);

describe.each(V1_MAPS)('$id', (spec) => {
  const map = load(spec.id);

  it('the committed JSON matches a fresh compile of the source, with the planned shape', () => {
    const compiled = compileMapText(source(spec.id), `${spec.id}.map.txt`, content);
    expect(formatMapJson(compiled.json)).toBe(readFileSync(`${OUT_DIR}${spec.id}.json`, 'utf8'));
    expect(source(spec.id)).toMatch(new RegExp(`^# symmetry: ${spec.symmetry}$`, 'm'));
    expect([map.w, map.h]).toEqual([spec.size, spec.size]);
    expect(map.players).toEqual(spec.players);
    expect(map.theater).toBe(spec.theater);
    expect(map.rules.naval).toBe(spec.naval);
    expect(map.starts).toHaveLength(spec.players.max);
  });

  it('every pair of starts reaches each other by every ground locomotor', () => {
    // Inland Sea is naval but keeps a land route over its two bridges.
    for (const loco of GROUND_LOCOMOTORS) {
      for (const a of map.starts) {
        for (const b of map.starts) {
          const za = zoneOf(map.zones, loco, a.cell);
          expect(za, `${MAP_LOCOMOTORS[loco]} slot ${a.slot} to ${b.slot}`).toBeGreaterThan(0);
          expect(zoneOf(map.zones, loco, b.cell), `${MAP_LOCOMOTORS[loco]} slot ${a.slot} to ${b.slot}`).toBe(za);
        }
      }
    }
    expect(checkStartsReachable(map, content.navalRadius)).toEqual([]);
  });

  it('on the naval map every pair of starts shares the sea within the naval yard radius', () => {
    if (!spec.naval) return;
    expect(map.rules.naval).toBe(true);
    // checkStartsReachable checks water on naval maps; prove it is not vacuous.
    expect(map.zones.counts[LOCO.float]).toBeGreaterThan(0);
    expect(checkStartsReachable(map, content.navalRadius)).toEqual([]);
  });

  it('resource value nearest each start is within 10% of every other start', () => {
    const { perStart } = oreReport(map, content.values);
    const max = Math.max(...perStart);
    const min = Math.min(...perStart);
    expect(min).toBeGreaterThan(0);
    expect(max * 100).toBeLessThanOrEqual(min * 110);
  });

  it('no start is within 3 cells of water, river or rock', () => {
    for (const s of map.starts) {
      for (let y = s.y - 3; y <= s.y + 3; y++) {
        for (let x = s.x - 3; x <= s.x + 3; x++) {
          if (x < 0 || y < 0 || x >= map.w || y >= map.h) continue;
          const land = map.land[y * map.w + x]!;
          expect([LAND.water, LAND.river, LAND.rock], `slot ${s.slot} near (${x},${y})`).not.toContain(land);
        }
      }
    }
  });

  it('has an ore mine nearest each start, within 24 cells of it, with ore around it', () => {
    const mines = map.objects.filter((o) => o.kind === 'oreMine');
    for (const s of map.starts) {
      const d2 = (o: { x: number; y: number }, t: { x: number; y: number }) => (o.x - t.x) ** 2 + (o.y - t.y) ** 2;
      const own = mines.filter((m) => map.starts.every((t) => d2(m, s) <= d2(m, t)));
      expect(own.length, `slot ${s.slot}`).toBeGreaterThanOrEqual(1);
      expect(Math.min(...own.map((m) => d2(m, s))), `slot ${s.slot}`).toBeLessThanOrEqual(24 * 24);
    }
    for (const m of mines) {
      let around = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (map.resType[(m.y + dy) * map.w + m.x + dx] !== RES.none) around++;
      expect(around, `mine at (${m.x},${m.y})`).toBeGreaterThanOrEqual(5);
    }
  });

  it('has a contested gem patch near the middle of the map', () => {
    const r = map.w / 4;
    let gems = 0;
    for (let c = 0; c < map.w * map.h; c++) {
      const x = c % map.w;
      const y = (c - x) / map.w;
      if (map.resType[c] === RES.gems && Math.hypot(x + 0.5 - map.w / 2, y + 0.5 - map.h / 2) < r) gems++;
    }
    expect(gems).toBeGreaterThanOrEqual(12);
  });

  it('a harvester can drive to every ore cell (gems on the Inland Sea island excepted)', () => {
    const home = zoneOf(map.zones, LOCO.wheel, map.starts[0]!.cell);
    for (let c = 0; c < map.w * map.h; c++) {
      if (map.resType[c] === RES.none) continue;
      if (spec.naval && map.resType[c] === RES.gems) continue;
      expect(zoneOf(map.zones, LOCO.wheel, c), `cell (${c % map.w},${Math.floor(c / map.w)})`).toBe(home);
    }
  });

  it('names a center waypoint and lists AI expansions and chokepoints', () => {
    expect(map.waypoints.center).toBeDefined();
    expect(map.ai.expansions.length).toBeGreaterThanOrEqual(map.starts.length);
    expect(map.ai.chokepoints.length).toBeGreaterThan(0);
  });
});

describe('map previews', () => {
  it('every compiled map has a 2 px per cell preview PNG', () => {
    const ids = compiledMapIds();
    for (const spec of V1_MAPS) expect(ids).toContain(spec.id);
    for (const id of ids) {
      const file = join(PREVIEWS_DIR, `${id}.png`);
      expect(existsSync(file), file).toBe(true);
      const png = PNG.sync.read(readFileSync(file));
      const map = load(id);
      expect([png.width, png.height]).toEqual([map.w * PREVIEW_PX_PER_CELL, map.h * PREVIEW_PX_PER_CELL]);
    }
  });
});
