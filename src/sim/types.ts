/**
 * Simulation state types (research/04 section 4). State is plain data: no
 * methods, no class instances, no references between actors except numeric
 * ids. Static definitions live in Rules (src/sim/rules/load.ts) and are
 * looked up by `defId`; nothing here copies them.
 *
 * Positions are integer leptons (256 per cell), facings 0..255 with 0 north
 * and clockwise, cells are `y * map.w + x`.
 */
import type { RngState } from '../core/rng';
import type { ActorId, PlayerId } from '../core/ids';
import type { GameMap } from './map/types';
import type { ScheduledCommand } from './commands';

export type { ActorId, PlayerId };

/** Position component: the actor's center in leptons and the cell it holds. */
export interface Position {
  x: number;
  y: number;
  /** Cell the actor stands in (for a mover, the cell it left until it reaches the next center). */
  cell: number;
  /**
   * Infantry only: the sub-cell spot (0..4, research/02 section 5.5) held in
   * `cell` through `WorldState.infantrySpots`. Absent for vehicles, which
   * hold the whole cell through `WorldState.vehicleAt`.
   */
  spot?: number;
  /**
   * Leptons above the ground: 0 for everything on the ground or water.
   * Flying aircraft (card 801) set it; a target with height above 0 takes
   * half damage and is not hit by ground explosions (card 301).
   */
  height: number;
}

/** Hit points (card 301). Every actor has one, filled from its def's hp at spawn. */
export interface Health {
  hp: number;
  max: number;
}

/**
 * Ground and naval cell-to-cell movement (research/02 section 5, research/04
 * section 6). A mover always holds its current cell; before it drives into
 * the next cell it claims that one too, and it lets go of the old one when
 * it reaches the new center.
 */
export interface Mobile {
  /** Map movement class (LOCO code). */
  loco: number;
  /**
   * Goal cell, -1 when idle. When the cell asked for cannot be reached this
   * is the nearest reachable cell the pathfinder picked instead.
   */
  dest: number;
  /** Remaining cells to visit, the next one last (pop from the end). */
  path: number[];
  /** True while a path request waits in the queue (state.pathQueue). */
  pathPending: boolean;
  /** True when the path stops short of dest (search limit); the unit asks again at its end. */
  partial: boolean;
  /** Ticks spent waiting behind another unit for the next cell. */
  blockedTicks: number;
  /** Re-paths around blocking units since the last finished step. */
  repaths: number;
  /** Cell the next search treats as blocked (the unit it gave up waiting for), -1 for none. */
  avoid: number;
  /** Claimed cell being driven into, -1 when standing on a cell center (or an infantry spot). */
  nextCell: number;
  /** Infantry only: the spot claimed in nextCell, -1 otherwise. */
  nextSpot: number;
  /** Leptons travelled from the current cell center toward nextCell's center. */
  progress: number;
  /** Center-to-center distance of the current step: 256 straight, 362 diagonal. */
  stepLength: number;
  /** Speed remainder carried between ticks, in 1/256 leptons (0..255). */
  sub: number;
}

/**
 * The weapon state of an armed unit (card 302) or armed structure, a
 * defense (card 407). The weapons themselves (a unit's primary and
 * secondary, a structure's `weapons` list, range, rate of fire, burst) are
 * read from the def; only what changes in play lives here.
 */
export interface Weapon {
  /** Ticks until the next shot may fire; 0 when ready. */
  rearm: number;
  /**
   * Barrel that fires next, 0 or 1. A two-shooter (primary equals
   * secondary, or burst above 1) alternates barrels; others stay on 0.
   */
  barrel: number;
  /** Shots left, -1 for unlimited. */
  ammo: number;
  /** Ticks spent reloading toward the next round (finite ammo only). */
  reload: number;
  /** Ticks left before a unit that must stop to fire may fire after halting. */
  setup: number;
  /**
   * Card 407: ticks charged toward the next shot of a charging weapon (the
   * arc tower's `chargeTicks`), 0 when not charging. Every weapon the sim
   * creates has it; optional only so older plain-data callers still type.
   */
  charge?: number;
}

