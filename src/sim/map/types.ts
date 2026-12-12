/**
 * Map format `rts-map` version 1 (research/07 section 6) and the runtime map
 * the loader builds from it.
 *
 * The JSON stores one terrain character per cell (the gameplay truth) and a
 * separate resource layer. Art is derived later by an autotiler. Everything
 * the loader builds is integer typed arrays indexed by `y * w + x`.
 */
import * as v from 'valibot';
import { IdSchema } from '../rules/schema';

export const MAP_FORMAT = 'rts-map';
export const MAP_VERSION = 1;
/** Hard cap on either map edge, from the original 128 x 128 grid. */
export const MAX_MAP_EDGE = 128;

export const THEATERS = ['temperate', 'snow'] as const;
export type Theater = (typeof THEATERS)[number];

/**
 * Land codes stored in `GameMap.land`. The first nine are the original land
 * classes (research/07 section 2); ford and bridge are ours. A ford is river
 * land that ground units can cross at rough speeds; a bridge deck moves like
 * road. Index in this list is the code.
 */
export const LAND_IDS = ['clear', 'rough', 'road', 'ore', 'beach', 'water', 'rock', 'wall', 'river', 'ford', 'bridge'] as const;
export type LandId = (typeof LAND_IDS)[number];
export const LAND = {
  clear: 0,
  rough: 1,
  road: 2,
  ore: 3,
  beach: 4,
  water: 5,
  rock: 6,
  wall: 7,
  river: 8,
  ford: 9,
  bridge: 10,
} as const satisfies Record<LandId, number>;
export const LAND_COUNT = LAND_IDS.length;

/**
 * Land names an author may put in a terrain legend. Ore is not here (it comes
 * from the resource layer) and walls normally come from wall objects.
 */
export const TERRAIN_NAMES = ['clear', 'rough', 'road', 'water', 'river', 'ford', 'beach', 'rock', 'bridge', 'wall'] as const;
export type TerrainName = (typeof TERRAIN_NAMES)[number];

/**
 * Movement classes for map connectivity. `wing` covers every aircraft
 * (rotor and fixed wing) and ignores terrain.
 */
export const MAP_LOCOMOTORS = ['foot', 'wheel', 'track', 'float', 'wing'] as const;
export type MapLocomotor = (typeof MAP_LOCOMOTORS)[number];
export const LOCO = { foot: 0, wheel: 1, track: 2, float: 3, wing: 4 } as const satisfies Record<MapLocomotor, number>;
export const LOCO_COUNT = MAP_LOCOMOTORS.length;
/**
 * Zone kinds: one per locomotor (indexed by LOCO) plus the crusher variant,
 * which moves like a track but may also cross crushable walls (research/02
 * section 5.6, research/07 section 2 "Zones").
 */
export const ZONE_CRUSHER = LOCO_COUNT;
export const ZONE_KINDS = LOCO_COUNT + 1;
/** Ground locomotors, used for the "starts reach each other by land" check. */
export const GROUND_LOCOMOTORS = [LOCO.foot, LOCO.wheel, LOCO.track] as const;

/** Resource type codes stored in `GameMap.resType`. */
export const RES = { none: 0, ore: 1, gems: 2 } as const;
export const RESOURCE_TYPES = ['ore', 'gems'] as const;
export type ResourceType = (typeof RESOURCE_TYPES)[number];
/** Highest stage per type: ore 0..11, gems 0..2 (research/07 section 3, ra1-code). */
export const MAX_STAGE = { ore: 11, gems: 2 } as const;

/**
 * Initial stage from the number of the 8 neighbors that hold a resource,
 * used when a legend entry says `auto` (research/01 section 1.2, ra1-code).
 */
export const ORE_AUTO_STAGE = [0, 1, 3, 4, 6, 7, 8, 10, 11] as const;
export const GEM_AUTO_STAGE = [0, 0, 0, 1, 1, 1, 2, 2, 2] as const;

/** Default bridge strength (research/07 section 2, ra1-code BridgeStrength). */
export const DEFAULT_BRIDGE_HP = 1000;

// ---- JSON schema ----

