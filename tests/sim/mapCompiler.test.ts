import { describe, expect, it } from 'vitest';
import { checkStartsReachable, cellYield } from '../../src/sim/map/analyze';
import { loadMap, MapLoadError } from '../../src/sim/map/load';
import { LAND, LOCO, RES } from '../../src/sim/map/types';
import { connected, zoneOf } from '../../src/sim/map/zones';
import { MapCompileError, compileMapText, readMapContent } from '../../tools/compile-map';
import { asciiMapSource, cellAt, mapFromAscii } from '../helpers/mapFromAscii';

const content = readMapContent();

function compileErrors(text: string): string[] {
  try {
    compileMapText(text, 'probe.map.txt', content);
  } catch (e) {
    if (e instanceof MapCompileError) return e.errors;
    throw e;
  }
  throw new Error('expected the compile to fail');
}

const header = (extra: string[] = []) => ['# name: Probe', '# theater: temperate', '# players: 2', ...extra].join('\n');

describe('mapFromAscii helper', () => {
  it('builds a map from a spaced picture and splits zones by water', () => {
    const map = mapFromAscii(`
      . . ~ . .
      1 . ~ . 2
      . . ~ . .`);
    expect([map.w, map.h]).toEqual([5, 3]);
    const [a, b] = map.starts;
    expect(connected(map.zones, LOCO.foot, a!.cell, b!.cell)).toBe(false);
    expect(map.zones.counts[LOCO.foot]).toBe(2);
    expect(zoneOf(map.zones, LOCO.float, cellAt(map, 2, 1))).toBe(1);
    expect(zoneOf(map.zones, LOCO.float, cellAt(map, 0, 0))).toBe(0);
    expect(checkStartsReachable(map, 8)).toEqual([
      'starts 0 and 1 cannot reach each other by foot',
      'starts 0 and 1 cannot reach each other by wheel',
      'starts 0 and 1 cannot reach each other by track',
    ]);
  });

  it('trees and walls block ground zones; corners are never cut', () => {
    const map = mapFromAscii(`
      . T .
      w . T
      . w .`);
    expect(map.land[cellAt(map, 0, 1)]).toBe(LAND.wall);
    expect(map.objects.map((o) => o.kind)).toEqual(['tree', 'tree', 'wall', 'wall']);
    // The center connects to nothing orthogonally, so it is its own zone.
    const center = zoneOf(map.zones, LOCO.foot, cellAt(map, 1, 1));
    expect(center).toBeGreaterThan(0);
    expect(zoneOf(map.zones, LOCO.foot, cellAt(map, 0, 0))).not.toBe(center);
    expect(zoneOf(map.zones, LOCO.foot, cellAt(map, 2, 2))).not.toBe(center);
  });

  it('a ford joins river banks; bounds exclude the border ring', () => {
    const map = mapFromAscii(
      `
      . . . . .
      . 1 r 2 .
      . . f . .
      . . r . .`,
      { bounds: [1, 1, 3, 3] },
    );
    const [a, b] = map.starts;
    expect(connected(map.zones, LOCO.wheel, a!.cell, b!.cell)).toBe(true);
    expect(zoneOf(map.zones, LOCO.foot, cellAt(map, 0, 0))).toBe(0);
    expect(zoneOf(map.zones, LOCO.wing, cellAt(map, 0, 0))).toBe(1);
  });
});

describe('resource stages', () => {
  it('auto stages follow the 8-neighbor rule; explicit stages stay', () => {
    const map = mapFromAscii('.....\n.....\n.....\n.....', {
      resources: `
        ooo..
        ooo.O
        ooo..
        ...*G`,
    });
    const stage = (x: number, y: number) => map.resStage[cellAt(map, x, y)];
    expect(stage(0, 0)).toBe(4); // 3 neighbors
    expect(stage(1, 0)).toBe(7); // 5 neighbors
    expect(stage(1, 1)).toBe(11); // 8 neighbors
    expect(stage(4, 1)).toBe(11); // explicit O
    expect(stage(3, 3)).toBe(0); // gems with 2 neighbors (O at 4,1 is not adjacent; G at 4,3 and ore at 2,2)
    expect(stage(4, 3)).toBe(2); // explicit G
    expect(map.resType[cellAt(map, 3, 3)]).toBe(RES.gems);
    expect(map.land[cellAt(map, 1, 1)]).toBe(LAND.ore);
  });

  it('pays the harvested value per cell', () => {
    expect(cellYield(RES.ore, 11, content.values)).toBe(275);
    expect(cellYield(RES.ore, 0, content.values)).toBe(0);
    expect(cellYield(RES.gems, 2, content.values)).toBe(550);
    expect(cellYield(RES.gems, 0, content.values)).toBe(150);
  });
});

describe('bridges', () => {
  it('groups deck cells, names them and records what lies underneath', () => {
    const map = mapFromAscii(
      `
      . ~ ~ .
      . # # .
      . ~ ~ .
      . r . .
      . # . .
      . r . .`,
      { extra: '[bridges]\nnorth 2 1 hp=800' },
    );
    expect(map.bridges.map((b) => [b.id, b.hp, b.under, b.cells.length])).toEqual([
      ['north', 800, LAND.water, 2],
      ['bridge_1', 1000, LAND.river, 1],
    ]);
    expect(map.bridgeAt[cellAt(map, 1, 4)]).toBe(1);
    expect(connected(map.zones, LOCO.foot, cellAt(map, 0, 1), cellAt(map, 3, 1))).toBe(true);
  });
});

