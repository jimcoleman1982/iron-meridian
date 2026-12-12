/**
 * Builds a small GameMap inline from an ASCII picture, so tests read like
 * the map they describe (research/04, testing):
 *
 *   const map = mapFromAscii(`
 *     . . . ~ ~
 *     1 T . ~ ~
 *     . . . . 2`);
 *
 * Uses the same characters as maps/*.map.txt (see tools/compile-map.ts):
 * . clear , rough = road ~ water r river f ford b beach ^ rock # bridge,
 * T tree, C clump, M ore mine, w wall, o O * G resources, 1..8 starts.
 * Spaces inside a row are ignored and blank lines are dropped. Bounds
 * default to the whole grid. Start count and reachability are not checked,
 * so a test can build a map that the compiler would reject.
 */
import type { GameMap } from '../../src/sim/map/types';
import { compileMapText, readMapContent } from '../../tools/compile-map';

export interface AsciiMapOptions {
  /** Optional resource rows, same size as the grid: . o O * G. */
  resources?: string;
  /** Playable rectangle [x, y, w, h]; default the whole grid. */
  bounds?: [number, number, number, number];
  /** Map rules, such as { naval: true }. */
  rules?: Partial<Record<'oreGrows' | 'oreSpreads' | 'shroudRegrows' | 'naval', boolean>>;
  /** Extra source sections appended verbatim, such as "[bridges]\nnorth 3 1". */
  extra?: string;
}

function rows(picture: string): string[] {
  return picture
    .split('\n')
    .map((line) => line.replace(/\s+/g, ''))
    .filter((line) => line !== '');
}

/** Map source text for an ASCII picture; useful to test the compiler itself. */
export function asciiMapSource(picture: string, options: AsciiMapOptions = {}): string {
  const lines = ['# name: Test map', '# id: test', '# theater: temperate', '# players: 1'];
  if (options.bounds) lines.push(`# bounds: ${options.bounds.join(' ')}`);
  if (options.rules) {
    lines.push(`# rules: ${Object.entries(options.rules).map(([k, val]) => `${k}=${val ? 1 : 0}`).join(' ')}`);
  }
  lines.push('[terrain]', ...rows(picture));
  if (options.resources) lines.push('[resources]', ...rows(options.resources));
  if (options.extra) lines.push(options.extra);
  return lines.join('\n');
}

export function mapFromAscii(picture: string, options: AsciiMapOptions = {}): GameMap {
  return compileMapText(asciiMapSource(picture, options), 'inline test map', readMapContent(), { checks: false }).map;
}

/** Cell index of (x, y). */
export function cellAt(map: GameMap, x: number, y: number): number {
  return y * map.w + x;
}