/**
 * The unit's mission (card 303, research/02 sections 4.1 to 4.4): what it
 * is doing and what it does by itself. `kind` is a mission code (MISSION
 * in src/sim/rules/schema.ts); the per-mission scan rate and the retaliate
 * and scatter flags are data in rules.json. The weapon system fires at the
 * mission's target (or cell); the mission system picks targets, keeps or
 * drops them, and walks the unit back to its guard point.
 */
export interface Mission {
  /** Mission code. */
  kind: number;
  /** Actor being attacked, 0 (NO_ACTOR) when none. */
  target: ActorId;
  /** Cell to fire on (force fire), -1 when none. */
  cell: number;
  /** Guard point: the cell a guarding unit holds and walks back to, -1 when none. */
  home: number;
  /** Cell the unit last asked a path to while closing in on its target, -1 for none. */
  goal: number;
  /** Ticks before an attacker that stopped short may ask for a new path. */
  wait: number;
}

/** Infantry morale (card 303, research/02 section 4.8). */
export interface InfantryState {
  /** Fear 0..255: set by hits, falls by 1 a tick. */
  fear: number;
  /** Lying down: takes less damage, crawls at half speed. */
  prone: boolean;
}

/**
 * A projectile in flight (card 302). The projectile is an actor with a
 * position (height for arcing shells) and a facing (its flight direction).
 */
export interface Projectile {
  /** Weapon index in Rules.weapons: damage, warhead, projectile type. */
  weapon: number;
  /** Actor that fired it, 0 when none. */
  source: ActorId;
  /** Actor it was fired at (homing follows it), 0 for a cell. */
  target: ActorId;
  /** Aim point in leptons. A homing projectile moves it with its target each tick. */
  tx: number;
  ty: number;
  /** Miss offset from the target's center, kept while homing. */
  ox: number;
  oy: number;
  /** Ground speed in leptons per tick. */
  speed: number;
  /** Ticks of flight left; at 0 it bursts where it is. */
  fuse: number;
  /** Ticks flown. */
  age: number;
  /** Arcing: climb this tick in leptons (falls by gravity each tick). 0 for flat shots. */
  riser: number;
}

/**
 * A destroyed unit or structure playing out its death (card 304). It stays
 * in the actor list, marked `dead` (so every system ignores it) and still
 * holding its cell, for `ticks` ticks so the renderer can play the death
 * animation; then it is removed and its crew, if any, climbs out.
 */
export interface Dying {
  /** Death kind code (DEATH in src/sim/systems/death.ts): picks the animation. */
  kind: number;
  /** Ticks since death, 0 on the tick it died; removed when it reaches `ticks`. */
  age: number;
  /** Length of the dying period in ticks. */
  ticks: number;
  /** Actor that dealt the killing hit, 0 (NO_ACTOR) when none. Survivors of a building attack it. */
  killer: ActorId;
  /**
   * Hit points of each survivor to spawn at removal, rolled with the sim
   * RNG at death: at most one for a crewed vehicle (research/02 section
   * 4.6), up to five for a crewed building (research/03 section 6d). Empty
   * for none.
   */
  crew: number[];
}

/**
 * A structure on the map (card 401, research/03 section 2). The footprint
 * comes from the def; the structure keeps only its top-left cell. Its
 * solid (X) cells hold its id in `WorldState.buildingAt`; its bib row (when
 * the def has one) is marked SMUDGE.bib in the smudge layer and stays
 * passable. `state` is a STRUCTURE_STATE code (src/sim/systems/structures.ts):
 * building (the build-up animation, `progress` counting ticks), idle, or
 * selling (card 405: the build-up played backwards over sellTicks,
 * `progress` counting ticks up from 0, then the sale completes).
 */
