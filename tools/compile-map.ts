/**
 * Compiles ASCII map sources `maps/*.map.txt` into `public/assets/maps/<id>.json`
 * (format rts-map version 1, research/07 section 6), then loads each result
 * with the sim loader, checks that every start can reach every other start,
 * and prints the ore value nearest each start.
 *
 * Run: npm run maps            (all maps)
 *      npm run maps -- a.map.txt b.map.txt
 *
 * Source format, one character per cell:
 *
 *   # name: Twin Rivers            required
 *   # id: twin-rivers              optional, defaults to the file name
 *   # author: Studio
 *   # description: Two players, diagonal river.
 *   # theater: temperate           temperate | snow, required
 *   # players: 2                   or a range, such as 2-4
 *   # size: 64 64                  required with symmetry, else read from the rows
 *   # bounds: 1 1 62 62            x y w h of the playable area, default the whole grid
 *   # rules: oreGrows=1 oreSpreads=1 shroudRegrows=0 naval=0
 *   # seed: 1337                   art variant seed
 *   # symmetry: none               none | mirror-x | mirror-y | point | mirror-xy
 *
 *   [terrain]       rows of terrain characters (legend below)
 *   [resources]     optional rows: . none, o ore auto, O ore full, * gems auto, G gems full
 *   [objects]       tree X Y [type] | clump X Y [type] | mine X Y |
 *                   civilian X Y TYPE [W H] | wall TYPE X1 Y1 X2 Y2 (inclusive rectangle)
 *   [bridges]       ID X Y [hp=N] [repairable=0]   names the bridge deck containing X Y
 *   [starts]        P X Y        player number 1..8 (slot P-1)
 *   [waypoints]     NAME X Y
 *   [ai]            expansion X Y [P] | chokepoint X Y R
 *   [legend]        free text, ignored
 *
 * Terrain characters: . clear  , rough  = road  ~ water  r river  f ford
 * b beach  ^ rock  # bridge deck. Inline extras that put clear ground under
 * them: T tree, C tree clump (2x2, top-left anchor), M ore mine, w sandbag
 * wall, o O * G resources, 1..8 player starts. In line sections, blank lines
 * and lines starting with ; are skipped.
 *
 * Symmetry: author only part of the map and the compiler generates the rest.
 * mirror-x: write the left ceil(w/2) columns, x mirrors to w-1-x.
 * mirror-y: write the top ceil(h/2) rows, y mirrors to h-1-y.
 * point:    write the top ceil(h/2) full rows, (x, y) maps to (w-1-x, h-1-y);
 *           with an odd height the right half of the middle row is generated.
 * mirror-xy: write the top-left ceil(w/2) x ceil(h/2) quarter; it is mirrored
 *           across x, across y and across both (for four-player maps).
 * Objects, starts, named bridges and ai hints must sit in the authored part
 * and are mirrored too. The k-th mirror image of a start takes slot
 * (slot + k x number of authored starts), k counted 1, 2, 3 in the order
 * x, y, both. Waypoints are not mirrored.
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as v from 'valibot';
import { checkStartsReachable, oreReport, type OreReport, type ResourceValues } from '../src/sim/map/analyze';
import { loadMap, MapLoadError } from '../src/sim/map/load';
import {
  DEFAULT_BRIDGE_HP,
  MAP_FORMAT,
  MAP_LOCOMOTORS,
  MAP_VERSION,
  MAX_MAP_EDGE,
  THEATERS,
  type GameMap,
  type MapJsonInput,
  type MapObjectJson,
  type TerrainName,
} from '../src/sim/map/types';
import { TerrainSchema, type TerrainDef } from '../src/sim/rules/schema';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
export const MAPS_DIR = `${ROOT}maps/`;
export const OUT_DIR = `${ROOT}public/assets/maps/`;

export const TERRAIN_LEGEND: Record<string, TerrainName> = {
  '.': 'clear',
  ',': 'rough',
  '=': 'road',
  '~': 'water',
  r: 'river',
  f: 'ford',
  b: 'beach',
  '^': 'rock',
  '#': 'bridge',
};

export const RESOURCE_LEGEND = {
  o: { type: 'ore', stage: 'auto' },
  O: { type: 'ore', stage: 11 },
  '*': { type: 'gems', stage: 'auto' },
  G: { type: 'gems', stage: 2 },
} as const;

const SYMMETRIES = ['none', 'mirror-x', 'mirror-y', 'point', 'mirror-xy'] as const;
type Symmetry = (typeof SYMMETRIES)[number];
const HEADER_KEYS = ['name', 'id', 'author', 'description', 'theater', 'players', 'size', 'bounds', 'rules', 'seed', 'symmetry'];
const SECTIONS = ['terrain', 'resources', 'objects', 'bridges', 'starts', 'waypoints', 'ai', 'legend'];
const GRID_SECTIONS = new Set(['terrain', 'resources']);
const RULE_KEYS = ['oreGrows', 'oreSpreads', 'shroudRegrows', 'naval'] as const;

export class MapCompileError extends Error {
  readonly errors: string[];
  constructor(file: string, errors: string[]) {
    super(`${file}: ${errors.length} error(s)\n  - ${errors.join('\n  - ')}`);
    this.name = 'MapCompileError';
    this.errors = errors;
  }
}

// ---- Content the compiler needs ----

export interface MapContent {
  terrain: TerrainDef[];
  values: ResourceValues;
  /** Water must lie this close to a start on naval maps (rules.json navalYardRadiusCells). */
  navalRadius: number;
}

