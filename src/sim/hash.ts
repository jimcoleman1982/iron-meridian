/**
 * World hash for desync detection, replay checks and save/load tests.
 *
 * The hash covers an explicit field list, never "whatever is on the object",
 * so adding a cosmetic field cannot change it and forgetting a gameplay
 * field is a visible decision. Actors are visited in ascending id order and
 * the function refuses input that is out of order.
 *
 * Registering new state (card 204): every WorldState field and every field
 * of every actor component is listed in a coverage table below, typed so
 * that adding a field to WorldState, Actor, Position, Health or Mobile fails
 * the typecheck until it is listed here as hashed, derived or input.
 * tests/sim/serialize.test.ts then changes each field listed as hashed in a
 * live world and checks that the hash moves. A later card that adds state
 * lists it here, adds it to `hashableActor` or `hashWorldState`, and
 * regenerates the goldens (npm run golden:update) on purpose.
 */
import { fnvBigInt, fnvBool, fnvInit, fnvInt, fnvString, type Fnv } from '../core/hash';
import type { RngState } from '../core/rng';
import type { GameMap } from './map/types';
import type {
  Actor,
  AirState,
  Dying,
  HarvesterState,
  Health,
  InfantryState,
  LoanerState,
  Mission,
  Mobile,
  OreScanState,
  PadState,
  PlayerState,
  Position,
  ProductionItem,
  Projectile,
  ServiceState,
  StealthState,
  StructureState,
  SupportPowerState,
  VictoryState,
  Weapon,
  WorldState,
} from './types';

/**
 * How the hash treats a field:
 * - hashed: mixed into the hash,
 * - derived: follows from hashed fields (or is the same fact in another
 *   form), so hashing it adds nothing,
 * - input: commands waiting for their tick and their sequence counter. A
 *   replay feeds all its commands in up front while a live game feeds them
 *   as they are given, so these differ between two runs that play out
 *   identically; their effect is hashed once they apply.
 * - static: fixed by the map file and the rules (both pinned by a save's or
 *   replay's map id and rules hash), never changed by play,
 * - component: an actor component or the map, covered field by field below.
 */
export type HashCoverage = 'hashed' | 'derived' | 'input' | 'static' | 'component';

/** Every WorldState field. Adding one to WorldState fails the typecheck here until it is listed. */
export const STATE_HASH_COVERAGE: { readonly [K in keyof WorldState]-?: HashCoverage } = {
  version: 'derived',
  tick: 'hashed',
  rng: 'hashed',
  map: 'component',
  vehicleAt: 'hashed',
  buildingAt: 'hashed',
  infantrySpots: 'hashed',
  overlay: 'hashed',
  overlayType: 'hashed',
  overlayLevel: 'hashed',
  smudge: 'hashed',
  smudgeLevel: 'hashed',
  // Always false between ticks: zones are rebuilt at the end of the tick that set it.
  zonesDirty: 'derived',
  pathQueue: 'hashed',
  // Card 404: the ore scan's progress, its candidate lists and the ore mine timers (ORE_SCAN_HASH_COVERAGE).
  oreScan: 'hashed',
  // Card 405: how far the object counting has got, and the outcome (VICTORY_HASH_COVERAGE).
  victory: 'hashed',
  // Card 303: the spatial buckets follow from the actors' cells (rebuilt on load).
  buckets: 'derived',
  // Card 501: the revealed bits decide where a player may place a structure, so they are hashed. The
  // visibleNow counts and the looks follow from the actors' cells (rebuilt on load).
  revealed: 'hashed',
  visibleNow: 'derived',
  looks: 'derived',
  players: 'hashed',
  actors: 'hashed',
  nextId: 'hashed',
  nextSeq: 'input',
  pending: 'input',
};

/** Every GameMap field. A card that lets play change a static field must hash it and say so here. */
export const MAP_HASH_COVERAGE: { readonly [K in keyof GameMap]-?: HashCoverage } = {
  id: 'static',
  name: 'static',
  author: 'static',
  description: 'static',
  theater: 'static',
  players: 'static',
  seed: 'static',
  rules: 'static',
  w: 'static',
  h: 'static',
  bounds: 'static',
  baseLand: 'hashed',
  land: 'hashed',
  resType: 'hashed',
  resStage: 'hashed',
  objectAt: 'hashed',
  bridgeAt: 'static',
  speed: 'static',
  buildable: 'static',
  crushable: 'derived',
  objects: 'static',
  // Each bridge's hp is hashed; the rest of a bridge is static.
  bridges: 'hashed',
  starts: 'static',
  waypoints: 'static',
  ai: 'static',
  zones: 'derived',
};

