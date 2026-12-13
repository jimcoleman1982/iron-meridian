/**
 * Content schemas for src/content/*.json, with TypeScript types derived from
 * them so the JSON and the code cannot drift.
 *
 * Conventions:
 * - Ids are generic archetype ids in snake_case (rifle_infantry, power_plant),
 *   never a proper name from the original game.
 * - Numbers are stored in rules units, as the research tables give them:
 *   speed 0..100, distances in cells (may be fractional, such as 4.75),
 *   times in ticks (15 per second), percentages as integers. The rules
 *   loader converts distances to leptons with cellsToLeptons.
 * - Every definition carries `source`: ra1-rules (the original rules file),
 *   ra1-code (the GPL engine source), openra (replaceable), or ours.
 * - `tags` and `voiceAliases` feed the command bar lexicon (research/09).
 * - A raw entry may say `"extends": "otherId"` to inherit from another entry
 *   in the same file, and `"abstract": true` to be a template only. See
 *   validate.ts for the merge rules. The schemas below describe entries after
 *   extends is resolved.
 */
import * as v from 'valibot';

// ---- Shared pieces ----

export const SOURCES = ['ra1-rules', 'ra1-code', 'openra', 'ours'] as const;
export const ARMOR_CLASSES = ['none', 'wood', 'light', 'heavy', 'concrete'] as const;
export const UNIT_KINDS = ['infantry', 'vehicle', 'aircraft', 'vessel'] as const;
export const LOCOMOTORS = ['foot', 'track', 'wheel', 'float', 'rotor', 'fixedwing'] as const;
export const PRODUCTION_CATEGORIES = ['structure', 'infantry', 'vehicle', 'aircraft', 'vessel'] as const;
export const FACTION_SIDES = ['west', 'east'] as const;
/**
 * Target layers a weapon can hit. ground: land units, infantry, structures
 * and landed aircraft. air: flying aircraft. naval: surface vessels (and,
 * for shooters that are not vessels, surfaced submarines). submerged:
 * submarines; a vessel needs an anti-sub weapon to hit a submarine even when
 * it is surfaced (research/08 section 4.4).
 */
export const TARGET_LAYERS = ['ground', 'air', 'naval', 'submerged'] as const;
export const DIFFICULTIES = ['easy', 'normal', 'hard'] as const;
/**
 * Damage overrides (research/10 "What this means" item 4): steps that replace
 * the armor table and falloff. victimHp is the dog bite (the bitten target
 * dies, bystanders take nothing), buildingHp the commando charge, chronoKill
 * an infantry unit sent through the chrono device, curtainZero a target under
 * the invulnerability field. See src/sim/systems/damage.ts.
 */
export const DAMAGE_OVERRIDES = ['none', 'victimHp', 'buildingHp', 'chronoKill', 'curtainZero'] as const;
export type DamageOverride = (typeof DAMAGE_OVERRIDES)[number];
export type ArmorClass = (typeof ARMOR_CLASSES)[number];
/** Support powers a structure can grant (research/10 section 3). */
export const SUPPORT_POWERS = [
  'nuke',
  'curtain',
  'chrono',
  'gps',
  'spy_plane',
  'paratroopers',
  'parabombs',
  'sonar_pulse',
] as const;

const ID_PATTERN = /^[a-z][a-z0-9_]*$/;
const ALIAS_PATTERN = /^[a-z0-9][a-z0-9 -]*$/;

export const IdSchema = v.pipe(v.string(), v.regex(ID_PATTERN, 'ids are lowercase snake_case'));
const TagSchema = v.pipe(v.string(), v.regex(ID_PATTERN, 'tags are lowercase snake_case'));
const AliasSchema = v.pipe(
  v.string(),
  v.regex(ALIAS_PATTERN, 'voice aliases are lowercase words, digits, spaces and hyphens'),
);
const SourceSchema = v.picklist(SOURCES);
const Int = v.pipe(v.number(), v.integer());
const NonNegInt = v.pipe(v.number(), v.integer(), v.minValue(0));
const PosInt = v.pipe(v.number(), v.integer(), v.minValue(1));
const Percent = v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(100));
const Cells = v.pipe(v.number(), v.finite(), v.minValue(0));
const Text = v.pipe(v.string(), v.minLength(1));
const flag = (fallback: boolean) => v.optional(v.boolean(), fallback);

/** Display name per faction id, such as { "concord": "Line Rifleman" }. */
const DisplayNamesSchema = v.record(IdSchema, Text);