let cachedContent: MapContent | null = null;

/** Reads the land types and ore constants from src/content. Cached. */
export function readMapContent(): MapContent {
  if (cachedContent) return cachedContent;
  const dir = `${ROOT}src/content/`;
  const terrain = v.parse(v.array(TerrainSchema), JSON.parse(readFileSync(`${dir}terrain.json`, 'utf8')));
  const rules = JSON.parse(readFileSync(`${dir}rules.json`, 'utf8')) as { constants: Record<string, { value: number }> };
  const constant = (key: string): number => {
    const value = rules.constants[key]?.value;
    if (typeof value !== 'number') throw new Error(`rules.json has no constant ${key}`);
    return value;
  };
  cachedContent = {
    terrain,
    values: {
      oreValuePerBale: constant('oreValuePerBale'),
      gemValuePerBale: constant('gemValuePerBale'),
      gemBalesPerScoop: constant('gemBalesPerScoop'),
    },
    navalRadius: constant('navalYardRadiusCells'),
  };
  return cachedContent;
}

// ---- Parsing the text ----

interface Line {
  text: string;
  line: number;
}

export interface ParsedMapText {
  file: string;
  headers: Map<string, Line>;
  sections: Map<string, Line[]>;
}

export function parseMapText(text: string, file: string): ParsedMapText {
  const errors: string[] = [];
  const headers = new Map<string, Line>();
  const sections = new Map<string, Line[]>();
  let current: string | null = null;
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = i + 1;
    const t = raw.trim();
    const section = /^\[([a-z]+)\]$/.exec(t);
    if (section) {
      const name = section[1]!;
      if (!SECTIONS.includes(name)) errors.push(`line ${line}: unknown section [${name}]`);
      else if (sections.has(name)) errors.push(`line ${line}: section [${name}] appears twice`);
      current = name;
      sections.set(name, []);
      return;
    }
    if (current === null) {
      if (t === '') return;
      if (!t.startsWith('#')) {
        errors.push(`line ${line}: expected a "# key: value" header or a [section]`);
        return;
      }
      const header = /^#\s*([a-z]+)\s*:\s*(.*)$/i.exec(t);
      if (!header) return; // a plain comment
      const key = header[1]!.toLowerCase();
      if (!HEADER_KEYS.includes(key)) errors.push(`line ${line}: unknown header "${key}"`);
      else if (headers.has(key)) errors.push(`line ${line}: header "${key}" appears twice`);
      else headers.set(key, { text: header[2]!.trim(), line });
      return;
    }
    if (current === 'legend' || t === '') return;
    if (!GRID_SECTIONS.has(current) && (t.startsWith(';') || t.startsWith('//'))) return;
    sections.get(current)!.push({ text: t, line });
  });
  if (errors.length > 0) throw new MapCompileError(file, errors);
  return { file, headers, sections };
}

// ---- Building the JSON ----

interface Obj {
  json: MapObjectJson;
  line: number;
}

interface Start {
  slot: number;
  x: number;
  y: number;
  line: number;
}

interface NamedBridge {
  id: string;
  /** The authored name this bridge (or its mirror image) came from. */
  base: string;
  x: number;
  y: number;
  hp: number;
  repairable: boolean;
  line: number;
}

