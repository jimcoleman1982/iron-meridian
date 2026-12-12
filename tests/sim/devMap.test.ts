import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkStartsReachable, oreReport } from '../../src/sim/map/analyze';
import { loadMap, recalcLand } from '../../src/sim/map/load';
import { GROUND_LOCOMOTORS, LAND, LOCO, RES, type GameMap } from '../../src/sim/map/types';
import { connected, rebuild, zoneOf } from '../../src/sim/map/zones';
import { MAPS_DIR, OUT_DIR, compileMapText, formatMapJson, readMapContent } from '../../tools/compile-map';

const content = readMapContent();
const jsonText = readFileSync(`${OUT_DIR}dev-flat.json`, 'utf8');
const load = (): GameMap => loadMap(JSON.parse(jsonText), content.terrain);
const cell = (map: GameMap, x: number, y: number) => y * map.w + x;

describe('dev-flat map', () => {
  it('the committed JSON matches a fresh compile of maps/dev-flat.map.txt', () => {
    const compiled = compileMapText(readFileSync(`${MAPS_DIR}dev-flat.map.txt`, 'utf8'), 'dev-flat.map.txt', content);
    expect(formatMapJson(compiled.json)).toBe(jsonText);
  });

  it('loads headless with the expected shape', () => {
    const map = load();
    expect(map.id).toBe('dev-flat');
    expect([map.w, map.h]).toEqual([32, 32]);
    expect(map.bounds).toEqual({ x: 1, y: 1, w: 30, h: 30 });
    expect(map.starts.map((s) => [s.slot, s.x, s.y])).toEqual([
      [0, 5, 10],
      [1, 26, 25],
    ]);
    expect(map.land[cell(map, 15, 6)]).toBe(LAND.ford);
    expect(map.land[cell(map, 15, 16)]).toBe(LAND.bridge);
    expect(map.land[cell(map, 16, 16)]).toBe(LAND.road);
    expect(map.land[cell(map, 23, 22)]).toBe(LAND.wall);
    expect(map.land[cell(map, 4, 4)]).toBe(LAND.ore);
    expect(map.bridges.map((b) => [b.id, b.under])).toEqual([['center', LAND.river]]);
  });

  it('both starts reach each other by every ground locomotor', () => {
    const map = load();
    const [a, b] = map.starts;
    for (const loco of GROUND_LOCOMOTORS) expect(connected(map.zones, loco, a!.cell, b!.cell)).toBe(true);
    expect(checkStartsReachable(map, content.navalRadius)).toEqual([]);
  });

  it('water cells form their own float zone, apart from every land zone', () => {
    const map = load();
    const lake = zoneOf(map.zones, LOCO.float, cell(map, 24, 4));
    expect(lake).toBeGreaterThan(0);
    expect(map.zones.counts[LOCO.float]).toBe(1);
    let waterCells = 0;
    for (let c = 0; c < map.w * map.h; c++) {
      const isWater = map.land[c] === LAND.water;
      if (isWater) waterCells++;
      expect(zoneOf(map.zones, LOCO.float, c), `cell ${c}`).toBe(isWater ? lake : 0);
      if (isWater) for (const loco of GROUND_LOCOMOTORS) expect(zoneOf(map.zones, loco, c)).toBe(0);
    }
    expect(waterCells).toBe(48);
    // Ships cannot use the river.
    expect(zoneOf(map.zones, LOCO.float, cell(map, 15, 10))).toBe(0);
    // Aircraft ignore terrain.
    expect(zoneOf(map.zones, LOCO.wing, cell(map, 24, 4))).toBe(zoneOf(map.zones, LOCO.wing, map.starts[0]!.cell));
  });

  it('has the expected ore and gem totals', () => {
    const map = load();
    // Ore 5x4 fields: corners stage 4, edges 7, centers 11 (the 8-neighbor rule).
    expect(map.resStage[cell(map, 2, 3)]).toBe(4);
    expect(map.resStage[cell(map, 3, 3)]).toBe(7);
    expect(map.resStage[cell(map, 4, 4)]).toBe(11);
    // 2x2 gem patch: three neighbors each, stage 1.
    expect(map.resType[cell(map, 17, 8)]).toBe(RES.gems);
    expect(map.resStage[cell(map, 17, 8)]).toBe(1);
    const report = oreReport(map, content.values);
    expect(report.oreCells).toBe(40);
    expect(report.gemCells).toBe(4);
    // Per field: (4 x 4 + 10 x 7 + 6 x 11) = 152 bales x 25 = 3800. Gems: 4 cells x 7 bales x 50 = 1400.
    expect(report.total).toBe(9000);
    expect(report.perStart).toEqual([5200, 3800]);
  });

  it('rebuild() sees a fallen bridge and a closed ford', () => {
    const map = load();
    const [a, b] = map.starts;
    const bridge = map.bridges[0]!;
    for (const c of bridge.cells) {
      map.baseLand[c] = bridge.under;
      recalcLand(map, c);
    }
    rebuild(map.zones, map);
    expect(connected(map.zones, LOCO.track, a!.cell, b!.cell)).toBe(true);

    const ford = cell(map, 15, 6);
    map.baseLand[ford] = LAND.river;
    recalcLand(map, ford);
    rebuild(map.zones, map, [LOCO.foot, LOCO.track]);
    expect(connected(map.zones, LOCO.foot, a!.cell, b!.cell)).toBe(false);
    expect(connected(map.zones, LOCO.track, a!.cell, b!.cell)).toBe(false);
    expect(map.zones.counts[LOCO.foot]).toBe(2);
  });
});