/**
 * Every PlayerState field. Adding one to PlayerState fails the typecheck
 * here until it is listed (card 301 added the two house biases).
 */
export const PLAYER_HASH_COVERAGE: { readonly [K in keyof PlayerState]-?: HashCoverage } = {
  id: 'hashed',
  // Fixed at setup from the map's starts (a replay rebuilds it the same way); never changed by play.
  faction: 'static',
  credits: 'hashed',
  ore: 'hashed',
  // Card 404: storage is recomputed from the structures every tick; hashed anyway, like power output.
  oreCapacity: 'hashed',
  // The silosNeeded rate limit: history, like fundsAlertTick.
  silosAlertTick: 'hashed',
  firepowerPercent: 'hashed',
  armorPercent: 'hashed',
  // Card 303: fixed at setup like the faction, but it decides how units react, so it is hashed.
  ai: 'hashed',
  // Card 402: output and drain are recomputed from the structures every tick; hashed anyway, so a
  // divergence in the power pass shows at once. The rest follows from them, the structures and the rules.
  powerOutput: 'hashed',
  powerDrain: 'hashed',
  powerFraction: 'derived',
  lowPower: 'derived',
  radarOnline: 'derived',
  supportPowerPaused: 'derived',
  padReloadPercent: 'derived',
  // The advisor latch and its count are history, not derivable from the structures.
  powerAlert: 'hashed',
  powerSteadyTicks: 'hashed',
  // Card 403: the tech level and build biases are set at setup but decide what and how fast a player
  // builds, so they are hashed; the queues are covered item by item (PRODUCTION_ITEM_HASH_COVERAGE).
  techLevel: 'hashed',
  countryBuildPercent: 'hashed',
  difficultyBuildPercent: 'hashed',
  production: 'component',
  primaryFactory: 'hashed',
  // Last tick's buildable list: it only decides the newOptions and optionsLost events, which are output
  // and never read back, and it is the tech tree's answer for the structures as they stood. Saved, not hashed.
  options: 'derived',
  // The insufficientFunds rate limit: only decides an event, hashed anyway since it is history.
  fundsAlertTick: 'hashed',
  // Card 405: the alliance table decides targeting and victory; the live object count is kept
  // incrementally (hashed so a bookkeeping slip shows as a desync); defeat is final history.
  alliedWith: 'hashed',
  liveObjects: 'hashed',
  defeated: 'hashed',
  // Card 1201: the last-known enemy structures are history (a re-shroud keeps them), so they are hashed.
  knownStructures: 'hashed',
  // Card 802: the support powers held and their charge, covered field by field (SUPPORT_POWER_HASH_COVERAGE).
  supportPowers: 'component',
};

/** Every SupportPowerState field (card 802), all mixed in by hashWorld when the player holds any power. */
export const SUPPORT_POWER_HASH_COVERAGE: { readonly [K in keyof SupportPowerState]-?: HashCoverage } = {
  power: 'hashed',
  source: 'hashed',
  charge: 'hashed',
  spent: 'hashed',
};

/** Every VictoryState field (card 405), all mixed in by hashWorld. */
export const VICTORY_HASH_COVERAGE: { readonly [K in keyof VictoryState]-?: HashCoverage } = {
  counted: 'hashed',
  over: 'hashed',
  winner: 'hashed',
};

/** Every ProductionItem field (card 403). Adding one fails the typecheck here until it is listed. */
export const PRODUCTION_ITEM_HASH_COVERAGE: { readonly [K in keyof ProductionItem]-?: HashCoverage } = {
  defId: 'hashed',
  state: 'hashed',
  step: 'hashed',
  spent: 'hashed',
  cost: 'hashed',
  ticks: 'hashed',
  clock: 'hashed',
  waiting: 'hashed',
};

/** Every OreScanState field (card 404), all mixed in by hashWorld. */
export const ORE_SCAN_HASH_COVERAGE: { readonly [K in keyof OreScanState]-?: HashCoverage } = {
  phase: 'hashed',
  cursor: 'hashed',
  growth: 'hashed',
  growthSeen: 'hashed',
  spread: 'hashed',
  spreadSeen: 'hashed',
  mineTimers: 'hashed',
};

/** Production item fields mixed in after the def key, in this order (waiting as 0 or 1). */
export const PRODUCTION_ITEM_HASH_FIELDS = ['state', 'step', 'spent', 'cost', 'ticks', 'clock'] as const satisfies readonly (keyof ProductionItem)[];