const Coord = v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(MAX_MAP_EDGE - 1));
const Edge = v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(MAX_MAP_EDGE));
const PosInt = v.pipe(v.number(), v.integer(), v.minValue(1));
const CellPair = v.tuple([Coord, Coord]);
const LegendChar = v.pipe(v.string(), v.length(1, 'legend keys are single characters'));
const MapIdSchema = v.pipe(v.string(), v.regex(/^[a-z0-9][a-z0-9-]*$/, 'map ids are lowercase words joined by hyphens'));
const Footprint = { w: v.optional(PosInt, 1), h: v.optional(PosInt, 1) };

export const ResourceLegendEntrySchema = v.strictObject({
  type: v.picklist(RESOURCE_TYPES),
  stage: v.union([v.literal('auto'), v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(MAX_STAGE.ore))]),
});

export const MapObjectSchema = v.variant('kind', [
  v.strictObject({ kind: v.literal('tree'), type: IdSchema, x: Coord, y: Coord, ...Footprint }),
  v.strictObject({ kind: v.literal('oreMine'), type: v.optional(IdSchema, 'ore_mine'), x: Coord, y: Coord }),
  v.strictObject({
    kind: v.literal('civilian'),
    type: IdSchema,
    x: Coord,
    y: Coord,
    ...Footprint,
    owner: v.optional(v.string(), 'neutral'),
  }),
  v.strictObject({ kind: v.literal('wall'), type: IdSchema, cells: v.pipe(v.array(CellPair), v.minLength(1)) }),
]);
export type MapObjectJson = v.InferOutput<typeof MapObjectSchema>;

export const MapJsonSchema = v.strictObject({
  format: v.literal(MAP_FORMAT),
  version: v.literal(MAP_VERSION),
  id: MapIdSchema,
  name: v.pipe(v.string(), v.minLength(1)),
  author: v.optional(v.string(), ''),
  description: v.optional(v.string(), ''),
  theater: v.picklist(THEATERS),
  size: v.strictObject({ w: Edge, h: Edge }),
  bounds: v.strictObject({ x: Coord, y: Coord, w: Edge, h: Edge }),
  players: v.strictObject({
    min: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(8)),
    max: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(8)),
  }),
  /** Drives art variant picks only; the game seed is separate. */
  seed: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(0xffffffff)), 0),
  terrain: v.strictObject({
    legend: v.record(LegendChar, v.picklist(TERRAIN_NAMES)),
    rows: v.array(v.string()),
  }),
  resources: v.optional(
    v.strictObject({
      legend: v.record(LegendChar, ResourceLegendEntrySchema),
      rows: v.array(v.string()),
    }),
  ),
  objects: v.optional(v.array(MapObjectSchema), () => []),
  /** Hand art blocks for the renderer; the sim ignores them. */
  stamps: v.optional(
    v.array(v.strictObject({ template: v.string(), x: Coord, y: Coord, state: v.optional(v.string()) })),
    () => [],
  ),
  bridges: v.optional(
    v.array(
      v.strictObject({
        id: v.pipe(v.string(), v.minLength(1)),
        cells: v.pipe(v.array(CellPair), v.minLength(1)),
        hp: v.optional(PosInt, DEFAULT_BRIDGE_HP),
        repairable: v.optional(v.boolean(), true),
        /** Land the deck falls into when the bridge is destroyed. */
        under: v.optional(v.picklist(['water', 'river']), 'river'),
      }),
    ),
    () => [],
  ),
  starts: v.array(v.strictObject({ slot: v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(7)), x: Coord, y: Coord })),
  waypoints: v.optional(v.record(v.pipe(v.string(), v.minLength(1)), v.strictObject({ x: Coord, y: Coord })), () => ({})),
  ai: v.optional(
    v.strictObject({
      expansions: v.optional(
        v.array(v.strictObject({ x: Coord, y: Coord, near: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(7))) })),
        () => [],
      ),
      chokepoints: v.optional(v.array(v.strictObject({ x: Coord, y: Coord, r: v.pipe(v.number(), v.integer(), v.minValue(0)) })), () => []),
    }),
    () => ({ expansions: [], chokepoints: [] }),
  ),
  rules: v.optional(
    v.strictObject({
      oreGrows: v.optional(v.boolean(), true),
      oreSpreads: v.optional(v.boolean(), true),
      shroudRegrows: v.optional(v.boolean(), false),
      /** Starts must reach each other by water instead of by land. */
      naval: v.optional(v.boolean(), false),
    }),
    () => ({ oreGrows: true, oreSpreads: true, shroudRegrows: false, naval: false }),
  ),
});