/** Fields every definition has. */
const common = {
  id: IdSchema,
  tags: v.optional(v.array(TagSchema), []),
  voiceAliases: v.optional(v.array(AliasSchema), []),
  source: SourceSchema,
  /** Free text for reviewers: where a value came from, or why it is ours. */
  note: v.optional(Text),
};

/**
 * Card 1101: AI strength metadata (research/05 "What this means" item 9).
 * src/sim/ai/strength.ts derives every rating from the weapons and the
 * warhead versus armor table; a row adds this block only where the table
 * does not describe what the unit is worth to the AI (a damage override,
 * an unarmed saboteur, a healer). Each field present replaces the derived
 * value. Ratings are damage per 10 game seconds against that target class,
 * the threat value is on the scale strength.ts documents.
 */
const AiStrengthSchema = v.strictObject({
  threat: v.optional(NonNegInt),
  antiAir: v.optional(NonNegInt),
  antiArmor: v.optional(NonNegInt),
  antiInfantry: v.optional(NonNegInt),
  /** Layers it can attack, when its weapons alone do not say (or say too much). */
  targets: v.optional(v.array(v.picklist(TARGET_LAYERS))),
  source: SourceSchema,
  note: v.optional(Text),
});

/** Fields every raw entry may have before extends is resolved. */
export const RawEntrySchema = v.looseObject({
  id: IdSchema,
  extends: v.optional(IdSchema),
  abstract: v.optional(v.boolean()),
});
export type RawEntry = v.InferOutput<typeof RawEntrySchema>;

// ---- Factions ----

export const FactionSchema = v.strictObject({
  ...common,
  displayName: Text,
  shortName: Text,
  side: v.picklist(FACTION_SIDES),
});
export type FactionDef = v.InferOutput<typeof FactionSchema>;

// ---- Units (research/02 section 7.1, research/08 section 8) ----

const AirSchema = v.strictObject({
  /** Jets: cannot hover, have no move order, die landing off a pad. */
  fixedWing: flag(false),
  canLandOnGround: flag(true),
  cruiseHeightLeptons: v.optional(NonNegInt, 256),
  selectable: flag(true),
  /** Support-power aircraft that leave the map after the run. */
  loaner: flag(false),
  /** Preferred landing structure id. */
  padType: v.optional(IdSchema),
  /** Production blocked when count of this type reaches the number of pads. */
  capByPadCount: flag(false),
  crewSurvivor: v.optional(v.nullable(v.strictObject({ unit: IdSchema, chancePercent: Percent })), null),
});

const NavalSchema = v.strictObject({
  submerge: v.optional(
    v.nullable(
      v.strictObject({
        cloakStages: PosInt,
        stayUpTicks: NonNegInt,
        redHealthCloakChancePercent: Percent,
        sonarLockTicks: NonNegInt,
      }),
    ),
    null,
  ),
  /** Reveals adjacent submerged submarines. */
  isScanner: flag(false),
  /** Structure ids that repair this vessel by adjacency. */
  repairAt: v.optional(v.array(IdSchema), []),
  torpedoLineCheck: flag(false),
});

const CargoSchema = v.strictObject({
  capacity: PosInt,
  accepts: v.pipe(v.array(v.picklist(['infantry', 'vehicle'])), v.minLength(1)),
  loadRequires: v.picklist(['any', 'landed', 'adjacentShore']),
  killCargoOnDeath: flag(true),
  paradropOnAttack: flag(false),
});

const InfantrySchema = v.strictObject({
  canCrawl: flag(true),
  fraidycat: flag(false),
  /** Can enter enemy buildings (engineer, spy, thief, commando). */
  infiltrate: flag(false),
  /** Commando: plants a charge that destroys a building. */
  c4: flag(false),
  /** Dog: a bite kills its target outright; the only unit that may target a disguised spy. */
  isCanine: flag(false),
  /** Captures enemy buildings at or under the capture threshold, else damages them; renovates own buildings. */
  engineer: flag(false),
  /** Shows as a rifleman in the viewer's colors to other players; not auto-targeted except by dogs. */
  disguise: flag(false),
  /** Steals half the victim's money from a storage building. */
  thief: flag(false),
  /** Heals friendly infantry with a negative-damage weapon. */
  medic: flag(false),
});

const SpecialSchema = v.strictObject({
  harvester: v.optional(v.strictObject({ capacityBales: PosInt })),
  /** Mine structure id laid by this unit, per faction id. */
  mineLayer: v.optional(v.strictObject({ minesByFaction: v.record(IdSchema, IdSchema) })),
  radarJamRadius: v.optional(Cells),
  gapRadius: v.optional(Cells),
});