/**
 * Every actor field and every field of every component. Adding a field to
 * Actor, Position, Health or Mobile fails the typecheck here until it is
 * listed. Leaf fields marked hashed are checked by the serialize tests.
 */
export const ACTOR_HASH_COVERAGE: {
  readonly actor: { readonly [K in keyof Actor]-?: HashCoverage };
  readonly pos: { readonly [K in keyof Position]-?: HashCoverage };
  readonly health: { readonly [K in keyof Health]-?: HashCoverage };
  readonly mobile: { readonly [K in keyof Mobile]-?: HashCoverage };
  readonly weapon: { readonly [K in keyof Weapon]-?: HashCoverage };
  readonly mission: { readonly [K in keyof Mission]-?: HashCoverage };
  readonly infantry: { readonly [K in keyof InfantryState]-?: HashCoverage };
  readonly projectile: { readonly [K in keyof Projectile]-?: HashCoverage };
  readonly dying: { readonly [K in keyof Dying]-?: HashCoverage };
  readonly structure: { readonly [K in keyof StructureState]-?: HashCoverage };
  readonly harvester: { readonly [K in keyof HarvesterState]-?: HashCoverage };
  readonly service: { readonly [K in keyof ServiceState]-?: HashCoverage };
  readonly stealth: { readonly [K in keyof StealthState]-?: HashCoverage };
  readonly air: { readonly [K in keyof AirState]-?: HashCoverage };
  readonly pad: { readonly [K in keyof PadState]-?: HashCoverage };
  readonly loaner: { readonly [K in keyof LoanerState]-?: HashCoverage };
} = {
  // Card 401: the def is hashed by its id string (defKey), since typeIndex is an index into one of
  // three lists (units, structures, projectiles) and so does not name a def alone.
  // Card 304: between ticks a unit or structure is dead exactly when it has a dying component (hashed);
  // a dead projectile never outlives its tick.
  actor: {
    id: 'hashed',
    defId: 'hashed',
    typeIndex: 'derived',
    owner: 'hashed',
    pos: 'component',
    facing: 'hashed',
    health: 'component',
    mobile: 'component',
    // Card 302. Card 407: turreted defenses carry a turret facing and armed structures a weapon and a mission too.
    turretFacing: 'hashed',
    weapon: 'component',
    projectile: 'component',
    // Card 303. A unit's scan phase is (tick + id) modulo its mission's scan rate: derived, nothing stored.
    mission: 'component',
    infantry: 'component',
    dead: 'derived',
    dying: 'component',
    structure: 'component',
    // Card 404.
    harvester: 'component',
    // Card 405.
    service: 'component',
    // Card 902: a submarine's dive state.
    stealth: 'component',
    // Card 801: flight state, pad reservation and queue, a transport's passengers and a passenger's transport.
    air: 'component',
    pad: 'component',
    cargo: 'hashed',
    carrier: 'hashed',
    // Card 802: a support power's loaner aircraft on its run.
    loaner: 'component',
  },
  pos: { x: 'hashed', y: 'hashed', cell: 'hashed', spot: 'hashed', height: 'hashed' },
  health: { hp: 'hashed', max: 'hashed' },
  mobile: {
    // The locomotor is fixed by the def (typeIndex) today; hashed anyway in case a later card changes it.
    loco: 'hashed',
    dest: 'hashed',
    path: 'hashed',
    pathPending: 'hashed',
    partial: 'hashed',
    blockedTicks: 'hashed',
    repaths: 'hashed',
    avoid: 'hashed',
    nextCell: 'hashed',
    nextSpot: 'hashed',
    progress: 'hashed',
    stepLength: 'hashed',
    sub: 'hashed',
  },
  // Card 407: the arc tower's charge in progress (absent hashes as 0). Defenses carry the same component as units.
  weapon: { rearm: 'hashed', barrel: 'hashed', ammo: 'hashed', reload: 'hashed', setup: 'hashed', charge: 'hashed' },
  mission: { kind: 'hashed', target: 'hashed', cell: 'hashed', home: 'hashed', goal: 'hashed', wait: 'hashed' },
  infantry: { fear: 'hashed', prone: 'hashed' },
  projectile: {
    weapon: 'hashed',
    source: 'hashed',
    target: 'hashed',
    tx: 'hashed',
    ty: 'hashed',
    ox: 'hashed',
    oy: 'hashed',
    speed: 'hashed',
    fuse: 'hashed',
    age: 'hashed',
    riser: 'hashed',
  },
  // Card 304: the death in progress, its timer, the killer the survivors chase and the rolled crew.
  dying: { kind: 'hashed', age: 'hashed', ticks: 'hashed', killer: 'hashed', crew: 'hashed' },
  // Card 401: footprint origin, build state and animation progress. Card 402: active is set each tick
  // from the owner's power and producing (derived); producing is card 403's factory flag (hashed).
  // Card 405: the wrench, its step timer and the captured mark.
  structure: {
    origin: 'hashed',
    state: 'hashed',
    progress: 'hashed',
    active: 'derived',
    producing: 'hashed',
    repairing: 'hashed',
    repairTimer: 'hashed',
    captured: 'hashed',
  },
  // Card 404: the harvester's state, load, timer, field, target cell and refinery.
  harvester: { state: 'hashed', cargo: 'hashed', gems: 'hashed', timer: 'hashed', field: 'hashed', target: 'hashed', refinery: 'hashed' },
  // Card 405: the depot a unit is docked at and its repair step timer. Card 901: also a ship mended beside its yard.
  service: { depot: 'hashed', timer: 'hashed' },
  // Card 902: dive state, how far under, the quiet count and the sonar lock.
  stealth: { state: 'hashed', stage: 'hashed', timer: 'hashed', sonar: 'hashed' },
  // Card 801: the flight state machine, its destination, pad, place in line, landing cell and pass or unload timer.
  air: { state: 'hashed', task: 'hashed', tx: 'hashed', ty: 'hashed', pad: 'hashed', queue: 'hashed', lz: 'hashed', timer: 'hashed' },
  // Card 801: the aircraft holding the pad and the line waiting for it.
  pad: { dock: 'hashed', queue: 'hashed' },
  // Card 802: the power that sent the loaner, its target, phase, passengers left and jump timer.
  loaner: { power: 'hashed', cell: 'hashed', tx: 'hashed', ty: 'hashed', phase: 'hashed', payload: 'hashed', timer: 'hashed' },
};