export interface StructureState {
  /** Footprint origin: the top-left cell of the def's footprint (bib row not included). */
  origin: number;
  /** STRUCTURE_STATE code. */
  state: number;
  /** Ticks into the build-up or sell animation; 0 while idle. */
  progress: number;
  /**
   * Card 402: the structure is working, so the renderer plays its `active`
   * anim. Set every tick by the power system (src/sim/systems/power.ts)
   * from the owner's power state, never by anything else. Optional only so
   * older plain-data callers still type; every structure the sim creates
   * has it.
   */
  active?: boolean;
  /**
   * Card 402 hook for card 403: true while this factory is building
   * something. Card 403 sets and clears it; the power system reads it for
   * `active`. Always present on structures the sim creates.
   */
  producing?: boolean;
  /**
   * Card 405: the wrench is on (toggleRepair). Every repairStepTicks the
   * structure gains repairStepHp and its owner pays one step
   * (src/sim/systems/repair.ts). Cleared at full HP, when a step cannot be
   * paid, when the structure starts selling and when it changes hands, so
   * while it is true the structure is damaged and mending: the renderer
   * shows the wrench overlay from it. Optional only so older plain-data
   * callers still type; every structure the sim creates has it.
   */
  repairing?: boolean;
  /** Card 405: ticks into the current repair step, 0 when not repairing. */
  repairTimer?: number;
  /** Card 405: taken by an engineer at some point; a later sale lets out half the survivors. */
  captured?: boolean;
}

/**
 * Card 405: a unit parked at a service depot being mended
 * (src/sim/systems/repair.ts). Present only while it is docked; the Enter
 * mission carries it there and any new order takes it away. Card 901: a
 * ship standing beside its naval yard or sub pen carries it while it is
 * mended by adjacency (src/sim/systems/naval.ts), `depot` naming the yard.
 */
export interface ServiceState {
  /** The depot it is docked at (card 901: or the yard mending a ship). */
  depot: ActorId;
  /** Ticks into the current repair step. */
  timer: number;
}

/**
 * Card 902: a submarine's dive state (src/sim/systems/naval.ts, research/08
 * section 4.3). Made on the sub's first tick, surfaced. Fully submerged it
 * is hidden from every player not allied with its owner (actorVisibleTo,
 * canTargetActor), yet it still holds its cell.
 */
export interface StealthState {
  /** STEALTH_STATE code (map/visibility.ts): surfaced, diving, submerged or surfacing. */
  state: number;
  /** How far under: 0 surfaced, up to the def's `cloakStages` submerged. Diving counts up one a tick, surfacing down. */
  stage: number;
  /** Surfaced: quiet ticks so far toward the def's `stayUpTicks`, after which it dives. */
  timer: number;
  /** Ticks left of a sonar pulse's lock (card 1503): it surfaces and may not dive while above 0. */
  sonar: number;
}

/**
 * Card 405: the defeat and victory bookkeeping (src/sim/systems/victory.ts).
 * The per-player object counts live on the players (`liveObjects`); this
 * keeps how far the counting has got and the outcome.
 */
export interface VictoryState {
  /** Highest actor id already counted: actors above it are new and are counted in the victory phase. */
  counted: ActorId;
  /** The game has ended (gameOver fired); it fires once. */
  over: boolean;
  /** The lowest surviving player id of the winning side, -1 while the game runs or when nobody survived. */
  winner: PlayerId;
}

/**
 * A harvester's own state (card 404, src/sim/systems/harvest.ts). Only
 * units whose def has `special.harvester` carry it. The Harvest mission
 * drives it; the component keeps the load while the unit is on any other
 * mission, so a harvester ordered away and back still carries what it had.
 */
export interface HarvesterState {
  /** HARVEST_STATE code (harvest.ts): idle, seek, toOre, scoop, toRefinery, dock, dump. */
  state: number;
  /** Bales carried, ore and gems together (0 to the def's capacity). The HUD's load pips read it. */
  cargo: number;
  /** How many of the carried bales are gems (each pays gemValuePerBale instead of oreValuePerBale). */
  gems: number;
  /** Ticks into the current scoop, dump, retry wait or idle wait. */
  timer: number;
  /** Last cell scooped (the center of the near scan), -1 for none. */
  field: number;
  /** Ore cell being driven to, -1 for none. */
  target: number;
  /** Refinery being driven to or docked at, 0 (NO_ACTOR) for none. */
  refinery: ActorId;
}

/**
 * The incremental ore scan and the ore mine timers (card 404,
 * src/sim/systems/ore.ts). Each tick scans a slice of cells so the whole
 * map is scanned once every oreGrowthIntervalTicks; eligible cells are
 * kept by reservoir sampling in two capped lists, which are grown and
 * spread in one batch when the scan completes.
 */