export const UnitSchema = v.strictObject({
  ...common,
  kind: v.picklist(UNIT_KINDS),
  factions: v.pipe(v.array(IdSchema), v.minLength(1)),
  displayName: DisplayNamesSchema,
  cost: NonNegInt,
  /** -1 means not buildable. */
  techLevel: v.pipe(Int, v.minValue(-1)),
  /** Structures required in addition to a factory that produces this unit's kind. */
  prerequisites: v.optional(v.array(IdSchema), []),
  /** Structures that can produce this unit (any one of them). Empty for units that are never built. */
  builtAt: v.optional(v.array(IdSchema), []),
  /** Override; when absent, build time comes from cost and the rules formula. */
  buildTimeTicks: v.optional(PosInt),
  hp: PosInt,
  /**
   * Target value (the original's Points, used as both its risk and its
   * reward): auto-acquire prefers the highest value divided by distance
   * (card 303). Absent counts as 1.
   */
  points: v.optional(NonNegInt),
  armor: v.picklist(ARMOR_CLASSES),
  /** Rules units 0..100; leptons per tick = floor(speed x 256 / 100). */
  speed: v.pipe(Int, v.minValue(0), v.maxValue(100)),
  locomotor: v.picklist(LOCOMOTORS),
  /** Facing units (of 256) per tick. Omitted for infantry, which turn instantly. */
  rot: v.optional(NonNegInt),
  /** Sprite rotation frames; 1 for a sprite that never rotates. */
  facings: v.picklist([1, 8, 32]),
  /** Cells. */
  sight: NonNegInt,
  /** Cells; absent means use the weapon range. */
  guardRange: v.optional(Cells),
  primary: v.optional(v.nullable(IdSchema), null),
  secondary: v.optional(v.nullable(IdSchema), null),
  /** -1 means unlimited. */
  ammo: v.optional(v.pipe(Int, v.minValue(-1)), -1),
  /** Structure ids that reload ammo. */
  rearmAt: v.optional(v.array(IdSchema), []),
  reloadTicksPerAmmo: v.optional(PosInt),
  passengers: v.optional(NonNegInt, 0),
  crusher: flag(false),
  crushable: flag(false),
  turret: flag(false),
  noMovingFire: flag(false),
  selfHealing: flag(false),
  explodes: flag(false),
  crewed: flag(false),
  /** Uses the house color band. */
  remap: flag(true),
  /** Structure id this unit deploys into. */
  deploysTo: v.optional(IdSchema),
  infantry: v.optional(InfantrySchema),
  air: v.optional(AirSchema),
  naval: v.optional(NavalSchema),
  cargo: v.optional(CargoSchema),
  special: v.optional(SpecialSchema),
  /** Card 1101: AI strength overrides (see AiStrengthSchema). */
  ai: v.optional(AiStrengthSchema),
});
export type UnitDef = v.InferOutput<typeof UnitSchema>;

// ---- Structures (research/03 section 10, research/08 section 8) ----

const FootprintSchema = v.pipe(
  v.strictObject({
    w: PosInt,
    h: PosInt,
    /** One string per row. X = solid, o = art overlap (passable), . = empty. */
    cells: v.array(v.pipe(v.string(), v.regex(/^[Xo.]+$/, 'footprint cells use only X, o and .'))),
    /** Adds one passable, non-buildable row below the building. */
    bib: flag(false),
  }),
  v.check(
    (f) => f.cells.length === f.h && f.cells.every((row) => row.length === f.w),
    'footprint cells must have h rows of w characters',
  ),
  v.check((f) => f.cells.some((row) => row.includes('X')), 'footprint needs at least one solid cell'),
);

const PlacementSchema = v.strictObject({
  terrain: v.optional(v.picklist(['land', 'water']), 'land'),
  /** Max distance in cells from an anchor building; absent means the rules default. */
  adjacency: v.optional(PosInt),
  /** Other buildings may be placed next to this one (extends the build radius). */
  anchorsBase: flag(true),
});

const WallSchema = v.strictObject({
  damageLevels: PosInt,
  pointsPerLevel: PosInt,
  crushable: flag(false),
  blocksLowShots: flag(true),
  wooden: flag(false),
});

const CellOffset = v.tuple([Int, Int]);