/** Converts parsed text to map JSON. Throws MapCompileError. */
export function buildMapJson(parsed: ParsedMapText, fallbackId: string): MapJsonInput {
  const errors: string[] = [];
  const fail = () => {
    if (errors.length > 0) throw new MapCompileError(parsed.file, errors);
  };
  const header = (key: string): Line | undefined => parsed.headers.get(key);
  const required = (key: string): string => {
    const h = header(key);
    if (!h || h.text === '') errors.push(`missing header "# ${key}:"`);
    return h?.text ?? '';
  };
  const ints = (h: Line, count: number): number[] | null => {
    const parts = h.text.split(/\s+/);
    if (parts.length !== count || parts.some((p) => !/^\d+$/.test(p))) {
      errors.push(`line ${h.line}: expected ${count} whole number(s), got "${h.text}"`);
      return null;
    }
    return parts.map(Number);
  };

  // Headers.
  const name = required('name');
  const theater = required('theater');
  if (theater !== '' && !(THEATERS as readonly string[]).includes(theater)) {
    errors.push(`line ${header('theater')!.line}: theater must be one of ${THEATERS.join(', ')}`);
  }
  let players = { min: 2, max: 2 };
  const playersText = required('players');
  if (playersText !== '') {
    const m = /^([1-8])(?:\s*-\s*([1-8]))?$/.exec(playersText);
    if (!m) errors.push(`line ${header('players')!.line}: players must be N or MIN-MAX with digits 1 to 8`);
    else players = { min: Number(m[1]), max: Number(m[2] ?? m[1]) };
  }
  const symHeader = header('symmetry');
  const symmetry = (symHeader?.text ?? 'none') as Symmetry;
  if (!SYMMETRIES.includes(symmetry)) errors.push(`line ${symHeader!.line}: symmetry must be one of ${SYMMETRIES.join(', ')}`);
  let seed = 0;
  const seedHeader = header('seed');
  if (seedHeader) seed = ints(seedHeader, 1)?.[0] ?? 0;
  const rules: Partial<Record<(typeof RULE_KEYS)[number], boolean>> = {};
  const rulesHeader = header('rules');
  if (rulesHeader && rulesHeader.text !== '') {
    for (const token of rulesHeader.text.split(/\s+/)) {
      const m = /^([a-zA-Z]+)=(1|0|true|false)$/.exec(token);
      const key = m?.[1] as (typeof RULE_KEYS)[number] | undefined;
      if (!m || !key || !RULE_KEYS.includes(key)) {
        errors.push(`line ${rulesHeader.line}: bad rule "${token}"; use ${RULE_KEYS.map((k) => `${k}=0|1`).join(' ')}`);
      } else rules[key] = m[2] === '1' || m[2] === 'true';
    }
  }
  const terrainLines = parsed.sections.get('terrain');
  if (!terrainLines || terrainLines.length === 0) errors.push('missing [terrain] section');
  fail();

  // Grid size and the authored part.
  const sizeHeader = header('size');
  let w: number;
  let h: number;
  if (sizeHeader) {
    const s = ints(sizeHeader, 2);
    w = s?.[0] ?? 0;
    h = s?.[1] ?? 0;
  } else if (symmetry !== 'none') {
    errors.push('maps with symmetry need a "# size: W H" header');
    w = 0;
    h = 0;
  } else {
    w = terrainLines![0]!.text.length;
    h = terrainLines!.length;
  }
  if (w < 1 || h < 1 || w > MAX_MAP_EDGE || h > MAX_MAP_EDGE) errors.push(`size ${w}x${h} must be 1 to ${MAX_MAP_EDGE} on each edge`);
  fail();

  const halfW = (w + 1) >> 1;
  const halfH = (h + 1) >> 1;
  const authorW = symmetry === 'mirror-x' || symmetry === 'mirror-xy' ? halfW : w;
  const authorH = symmetry === 'none' || symmetry === 'mirror-x' ? h : halfH;
  /** True for cells the author wrote; the rest are generated. */
  const authored = (x: number, y: number): boolean => {
    if (symmetry === 'none') return true;
    if (symmetry === 'mirror-x') return x < halfW;
    if (symmetry === 'mirror-y') return y < halfH;
    if (symmetry === 'mirror-xy') return x < halfW && y < halfH;
    if (y < (h >> 1)) return true;
    return (h & 1) === 1 && y === h >> 1 && x < halfW;
  };
  type Mirror = (x: number, y: number) => [number, number];
  const flipX: Mirror = (x, y) => [w - 1 - x, y];
  const flipY: Mirror = (x, y) => [x, h - 1 - y];
  const flipXY: Mirror = (x, y) => [w - 1 - x, h - 1 - y];
  /** The mirror images the symmetry makes of an authored cell, in slot order. */
  const mirrors: Mirror[] =
    symmetry === 'mirror-x' ? [flipX] : symmetry === 'mirror-y' ? [flipY] : symmetry === 'point' ? [flipXY] : symmetry === 'mirror-xy' ? [flipX, flipY, flipXY] : [];
  /** Name suffix for each mirror image of a named bridge. */
  const bridgeSuffix = symmetry === 'mirror-xy' ? ['_x', '_y', '_xy'] : ['_mirror'];
  /** Mirrors a footprint and returns its new top-left anchor. */
  const mirrorRect = (m: Mirror, x: number, y: number, rw: number, rh: number): [number, number] => {
    const [ax, ay] = m(x, y);
    const [bx, by] = m(x + rw - 1, y + rh - 1);
    return [Math.min(ax, bx), Math.min(ay, by)];
  };

  const checkGrid = (section: string, lines: Line[], allowed: (ch: string) => boolean) => {
    if (lines.length !== authorH) {
      const where = symmetry === 'none' ? '' : ` (the authored part with symmetry ${symmetry})`;
      errors.push(`[${section}]: ${lines.length} rows, expected ${authorH}${where}`);
    }
    for (const row of lines) {
      if (row.text.length !== authorW) errors.push(`line ${row.line}: [${section}] row has ${row.text.length} characters, expected ${authorW}`);
      for (let x = 0; x < row.text.length; x++) {
        const ch = row.text[x]!;
        if (!allowed(ch)) errors.push(`line ${row.line}, column ${x + 1}: unknown [${section}] character "${ch}"`);
      }
    }
  };
  const INLINE = new Set(['T', 'C', 'M', 'w', '1', '2', '3', '4', '5', '6', '7', '8', ...Object.keys(RESOURCE_LEGEND)]);
  checkGrid('terrain', terrainLines!, (ch) => ch in TERRAIN_LEGEND || INLINE.has(ch));
  const resourceLines = parsed.sections.get('resources');
  if (resourceLines) checkGrid('resources', resourceLines, (ch) => ch === '.' || ch in RESOURCE_LEGEND);
  fail();

  // Authored cells, with inline objects and starts pulled out.
  const n = w * h;
  const terr: string[] = new Array<string>(n).fill('.');
  const res: string[] = new Array<string>(n).fill('.');
  const objects: Obj[] = [];
  const starts: Start[] = [];
  terrainLines!.forEach((row, y) => {
    for (let x = 0; x < authorW; x++) {
      if (!authored(x, y)) continue;
      const ch = row.text[x]!;
      const c = y * w + x;
      if (ch === 'T') objects.push({ json: { kind: 'tree', type: 'tree', x, y, w: 1, h: 1 }, line: row.line });
      else if (ch === 'C') objects.push({ json: { kind: 'tree', type: 'tree_clump', x, y, w: 2, h: 2 }, line: row.line });
      else if (ch === 'M') objects.push({ json: { kind: 'oreMine', type: 'ore_mine', x, y }, line: row.line });
      else if (ch >= '1' && ch <= '8') starts.push({ slot: Number(ch) - 1, x, y, line: row.line });
      else if (ch in RESOURCE_LEGEND) res[c] = ch;
      else terr[c] = ch;
    }
  });
  resourceLines?.forEach((row, y) => {
    for (let x = 0; x < authorW; x++) {
      if (!authored(x, y)) continue;
      const ch = row.text[x]!;
      if (ch === '.') continue;
      const c = y * w + x;
      if (res[c] !== '.') errors.push(`line ${row.line}, column ${x + 1}: resource also set in [terrain]`);
      res[c] = ch;
    }
  });

  // Line sections.
  const inGrid = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h;
  const lineNums = (l: Line, parts: string[], what: string): number[] | null => {
    if (parts.some((p) => !/^\d+$/.test(p))) {
      errors.push(`line ${l.line}: ${what} expects whole numbers, got "${l.text}"`);
      return null;
    }
    return parts.map(Number);
  };
  const needAuthored = (l: Line, x: number, y: number) => {
    if (!inGrid(x, y)) errors.push(`line ${l.line}: (${x},${y}) is outside the ${w}x${h} grid`);
    else if (!authored(x, y)) errors.push(`line ${l.line}: (${x},${y}) is in the generated part; with symmetry ${symmetry}, place it in the authored part`);
  };
  const idOk = (l: Line, id: string) => {
    if (!/^[a-z][a-z0-9_]*$/.test(id)) errors.push(`line ${l.line}: "${id}" must be lowercase snake_case`);
  };

  for (const l of parsed.sections.get('objects') ?? []) {
    const [kind, ...rest] = l.text.split(/\s+/);
    if (kind === 'tree' || kind === 'clump' || kind === 'mine') {
      const nums = lineNums(l, rest.slice(0, 2), kind);
      if (!nums || rest.length < 2 || rest.length > 3 || (kind === 'mine' && rest.length !== 2)) {
        if (nums) errors.push(`line ${l.line}: expected "${kind} X Y${kind === 'mine' ? '' : ' [type]'}"`);
        continue;
      }
      const [x, y] = nums as [number, number];
      needAuthored(l, x, y);
      if (kind === 'mine') objects.push({ json: { kind: 'oreMine', type: 'ore_mine', x, y }, line: l.line });
      else {
        const size = kind === 'clump' ? 2 : 1;
        const type = rest[2] ?? (kind === 'clump' ? 'tree_clump' : 'tree');
        idOk(l, type);
        objects.push({ json: { kind: 'tree', type, x, y, w: size, h: size }, line: l.line });
      }
    } else if (kind === 'civilian') {
      if (rest.length !== 3 && rest.length !== 5) {
        errors.push(`line ${l.line}: expected "civilian X Y TYPE [W H]"`);
        continue;
      }
      const nums = lineNums(l, [rest[0]!, rest[1]!, ...rest.slice(3)], kind);
      if (!nums) continue;
      const [x, y, ow = 1, oh = 1] = nums as [number, number, number?, number?];
      idOk(l, rest[2]!);
      needAuthored(l, x, y);
      objects.push({ json: { kind: 'civilian', type: rest[2]!, x, y, w: ow, h: oh, owner: 'neutral' }, line: l.line });
    } else if (kind === 'wall') {
      if (rest.length !== 5) {
        errors.push(`line ${l.line}: expected "wall TYPE X1 Y1 X2 Y2"`);
        continue;
      }
      idOk(l, rest[0]!);
      const nums = lineNums(l, rest.slice(1), kind);
      if (!nums) continue;
      const [x1, y1, x2, y2] = nums as [number, number, number, number];
      const cells: [number, number][] = [];
      for (let y = Math.min(y1, y2); y <= Math.max(y1, y2); y++) {
        for (let x = Math.min(x1, x2); x <= Math.max(x1, x2); x++) {
          needAuthored(l, x, y);
          cells.push([x, y]);
        }
      }
      objects.push({ json: { kind: 'wall', type: rest[0]!, cells }, line: l.line });
    } else errors.push(`line ${l.line}: unknown object "${kind}"; use tree, clump, mine, civilian or wall`);
  }

  for (const l of parsed.sections.get('starts') ?? []) {
    const nums = lineNums(l, l.text.split(/\s+/), 'a start');
    if (!nums) continue;
    const [p, x, y] = nums;
    if (nums.length !== 3 || p === undefined || x === undefined || y === undefined || p < 1 || p > 8) {
      errors.push(`line ${l.line}: expected "P X Y" with player P from 1 to 8`);
      continue;
    }
    needAuthored(l, x, y);
    starts.push({ slot: p - 1, x, y, line: l.line });
  }

  const named: NamedBridge[] = [];
  for (const l of parsed.sections.get('bridges') ?? []) {
    const [id, xs, ys, ...opts] = l.text.split(/\s+/);
    const nums = xs !== undefined && ys !== undefined ? lineNums(l, [xs, ys], 'a bridge') : null;
    if (!id || !nums) {
      if (!id || xs === undefined || ys === undefined) errors.push(`line ${l.line}: expected "ID X Y [hp=N] [repairable=0]"`);
      continue;
    }
    idOk(l, id);
    const b: NamedBridge = { id, base: id, x: nums[0]!, y: nums[1]!, hp: DEFAULT_BRIDGE_HP, repairable: true, line: l.line };
    for (const opt of opts) {
      const hp = /^hp=(\d+)$/.exec(opt);
      const rep = /^repairable=(0|1)$/.exec(opt);
      if (hp && Number(hp[1]) > 0) b.hp = Number(hp[1]);
      else if (rep) b.repairable = rep[1] === '1';
      else errors.push(`line ${l.line}: unknown bridge option "${opt}"`);
    }
    needAuthored(l, b.x, b.y);
    named.push(b);
  }

  const waypoints: Record<string, { x: number; y: number }> = {};
  for (const l of parsed.sections.get('waypoints') ?? []) {
    const [wpName, ...rest] = l.text.split(/\s+/);
    const nums = rest.length === 2 ? lineNums(l, rest, 'a waypoint') : null;
    if (!wpName || !nums) {
      if (rest.length !== 2) errors.push(`line ${l.line}: expected "NAME X Y"`);
      continue;
    }
    idOk(l, wpName);
    if (wpName in waypoints) errors.push(`line ${l.line}: waypoint "${wpName}" appears twice`);
    waypoints[wpName] = { x: nums[0]!, y: nums[1]! };
  }

  const expansions: { x: number; y: number; near?: number }[] = [];
  const chokepoints: { x: number; y: number; r: number }[] = [];
  for (const l of parsed.sections.get('ai') ?? []) {
    const [kind, ...rest] = l.text.split(/\s+/);
    const nums = lineNums(l, rest, `an ai ${kind ?? ''} hint`);
    if (!nums) continue;
    if (kind === 'expansion' && (nums.length === 2 || nums.length === 3)) {
      const [x, y, p] = nums as [number, number, number?];
      needAuthored(l, x, y);
      if (p !== undefined && (p < 1 || p > 8)) errors.push(`line ${l.line}: expansion player must be 1 to 8`);
      expansions.push(p === undefined ? { x, y } : { x, y, near: p - 1 });
    } else if (kind === 'chokepoint' && nums.length === 3) {
      const [x, y, r] = nums as [number, number, number];
      needAuthored(l, x, y);
      chokepoints.push({ x, y, r });
    } else errors.push(`line ${l.line}: expected "expansion X Y [P]" or "chokepoint X Y R"`);
  }
  fail();

  // Symmetry: generate the rest of the grid and mirror the lists.
  if (symmetry !== 'none') {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (authored(x, y)) continue;
        // Every mirror is its own inverse, so the source is the image that lands in the authored part.
        const m = mirrors.find((f) => authored(...f(x, y)))!;
        const [sx, sy] = m(x, y);
        terr[y * w + x] = terr[sy * w + sx]!;
        res[y * w + x] = res[sy * w + sx]!;
      }
    }
    const authoredObjects = [...objects];
    const authoredStarts = [...starts];
    const authoredBridges = [...named];
    const authoredExpansions = [...expansions];
    const authoredChokepoints = [...chokepoints];
    mirrors.forEach((m, mi) => {
      const k = mi + 1;
      for (const o of authoredObjects) {
        const j = o.json;
        let copy: MapObjectJson;
        if (j.kind === 'wall') {
          const cells = j.cells.map(([x, y]) => m(x, y));
          if (cells.every(([x, y], i) => x === j.cells[i]![0] && y === j.cells[i]![1])) continue;
          copy = { ...j, cells };
        } else {
          const ow = j.kind === 'oreMine' ? 1 : (j.w ?? 1);
          const oh = j.kind === 'oreMine' ? 1 : (j.h ?? 1);
          const [mx, my] = mirrorRect(m, j.x, j.y, ow, oh);
          if (mx === j.x && my === j.y) continue;
          copy = { ...j, x: mx, y: my };
        }
        objects.push({ json: copy, line: o.line });
      }
      for (const s of authoredStarts) {
        const [mx, my] = m(s.x, s.y);
        if (mx === s.x && my === s.y) continue;
        const slot = s.slot + k * authoredStarts.length;
        if (slot > 7) errors.push(`line ${s.line}: mirrored start would be player ${slot + 1}, over 8`);
        starts.push({ slot, x: mx, y: my, line: s.line });
      }
      for (const b of authoredBridges) {
        const [mx, my] = m(b.x, b.y);
        if (mx !== b.x || my !== b.y) named.push({ ...b, id: `${b.id}${bridgeSuffix[mi]}`, x: mx, y: my });
      }
      for (const e of authoredExpansions) {
        const [mx, my] = m(e.x, e.y);
        if (mx === e.x && my === e.y) continue;
        expansions.push(e.near === undefined ? { x: mx, y: my } : { x: mx, y: my, near: e.near + k * authoredStarts.length });
      }
      for (const c of authoredChokepoints) {
        const [mx, my] = m(c.x, c.y);
        if (mx !== c.x || my !== c.y) chokepoints.push({ x: mx, y: my, r: c.r });
      }
    });
  }

  // Walls drawn with w: one wall object per 4-connected group.
  const groups = (ch: string): number[][] => {
    const seen = new Uint8Array(n);
    const out: number[][] = [];
    for (let c0 = 0; c0 < n; c0++) {
      if (seen[c0] || terr[c0] !== ch) continue;
      const cells: number[] = [];
      const stack = [c0];
      seen[c0] = 1;
      while (stack.length > 0) {
        const c = stack.pop()!;
        cells.push(c);
        const x = c % w;
        const next = [x > 0 ? c - 1 : -1, x < w - 1 ? c + 1 : -1, c - w, c + w];
        for (const d of next) {
          if (d >= 0 && d < n && !seen[d] && terr[d] === ch) {
            seen[d] = 1;
            stack.push(d);
          }
        }
      }
      out.push(cells.sort((a, b) => a - b));
    }
    return out;
  };
  const xy = (c: number): [number, number] => [c % w, (c - (c % w)) / w];
  for (const cells of groups('w')) {
    for (const c of cells) terr[c] = '.';
    objects.push({ json: { kind: 'wall', type: 'sandbag', cells: cells.map(xy) }, line: 0 });
  }

  // Bridges: one per 4-connected group of deck cells.
  const bridgeGroups = groups('#');
  const groupOf = new Int32Array(n).fill(-1);
  bridgeGroups.forEach((cells, i) => cells.forEach((c) => (groupOf[c] = i)));
  const groupName: (NamedBridge | null)[] = bridgeGroups.map(() => null);
  for (const b of named) {
    const g = inGrid(b.x, b.y) ? groupOf[b.y * w + b.x]! : -1;
    const existing = g >= 0 ? groupName[g] : null;
    if (g < 0) errors.push(`line ${b.line}: bridge "${b.id}" at (${b.x},${b.y}) is not on a bridge deck (#)`);
    else if (!existing) groupName[g] = b;
    // A mirrored name that lands on its own bridge (one deck across the axis) is dropped.
    else if (existing.base !== b.base) {
      errors.push(`line ${b.line}: bridge at (${b.x},${b.y}) is already named "${existing.id}"`);
    }
  }
  let unnamed = 0;
  const bridges = bridgeGroups.map((cells, i) => {
    const b = groupName[i];
    let river = 0;
    let water = 0;
    for (const c of cells) {
      const x = c % w;
      for (const d of [x > 0 ? c - 1 : -1, x < w - 1 ? c + 1 : -1, c - w, c + w]) {
        if (d < 0 || d >= n) continue;
        if (terr[d] === 'r' || terr[d] === 'f') river++;
        else if (terr[d] === '~') water++;
      }
    }
    return {
      id: b ? b.id : `bridge_${++unnamed}`,
      cells: cells.map(xy),
      hp: b ? b.hp : DEFAULT_BRIDGE_HP,
      repairable: b ? b.repairable : true,
      under: water > river ? ('water' as const) : ('river' as const),
    };
  });
  fail();

  // Bounds.
  let bounds = { x: 0, y: 0, w, h };
  const boundsHeader = header('bounds');
  if (boundsHeader) {
    const b = ints(boundsHeader, 4);
    if (b) bounds = { x: b[0]!, y: b[1]!, w: b[2]!, h: b[3]! };
  }
  fail();

  const rows = (grid: string[]): string[] => {
    const out: string[] = [];
    for (let y = 0; y < h; y++) out.push(grid.slice(y * w, y * w + w).join(''));
    return out;
  };
  const hasResources = res.some((ch) => ch !== '.');
  starts.sort((a, b) => a.slot - b.slot);
  const idHeader = header('id');

  return {
    format: MAP_FORMAT,
    version: MAP_VERSION,
    id: idHeader?.text || fallbackId,
    name,
    author: header('author')?.text ?? '',
    description: header('description')?.text ?? '',
    theater: theater as (typeof THEATERS)[number],
    size: { w, h },
    bounds,
    players,
    seed,
    terrain: { legend: { ...TERRAIN_LEGEND }, rows: rows(terr) },
    ...(hasResources ? { resources: { legend: { ...RESOURCE_LEGEND }, rows: rows(res) } } : {}),
    objects: objects.map((o) => o.json),
    bridges,
    starts: starts.map((s) => ({ slot: s.slot, x: s.x, y: s.y })),
    waypoints,
    ai: { expansions, chokepoints },
    rules: {
      oreGrows: rules.oreGrows ?? true,
      oreSpreads: rules.oreSpreads ?? true,
      shroudRegrows: rules.shroudRegrows ?? false,
      naval: rules.naval ?? false,
    },
  };
}