export interface OreScanState {
  /** Ticks into the current scan, 0 to oreGrowthIntervalTicks - 1. */
  phase: number;
  /** Next cell to scan. */
  cursor: number;
  /** Growth candidates (ore below its top stage), at most oreScanCandidates cells. */
  growth: number[];
  /** Eligible growth cells seen this scan (the reservoir count). */
  growthSeen: number;
  /** Spread candidates (ore at oreSpreadMinStage or more), at most oreScanCandidates cells. */
  spread: number[];
  /** Eligible spread cells seen this scan. */
  spreadSeen: number;
  /** Ticks until each ore mine force-spreads, one per oreMine map object in map object order. */
  mineTimers: number[];
}

/**
 * Card 501: the cell, sight radius and owner an actor last looked from
 * (src/sim/systems/vision.ts). Between ticks every live seeing actor has
 * one at its current cell, so the list follows from the actors.
 */
export interface VisionLook {
  id: ActorId;
  cell: number;
  r: number;
  owner: PlayerId;
}

/**
 * Card 801: an aircraft's flight (src/sim/systems/aircraft.ts, research/08
 * section 2). Every aircraft carries one. Rotor craft hover, land on open
 * ground or a pad and take off again; fixed-wing craft fly while they are
 * off their airfield and never stop. Flying aircraft hold no cell; a
 * landed one holds its pad (through the pad's reservation) or the ground
 * cell in `lz` (through vehicleAt).
 */
export interface AirState {
  /** AIR_STATE code (aircraft.ts): landed, takingOff, flying or landing. */
  state: number;
  /** AIR_TASK code (aircraft.ts): what it does when it is not attacking (hover or head home, move, go home to land, land, unload). */
  task: number;
  /** Destination of a move, land or unload task in leptons; also the touchdown point while landing. */
  tx: number;
  ty: number;
  /** The pad (helipad or airfield) assigned to it, 0 when none. The pad's `dock` names it back. */
  pad: ActorId;
  /** The pad whose wait queue it stands in, 0 when none. */
  queue: ActorId;
  /** Ground cell it landed on or is landing on (held in vehicleAt), -1 on a pad or in the air. */
  lz: number;
  /** Fixed wing: shots fired on the current strafing pass. Transport: ticks toward the next passenger stepping out. */
  timer: number;
}

/**
 * Card 801: a helipad or airfield as a reservation resource
 * (src/sim/systems/pads.ts, research/08 section 2.1). One aircraft holds
 * it; others wait in line.
 */
export interface PadState {
  /** The aircraft assigned to the pad (on it or away), 0 when free. */
  dock: ActorId;
  /** Aircraft waiting for the pad, first come first served. */
  queue: ActorId[];
}

/**
 * Card 802: one support power a player holds (src/sim/systems/supportPowers.ts,
 * research/10 section 3). The static half of the record (charge ticks,
 * needs-power flag, source structure type, one-shot and auto-fire flags,
 * targeting mode) comes from the content's `supportPowers` on the structure
 * and the targeting table; only what changes in play lives here.
 */
export interface SupportPowerState {
  /** Power id (SUPPORT_POWERS in src/sim/rules/schema.ts). */
  power: string;
  /** The lowest-id own finished structure that gives it now; 0 for none (a granted copy, later cards). */
  source: ActorId;
  /** Ticks charged, 0 up to the power's rechargeTicks; ready when it gets there. */
  charge: number;
  /** A one-shot power that has fired: it stays listed (not charging) until its source is lost. */
  spent: boolean;
}

/**
 * Card 802: an off-map loaner aircraft on its run (src/sim/systems/loaners.ts,
 * research/08 section 1.3): it entered at the map edge, flies to the
 * target, acts there, flies on off the far edge and is gone. It cannot be
 * selected and ignores orders.
 */
export interface LoanerState {
  /** The support power that sent it. */
  power: string;
  /** Target cell, and its center in leptons. */
  cell: number;
  tx: number;
  ty: number;
  /** LOANER_PHASE code (loaners.ts): inbound, dropping, outbound. */
  phase: number;
  /** Passengers still aboard (paratroopers); 0 for a spy plane. */
  payload: number;
  /** Ticks until the next passenger jumps. */
  timer: number;
}

/** A queued path search (src/sim/path/pathQueue.ts). */
export interface PathRequest {
  id: ActorId;
  tick: number;
}