/** Map JSON as written to disk (defaults may be omitted). */
export type MapJsonInput = v.InferInput<typeof MapJsonSchema>;
/** Map JSON after validation, with defaults filled in. */
export type MapJson = v.InferOutput<typeof MapJsonSchema>;
export type MapRules = MapJson['rules'];

// ---- Runtime map ----

export interface MapBounds {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PlacedObject {
  kind: MapObjectJson['kind'];
  type: string;
  /** Anchor (top-left) cell coordinates. Walls use their first cell. */
  x: number;
  y: number;
  owner: string;
  /** Cell indices the object occupies, ascending. */
  cells: number[];
}

export interface MapBridge {
  id: string;
  /** Cell indices of the deck, ascending. */
  cells: number[];
  hp: number;
  maxHp: number;
  repairable: boolean;
  /** Land code the deck becomes when the bridge falls (LAND.water or LAND.river). */
  under: number;
}

export interface MapStart {
  slot: number;
  x: number;
  y: number;
  cell: number;
}

/** The inputs zone building reads. GameMap satisfies it. */
export interface ZoneGrid {
  w: number;
  h: number;
  bounds: MapBounds;
  /** Effective land code per cell. */
  land: Uint8Array;
  /** Index into the map objects per cell, -1 when empty. Objects block ground and float movement. */
  objectAt: Int16Array;
  /** Speed percent per land and locomotor: `speed[land * LOCO_COUNT + loco]`, 0 is impassable. */
  speed: Uint8Array;
  /**
   * 1 where a crusher may cross a wall (a crushable wall on land a track can
   * drive). Optional: without it the crusher zone equals the track zone.
   */
  crushable?: Uint8Array;
}

/**
 * A zone grid plus the structure layer (card 401): the zones of a live world
 * treat a cell held by a structure as blocked. The map itself never carries
 * the layer; src/sim/map/cells.ts pairs it with the world's `buildingAt`.
 */
export interface BlockedGrid extends ZoneGrid {
  /** Structure id per cell, 0 when free (WorldState.buildingAt). */
  buildingAt?: ArrayLike<number>;
}

/** Connectivity zones per zone kind. Zone 0 means impassable; ids start at 1. */
export interface ZoneSet {
  w: number;
  h: number;
  /** One array per zone kind: indexed by LOCO, then ZONE_CRUSHER. */
  ids: Uint16Array[];
  /** Number of zones per zone kind. */
  counts: number[];
}

export interface GameMap extends ZoneGrid {
  id: string;
  name: string;
  author: string;
  description: string;
  theater: Theater;
  players: { min: number; max: number };
  seed: number;
  rules: MapRules;
  /** Land before overlays (no ore, no walls). Bridges and their fall state live here. */
  baseLand: Uint8Array;
  /** RES code per cell. */
  resType: Uint8Array;
  /** Resource stage per cell (ore 0..11, gems 0..2); 0 where there is no resource. */
  resStage: Uint8Array;
  /** Index into `bridges` per cell, -1 when not a bridge deck. */
  bridgeAt: Int16Array;
  /** 1 when buildable, per land code. */
  buildable: Uint8Array;
  /** Crushable wall cells (see ZoneGrid). The loader leaves it all 0; the world fills it from the wall rules. */
  crushable: Uint8Array;
  objects: PlacedObject[];
  bridges: MapBridge[];
  /** Sorted by slot. */
  starts: MapStart[];
  waypoints: Record<string, { x: number; y: number }>;
  ai: MapJson['ai'];
  zones: ZoneSet;
}