// ---- Compile, check, report ----

export interface CompiledMap {
  json: MapJsonInput;
  map: GameMap;
  ore: OreReport;
}

export interface CompileOptions {
  /** Run the start count and reachability checks (default true). */
  checks?: boolean;
}

/** Compiles one map source. Throws MapCompileError listing every problem. */
export function compileMapText(text: string, file: string, content: MapContent, options: CompileOptions = {}): CompiledMap {
  const fallbackId = basename(file).replace(/\.map\.txt$/, '').replace(/[^a-z0-9-]/gi, '-').toLowerCase();
  const json = buildMapJson(parseMapText(text, file), fallbackId);
  let map: GameMap;
  try {
    map = loadMap(json, content.terrain);
  } catch (e) {
    if (e instanceof MapLoadError) throw new MapCompileError(file, e.errors);
    throw e;
  }
  if (options.checks !== false) {
    const problems: string[] = [];
    if (map.starts.length < map.players.max) {
      problems.push(`map allows ${map.players.max} players but has ${map.starts.length} start(s)`);
    }
    problems.push(...checkStartsReachable(map, content.navalRadius));
    if (problems.length > 0) throw new MapCompileError(file, problems);
  }
  return { json, map, ore: oreReport(map, content.values) };
}

/** JSON text with each [x, y] pair kept on one line. */
export function formatMapJson(json: MapJsonInput): string {
  return `${JSON.stringify(json, null, 2).replace(/\[\s+(\d+),\s+(\d+)\s+\]/g, '[$1, $2]')}\n`;
}