/** One thing in the world. Optional components mark what it can do. */
export interface Actor {
  id: ActorId;
  /** Key into Rules: a unit, a structure (card 401) or a projectile def id. */
  defId: string;
  /**
   * Index of the def in its own Rules list (units, structures or
   * projectiles). Not unique across lists, so the world hash mixes in
   * `defId` instead (card 401).
   */
  typeIndex: number;
  owner: PlayerId;
  pos?: Position;
  /** Body facing, 0..255. */
  facing?: number;
  health?: Health;
  mobile?: Mobile;
  /**
   * Turret facing, 0..255, for units whose def has a turret (card 302) and
   * for turreted defenses, structures whose def sets `turretRot` (card 407).
   */
  turretFacing?: number;
  /** Armed units (card 302) and armed structures (card 407). */
  weapon?: Weapon;
  /**
   * The unit's mission (card 303); every unit has one. Card 407: armed
   * structures carry one too (Guard, Attack or Sleep).
   */
  mission?: Mission;
  /** Fear and prone, for infantry only (card 303). */
  infantry?: InfantryState;
  /** Present only on projectile actors (card 302). */
  projectile?: Projectile;
  /**
   * Set when the actor is destroyed (hp reached 0). Every system ignores it
   * from then on. A projectile is removed at the end of the tick; a unit or
   * structure carries `dying` and is removed when its dying period ends
   * (src/sim/systems/death.ts, card 304).
   */
  dead?: true;
  /** The death in progress (card 304); present exactly when a non-projectile is dead. */
  dying?: Dying;
  /** Present only on structures (card 401). */
  structure?: StructureState;
  /** Present only on harvesters (card 404). */
  harvester?: HarvesterState;
  /** Card 405: present only while a unit is docked at a service depot. */
  service?: ServiceState;
  /** Card 902: present on submarines from their first tick. */
  stealth?: StealthState;
  /** Card 801: present on every aircraft. */
  air?: AirState;
  /** Card 801: present on structures that reload aircraft (helipad, airfield). */
  pad?: PadState;
  /** Card 801: a transport's passengers in boarding order (they leave in that order); present on transports. */
  cargo?: ActorId[];
  /** Card 801: the transport carrying this unit. A carried unit has no position and takes no part in play. */
  carrier?: ActorId;
  /** Card 802: present only on a support power's loaner aircraft. */
  loaner?: LoanerState;
}

/**
 * One thing being built (card 403, research/01 section 2.1). The cost is
 * paid in `productionPaymentSteps` (54) steps, each charging what is left
 * over the steps left, so `spent` is exactly what a cancel refunds. The
 * build time is fixed in `ticks` when the item starts or resumes; `clock`
 * counts toward the next step in 1/steps of a tick, so the 54 steps take
 * exactly `ticks` ticks between them with no rounding drift.
 */
export interface ProductionItem {
  /** Unit or structure def id. */
  defId: string;
  /** PRODUCTION_STATE code (src/sim/systems/production.ts): building, held, ready or queued. */
  state: number;
  /** Steps paid for, 0..productionPaymentSteps. */
  step: number;
  /** Money paid so far; a cancel refunds exactly this. */
  spent: number;
  /** Full price, fixed when the item is queued. */
  cost: number;
  /** Build ticks for all the steps at the rate fixed when the item started or resumed (at least 1 per step). */
  ticks: number;
  /** Progress toward the next step: every tick adds the step count, a step is due when it reaches `ticks`. */
  clock: number;
  /** True while the due step waits for money (the sidebar shows it as on hold for funds). */
  waiting: boolean;
}

/**
 * A player's production for one category (card 403). One item in the
 * original (rules flag buildQueue false); a longer queue is a data change:
 * only `items[0]` ever builds, the rest wait as queued.
 */
export interface ProductionQueue {
  items: ProductionItem[];
}