/** A support power granted by a structure (research/10 section 3, research/08 section 1.3). */
const SupportPowerSchema = v.strictObject({
  power: v.picklist(SUPPORT_POWERS),
  rechargeTicks: PosInt,
  /** Charging pauses while the house is under full power. */
  requiresPower: v.boolean(),
  /** Minimum house tech level for the power to appear. */
  techLevel: v.optional(Int),
  /** Fires itself when charged (no target click). */
  autoFire: flag(false),
  /** Used once per structure, then gone. */
  oneShot: flag(false),
  /** False for powers the original kept out of skirmish. */
  skirmish: flag(true),
  /** owner: the structure's owner gets it. infiltrator: an enemy who spies the structure gets it. */
  grantedTo: v.optional(v.picklist(['owner', 'infiltrator']), 'owner'),
  durationTicks: v.optional(PosInt),
  radiusCells: v.optional(Cells),
  damage: v.optional(Int),
  warhead: v.optional(IdSchema),
  /** Unit id of the aircraft that delivers the power. */
  aircraft: v.optional(IdSchema),
  payloadUnit: v.optional(IdSchema),
  payloadCount: v.optional(PosInt),
  note: v.optional(Text),
});

/** A mine: an invisible one-cell structure that detonates when an enemy enters (research/10 section 2.2). */
const MineSchema = v.strictObject({
  damage: PosInt,
  warhead: IdSchema,
  /** What sets it off. */
  triggeredBy: v.pipe(v.array(v.picklist(['infantry', 'vehicle'])), v.minLength(1)),
  /** Splash radius around the cell center against infantry; 0 hits only the unit that entered. */
  radiusLeptons: v.optional(NonNegInt, 0),
  /** Damage dealt to a vehicle that sets off a mine aimed at infantry. */
  vehicleDamage: v.optional(NonNegInt),
});

export const StructureSchema = v.strictObject({
  ...common,
  factions: v.pipe(v.array(IdSchema), v.minLength(1)),
  displayName: DisplayNamesSchema,
  cost: NonNegInt,
  /** Target value for auto-acquire, as for units (card 303). Absent counts as 1; card 401 fills them in. */
  points: v.optional(NonNegInt),
  /** Cost minus any bundled unit; used for sell refund, survivors and repair. Defaults to cost. */
  valueForRefund: v.optional(NonNegInt),
  /** Free unit delivered on completion, per faction id. */
  bundledUnit: v.optional(v.record(IdSchema, IdSchema)),
  /** Uses the house color band. */
  remap: flag(true),
  buildTimeTicks: v.optional(PosInt),
  hp: PosInt,
  armor: v.picklist(ARMOR_CLASSES),
  /** Positive produces, negative drains. */
  power: Int,
  /** Stops working when the house power fraction is under 1. */
  requiresPower: flag(false),
  sight: NonNegInt,
  techLevel: v.pipe(Int, v.minValue(-1)),
  prerequisites: v.optional(v.array(IdSchema), []),
  /** Owning this structure also satisfies these prerequisites (advanced power counts as power). */
  alsoSatisfies: v.optional(v.array(IdSchema), []),
  footprint: FootprintSchema,
  placement: v.optional(PlacementSchema, { terrain: 'land', anchorsBase: true }),
  produces: v.optional(v.nullable(v.picklist(PRODUCTION_CATEGORIES)), null),
  /** Offsets from the top-left cell where produced units leave, tried in order. */
  exitCells: v.optional(v.array(CellOffset), []),
  /** Ore storage in credits. */
  storage: v.optional(NonNegInt, 0),
  capturable: flag(false),
  repairable: flag(true),
  sellable: flag(true),
  /** Spawns survivors when sold or destroyed. */
  crewed: flag(false),
  crewType: v.optional(IdSchema),
  /** Most survivors that walk out when sold. */
  crewCount: v.optional(NonNegInt),
  wall: v.optional(WallSchema),
  /**
   * Card 407: the first is the primary, the second the secondary, chosen
   * per target as for units (research/02 section 4.2). An armed structure
   * is a defense: it scans, turns and fires (src/sim/systems/missions.ts
   * and weapons.ts).
   */
  weapons: v.optional(v.array(IdSchema), []),
  /**
   * Card 407: the turret flag for structures. Present on a turreted defense
   * (its turret turns at this many facing units per tick and it fires only
   * when lined up); absent on a fixed defense, which fires in any direction
   * and has no facing.
   */
  turretRot: v.optional(NonNegInt),
  /** Charges up before firing (arc tower style); the charge time is the weapon's chargeTicks. */
  charges: flag(false),
  /** Support powers granted while this structure stands. */
  supportPowers: v.optional(v.array(SupportPowerSchema), []),
  dockSlots: v.optional(NonNegInt),
  reloadsAmmo: flag(false),
  /** Repairs and rearms units parked on it (service depot). */
  repairsUnits: flag(false),
  /** Turns on the radar minimap while powered. */
  providesRadar: flag(false),
  /** A radar jammer in range shuts it down. */
  jammable: flag(false),
  /** Reveals adjacent submerged submarines. */
  sensors: flag(false),
  /** Re-shrouds this many cells around itself for enemies while powered. */
  gapRadius: v.optional(Cells),
  /** Decoy: looks like this structure to enemies, does nothing. */
  fakeOf: v.optional(IdSchema),
  /** Enemies never see it (mines). */
  invisible: flag(false),
  /** Explodes when destroyed (barrels). */
  explodes: flag(false),
  mine: v.optional(MineSchema),
  /** Card 1101: AI strength overrides (see AiStrengthSchema). */
  ai: v.optional(AiStrengthSchema),
});
export type StructureDef = v.InferOutput<typeof StructureSchema>;