export function formatReport(compiled: CompiledMap): string {
  const { map, ore } = compiled;
  const zones = MAP_LOCOMOTORS.map((name, i) => `${name} ${map.zones.counts[i]}`).join(', ');
  const lines = [
    `${map.id}: ${map.w}x${map.h}, bounds ${map.bounds.w}x${map.bounds.h}, ${map.starts.length} starts, ${map.bridges.length} bridge(s), zones ${zones}`,
    `  resources: ${ore.oreCells} ore cells, ${ore.gemCells} gem cells, ${ore.total} credits harvestable`,
  ];
  map.starts.forEach((s, i) => lines.push(`  player ${s.slot + 1} at (${s.x},${s.y}): ${ore.perStart[i]} credits nearest`));
  return lines.join('\n');
}

function main(args: string[]): number {
  const files = args.length > 0 ? args : readdirSync(MAPS_DIR).filter((f) => f.endsWith('.map.txt')).sort().map((f) => MAPS_DIR + f);
  if (files.length === 0) {
    console.error(`No .map.txt files in ${MAPS_DIR}`);
    return 1;
  }
  const content = readMapContent();
  mkdirSync(OUT_DIR, { recursive: true });
  let failed = 0;
  const ids = new Set<string>();
  for (const file of files) {
    try {
      const compiled = compileMapText(readFileSync(file, 'utf8'), file, content);
      if (ids.has(compiled.map.id)) throw new MapCompileError(file, [`map id "${compiled.map.id}" is used by another map`]);
      ids.add(compiled.map.id);
      writeFileSync(`${OUT_DIR}${compiled.map.id}.json`, formatMapJson(compiled.json));
      console.log(formatReport(compiled));
    } catch (e) {
      failed++;
      console.error(e instanceof Error ? e.message : String(e));
    }
  }
  console.log(`${files.length - failed} of ${files.length} map(s) compiled to ${OUT_DIR}`);
  return failed > 0 ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = main(process.argv.slice(2));
}