export interface PlayerState {
  id: PlayerId;
  /** Faction id from factions.json. */
  faction: string;
  /** Uncapped money: starting cash, refunds, crates (research/01 section 1.6). */
  credits: number;
  /** Stored ore, the capped money pool (card 404): harvest income lands here and spending drains it first. */
  ore: number;
  /**
   * Card 404: storage the player has, the summed `storage` of its finished
   * refineries and silos. Recomputed at the end of every tick (houses
   * phase); stored ore above it is lost then (a storage building was destroyed).
   */
  oreCapacity: number;
  /** Tick of the last silosNeeded event, -1 for never: the event fires at most once per silosNeededAlertTicks. */
  silosAlertTick: number;
  /**
   * House damage bias in percent, 100 normal (research/02 section 3.4):
   * damage this player's units deal is multiplied by it. Country and
   * difficulty values are set by later cards.
   */
  firepowerPercent: number;
  /** House armor bias in percent, 100 normal: damage this player's units take is divided by it. */
  armorPercent: number;
  /**
   * Computer-controlled (card 303): its units chase and return fire on
   * attackers and scatter by themselves; a human player's do so only with
   * the playerReturnFire and playerScatter flags. Fixed at setup.
   */
  ai: boolean;
  // ---- Power (card 402, src/sim/systems/power.ts). Recomputed at the end of every tick from the live structures. ----
  /** Power produced: each plant's power times its HP over max HP, rounded down per plant, summed. */
  powerOutput: number;
  /** Power drained: the sum of every consumer's drain (drain does not scale with HP). */
  powerDrain: number;
  /**
   * Output over drain as a whole percent, 0 to 100, rounded down: 100 when
   * output is at or above drain or nothing drains (fully powered), lower
   * the shorter the house is. It never goes above 100, so it says how much
   * of the demand is met, never a surplus.
   */
  powerFraction: number;
  /** Output is below drain (powerFraction under 100). Every low-power effect keys off this, at once and without hysteresis. */
  lowPower: boolean;
  /** Radar is up (card 501): the player has a finished radar structure and is not in low power (or the lowPowerDisablesRadar flag is off). */
  radarOnline: boolean;
  /** Hook for card 1002: support powers that need power stop charging while this is true (equal to lowPower). */
  supportPowerPaused: boolean;
  /**
   * Hook for card 801: helipad and airfield reload time in percent of
   * normal, 100 at full power, up to 200 (1 over the power fraction, the
   * fraction floored at padReloadMinPowerPercent).
   */
  padReloadPercent: number;
  /**
   * Advisor latch: set when the lowPower event fires, cleared when
   * powerRestored fires. Keeps a flickering plant from repeating either
   * event (see power.ts for the rule).
   */
  powerAlert: boolean;
  /** Ticks in a row the house has been fully powered while powerAlert is set; powerRestored fires at powerRestoredDelayTicks. */
  powerSteadyTicks: number;
  // ---- Production (card 403, src/sim/systems/production.ts and techTree.ts). ----
  /** Internal tech level (research/01 section 5): defs with a higher techLevel cannot be built. Set from the skirmish tech setting. */
  techLevel: number;
  /** Country build time bias in percent, 100 normal (research/01 section 2.3). */
  countryBuildPercent: number;
  /** Difficulty build time bias in percent, 100 normal. */
  difficultyBuildPercent: number;
  /** One queue per production category, in PRODUCTION_CATEGORIES order (structure, infantry, vehicle, aircraft, vessel). */
  production: ProductionQueue[];
  /** Primary factory per category, same order: the structure id units leave from, 0 when none chosen yet. */
  primaryFactory: number[];
  /** The defs the player could build at the end of the last tick, in content order: the newOptions and optionsLost events diff against it. */
  options: string[];
  /** Tick of the last insufficientFunds event, -1 for never: the event fires at most once per insufficientFundsAlertTicks. */
  fundsAlertTick: number;
  // ---- Alliances, defeat and victory (card 405, src/sim/systems/victory.ts). ----
  /**
   * The players this one is allied with, ascending, never itself. The table
   * is symmetric (setAlliance keeps it so); everyone is an enemy by default.
   */
  alliedWith: PlayerId[];
  /**
   * Live combat-relevant objects the player owns: units and structures,
   * not walls, mines or passive props (rules flag defeatIgnoredDefs). Kept
   * up incrementally: new actors are counted in the victory phase, a death,
   * a sale, a deploy or an engineer consumed takes one off at once, a
   * capture moves one across.
   */
  liveObjects: number;
  /** The player has lost (playerDefeated fired). Final: a defeated player stays defeated. */
  defeated: boolean;
  // ---- Last-known enemy structures (card 1201, src/sim/systems/structureMemory.ts). ----
  /**
   * Enemy structures this player has seen at least once, four integers
   * each, ascending by id: actor id, structure type index (Rules.structures),
   * owner, footprint top-left cell. An entry is added the first tick the
   * structure is visible to the player and dropped once the player can see
   * that it is gone (destroyed, sold) or no longer an enemy's (captured by
   * the player or an ally); a capture by another enemy updates the owner.
   * The command bar's enemy base estimate reads it (src/sim/landmarks.ts).
   * Optional only so older plain-data callers and saves still type; every
   * player the sim creates has it.
   */
  knownStructures?: number[];
  /**
   * Card 802: the support powers the player holds, in SUPPORT_POWERS order
   * (src/sim/systems/supportPowers.ts keeps it from the owned structures
   * every tick). Optional and created on first use, so older saves and
   * worlds without support structures are unchanged.
   */
  supportPowers?: SupportPowerState[];
}