/** Actor fields mixed into the hash, in this order. */
export const ACTOR_HASH_FIELDS = ['id', 'def', 'owner', 'x', 'y', 'cell', 'spot', 'height', 'facing', 'hp', 'maxHp', 'turretFacing'] as const;

export type HashedActorField = (typeof ACTOR_HASH_FIELDS)[number];

/** Movement fields mixed in, in this order, for actors that can move (cards 201 and 202). */
export const MOVE_HASH_FIELDS = [
  'loco',
  'dest',
  'nextCell',
  'nextSpot',
  'progress',
  'stepLength',
  'sub',
  'pathLength',
  'pathPending',
  'partial',
  'blockedTicks',
  'repaths',
  'avoid',
] as const;
export type HashedMoveField = (typeof MOVE_HASH_FIELDS)[number];

/** Weapon and projectile fields (card 302), mission and infantry fields (card 303), mixed in, in these orders, when present. */
export const WEAPON_HASH_FIELDS = ['rearm', 'barrel', 'ammo', 'reload', 'setup', 'charge'] as const satisfies readonly (keyof Weapon)[];
export const MISSION_HASH_FIELDS = ['kind', 'target', 'cell', 'home', 'goal', 'wait'] as const satisfies readonly (keyof Mission)[];
export const INFANTRY_HASH_FIELDS = ['fear', 'prone'] as const satisfies readonly (keyof InfantryState)[];
export const PROJECTILE_HASH_FIELDS = [
  'weapon',
  'source',
  'target',
  'tx',
  'ty',
  'ox',
  'oy',
  'speed',
  'fuse',
  'age',
  'riser',
] as const satisfies readonly (keyof Projectile)[];

/** Dying fields (card 304), mixed in when present, then the crew list. */
export const DYING_HASH_FIELDS = ['kind', 'age', 'ticks', 'killer'] as const satisfies readonly (keyof Dying)[];

/** Harvester fields (card 404), mixed in when present. */
export const HARVESTER_HASH_FIELDS = ['state', 'cargo', 'gems', 'timer', 'field', 'target', 'refinery'] as const satisfies readonly (keyof HarvesterState)[];

/** Structure fields (card 401, producing from card 402, repairing and captured from card 405 as 0 or 1), mixed in when present. */
export const STRUCTURE_HASH_FIELDS = ['origin', 'state', 'progress', 'producing', 'repairing', 'repairTimer', 'captured'] as const satisfies readonly (keyof StructureState)[];

/** Service fields (card 405), mixed in when present. */
export const SERVICE_HASH_FIELDS = ['depot', 'timer'] as const satisfies readonly (keyof ServiceState)[];

/**
 * Card 902: a submarine's stealth fields, mixed in only when present, after
 * their own tag, so worlds without submarines hash as they did before.
 */
