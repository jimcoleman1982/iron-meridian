import { describe, expect, it } from 'vitest';
import { bearingScore, compassOf, computeLandmarks, LANDMARK_REFRESH_TICKS, LandmarkService } from '../../src/sim/landmarks';
import { LAND, RES } from '../../src/sim/map/types';
import { pathableIn } from '../../src/sim/query';
import { deserialize, serialize } from '../../src/sim/serialize';
import { runTicks } from '../../src/sim/tick';
import { worldFromState } from '../../src/sim/world';
import { buildFixture } from './query.fixture';

/** Sends a player 0 scout next to the enemy base (25,21) and runs two ticks. */
function scout(world: ReturnType<typeof buildFixture>['world']): void {
  world.enqueue({ tick: world.state.tick, player: 0, cmd: { t: 'spawn', def: 'ranger', owner: 0, cell: 21 * world.state.map.w + 25 } });
  runTicks(world, 2);
}

describe('compass words', () => {
  it('names the eight sectors, north at the top of the map', () => {
    expect(compassOf(0, -5)).toBe('n');
    expect(compassOf(5, 0)).toBe('e');
    expect(compassOf(0, 5)).toBe('s');
    expect(compassOf(-5, 0)).toBe('w');
    expect(compassOf(4, -4)).toBe('ne');
    expect(compassOf(-4, 4)).toBe('sw');
    expect(compassOf(10, -1)).toBe('e');
    expect(compassOf(10, 7)).toBe('se');
    expect(compassOf(0, 0)).toBeUndefined();
  });

  it('scores how well an offset points along a direction', () => {
    expect(bearingScore(0, -10, 'n')).toBe(1000);
    expect(bearingScore(0, 10, 'n')).toBe(-1000);
    expect(bearingScore(10, 0, 'n')).toBe(0);
    expect(bearingScore(7, -7, 'ne')).toBeGreaterThan(990);
  });
});

describe('landmarks on the dev map', () => {
  const f = buildFixture();
  const lm = computeLandmarks(f.world, 0);

  it('my base is the cost-weighted centroid of my structures', () => {
    // Yard center (7,9) at 2500, refinery center (3,9) at 2000, power plant center (11,10) at 300.
    expect(lm.myBase).toMatchObject({ x: 5, y: 9, source: 'structures' });
    expect(lm.myBase!.radius).toBeGreaterThanOrEqual(4);
  });

  it('ore and gem fields carry their direction from my base', () => {
    expect(lm.ore).toHaveLength(2);
    const north = lm.ore[0]!;
    expect(north.dir).toBe('n');
    expect(north.x).toBeGreaterThanOrEqual(2);
    expect(north.x).toBeLessThanOrEqual(6);
    expect(north.y).toBeGreaterThanOrEqual(3);
    expect(north.y).toBeLessThanOrEqual(6);
    expect(north.cells).toBe(20);
    expect(north.value).toBeGreaterThan(0);
    expect(lm.ore[1]!.dir).toBe('se');
    expect(lm.gems).toHaveLength(1);
    expect(lm.gems[0]!.dir).toBe('e');
    const map = f.world.state.map;
    for (const field of [...lm.ore, ...lm.gems]) expect(map.resType[field.y * map.w + field.x]).not.toBe(RES.none);
  });

  it('water, shore, bridge, front, center and edges', () => {
    const map = f.world.state.map;
    expect(lm.water).toEqual({ x: 21, y: 7 });
    expect(map.land[7 * map.w + 21]).toBe(LAND.water);
    expect(lm.shore).toEqual({ x: 20, y: 7 });
    expect(lm.bridges.map((b) => [b.id, b.x, b.y, b.dir])).toEqual([['center', 15, 16, 'se']]);
    // The front sits between my base (5,9) and the enemy start (26,25), on land.
    const front = lm.front!;
    expect(Math.abs(front.x - 15)).toBeLessThanOrEqual(2);
    expect(Math.abs(front.y - 17)).toBeLessThanOrEqual(2);
    expect(pathableIn(f.world.state, front, 'land')).toBe(true);
    for (const c of [lm.center, ...Object.values(lm.edges)]) expect(pathableIn(f.world.state, c, 'land')).toBe(true);
    expect(lm.edges.n.y).toBeLessThan(lm.edges.s.y);
    expect(lm.edges.w.x).toBeLessThan(lm.edges.e.x);
    expect(lm.edges.nw.x).toBeLessThan(lm.edges.se.x);
    expect(lm.groups).toEqual([]);
  });

  it('the enemy base falls back to the enemy start, then follows the known structures', () => {
    const g = buildFixture();
    expect(computeLandmarks(g.world, 0).enemyBase).toEqual({ x: 26, y: 25, source: 'start' });
    scout(g.world);
    // Known: yard center (28,21) and power plant center (28,18).
    expect(computeLandmarks(g.world, 0).enemyBase).toEqual({ x: 28, y: 19, source: 'known' });
  });

  it('group centroids come from the UI context', () => {
    const ui = { groups: [[], [f.nearTanks[0]!, f.nearTanks[2]!], [9999]] };
    expect(computeLandmarks(f.world, 0, ui).groups).toEqual([null, { x: 3, y: 13 }, null]);
  });
});

describe('landmark determinism and caching', () => {
  it('identical states give identical landmarks, also after a save and load', () => {
    const a = buildFixture(40);
    const b = buildFixture(40);
    scout(a.world);
    scout(b.world);
    const la = computeLandmarks(a.world, 0);
    expect(computeLandmarks(b.world, 0)).toEqual(la);
    expect(JSON.stringify(computeLandmarks(b.world, 1))).toBe(JSON.stringify(computeLandmarks(a.world, 1)));
    const restored = worldFromState(a.world.rules, deserialize(JSON.parse(JSON.stringify(serialize(a.world.state, a.world.rules))), a.world.rules));
    expect(computeLandmarks(restored, 0)).toEqual(la);
  });

  it('the service recomputes every 15 ticks and refreshes group centroids on every call', () => {
    const f = buildFixture();
    const service = new LandmarkService();
    const first = service.get(f.world, 0);
    runTicks(f.world, LANDMARK_REFRESH_TICKS - 1);
    expect(service.get(f.world, 0)).toBe(first);
    const ui = { groups: [[f.farTank]] };
    expect(service.get(f.world, 0, ui).groups).toEqual([{ x: 12, y: 20 }]);
    runTicks(f.world, 1);
    const second = service.get(f.world, 0);
    expect(second).not.toBe(first);
    expect(second.tick).toBe(first.tick + LANDMARK_REFRESH_TICKS);
    expect(second).toEqual({ ...computeLandmarks(f.world, 0) });
  });
});