// ---- Weapons, projectiles, warheads (research/02 section 7.2) ----

export const WeaponSchema = v.strictObject({
  ...common,
  /** Negative heals. */
  damage: Int,
  /** Ticks between volleys. */
  rof: PosInt,
  /** Cells. */
  range: Cells,
  minRange: v.optional(Cells, 0),
  projectile: IdSchema,
  /** 0..100; 100 with an invisible projectile hits instantly. */
  speed: v.pipe(Int, v.minValue(0), v.maxValue(100)),
  warhead: IdSchema,
  /** Above 1 makes the owner a two-shooter. */
  burst: v.optional(PosInt, 1),
  /** Replaces the armor table and falloff for this weapon's hits (dog bite: victimHp). */
  damageOverride: v.optional(v.picklist(DAMAGE_OVERRIDES), 'none'),
  /** Layers this weapon may fire at. Must agree with antiAir, antiSub and the projectile flags. */
  targets: v.optional(v.pipe(v.array(v.picklist(TARGET_LAYERS)), v.minLength(1))),
  /** Can hit flying aircraft. */
  antiAir: flag(false),
  /** Can hit submarines. */
  antiSub: flag(false),
  turboBoost: flag(false),
  suppress: flag(false),
  charges: flag(false),
  /**
   * Card 407: with `charges`, the ticks a ready weapon charges before each
   * shot (the arc tower). The charge runs only while the shooter has a
   * target in range, is lined up and powered; losing any of those starts it
   * again from 0.
   */
  chargeTicks: v.optional(PosInt),
  camera: flag(false),
  /** Our own sound id. */
  report: v.optional(v.nullable(IdSchema), null),
});
export type WeaponDef = v.InferOutput<typeof WeaponSchema>;

export const ProjectileSchema = v.strictObject({
  ...common,
  invisible: flag(false),
  arcing: flag(false),
  dropping: flag(false),
  parachuted: flag(false),
  /** Facing units per tick; 0 means not homing. */
  homingRot: v.optional(NonNegInt, 0),
  inaccurate: flag(false),
  /** Flies over walls. */
  high: flag(false),
  proximity: flag(false),
  /** Can run out of fuel. */
  ranged: flag(false),
  armTicks: v.optional(NonNegInt, 0),
  antiAir: flag(false),
  antiGround: flag(true),
  antiSub: flag(false),
  underwater: flag(false),
  rotates: flag(false),
  animates: flag(false),
  /** Our own art id. */
  image: v.optional(v.nullable(IdSchema), null),
  frames: v.optional(PosInt, 1),
});
export type ProjectileDef = v.InferOutput<typeof ProjectileSchema>;

export const EXPLOSIONS = ['none', 'piff', 'piffs', 'fire', 'frags', 'pops', 'nuke'] as const;
export const INFANTRY_DEATHS = ['instant', 'twirl', 'explode', 'flying', 'burn', 'electro'] as const;

export const WarheadSchema = v.strictObject({
  ...common,
  /** Falloff step is spread x 5 leptons (0 is treated as 2). */
  spread: NonNegInt,
  /** Percent of damage applied per armor class. */
  versus: v.strictObject({
    none: NonNegInt,
    wood: NonNegInt,
    light: NonNegInt,
    heavy: NonNegInt,
    concrete: NonNegInt,
  }),
  damagesWalls: flag(false),
  damagesWood: flag(false),
  /**
   * A shot with this warhead at infantry or at a ground cell is inaccurate
   * even from a standing shooter (research/02 section 2.2: armor piercing).
   */
  inaccurateVsSoft: flag(false),
  destroysOre: flag(false),
  explosion: v.optional(v.picklist(EXPLOSIONS)),
  infantryDeath: v.picklist(INFANTRY_DEATHS),
});
export type WarheadDef = v.InferOutput<typeof WarheadSchema>;