export const STEALTH_HASH_FIELDS = ['state', 'stage', 'timer', 'sonar'] as const satisfies readonly (keyof StealthState)[];
const STEALTH_TAG = 0x902a;

/** Flight fields (card 801), mixed in when present. */
export const AIR_HASH_FIELDS = ['state', 'task', 'tx', 'ty', 'pad', 'queue', 'lz', 'timer'] as const satisfies readonly (keyof AirState)[];

/**
 * Card 801 parts are mixed in only when present, each after its own tag, so
 * worlds without aircraft, pads or transports hash as they did before.
 */
const AIR_TAG = 0x801a;
const PAD_TAG = 0x801b;
const CARGO_TAG = 0x801c;
const CARRIER_TAG = 0x801d;
/** Card 802 parts, likewise mixed in only when present: a loaner aircraft, a player's support powers. */
const LOANER_TAG = 0x802a;
const SUPPORT_POWER_TAG = 0x802b;

/** Loaner fields (card 802) mixed in after the power's def key, in this order. */
export const LOANER_HASH_FIELDS = ['cell', 'tx', 'ty', 'phase', 'payload', 'timer'] as const satisfies readonly (keyof LoanerState)[];

const defKeys = new Map<string, number>();

/**
 * The number a def id hashes as: FNV-1a of the id string (card 401). Unique
 * across units, structures and projectiles, unlike an index into one list,
 * and stable when content adds defs. Cached; the cache is not state.
 */
export function defKey(defId: string): number {
  let k = defKeys.get(defId);
  if (k === undefined) {
    k = fnvString(fnvInit(), defId) | 0;
    defKeys.set(defId, k);
  }
  return k;
}

export type HashableActor = Readonly<Record<HashedActorField, number>> & {
  /** Present for movers. */
  readonly move?: Readonly<Record<HashedMoveField, number>>;
  /** A mover's remaining path cells, hashed after the move fields. */
  readonly path?: readonly number[];
  /** Card 302 and 303 components, present when the actor has them. */
  readonly weapon?: Readonly<Record<(typeof WEAPON_HASH_FIELDS)[number], number>>;
  readonly projectile?: Readonly<Record<(typeof PROJECTILE_HASH_FIELDS)[number], number>>;
  readonly mission?: Readonly<Record<(typeof MISSION_HASH_FIELDS)[number], number>>;
  /** prone as 0 or 1. */
  readonly infantry?: Readonly<Record<(typeof INFANTRY_HASH_FIELDS)[number], number>>;
  /** Card 304: the dying component, and its crew hit points after it. */
  readonly dying?: Readonly<Record<(typeof DYING_HASH_FIELDS)[number], number>>;
  readonly crew?: readonly number[];
  /** Card 401: the structure component. */
  readonly structure?: Readonly<Record<(typeof STRUCTURE_HASH_FIELDS)[number], number>>;
  /** Card 404: the harvester component. */
  readonly harvester?: Readonly<Record<(typeof HARVESTER_HASH_FIELDS)[number], number>>;
  /** Card 405: the depot service component. */
  readonly service?: Readonly<Record<(typeof SERVICE_HASH_FIELDS)[number], number>>;
  /** Card 902: a submarine's dive state; absent on everything else. */
  readonly stealth?: Readonly<Record<(typeof STEALTH_HASH_FIELDS)[number], number>>;
  /** Card 801: flight state, pad (holder and line), passengers, carrier; absent when the actor has none. */
  readonly air?: Readonly<Record<(typeof AIR_HASH_FIELDS)[number], number>>;
  readonly pad?: { readonly dock: number; readonly queue: readonly number[] };
  readonly cargo?: readonly number[];
  readonly carrier?: number;
  /** Card 802: a loaner aircraft's run; absent on everything else. */
  readonly loaner?: Readonly<LoanerState>;
};

function hashPart<F extends string>(h: Fnv, fields: readonly F[], part: Readonly<Record<F, number>> | undefined): Fnv {
  h = fnvBool(h, part !== undefined);
  if (part) for (const f of fields) h = fnvInt(h, part[f]);
  return h;
}

