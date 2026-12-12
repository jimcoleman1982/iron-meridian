/**
 * Loads an `rts-map` version 1 JSON into a GameMap (research/07 section 6,
 * load-time pipeline steps 1 to 4; autotiling is the renderer's job).
 *
 * Pure and headless: no I/O, integers only. The caller passes the land type
 * definitions from src/content/terrain.json so movement speeds and the
 * buildable flag come from content, not from this file.
 */
import * as v from 'valibot';
import type { TerrainDef } from '../rules/schema';
import {
  GEM_AUTO_STAGE,
  LAND,
  LAND_COUNT,
  LAND_IDS,
  LOCO,
  LOCO_COUNT,
  MAX_MAP_EDGE,
  MAX_STAGE,
  MapJsonSchema,
  ORE_AUTO_STAGE,
  RES,
  type GameMap,
  type LandId,
  type MapBridge,
  type MapJson,
  type MapStart,
  type PlacedObject,
} from './types';
import { buildZones } from './zones';

export class MapLoadError extends Error {
  readonly errors: string[];
  constructor(mapId: string, errors: string[]) {
    super(`map ${mapId}: ${errors.length} error(s)\n  - ${errors.join('\n  - ')}`);
    this.name = 'MapLoadError';
    this.errors = errors;
  }
}

/** Most problems reported per category before the loader stops listing them. */
const MAX_LISTED = 20;
/** Marks a resource cell whose stage comes from the neighbor rule. */
const AUTO = 255;

/**
 * Land types with no row of their own in terrain.json borrow another's
 * speeds: a ford crosses like rough ground and a bridge deck like road
 * (research/07 section 2 passability table). Neither is buildable.
 */
const LAND_ALIASES: Partial<Record<LandId, LandId>> = { ford: 'rough', bridge: 'road' };

/** Builds the speed table `[land * LOCO_COUNT + loco]` and the buildable flags from content. */
export function buildMovementTable(terrain: readonly TerrainDef[]): { speed: Uint8Array; buildable: Uint8Array } {
  const speed = new Uint8Array(LAND_COUNT * LOCO_COUNT);
  const buildable = new Uint8Array(LAND_COUNT);
  const byId = new Map(terrain.map((t) => [t.id, t]));
  LAND_IDS.forEach((id, code) => {
    let def = byId.get(id);
    let isBuildable = def?.buildable ?? false;
    if (!def) {
      const alias = LAND_ALIASES[id];
      def = alias ? byId.get(alias) : undefined;
      isBuildable = false;
    }
    if (!def) throw new Error(`terrain content has no land type "${id}"`);
    const base = code * LOCO_COUNT;
    speed[base + LOCO.foot] = def.speed.foot;
    speed[base + LOCO.wheel] = def.speed.wheel;
    speed[base + LOCO.track] = def.speed.track;
    speed[base + LOCO.float] = def.speed.float;
    speed[base + LOCO.wing] = 100;
    buildable[code] = isBuildable ? 1 : 0;
  });
  return { speed, buildable };
}

/** Validates map JSON shape and returns it with defaults filled in. Throws MapLoadError. */
export function parseMapJson(json: unknown): MapJson {
  const result = v.safeParse(MapJsonSchema, json);
  if (result.success) return result.output;
  const id = typeof json === 'object' && json !== null && 'id' in json ? String((json as { id: unknown }).id) : '(unknown)';
  throw new MapLoadError(
    id,
    result.issues.map((issue) => {
      const path = v.getDotPath(issue);
      return path ? `${path}: ${issue.message}` : issue.message;
    }),
  );
}