// ---- Terrain land types (research/02 section 5.3, research/07 section 2) ----

export const TerrainSchema = v.strictObject({
  ...common,
  /** Speed percent per ground locomotor; 0 is impassable. Air ignores terrain. */
  speed: v.strictObject({ foot: Percent, track: Percent, wheel: Percent, float: Percent }),
  buildable: v.boolean(),
});
export type TerrainDef = v.InferOutput<typeof TerrainSchema>;

// ---- Global rules and the card 4 flags ----

const ConstantSchema = v.strictObject({ value: Int, source: SourceSchema, note: v.optional(Text) });
const FlagSchema = v.strictObject({ value: v.boolean(), source: SourceSchema, note: v.optional(Text) });
const IntSettingSchema = ConstantSchema;
const IntListSettingSchema = v.strictObject({
  value: v.pipe(v.array(Int), v.minLength(1)),
  source: SourceSchema,
  note: v.optional(Text),
});
const IdListSettingSchema = v.strictObject({
  value: v.array(IdSchema),
  source: SourceSchema,
  note: v.optional(Text),
});
const DifficultyListSchema = v.strictObject({
  value: v.array(v.picklist(DIFFICULTIES)),
  source: SourceSchema,
  note: v.optional(Text),
});

/**
 * Unit missions (card 303, research/02 sections 4.1 to 4.4). The order is
 * the mission code stored in a unit's mission component; never reorder.
 */
export const MISSION_NAMES = ['sleep', 'guard', 'areaGuard', 'hunt', 'move', 'attack', 'enter', 'unload', 'harvest', 'sticky'] as const;
export type MissionName = (typeof MISSION_NAMES)[number];
/** Mission codes by name, the index in MISSION_NAMES. */
export const MISSION = Object.freeze(Object.fromEntries(MISSION_NAMES.map((n, i) => [n, i]))) as { readonly [K in MissionName]: number };

const MissionSchema = v.strictObject({
  /** Ticks between target scans (and other periodic thinking) for a unit on this mission. */
  scanTicks: PosInt,
  /** A unit on this mission may answer damage by attacking its attacker. */
  retaliate: v.boolean(),
  /** A unit on this mission may scatter when hit by something it cannot answer. */
  scatter: v.boolean(),
  source: SourceSchema,
  note: v.optional(Text),
});