export interface HashablePlayer {
  readonly id: number;
  readonly credits: number;
  /** Stored ore, the capped money pool. */
  readonly ore: number;
  /** Card 404: storage capacity and the silosNeeded alert tick; absent counts as 0 and -1. */
  readonly oreCapacity?: number;
  readonly silosAlertTick?: number;
  /** House biases in percent (card 301). */
  readonly firepowerPercent: number;
  readonly armorPercent: number;
  /** Computer-controlled (card 303); absent counts as false. */
  readonly ai?: boolean;
  /** Card 402: power output and drain, and the advisor latch and its count; absent counts as 0 or false. */
  readonly powerOutput?: number;
  readonly powerDrain?: number;
  readonly powerAlert?: boolean;
  readonly powerSteadyTicks?: number;
  /** Card 403: tech level, build biases (absent counts as 100), the funds alert tick (absent -1), primaries and queues (absent empty). */
  readonly techLevel?: number;
  readonly countryBuildPercent?: number;
  readonly difficultyBuildPercent?: number;
  readonly fundsAlertTick?: number;
  readonly primaryFactory?: readonly number[];
  readonly production?: readonly { readonly items: readonly Readonly<ProductionItem>[] }[];
  /** Card 405: allied players (absent empty), live object count (absent 0), defeated (absent false). */
  readonly alliedWith?: readonly number[];
  readonly liveObjects?: number;
  readonly defeated?: boolean;
  /**
   * Card 1201: last-known enemy structures, four integers each (absent empty). Mixed in only when
   * not empty, so worlds where nobody has seen an enemy structure hash as they did before.
   */
  readonly knownStructures?: readonly number[];
  /** Card 802: support powers held (absent empty). Mixed in only when not empty, like knownStructures. */
  readonly supportPowers?: readonly Readonly<SupportPowerState>[];
}

export interface HashableWorld {
  readonly tick: number;
  readonly rng: Readonly<RngState>;
  /** In ascending id order. */
  readonly players: readonly HashablePlayer[];
  /** In ascending id order. */
  readonly actors: readonly HashableActor[];
  /** Ore and gem density per map cell, row-major. */
  readonly ore: ArrayLike<number>;
  /**
   * Other per-cell gameplay layers, row-major, hashed in this order when
   * present (see hashWorldState for the list). The occupancy layers are
   * included: they should follow from the actors, and hashing them makes a
   * leaked or missing claim a visible desync instead of a silent one.
   */
  readonly layers?: readonly ArrayLike<number>[];
  /** Waiting path requests as (actor id, request tick) pairs, in queue order. */
  readonly pathQueue?: readonly { readonly id: number; readonly tick: number }[];
  /** The next actor id to hand out. */
  readonly nextId?: number;
  /** Current hit points of each map bridge, in map order. */
  readonly bridges?: readonly number[];
  /** Card 404: the ore scan and the ore mine timers. */
  readonly oreScan?: Readonly<OreScanState>;
  /** Card 405: the object counting watermark and the outcome. */
  readonly victory?: Readonly<VictoryState>;
}

function assertAscending(kind: string, ids: readonly { id: number }[]): void {
  for (let i = 1; i < ids.length; i++) {
    const prev = ids[i - 1];
    const cur = ids[i];
    if (prev && cur && cur.id <= prev.id) {
      throw new Error(`hashWorld: ${kind} not in ascending id order at index ${i} (${prev.id} then ${cur.id})`);
    }
  }
}