/** Loads a map from JSON. Throws MapLoadError listing every problem found. */
export function loadMap(json: unknown, terrain: readonly TerrainDef[]): GameMap {
  const m = parseMapJson(json);
  const errors: string[] = [];
  const err = (msg: string) => {
    if (errors.length < MAX_LISTED * 4) errors.push(msg);
  };
  const { w, h } = m.size;
  const n = w * h;
  const inGrid = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h;
  const b = m.bounds;
  const inBounds = (x: number, y: number) => x >= b.x && y >= b.y && x < b.x + b.w && y < b.y + b.h;

  if (w > MAX_MAP_EDGE || h > MAX_MAP_EDGE) err(`size ${w}x${h} is over ${MAX_MAP_EDGE}x${MAX_MAP_EDGE}`);
  if (b.x + b.w > w || b.y + b.h > h) err(`bounds ${b.x},${b.y} ${b.w}x${b.h} do not fit inside the ${w}x${h} grid`);
  if (m.players.min > m.players.max) err(`players min ${m.players.min} is over max ${m.players.max}`);

  // 1. Terrain rows to base land.
  const baseLand = new Uint8Array(n);
  checkRows('terrain', m.terrain.rows, w, h, (ch) => ch in m.terrain.legend, err);
  if (errors.length > 0) throw new MapLoadError(m.id, errors);
  m.terrain.rows.forEach((row, y) => {
    for (let x = 0; x < w; x++) baseLand[y * w + x] = LAND[m.terrain.legend[row[x]!]!];
  });

  const { speed, buildable } = buildMovementTable(terrain);
  const groundOk = (land: number) => (speed[land * LOCO_COUNT + LOCO.foot] ?? 0) > 0 && land !== LAND.bridge;
  const at = (x: number, y: number) => `(${x},${y})`;

  // 2. Resources, with stages resolved by the neighbor rule where auto.
  const resType = new Uint8Array(n);
  const resStage = new Uint8Array(n);
  if (m.resources) {
    const res = m.resources;
    checkRows('resources', res.rows, w, h, (ch) => ch === '.' || ch in res.legend, err);
    if (errors.length > 0) throw new MapLoadError(m.id, errors);
    let listed = 0;
    res.rows.forEach((row, y) => {
      for (let x = 0; x < w; x++) {
        const entry = res.legend[row[x]!];
        if (!entry) continue;
        const c = y * w + x;
        if (!groundOk(baseLand[c]!)) {
          if (listed++ < MAX_LISTED) err(`resources: ${entry.type} at ${at(x, y)} sits on ${LAND_IDS[baseLand[c]!]}, not open ground`);
          continue;
        }
        if (entry.stage !== 'auto' && entry.stage > MAX_STAGE[entry.type]) {
          err(`resources: legend "${row[x]}" stage ${entry.stage} is over the ${entry.type} maximum ${MAX_STAGE[entry.type]}`);
        }
        resType[c] = entry.type === 'ore' ? RES.ore : RES.gems;
        resStage[c] = entry.stage === 'auto' ? AUTO : entry.stage;
      }
    });
    resolveAutoStages(w, h, resType, resStage);
  }

  // 3. Objects and their occupancy.
  const objectAt = new Int16Array(n).fill(-1);
  const objects: PlacedObject[] = [];
  m.objects.forEach((o, index) => {
    const cells: number[] = [];
    let x0: number;
    let y0: number;
    if (o.kind === 'wall') {
      x0 = o.cells[0]![0];
      y0 = o.cells[0]![1];
      for (const [x, y] of o.cells) cells.push(y * w + x);
    } else {
      x0 = o.x;
      y0 = o.y;
      const ow = o.kind === 'oreMine' ? 1 : o.w;
      const oh = o.kind === 'oreMine' ? 1 : o.h;
      for (let dy = 0; dy < oh; dy++) for (let dx = 0; dx < ow; dx++) cells.push((y0 + dy) * w + x0 + dx);
      if (x0 + ow > w || y0 + oh > h) {
        err(`objects[${index}] ${o.kind} at ${at(x0, y0)} does not fit inside the grid`);
        return;
      }
    }
    cells.sort((a, c) => a - c);
    for (const c of cells) {
      const x = c % w;
      const y = (c - x) / w;
      if (!inGrid(x, y)) err(`objects[${index}] ${o.kind} cell ${at(x, y)} is outside the grid`);
      else if (objectAt[c]! >= 0) err(`objects[${index}] ${o.kind} at ${at(x, y)} overlaps objects[${objectAt[c]}]`);
      else if (!groundOk(baseLand[c]!)) err(`objects[${index}] ${o.kind} at ${at(x, y)} sits on ${LAND_IDS[baseLand[c]!]}`);
      else if (resType[c] !== RES.none) err(`objects[${index}] ${o.kind} at ${at(x, y)} sits on ore or gems`);
      else objectAt[c] = index;
    }
    objects.push({
      kind: o.kind,
      type: o.type,
      x: x0,
      y: y0,
      owner: o.kind === 'civilian' ? o.owner : 'neutral',
      cells,
    });
  });

  // 4. Bridges group the bridge deck cells.
  const bridgeAt = new Int16Array(n).fill(-1);
  const bridges: MapBridge[] = [];
  const bridgeIds = new Set<string>();
  m.bridges.forEach((br, index) => {
    if (bridgeIds.has(br.id)) err(`bridges: duplicate id "${br.id}"`);
    bridgeIds.add(br.id);
    const cells: number[] = [];
    for (const [x, y] of br.cells) {
      const c = y * w + x;
      if (!inGrid(x, y)) err(`bridges.${br.id}: cell ${at(x, y)} is outside the grid`);
      else if (baseLand[c] !== LAND.bridge) err(`bridges.${br.id}: cell ${at(x, y)} is ${LAND_IDS[baseLand[c]!]}, not bridge`);
      else if (bridgeAt[c]! >= 0) err(`bridges.${br.id}: cell ${at(x, y)} is already in bridge "${bridges[bridgeAt[c]!]?.id}"`);
      else {
        bridgeAt[c] = index;
        cells.push(c);
      }
    }
    cells.sort((a, c) => a - c);
    bridges.push({
      id: br.id,
      cells,
      hp: br.hp,
      maxHp: br.hp,
      repairable: br.repairable,
      under: br.under === 'water' ? LAND.water : LAND.river,
    });
  });
  let unlisted = 0;
  for (let c = 0; c < n; c++) {
    if (baseLand[c] === LAND.bridge && bridgeAt[c]! < 0 && unlisted++ < MAX_LISTED) {
      const x = c % w;
      err(`bridge deck at ${at(x, (c - x) / w)} is not listed in any bridge`);
    }
  }

  // 5. Effective land: walls, then ore over open ground.
  const wallAt = new Uint8Array(n);
  for (const o of objects) if (o.kind === 'wall') for (const c of o.cells) wallAt[c] = 1;
  const land = new Uint8Array(n);
  for (let c = 0; c < n; c++) land[c] = effectiveLand(baseLand[c]!, resType[c]!, wallAt[c]!);

  // 6. Starts: inside bounds, on buildable land, free of objects, unique slots.
  const starts: MapStart[] = [];
  const slots = new Set<number>();
  for (const s of m.starts) {
    const c = s.y * w + s.x;
    if (slots.has(s.slot)) err(`starts: slot ${s.slot} is used twice`);
    slots.add(s.slot);
    if (!inBounds(s.x, s.y)) err(`starts: slot ${s.slot} at ${at(s.x, s.y)} is outside the bounds`);
    else if (buildable[land[c]!] !== 1) err(`starts: slot ${s.slot} at ${at(s.x, s.y)} is on ${LAND_IDS[land[c]!]}, which is not buildable`);
    else if (objectAt[c]! >= 0) err(`starts: slot ${s.slot} at ${at(s.x, s.y)} is under a ${objects[objectAt[c]!]?.kind}`);
    starts.push({ slot: s.slot, x: s.x, y: s.y, cell: c });
  }
  starts.sort((a, c) => a.slot - c.slot);
  starts.forEach((s, i) => {
    if (s.slot !== i) err(`starts: slots must run 0..${starts.length - 1} with no gaps`);
  });

  for (const [name, p] of Object.entries(m.waypoints)) {
    if (!inBounds(p.x, p.y)) err(`waypoints.${name} at ${at(p.x, p.y)} is outside the bounds`);
  }
  for (const e of m.ai.expansions) if (!inBounds(e.x, e.y)) err(`ai.expansions at ${at(e.x, e.y)} is outside the bounds`);
  for (const k of m.ai.chokepoints) if (!inBounds(k.x, k.y)) err(`ai.chokepoints at ${at(k.x, k.y)} is outside the bounds`);

  if (errors.length > 0) throw new MapLoadError(m.id, errors);

  const map: GameMap = {
    id: m.id,
    name: m.name,
    author: m.author,
    description: m.description,
    theater: m.theater,
    players: { ...m.players },
    seed: m.seed,
    rules: { ...m.rules },
    w,
    h,
    bounds: { ...b },
    baseLand,
    land,
    resType,
    resStage,
    objectAt,
    bridgeAt,
    speed,
    buildable,
    crushable: new Uint8Array(n),
    objects,
    bridges,
    starts,
    waypoints: m.waypoints,
    ai: m.ai,
    zones: { w, h, ids: [], counts: [] },
  };
  map.zones = buildZones(map);
  return map;
}