describe('symmetry', () => {
  it('mirror-x completes the right half and gives the mirrored start the next slot', () => {
    const text = [
      header(['# size: 7 3', '# symmetry: mirror-x']),
      '[terrain]',
      '1..=',
      'C.^=',
      '..^=',
      '[resources]',
      '.o..',
      '....',
      '....',
    ].join('\n');
    const { json, map } = compileMapText(text, 'probe.map.txt', content);
    expect(json.terrain.rows).toEqual(['...=...', '..^=^..', '..^=^..']);
    expect(json.resources!.rows).toEqual(['.o...o.', '.......', '.......']);
    expect(map.starts.map((s) => [s.slot, s.x, s.y])).toEqual([
      [0, 0, 0],
      [1, 6, 0],
    ]);
    // The 2x2 clump at (0,1) mirrors to anchor (5,1), covering columns 5 and 6.
    const clumps = json.objects!.filter((o) => o.kind === 'tree').map((o) => (o.kind === 'tree' ? [o.x, o.y] : []));
    expect(clumps).toEqual([
      [0, 1],
      [5, 1],
    ]);
  });

  it('point symmetry with an odd height generates the bottom and the middle row right half', () => {
    const text = [
      header(['# size: 5 5', '# symmetry: point']),
      '[terrain]',
      '1.,..',
      '..~..',
      '^=...',
      '[objects]',
      'tree 3 0',
      '[ai]',
      'expansion 1 1 1',
    ].join('\n');
    const { json } = compileMapText(text, 'probe.map.txt', content);
    expect(json.terrain.rows).toEqual(['..,..', '..~..', '^=.=^', '..~..', '..,..']);
    expect(json.starts).toEqual([
      { slot: 0, x: 0, y: 0 },
      { slot: 1, x: 4, y: 4 },
    ]);
    expect(json.objects!.map((o) => (o.kind === 'tree' ? [o.x, o.y] : []))).toEqual([
      [3, 0],
      [1, 4],
    ]);
    expect(json.ai!.expansions).toEqual([
      { x: 1, y: 1, near: 0 },
      { x: 3, y: 3, near: 1 },
    ]);
  });

  it('mirror-y mirrors rows and rejects objects placed in the generated half', () => {
    const ok = compileMapText([header(['# size: 3 4', '# symmetry: mirror-y']), '[terrain]', '1.,', '.~.'].join('\n'), 'p', content);
    expect(ok.json.terrain.rows).toEqual(['..,', '.~.', '.~.', '..,']);
    expect(ok.json.starts![1]).toEqual({ slot: 1, x: 0, y: 3 });
    const errors = compileErrors([header(['# size: 3 4', '# symmetry: mirror-y']), '[terrain]', '1..', '...', '[objects]', 'tree 1 3'].join('\n'));
    expect(errors.some((e) => e.includes('is in the generated part'))).toBe(true);
  });
});

describe('compiler errors', () => {
  it('reports bad row lengths and unknown characters with line numbers', () => {
    const errors = compileErrors([header(), '[terrain]', '1...', '..X.', '..2'].join('\n'));
    expect(errors).toContain('line 6, column 3: unknown [terrain] character "X"');
    expect(errors).toContain('line 7: [terrain] row has 3 characters, expected 4');
  });

  it('rejects missing headers, unknown headers and sections', () => {
    const errors = compileErrors(['# name: Probe', '# colour: red', '[terrain]', '..', '[extras]'].join('\n'));
    expect(errors).toContain('line 2: unknown header "colour"');
    expect(errors).toContain('line 5: unknown section [extras]');
  });

  it('fails when starts cannot reach each other by land', () => {
    const errors = compileErrors([header(), '[terrain]', '1.^..', '..^.2'].join('\n'));
    expect(errors).toContain('starts 0 and 1 cannot reach each other by foot');
  });

  it('fails on a start that is not on buildable land, and on too few starts', () => {
    const rock = compileErrors([header(), '[terrain]', '1.^', '...', '[starts]', '2 2 0'].join('\n'));
    expect(rock.some((e) => e.includes('slot 1 at (2,0) is on rock'))).toBe(true);
    const few = compileErrors([header(), '[terrain]', '1..'].join('\n'));
    expect(few).toContain('map allows 2 players but has 1 start(s)');
  });

  it('naval maps need the starts to share a body of water', () => {
    const lakes = ['# rules: naval=1'];
    const shared = compileMapText([header(lakes), '[terrain]', '1..~~~..2'].join('\n'), 'p', content);
    expect(shared.map.rules.naval).toBe(true);
    // Each start sees only its own lake within the naval radius (8 cells).
    const wall = '^'.repeat(10);
    const errors = compileErrors([header(lakes), '[terrain]', `1~${wall}~2`, `.~${wall}~.`].join('\n'));
    expect(errors).toContain('starts 0 and 1 share no body of water');
  });

  it('the loader rejects broken JSON shapes and resources on water', () => {
    const json = JSON.parse(JSON.stringify(compileMapText(asciiMapSource('1~2', {}), 'p', content, { checks: false }).json));
    expect(() => loadMap({ ...json, format: 'other' }, content.terrain)).toThrow(MapLoadError);
    json.resources = { legend: { o: { type: 'ore', stage: 'auto' } }, rows: ['.o.'] };
    expect(() => loadMap(json, content.terrain)).toThrow(/ore at \(1,0\) sits on water/);
  });
});