export function hashWorld(w: HashableWorld): number {
  assertAscending('players', w.players);
  assertAscending('actors', w.actors);

  let h: Fnv = fnvInit();
  h = fnvBigInt(h, w.tick);
  h = fnvInt(h, w.rng.seed | 0);

  h = fnvInt(h, w.players.length);
  for (const p of w.players) {
    h = fnvInt(h, p.id);
    h = fnvBigInt(h, p.credits);
    h = fnvBigInt(h, p.ore);
    h = fnvInt(h, p.firepowerPercent);
    h = fnvInt(h, p.armorPercent);
    h = fnvBool(h, p.ai === true);
    h = fnvInt(h, p.powerOutput ?? 0);
    h = fnvInt(h, p.powerDrain ?? 0);
    h = fnvBool(h, p.powerAlert === true);
    h = fnvInt(h, p.powerSteadyTicks ?? 0);
    h = fnvInt(h, p.techLevel ?? 0);
    h = fnvInt(h, p.countryBuildPercent ?? 100);
    h = fnvInt(h, p.difficultyBuildPercent ?? 100);
    h = fnvBigInt(h, p.fundsAlertTick ?? -1);
    h = fnvBigInt(h, p.oreCapacity ?? 0);
    h = fnvBigInt(h, p.silosAlertTick ?? -1);
    const primaries = p.primaryFactory ?? [];
    h = fnvInt(h, primaries.length);
    for (const id of primaries) h = fnvInt(h, id);
    const queues = p.production ?? [];
    h = fnvInt(h, queues.length);
    for (const q of queues) {
      h = fnvInt(h, q.items.length);
      for (const item of q.items) {
        h = fnvInt(h, defKey(item.defId));
        for (const f of PRODUCTION_ITEM_HASH_FIELDS) h = fnvBigInt(h, item[f]);
        h = fnvBool(h, item.waiting);
      }
    }
    const allied = p.alliedWith ?? [];
    h = fnvInt(h, allied.length);
    for (const id of allied) h = fnvInt(h, id);
    h = fnvInt(h, p.liveObjects ?? 0);
    h = fnvBool(h, p.defeated === true);
    const known = p.knownStructures ?? [];
    if (known.length > 0) {
      h = fnvInt(h, known.length);
      for (const v of known) h = fnvInt(h, v);
    }
    const powers = p.supportPowers ?? [];
    if (powers.length > 0) {
      h = fnvInt(h, SUPPORT_POWER_TAG);
      h = fnvInt(h, powers.length);
      for (const sp of powers) {
        h = fnvInt(h, defKey(sp.power));
        h = fnvInt(h, sp.source);
        h = fnvInt(h, sp.charge);
        h = fnvBool(h, sp.spent);
      }
    }
  }

  h = fnvInt(h, w.actors.length);
  for (const a of w.actors) {
    for (const field of ACTOR_HASH_FIELDS) h = fnvInt(h, a[field]);
    h = fnvBool(h, a.move !== undefined);
    if (a.move) for (const field of MOVE_HASH_FIELDS) h = fnvInt(h, a.move[field]);
    const path = a.path ?? [];
    h = fnvInt(h, path.length);
    for (const c of path) h = fnvInt(h, c);
    h = hashPart(h, WEAPON_HASH_FIELDS, a.weapon);
    h = hashPart(h, PROJECTILE_HASH_FIELDS, a.projectile);
    h = hashPart(h, MISSION_HASH_FIELDS, a.mission);
    h = hashPart(h, INFANTRY_HASH_FIELDS, a.infantry);
    h = hashPart(h, DYING_HASH_FIELDS, a.dying);
    if (a.dying) {
      const crew = a.crew ?? [];
      h = fnvInt(h, crew.length);
      for (const hp of crew) h = fnvInt(h, hp);
    }
    h = hashPart(h, STRUCTURE_HASH_FIELDS, a.structure);
    h = hashPart(h, HARVESTER_HASH_FIELDS, a.harvester);
    h = hashPart(h, SERVICE_HASH_FIELDS, a.service);
    if (a.stealth) {
      h = fnvInt(h, STEALTH_TAG);
      for (const f of STEALTH_HASH_FIELDS) h = fnvInt(h, a.stealth[f]);
    }
    if (a.air) {
      h = fnvInt(h, AIR_TAG);
      for (const f of AIR_HASH_FIELDS) h = fnvInt(h, a.air[f]);
    }
    if (a.pad) {
      h = fnvInt(h, PAD_TAG);
      h = fnvInt(h, a.pad.dock);
      h = fnvInt(h, a.pad.queue.length);
      for (const id of a.pad.queue) h = fnvInt(h, id);
    }
    if (a.cargo) {
      h = fnvInt(h, CARGO_TAG);
      h = fnvInt(h, a.cargo.length);
      for (const id of a.cargo) h = fnvInt(h, id);
    }
    if (a.carrier !== undefined) {
      h = fnvInt(h, CARRIER_TAG);
      h = fnvInt(h, a.carrier);
    }
    if (a.loaner) {
      h = fnvInt(h, LOANER_TAG);
      h = fnvInt(h, defKey(a.loaner.power));
      for (const f of LOANER_HASH_FIELDS) h = fnvInt(h, a.loaner[f]);
    }
  }

  h = fnvInt(h, w.ore.length);
  for (let i = 0; i < w.ore.length; i++) h = fnvInt(h, w.ore[i] ?? 0);

  const layers = w.layers ?? [];
  h = fnvInt(h, layers.length);
  for (const layer of layers) {
    h = fnvInt(h, layer.length);
    for (let i = 0; i < layer.length; i++) h = fnvInt(h, layer[i] ?? 0);
  }
  const queue = w.pathQueue ?? [];
  h = fnvInt(h, queue.length);
  for (const r of queue) {
    h = fnvInt(h, r.id);
    h = fnvBigInt(h, r.tick);
  }
  h = fnvBigInt(h, w.nextId ?? 0);
  const bridges = w.bridges ?? [];
  h = fnvInt(h, bridges.length);
  for (const hp of bridges) h = fnvInt(h, hp);

  const scan = w.oreScan;
  h = fnvBool(h, scan !== undefined);
  if (scan) {
    h = fnvInt(h, scan.phase);
    h = fnvInt(h, scan.cursor);
    h = fnvInt(h, scan.growthSeen);
    h = fnvInt(h, scan.spreadSeen);
    for (const list of [scan.growth, scan.spread, scan.mineTimers]) {
      h = fnvInt(h, list.length);
      for (const v of list) h = fnvInt(h, v);
    }
  }

  const victory = w.victory;
  h = fnvBool(h, victory !== undefined);
  if (victory) {
    h = fnvBigInt(h, victory.counted);
    h = fnvBool(h, victory.over);
    h = fnvInt(h, victory.winner);
  }

  return h;
}