/**
 * The whole simulation state. `tick` counts completed ticks, so it is also
 * the number of the next tick to run. `actors` is kept in ascending id
 * order with dead actors removed, and every system walks it in that order.
 */
export interface WorldState {
  version: 1;
  tick: number;
  rng: RngState;
  map: GameMap;
  // ---- Per-cell layers, indexed by cell (y * map.w + x). Land is map.land. ----
  /**
   * Vehicle occupancy and reservation per cell: the id of the actor that
   * holds or has claimed the cell, 0 (NO_ACTOR) when free.
   */
  vehicleAt: Int32Array;
  /**
   * Structure holding each cell, 0 when none (card 401): only a structure's
   * solid footprint cells; art-only cells and its bib row stay 0.
   */
  buildingAt: Int32Array;
  /**
   * Infantry per sub-cell spot: `infantrySpots[cell * 5 + spot]` holds an
   * actor id, 0 when the spot is free. Spot order: center, top left, top
   * right, bottom left, bottom right (research/02 section 5.5). Infantry
   * never use `vehicleAt`; vehicles never use these spots (card 203).
   */
  infantrySpots: Int32Array;
  /** OVERLAY code per cell: ore, gems, wall or crate (src/sim/map/cells.ts). */
  overlay: Uint8Array;
  /** For a wall, the structure index of its type; for a crate, the crate kind. */
  overlayType: Uint8Array;
  /** Wall damage level, 0 undamaged. Ore and gem stages stay in map.resStage. */
  overlayLevel: Uint8Array;
  /** SMUDGE code per cell: bib, crater or scorch (card 304). */
  smudge: Uint8Array;
  /** Crater or scorch variant, or bib piece. */
  smudgeLevel: Uint8Array;
  /** Set by markCellChanged; zones are rebuilt at the end of the tick. */
  zonesDirty: boolean;
  /** Waiting path requests in service order (request tick, then actor id). */
  pathQueue: PathRequest[];
  /** Ore growth and spread scan, and the ore mine timers (card 404). */
  oreScan: OreScanState;
  /** Card 405: defeat and victory bookkeeping. */
  victory: VictoryState;
  /**
   * Spatial buckets (card 303, research/04 section 7): for each 8 x 8 cell
   * block, row-major, the ids of the units and structures whose `pos.cell`
   * lies in it, in ascending order (a structure by its center cell).
   * Projectiles are not listed. Kept up to date by spawn, placement,
   * movement and removal, and rebuilt from the actors on load
   * (src/sim/spatial.ts).
   */
  buckets: number[][];
  // ---- Shroud (card 501, src/sim/map/visibility.ts and src/sim/systems/vision.ts). ----
  /** Per cell, bit p set once player p has revealed it. Placement needs it, so it is saved and hashed. */
  revealed: Uint8Array;
  /** Per player and cell (`player * cells + cell`), how many of the player's actors see the cell now. Rebuilt on load. */
  visibleNow: Uint16Array;
  /** Where each seeing actor last looked from, ascending by id. Follows from the actors; rebuilt on load. */
  looks: VisionLook[];
  players: PlayerState[];
  actors: Actor[];
  nextId: ActorId;
  /** Next sequence number for enqueued commands (orders commands within a tick). */
  nextSeq: number;
  /** Commands waiting for their tick, sorted by (tick, player, seq). */
  pending: ScheduledCommand[];
}