export const RulesSchema = v.strictObject({
  constants: v.strictObject({
    ticksPerSecond: ConstantSchema,
    leptonsPerCell: ConstantSchema,
    cellPx: ConstantSchema,
    facings: ConstantSchema,
    maxMapCells: ConstantSchema,
    buildTicksPer1000Credits: ConstantSchema,
    productionPaymentSteps: ConstantSchema,
    productionMaxTicksPerStep: ConstantSchema,
    buildQueueMaxItems: ConstantSchema,
    insufficientFundsAlertTicks: ConstantSchema,
    lowPowerFloorPercent: ConstantSchema,
    lowPowerCeilingPercent: ConstantSchema,
    harshLowPowerMinDivisor: ConstantSchema,
    padReloadMinPowerPercent: ConstantSchema,
    powerRestoredDelayTicks: ConstantSchema,
    startingCreditsAlternative: ConstantSchema,
    oreValuePerBale: ConstantSchema,
    gemValuePerBale: ConstantSchema,
    harvesterCapacityBales: ConstantSchema,
    oreStages: ConstantSchema,
    oreSpreadMinStage: ConstantSchema,
    gemStages: ConstantSchema,
    gemBalesPerScoop: ConstantSchema,
    scoopTicksPerBale: ConstantSchema,
    dumpTicks: ConstantSchema,
    oreGrowthIntervalTicks: ConstantSchema,
    refineryStorage: ConstantSchema,
    siloStorage: ConstantSchema,
    oreScanCandidates: ConstantSchema,
    harvesterNearScanCells: ConstantSchema,
    harvesterFarScanCells: ConstantSchema,
    harvesterIdleRetryTicks: ConstantSchema,
    harvesterRetryTicks: ConstantSchema,
    refineryDockOffsetX: ConstantSchema,
    refineryDockOffsetY: ConstantSchema,
    dockFacing: ConstantSchema,
    silosNeededFreeBelow: ConstantSchema,
    silosNeededMinCapacity: ConstantSchema,
    silosNeededAlertTicks: ConstantSchema,
    buildAdjacencyCells: ConstantSchema,
    navalYardRadiusCells: ConstantSchema,
    infantryPerCell: ConstantSchema,
    damageMin: ConstantSchema,
    damageMax: ConstantSchema,
    explosionRadiusLeptons: ConstantSchema,
    flyingDamagePercent: ConstantSchema,
    arcGravity: ConstantSchema,
    sellRefundPercent: ConstantSchema,
    sellTicks: ConstantSchema,
    capturedSurvivorDivisor: ConstantSchema,
    repairStepHp: ConstantSchema,
    repairStepTicks: ConstantSchema,
    repairCostPercent: ConstantSchema,
    unitRepairStepHp: ConstantSchema,
    unitRepairCostPercent: ConstantSchema,
    depotRepairStepTicks: ConstantSchema,
    enterRetryLimit: ConstantSchema,
    engineerCaptureHpPercent: ConstantSchema,
    engineerDamageDivisor: ConstantSchema,
    maxSightCells: ConstantSchema,
    padReloadTicksPerAmmo: ConstantSchema,
    /** Card 801: aircraft flight constants (src/sim/systems/aircraft.ts). */
    aircraftClimbLeptonsPerTick: ConstantSchema,
    landingZoneScanCells: ConstantSchema,
    rotorStandoffLeptons: ConstantSchema,
    jetFireAlignFacing: ConstantSchema,
    jetStrafeShortLeptons: ConstantSchema,
    transportUnloadTicks: ConstantSchema,
    aiStrategyIntervalTicks: ConstantSchema,
    aiFirstWaveMinTicks: ConstantSchema,
    aiFirstWaveMaxTicks: ConstantSchema,
    aiWaveIntervalMinTicks: ConstantSchema,
    aiWaveIntervalMaxTicks: ConstantSchema,
    aiBaseShufflePercent: ConstantSchema,
    aiDefenseMaxRecruits: ConstantSchema,
    advisorCooldownTicks: ConstantSchema,
    twoShooterRearmTicks: ConstantSchema,
    selfHealThresholdPercent: ConstantSchema,
    pathBudgetPerTick: ConstantSchema,
    pathSearchNodeLimit: ConstantSchema,
    pathOccupiedCellPenalty: ConstantSchema,
    blockedWaitTicks: ConstantSchema,
    blockedRepathLimit: ConstantSchema,
    closeEnoughLeptons: ConstantSchema,
    retargetRadiusCells: ConstantSchema,
    turnWhileDrivingMaxFacing: ConstantSchema,
    scatterDistanceDivisor: ConstantSchema,
    scatterDistanceOffset: ConstantSchema,
    arcingScatterMaxLeptons: ConstantSchema,
    straightScatterMaxLeptons: ConstantSchema,
    projectileFuseExtraTicks: ConstantSchema,
    arcSpeedDistanceDivisor: ConstantSchema,
    arcMinSpeed: ConstantSchema,
    arcMinRiser: ConstantSchema,
    noMovingFireSetupDivisor: ConstantSchema,
    turretRotBonus: ConstantSchema,
    directHitLeptons: ConstantSchema,
    attackRetryTicks: ConstantSchema,
    fearAnxious: ConstantSchema,
    fearScared: ConstantSchema,
    fearPanic: ConstantSchema,
    fearMax: ConstantSchema,
    proneDamagePercent: ConstantSchema,
    conditionRedPercent: ConstantSchema,
    conditionYellowPercent: ConstantSchema,
    areaGuardMaxLeptons: ConstantSchema,
    threatDistanceScale: ConstantSchema,
    retaliateKeepTargetPercent: ConstantSchema,
    guardLeashSlackLeptons: ConstantSchema,
    infantryDyingTicks: ConstantSchema,
    vehicleDyingTicks: ConstantSchema,
    bigVehicleDyingTicks: ConstantSchema,
    structureDyingTicks: ConstantSchema,
    bigExplosionHp: ConstantSchema,
    crewSurvivorPercent: ConstantSchema,
    crewSurvivorHpMinPercent: ConstantSchema,
    crewSurvivorHpMaxPercent: ConstantSchema,
    structureSurvivorOneIn: ConstantSchema,
    survivorRatePercent: ConstantSchema,
    maxSurvivors: ConstantSchema,
    survivorMinHp: ConstantSchema,
    /** Card 501: ticks between creeps of the shroud edge under the Shroud Regrows map rule. */
    shroudRegrowTicks: ConstantSchema,
  }),
  flags: v.strictObject({
    buildQueue: FlagSchema,
    attackMove: FlagSchema,
    stances: FlagSchema,
    selectByType: FlagSchema,
    rightClickOnlyCancels: FlagSchema,
    /** False is the original: revealed shroud never comes back, no fog that re-hides units. */
    fogRehides: FlagSchema,
    healthBarsOnlyWhenSelected: FlagSchema,
    veterancy: FlagSchema,
    husks: FlagSchema,
    harshLowPowerCurve: FlagSchema,
    lowPowerStopsPoweredDefenses: FlagSchema,
    lowPowerDisablesRadar: FlagSchema,
    engineerCaptureThreshold: FlagSchema,
    /** A computer player's sale refunds the whole valueForRefund (card 405). True is the original. */
    aiFullSellRefund: FlagSchema,
    /** Defeat counts structures only (card 405). False is the original. */
    shortGame: FlagSchema,
    /** Structure ids that never count toward keeping a player alive: passive props (card 405). */
    defeatIgnoredDefs: IdListSettingSchema,
    westFixedWingAndAirfieldPowers: FlagSchema,
    transportHeliBuildable: FlagSchema,
    aircraftRevealShroud: FlagSchema,
    /** Accepts debug commands (the damage command). False in shipped content; tests and debug builds turn it on. */
    debugCommands: FlagSchema,
    /** Weapons with a minRange refuse to fire inside it. False is the original, which had no minimum range. */
    weaponMinRange: FlagSchema,
    /** Human players' units chase and return fire on whoever hurts them, as AI units do. False is the original. */
    playerReturnFire: FlagSchema,
    /** Human players' units scatter on their own when hit by something they cannot answer. False is the original. */
    playerScatter: FlagSchema,
    /** Skirmish tech setting 0 to 10 a player gets when the setup names none (card 403). */
    defaultTechSetting: IntSettingSchema,
    /** Internal tech level per skirmish tech setting, indexed by the setting (card 403). */
    techLevelBySetting: IntListSettingSchema,
    /** Skirmish starting credits. */
    defaultCredits: IntSettingSchema,
    /** Difficulties at which the AI sees the whole map. */
    aiOmniscientAt: DifficultyListSchema,
  }),
  missions: v.strictObject(Object.fromEntries(MISSION_NAMES.map((n) => [n, MissionSchema])) as { [K in MissionName]: typeof MissionSchema }),
  /**
   * Presentation switches (card 503) that never touch the sim. Left out of
   * the content hash (load.ts), so saves and replays play the same with
   * them on or off.
   */
  ui: v.optional(
    v.strictObject({
      /** The advisor's line shows as a one-second caption over the tactical view. */
      advisorCaptions: FlagSchema,
    }),
  ),
});
export type Rules = v.InferOutput<typeof RulesSchema>;