/** The hashable view of one actor. Absent components hash as zero. */
export function hashableActor(a: Actor): HashableActor {
  const m = a.mobile;
  return {
    id: a.id,
    def: defKey(a.defId),
    owner: a.owner,
    x: a.pos?.x ?? 0,
    y: a.pos?.y ?? 0,
    cell: a.pos?.cell ?? -1,
    // Infantry spot; -1 for vehicles and actors without a position.
    spot: a.pos?.spot ?? -1,
    height: a.pos?.height ?? 0,
    facing: a.facing ?? 0,
    hp: a.health?.hp ?? 0,
    maxHp: a.health?.max ?? 0,
    // -1 for actors without a turret.
    turretFacing: a.turretFacing ?? -1,
    ...(a.weapon ? { weapon: { ...a.weapon, charge: a.weapon.charge ?? 0 } } : {}),
    ...(a.projectile ? { projectile: a.projectile } : {}),
    ...(a.mission ? { mission: a.mission } : {}),
    ...(a.infantry ? { infantry: { fear: a.infantry.fear, prone: a.infantry.prone ? 1 : 0 } } : {}),
    ...(a.dying ? { dying: a.dying, crew: a.dying.crew } : {}),
    ...(a.structure
      ? {
          structure: {
            origin: a.structure.origin,
            state: a.structure.state,
            progress: a.structure.progress,
            producing: a.structure.producing ? 1 : 0,
            repairing: a.structure.repairing ? 1 : 0,
            repairTimer: a.structure.repairTimer ?? 0,
            captured: a.structure.captured ? 1 : 0,
          },
        }
      : {}),
    ...(a.harvester ? { harvester: a.harvester } : {}),
    ...(a.service ? { service: a.service } : {}),
    ...(a.stealth ? { stealth: a.stealth } : {}),
    ...(a.air ? { air: a.air } : {}),
    ...(a.pad ? { pad: a.pad } : {}),
    ...(a.cargo ? { cargo: a.cargo } : {}),
    ...(a.carrier !== undefined ? { carrier: a.carrier } : {}),
    ...(a.loaner ? { loaner: a.loaner } : {}),
    ...(m
      ? {
          move: {
            loco: m.loco,
            dest: m.dest,
            nextCell: m.nextCell,
            nextSpot: m.nextSpot,
            progress: m.progress,
            stepLength: m.stepLength,
            sub: m.sub,
            pathLength: m.path.length,
            pathPending: m.pathPending ? 1 : 0,
            partial: m.partial ? 1 : 0,
            blockedTicks: m.blockedTicks,
            repaths: m.repaths,
            avoid: m.avoid,
          },
          path: m.path,
        }
      : {}),
  };
}

/**
 * Hash of a live world state: tick, RNG, players and actors in id order,
 * the ore layer, every other per-cell layer that is state (map land and its
 * sources, overlays, smudges, the three occupancy layers), the path queue,
 * the next id, the bridges, the ore scan and the victory bookkeeping. Equal states give equal hashes on every
 * machine. Zones, crusher flags and the speed table are not hashed: they
 * follow from the land and the rules. See STATE_HASH_COVERAGE.
 */
export function hashWorldState(state: WorldState): number {
  const map = state.map;
  return hashWorld({
    tick: state.tick,
    rng: state.rng,
    players: state.players,
    actors: state.actors.map(hashableActor),
    ore: map.resStage,
    layers: [
      map.land,
      state.overlay,
      state.overlayType,
      state.overlayLevel,
      state.smudge,
      state.smudgeLevel,
      // Card 204: the sources of land, and occupancy.
      map.baseLand,
      map.resType,
      map.objectAt,
      state.vehicleAt,
      state.buildingAt,
      state.infantrySpots,
      // Card 501: the per-player revealed bits.
      state.revealed,
    ],
    pathQueue: state.pathQueue,
    nextId: state.nextId,
    bridges: map.bridges.map((b) => b.hp),
    oreScan: state.oreScan,
    victory: state.victory,
  });
}
