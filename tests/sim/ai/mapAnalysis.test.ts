/**
 * Card 1101: map analysis. Ore clusters on Twin Rivers add up to the map
 * compiler's ore report, water reachability matches the naval and land
 * maps, Long Valley has chokepoints (and the computed ones find the map's
 * own hints), and the base estimate is the cost-weighted centroid.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { analyzeMap, basesOf, baseOf, computeBase, CHOKE_HINT_MARGIN, getMapAnalysis, MIN_BASE_RADIUS, regionOf } from '../../../src/sim/ai';
import { LOCO, type GameMap } from '../../../src/sim/map/types';
import { defaultRules } from '../../../src/sim/rules/load';
import { deserialize, serialize } from '../../../src/sim/serialize';
import { createWorld, worldFromState } from '../../../src/sim/world';
import { MAPS_DIR, compileMapText, readMapContent } from '../../../tools/compile-map';
import { loadCompiledMap } from '../../helpers/golden';
import { buildFixture } from '../query.fixture';

const rules = defaultRules();
const worldOn = (map: GameMap) => createWorld({ rules, map, seed: 0x1996, players: map.starts.map(() => ({ faction: 'concord', credits: 0 })) });

describe('Twin Rivers ore clusters', () => {
  const report = compileMapText(readFileSync(`${MAPS_DIR}twin-rivers.map.txt`, 'utf8'), 'twin-rivers.map.txt', readMapContent()).ore;
  const a = getMapAnalysis(worldOn(loadCompiledMap('twin-rivers')));

  it('match the compiler report: cells, credits and credits nearest each start', () => {
    // Per side: the home field with its mine, the small field beside it, the natural field and a gem patch at the ford.
    expect(a.clusters).toHaveLength(8);
    expect(a.clusters.filter((c) => c.type === 'gems')).toHaveLength(2);
    expect(a.clusters.reduce((s, c) => s + c.cells.length, 0)).toBe(report.oreCells + report.gemCells);
    expect(a.clusters.reduce((s, c) => s + c.value, 0)).toBe(report.total);
    for (let i = 0; i < 2; i++) {
      const mine = a.clusters.filter((c) => c.nearestStart === i);
      expect(mine).toHaveLength(4);
      expect(mine.reduce((s, c) => s + c.value, 0)).toBe(report.perStart[i]);
    }
  });

  it('each cluster carries its center on the field and its direction from the nearest start', () => {
    const map = loadCompiledMap('twin-rivers');
    for (const c of a.clusters) {
      expect(c.cells).toContain(c.y * map.w + c.x);
      expect(c.dir).toBeDefined();
    }
    // Point symmetry: both sides hold the same clusters.
    const side = (i: number): number[] => a.clusters.filter((c) => c.nearestStart === i).map((c) => c.value).sort((x, y) => x - y);
    expect(side(1)).toEqual(side(0));
  });

  it('expansion sites hold the map hints and the clusters in reach, nearest first', () => {
    for (const list of a.expansions) {
      expect(list.some((e) => e.source === 'map')).toBe(true);
      expect(list.some((e) => e.source === 'cluster')).toBe(true);
      for (let i = 1; i < list.length; i++) expect(list[i]!.distSq).toBeGreaterThanOrEqual(list[i - 1]!.distSq);
    }
    expect(a.expansions[0]!.find((e) => e.source === 'map')).toMatchObject({ x: 31, y: 9 });
  });

  it('both starts share one ground region on every ground layer', () => {
    const map = loadCompiledMap('twin-rivers');
    for (const loco of [LOCO.foot, LOCO.wheel, LOCO.track]) {
      const r = regionOf(a, loco, map.starts[0]!.cell);
      expect(r).toBeDefined();
      expect(regionOf(a, loco, map.starts[1]!.cell)).toBe(r);
      expect(r!.cells).toBeGreaterThan(3000);
    }
    expect(regionOf(a, LOCO.float, map.starts[0]!.cell)).toBeUndefined();
  });
});

describe('water reachability between starts', () => {
  it('is true on Inland Sea and false on Twin Rivers', () => {
    expect(getMapAnalysis(worldOn(loadCompiledMap('inland-sea'))).waterReach).toEqual([
      [true, true],
      [true, true],
    ]);
    expect(getMapAnalysis(worldOn(loadCompiledMap('twin-rivers'))).waterReach).toEqual([
      [false, false],
      [false, false],
    ]);
  });
});

describe('Long Valley chokepoints', () => {
  const map = loadCompiledMap('long-valley');
  const a = analyzeMap(map, rules);

  it('exist: the four map hints plus computed bands', () => {
    expect(a.chokepoints.filter((k) => k.source === 'map')).toHaveLength(4);
    expect(a.chokepoints.filter((k) => k.source === 'computed').length).toBeGreaterThan(0);
    for (const k of a.chokepoints) expect(k.nearestStart).toBeGreaterThanOrEqual(0);
  });

  it('the computed search alone finds the basin gaps the map author marked', () => {
    const bare = analyzeMap({ ...map, ai: { expansions: [], chokepoints: [] } }, rules);
    const computed = bare.chokepoints;
    expect(computed.every((k) => k.source === 'computed' && k.width >= 1)).toBe(true);
    const found = map.ai.chokepoints.filter((h) =>
      computed.some((k) => (k.x - h.x) ** 2 + (k.y - h.y) ** 2 <= (h.r + CHOKE_HINT_MARGIN) ** 2),
    );
    expect(found.length).toBeGreaterThanOrEqual(2);
  });
});

describe('base estimate', () => {
  it('is the cost-weighted centroid with the mean structure distance as radius', () => {
    const f = buildFixture();
    // Yard center (7,9) weight 3500, refinery center (3,9) weight 3000, power plant center (11,10) weight 1300.
    expect(baseOf(f.world, 0)).toEqual({ player: 0, x: 6, y: 9, radius: 3, source: 'structures' });
    expect(baseOf(f.world, 1)).toMatchObject({ player: 1, source: 'structures' });
  });

  it('falls back to the start with no actors, and is memoized per tick', () => {
    const w = worldOn(loadCompiledMap('twin-rivers'));
    const s = w.state.map.starts[1]!;
    expect(computeBase(w.state, rules, 1)).toEqual({ player: 1, x: s.x, y: s.y, radius: MIN_BASE_RADIUS, source: 'start' });
    expect(basesOf(w)).toBe(basesOf(w));
  });
});

describe('determinism', () => {
  it('the same map gives the same analysis, also after a save and load', () => {
    const f = buildFixture(30);
    const a = getMapAnalysis(f.world);
    expect(analyzeMap(loadCompiledMap('dev-flat'), rules)).toEqual(analyzeMap(loadCompiledMap('dev-flat'), rules));
    const restored = worldFromState(rules, deserialize(JSON.parse(JSON.stringify(serialize(f.world.state, rules))), rules));
    const b = getMapAnalysis(restored);
    expect(b).not.toBe(a);
    expect(b.clusters).toEqual(a.clusters);
    expect(b.chokepoints).toEqual(a.chokepoints);
    expect(basesOf(restored)).toEqual(basesOf(f.world));
  });
});