// ---- The whole content bundle ----

/** Definition categories stored as arrays of entries, one JSON file each. */
export const DEF_SCHEMAS = {
  factions: FactionSchema,
  units: UnitSchema,
  structures: StructureSchema,
  weapons: WeaponSchema,
  projectiles: ProjectileSchema,
  warheads: WarheadSchema,
  terrain: TerrainSchema,
} as const;

export type DefCategory = keyof typeof DEF_SCHEMAS;
export const DEF_CATEGORIES = Object.keys(DEF_SCHEMAS) as DefCategory[];

/**
 * Turret geometry per unit (src/content/barrels.json, card 302), in pixels:
 * `mount` from the body center to the turret pivot, `tips` from the pivot
 * to the barrel tip for each of 32 drawn facings, `lateral` the sideways
 * offset of each barrel for a unit that fires from two barrels in turn.
 */
const Px = v.tuple([Int, Int]);
export const BarrelSchema = v.strictObject({
  mount: Px,
  tips: v.pipe(v.array(Px), v.length(32)),
  lateral: v.optional(NonNegInt, 0),
});
export type BarrelDef = v.InferOutput<typeof BarrelSchema>;
export const BarrelsSchema = v.strictObject({
  note: v.optional(Text),
  source: SourceSchema,
  units: v.record(IdSchema, BarrelSchema),
});
export type BarrelsDoc = v.InferOutput<typeof BarrelsSchema>;

/** Content as read from disk, before extends is resolved or anything is checked. */
export type RawContent = Record<DefCategory, unknown> & { rules: unknown; barrels?: unknown };

/** Content after extends resolution and validation. Arrays keep file order. */
export interface Content {
  factions: FactionDef[];
  units: UnitDef[];
  structures: StructureDef[];
  weapons: WeaponDef[];
  projectiles: ProjectileDef[];
  warheads: WarheadDef[];
  terrain: TerrainDef[];
  rules: Rules;
}