function checkRows(
  layer: string,
  rows: readonly string[],
  w: number,
  h: number,
  known: (ch: string) => boolean,
  err: (msg: string) => void,
): void {
  if (rows.length !== h) err(`${layer}: ${rows.length} rows, expected ${h}`);
  let listed = 0;
  rows.forEach((row, y) => {
    if (row.length !== w) {
      err(`${layer}: row ${y} has ${row.length} characters, expected ${w}`);
      return;
    }
    for (let x = 0; x < w; x++) {
      if (!known(row[x]!) && listed++ < MAX_LISTED) err(`${layer}: unknown character "${row[x]}" at row ${y}, column ${x}`);
    }
  });
}

/**
 * Fills AUTO stages from the count of the 8 neighbors holding any resource
 * (ore or gems), using the original tables. Neighbors off the grid count as
 * empty. Explicit stages are left alone and still count as neighbors.
 */
export function resolveAutoStages(w: number, h: number, resType: Uint8Array, resStage: Uint8Array): void {
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const c = y * w + x;
      if (resType[c] === RES.none || resStage[c] !== AUTO) continue;
      let count = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          const ny = y + dy;
          if (nx >= 0 && ny >= 0 && nx < w && ny < h && resType[ny * w + nx] !== RES.none) count++;
        }
      }
      resStage[c] = resType[c] === RES.ore ? ORE_AUTO_STAGE[count]! : GEM_AUTO_STAGE[count]!;
    }
  }
}

/** Land code a cell shows given its base land, resource and wall state. */
export function effectiveLand(base: number, res: number, wall: number): number {
  if (wall) return LAND.wall;
  if (res !== RES.none && base !== LAND.bridge) return LAND.ore;
  return base;
}

/**
 * Recomputes `land` for one cell after its base land, resource or wall
 * changed. Call zones `rebuild()` afterwards if passability changed.
 */
export function recalcLand(map: GameMap, cell: number): void {
  const o = map.objectAt[cell] ?? -1;
  const wall = o >= 0 && map.objects[o]?.kind === 'wall' ? 1 : 0;
  map.land[cell] = effectiveLand(map.baseLand[cell]!, map.resType[cell]!, wall);
}
