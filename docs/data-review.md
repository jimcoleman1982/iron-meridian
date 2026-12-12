# Data review: content rows and where they came from

Card 104. Every row in `src/content/*.json` with its display names, source tag and the research file and section it was re-typed from. Research references read as file then section, so "02 s1.1" is research/02 section 1.1. Numbers were re-typed as facts; no rules-file text or comments were copied.

Source tags: `ra1-rules` (the original rules file, via the research tables), `ra1-code` (the GPL engine source), `openra` (replaceable), `ours` (our design or a stand-in). A row tagged `ra1-rules` may still carry a `note` naming one field that is ours; those fields are listed under "Values not found" below.

## Infantry (11)

| id | Concord name | Directorate name | source | research |
|---|---|---|---|---|
| `rifle_infantry` | Line Rifleman | Levy Rifleman | ra1-rules | research/02 s1.1 |
| `grenadier` | (not owned) | Cinder Grenadier | ra1-rules | research/02 s1.1, 10 s1.8 |
| `rocket_infantry` | Lancer Team | (not owned) | ra1-rules | research/02 s1.1, 10 s1.9 |
| `flamethrower_infantry` | (not owned) | Slag Flamethrower | ra1-rules | research/02 s1.1, 10 s1.8 |
| `engineer` | Field Engineer | Works Engineer | ra1-rules | research/02 s1.1, 10 s1.2 |
| `spy` | Magpie Agent | (not owned) | ra1-rules | research/02 s1.1, 10 s1.3 |
| `thief` | Jackdaw Pilferer | (not owned) | ra1-rules | research/02 s1.1, 10 s1.4 |
| `commando` | Falcon Commando | Basalt Commando | ra1-rules | research/02 s1.1, 10 s1.6 |
| `medic` | Field Medic | (not owned) | ra1-rules | research/02 s1.1, 10 s1.5 |
| `attack_dog` | (not owned) | Quarry Hound | ra1-rules | research/02 s1.1, 10 s1.7 |
| `field_marshal` | Field Marshal | Bureau Marshal | ra1-rules | research/02 s1.1 |

## Ground vehicles (14)

| id | Concord name | Directorate name | source | research |
|---|---|---|---|---|
| `light_tank` | Squall Light Tank | (not owned) | ra1-rules | research/02 s1.2 |
| `medium_tank` | Bulwark Medium Tank | (not owned) | ra1-rules | research/02 s1.2 |
| `heavy_tank` | (not owned) | Monolith Heavy Tank | ra1-rules | research/02 s1.2, s2.1 |
| `super_heavy_tank` | (not owned) | Massif Super Heavy Tank | ra1-rules | research/02 s1.2, 10 s2.5 |
| `artillery` | Longreach Howitzer | (not owned) | ra1-rules | research/02 s1.2, 10 s2.4 |
| `rocket_launcher` | (not owned) | Hailstorm Rocket Battery | ra1-rules | research/02 s1.2, 10 s2.4 |
| `ranger` | Kestrel Scout Car | (not owned) | ra1-rules | research/02 s1.2 |
| `apc` | Shepherd APC | (not owned) | ra1-rules | research/02 s1.2, s6.4 |
| `minelayer` | Plover Minelayer | Shale Minelayer | ra1-rules | research/02 s6.2, 10 s2.2 |
| `harvester` | Prospector Ore Hauler | Ore Crawler | ra1-rules | research/02 s1.2, s6.1 |
| `mcv` | Foundation Command Vehicle | Founder Rig | ra1-rules | research/02 s1.2, s6.3, 01 s4.1 |
| `radar_jammer` | Haze Radar Jammer | (not owned) | ra1-rules | research/02 s1.2, 10 s2.3 |
| `mobile_gap` | Overcast Veil Truck | (not owned) | ra1-rules | research/02 s1.2, 10 s2.3 |
| `supply_truck` | Drover Supply Truck | Ballast Supply Truck | ra1-rules | research/02 s1.2, 10 s2.6 |

## Aircraft (7)

| id | Concord name | Directorate name | source | research |
|---|---|---|---|---|
| `attack_heli_west` | Gale Gunship | (not owned) | ra1-rules | research/08 s1, s1.1, s1.2 |
| `attack_heli_east` | (not owned) | Rivet Gunship | ra1-rules | research/08 s1, s1.1 |
| `transport_heli` | Pelican Transport Helicopter | Gantry Transport Helicopter | ra1-rules | research/08 s1, s2.7 |
| `fighter_heavy` | (not owned) | Shard Strike Jet | ra1-rules | research/08 s1, s1.1, s2.1 |
| `fighter_light` | (not owned) | Piston Attack Plane | ra1-rules | research/08 s1, s1.1, s2.1 |
| `cargo_plane` | (not owned) | Ingot Cargo Plane | ra1-rules | research/08 s1, s1.3, 10 s3.6 |
| `spy_plane` | (not owned) | Gauge Recon Plane | ra1-rules | research/08 s1, s1.3, 10 s3.6 |

## Ships (5)

| id | Concord name | Directorate name | source | research |
|---|---|---|---|---|
| `submarine` | (not owned) | Obsidian Submarine | ra1-rules | research/08 s3, s3.1, s4.3 |
| `destroyer` | Monsoon Destroyer | (not owned) | ra1-rules | research/08 s3, s3.1 |
| `cruiser` | Thunderhead Cruiser | (not owned) | ra1-rules | research/08 s3, s3.1, s4.4 |
| `transport_ship` | Tern Landing Craft | Pontoon Landing Barge | ra1-rules | research/08 s3, s4.6 |
| `gunboat` | Petrel Gunboat | (not owned) | ra1-rules | research/08 s3, s3.1 |

## Structures (34)

| id | Concord name | Directorate name | source | research |
|---|---|---|---|---|
| `construction_yard` | Command Yard | Central Works | ra1-rules | research/03 s1, s2, s3; research/01 s4.1 |
| `power_plant` | Power Station | Furnace Plant | ra1-rules | research/03 s1, s4; research/01 s3.1 |
| `advanced_power_plant` | Grid Station | Twin Furnace | ra1-rules | research/03 s1, s2; research/01 s3.1, s4.5 |
| `refinery` | Ore Processor | Smeltery | ra1-rules | research/03 s1, s2, s3; research/01 s1.6, s2.4 |
| `silo` | Ore Silo | Bunker Silo | ra1-rules | research/03 s1, s4; research/01 s1.6 |
| `barracks_west` | Field Barracks | (not owned) | ra1-rules | research/03 s1, s2, s3 |
| `barracks_east` | (not owned) | Levy Hall | ra1-rules | research/03 s1, s2, s3 |
| `kennel` | (not owned) | Hound Station | ra1-rules | research/03 s1, s2, s3 |
| `war_factory` | Vehicle Works | Tank Foundry | ra1-rules | research/03 s1, s2, s3 |
| `radar` | Signal Dome | Listening Station | ra1-rules | research/03 s1, s4; research/01 s3.1; research/10 s2.3 |
| `service_depot` | Repair Bay | Overhaul Yard | ra1-rules | research/03 s1, s2, s4 |
| `naval_yard` | Harbor Yard | (not owned) | ra1-rules | research/03 s1, s2, s3; research/08 s3.2, s4.1 |
| `sub_pen` | (not owned) | Submarine Works | ra1-rules | research/03 s1, s2, s4; research/08 s3.2; research/10 s1.3, s3.7 |
| `helipad` | Helipad | Rotor Station | ra1-rules | research/03 s1, s2, s3; research/08 s1.4, s2.1; research/01 s2.4 |
| `airfield` | (not owned) | Aero Works | ra1-rules | research/03 s1, s2, s4; research/08 s1.3, s1.4; research/10 s3.1, s3.6 |
| `tech_center_west` | Research Annex | (not owned) | ra1-rules | research/03 s1, s2, s4; research/10 s3.5; research/01 s4.5 |
| `tech_center_east` | (not owned) | Science Bureau | ra1-rules | research/03 s1, s2, s4; research/01 s4.5 |
| `gap_generator` | Veil Tower | (not owned) | ra1-rules | research/03 s1, s2, s4; research/10 s2.3 |
| `chrono_device` | Relocation Array | (not owned) | ra1-rules | research/03 s1, s2, s4; research/10 s3.1, s3.4 |
| `curtain_device` | (not owned) | Aegis Station | ra1-rules | research/03 s1, s2, s4; research/10 s3.1, s3.3 |
| `missile_silo` | Missile Silo | Warhead Works | ra1-rules | research/03 s1, s2, s4; research/01 s5.1; research/10 s3.1, s3.2 |
| `forward_command` | (not owned) | Forward Command Station | ra1-rules | research/03 s1, s2 |
| `pillbox` | Pillbox | (not owned) | ra1-rules | research/03 s1, s5; research/08 s4.3 |
| `camo_pillbox` | Camouflaged Pillbox | (not owned) | ra1-rules | research/03 s1, s5; research/08 s4.3 |
| `gun_turret` | Bastion Gun | (not owned) | ra1-rules | research/03 s1, s5; research/08 s4.3 |
| `aa_gun` | Skywatch Battery | (not owned) | ra1-rules | research/03 s1, s5; research/08 s2.6 |
| `flame_tower` | (not owned) | Flame Nest | ra1-rules | research/03 s1, s5; research/08 s4.3 |
| `arc_tower` | (not owned) | Arc Spire | ra1-rules | research/03 s1, s5; research/08 s4.3 |
| `sam_site` | (not owned) | Flak Tower | ra1-rules | research/03 s1, s5; research/08 s2.6; research/10 s2.3 |
| `fake_construction_yard` | Decoy Command Yard | (not owned) | ra1-rules | research/03 s1, s2, s4; research/01 s5.1 |
| `fake_war_factory` | Decoy Vehicle Works | (not owned) | ra1-rules | research/03 s1, s2, s4; research/01 s5.1 |
| `fake_naval_yard` | Decoy Harbor Yard | (not owned) | ra1-rules | research/03 s1, s2, s4; research/01 s5.1 |
| `fake_radar` | Decoy Signal Dome | (not owned) | ra1-rules | research/03 s1, s2, s4; research/01 s5.1 |
| `fake_sub_pen` | (not owned) | Decoy Submarine Works | ra1-rules | research/03 s1, s2; research/01 s5.1 |

## Walls (6)

| id | Concord name | Directorate name | source | research |
|---|---|---|---|---|
| `sandbag` | Sandbag Wall | (not owned) | ra1-rules | research/03 s1a; research/01 s5.1 |
| `wire_fence` | (not owned) | Iron Fence | ra1-rules | research/03 s1a; research/01 s5.1 |
| `concrete_wall` | Concrete Barrier | Concrete Rampart | ra1-rules | research/03 s1a; research/01 s5.1 |
| `chain_fence` | Chain Link Fence | Chain Link Fence | ra1-rules | research/03 s1a |
| `barbed_wire` | Barbed Wire | Barbed Wire | ra1-rules | research/03 s1a |
| `wood_fence` | Wood Fence | Wood Fence | ra1-rules | research/03 s1a |

## Map props and mines (4)

| id | Concord name | Directorate name | source | research |
|---|---|---|---|---|
| `barrel` | Fuel Barrel | Fuel Barrel | ra1-rules | research/03 s1a; research/01 s4.2 |
| `barrel_cluster` | Fuel Barrels | Fuel Barrels | ra1-rules | research/03 s1a |
| `av_mine` | Anti-Vehicle Mine | (not owned) | ra1-rules | research/02 s6.2; research/10 s2.2 |
| `ap_mine` | (not owned) | Anti-Personnel Mine | ra1-rules | research/02 s6.2; research/10 s2.2 |

## Weapons (33)

| id | source | research |
|---|---|---|
| `rifle_carbine` | ra1-rules | research/02 s2 |
| `grenade` | ra1-rules | research/02 s2, 10 s1.8 |
| `anti_tank_rocket` | ra1-rules | research/02 s2, 08 s2.6 |
| `anti_air_rocket` | ra1-rules | research/02 s2, 08 s2.6 |
| `flamethrower` | ra1-rules | research/02 s2, 10 s1.8 |
| `commando_pistol` | ra1-rules | research/02 s2, 10 s1.6 |
| `medic_heal` | ra1-rules | research/02 s2, 10 s1.5 |
| `dog_bite` | ra1-rules | research/02 s2, 10 s1.7 |
| `sidearm_pistol` | ra1-rules | research/02 s2 |
| `light_cannon` | ra1-rules | research/02 s2 |
| `medium_cannon` | ra1-rules | research/02 s2 |
| `heavy_cannon` | ra1-rules | research/02 s2, s2.1 |
| `super_heavy_cannon` | ra1-rules | research/02 s2, s2.1 |
| `tusk_missiles` | ra1-rules | research/02 s2, 08 s2.6 |
| `howitzer_shell` | ra1-rules | research/02 s2, 10 s2.4 |
| `heavy_rocket` | ra1-rules | research/02 s2, 10 s2.4 |
| `machine_gun` | ra1-rules | research/02 s2 |
| `heavy_machine_gun` | ra1-rules | research/03 s5 |
| `turret_cannon` | ra1-rules | research/03 s5 |
| `fireball_launcher` | ra1-rules | research/03 s5 |
| `arc_zap` | ra1-rules | research/03 s5 |
| `flak_cannon` | ra1-rules | research/03 s5, 08 s1.1, s2.6 |
| `sam_missile` | ra1-rules | research/03 s5, 08 s2.6 |
| `heli_missile` | ra1-rules | research/08 s1.1 |
| `chain_gun` | ra1-rules | research/08 s1.1 |
| `jet_missile` | ra1-rules | research/08 s1.1 |
| `para_bomb` | ra1-rules | research/08 s1.1, 10 s3.6 |
| `recon_camera` | ra1-rules | research/08 s1.1 |
| `torpedo_tube` | ra1-rules | research/08 s3.1, s4.4 |
| `ship_missile` | ra1-rules | research/08 s3.1, s4.4 |
| `depth_charge_rack` | ra1-rules | research/08 s3.1, s4.4 |
| `naval_gun_heavy` | ra1-rules | research/08 s3.1, s4.4 |
| `naval_gun_light` | ra1-rules | research/08 s3.1 |

## Warheads (8)

| id | source | research |
|---|---|---|
| `small_arms` | ra1-rules | research/02 s3.1 |
| `high_explosive` | ra1-rules | research/02 s3.1 |
| `armor_piercing` | ra1-rules | research/02 s3.1 |
| `fire` | ra1-rules | research/02 s3.1 |
| `hollow_point` | ra1-rules | research/02 s3.1, 10 s1.6 |
| `super` | ra1-rules | research/02 s3.1 |
| `organic` | ra1-rules | research/02 s3.1 |
| `nuclear` | ra1-rules | research/02 s3.1, 10 s3.2 |

## Projectiles (14)

| id | source | research |
|---|---|---|
| `invisible` | ra1-rules | research/02 s2.2 |
| `cannon_shell` | ra1-rules | research/02 s2.2 |
| `heat_seeker` | ra1-rules | research/02 s2.2, 08 s1.1 |
| `laser_guided` | ra1-rules | research/02 s2.2, 08 s1.1 |
| `aa_missile` | ra1-rules | research/02 s2.2, 08 s1.1 |
| `lobbed_grenade` | ra1-rules | research/02 s2.2 |
| `ballistic_shell` | ra1-rules | research/02 s2.2, 08 s1.1 |
| `long_range_rocket` | ra1-rules | research/02 s2.2 |
| `fireball` | ra1-rules | research/02 s2.2 |
| `dog_leap` | ra1-rules | research/02 s2.2 |
| `flak` | ra1-rules | research/08 s1.1 |
| `torpedo` | ra1-rules | research/08 s1.1, s3.1 |
| `depth_charge` | ra1-rules | research/08 s1.1, s3.1 |
| `parachute_bomb` | ra1-rules | research/08 s1.1 |

## Land types (9)

| id | source | research |
|---|---|---|
| `clear` | ra1-rules | research/02 s5.3 |
| `rough` | ra1-rules | research/02 s5.3 |
| `road` | ra1-rules | research/02 s5.3 |
| `ore` | ra1-rules | research/02 s5.3 |
| `beach` | ra1-rules | research/02 s5.3 |
| `water` | ra1-rules | research/02 s5.3 |
| `rock` | ra1-rules | research/02 s5.3 |
| `wall` | ra1-rules | research/02 s5.3 |
| `river` | ra1-rules | research/02 s5.3 |

The land type speed table follows research/02 section 5.3; where research/07 disagrees, research/02 wins (decided in card 103).

## Rules and flags

`src/content/rules.json` holds the global constants and the card 4 flags, each with its own `source` and, where useful, a `note`. Constants come from research/01 (economy, build time, power, placement, repair, sell), research/02 (combat, movement), research/03 (capture), research/05 (AI rhythm), research/06 (advisor) and research/08 (pad reload). The adjacency distance (2 cells) follows research/01 section 4.2; its note explains the research/12 reading of the same INI default.
Card 304 added the death constants: dying periods per class (`infantryDyingTicks` 15, `vehicleDyingTicks` 12, `bigVehicleDyingTicks` 20, `structureDyingTicks` 30, all ours, for the animations), `bigExplosionHp` 400 (ra1-code: above it a vehicle gets the big explosion), the crew roll (`crewSurvivorPercent` 50 with 5 to 50% HP, research/02 section 4.6) and the building survivor rules (1 in 3 per solid cell, `survivorRatePercent` 40, at most 5, 5 HP up to full, research/03 sections 6c and 6d). The smudge layer gained a scorch code beside the crater, six variants of each (ours). Death blasts (`explodes`) deal max HP with the primary weapon's warhead (high explosive without one) through the stepped area damage over the usual 1.5 cells; the original spreads it over the cell and its neighbors, which this matches closely. Barrels therefore burst for 10 high explosive damage.
Card 301 added the `debugCommands` flag (ours, false in shipped content; tests and debug builds turn it on so the sim accepts the debug damage command) and the weapon field `damageOverride` (default `none`; `dog_bite` is `victimHp`, the research/02 section 3.4 rule).

## Values not found, or ours

Nothing was invented silently. Each item below is either left out of the data or carries a `note` on its row saying the value is ours.

1. **Projectile speed for six defense weapons.** research/03 section 5 gives damage, rate, range and warhead for `heavy_machine_gun`, `turret_cannon`, `fireball_launcher`, `arc_zap`, `flak_cannon` and `sam_missile`, but not projectile speed, and not the projectile for the first four. We set the speed (and that projectile) ourselves; each row's `note` says so.
2. **Two unused weapons.** The rules file has a napalm weapon and a sniper weapon that no base-game unit in v1 uses; the research gives no numbers for them. Not entered.
3. **Crewed vehicles.** The research confirms `crewed` only for the light and medium tank (yes) and the APC (no). Every other vehicle is left at the default (false). Card 304 should check the rest before survivors are built.
   **Replaced 2026-12-12 (card 304):** checked against the original rules file's `Crewed` flags (read for the flag only, nothing copied): every base-game ground vehicle is crewed except the APC (it carries passengers instead) and the scripted convoy truck. Card 304 set `crewed: true` on the heavy and super heavy tank, artillery, rocket launcher, ranger, minelayer, harvester (research/01 table also lists it crewed), MCV, radar jammer and mobile gap generator, so with the light and medium tank twelve of fourteen vehicles roll the 50% survivor (research/02 section 4.6). The three crewed aircraft rows were already set (research/08 section 1: their crew parachutes, card 801). Survivors are always a rifleman: the original lets a technician out of an unarmed vehicle, and we have no technician unit; card 1001 may add one.
4. **Explosion animation per warhead.** The optional `explosion` field is not in the research; left out of every warhead.
5. **Mines and barrels.** Armor (set to `none`), barrel blast damage (left out) and mine cost (0, since mines are laid, not bought) are ours.
6. **Walls.** HP 1 and armor `concrete` are placeholders (walls become map overlays, research/03 section 1a). Card 301 damages walls through the same formula against `concrete` (as the card asks) and uses `pointsPerLevel` as the durability, not HP; research/02 section 3.3 says the original hands walls the raw weapon strength, so armor piercing (50% against concrete) and the nuke wear walls down half as fast here. `remap: false` and `anchorsBase: false` are ours. Whether a wall can be sold is not in the research; left at the default.
7. **Facings.** Aircraft use 32 (our art choice). Ships use 8 and the transport ship 1, per research/08 section 4.2.
8. **Forward command station** crew count is not given; it has no `crewed` flag.
9. **Mobile gap radius** 3 cells approximates the original fixed 31-cell blob (research/10 section 2.3).
10. **Exit cells.** The sub pen offsets are entered as research/03 lists them, but some fall inside its 3x3 footprint; card 901 should check them. The kennel and naval yard have no exit list (nearest free cell, likely).
11. **Not entered at all:** weapon report sound ids (later audio cards), AI point values per structure, and the spy's per-building infiltration effects (logic for card 1001, research/10 section 1.3).

## Decisions made while entering the data

- **Roster counts.** The expansion shock trooper is not entered. The eleventh infantry row is the scripted `field_marshal` and the fourteenth vehicle is the scripted `supply_truck`, both tech level -1 (never buildable), so the counts match research/02.
- **Ownership.** `rocket_infantry` is Concord only (west only in the original; the Directorate name in research/11 has no matching unit). `commando` and `missile_silo` are owned by both factions but need a tech center; `alsoSatisfies` makes either tech center count for both (research/01 section 4.5). `advanced_power_plant` also satisfies `power_plant`.
- **Transport helicopter.** Card 4: owned by both factions, built at the helipad at tech level 11, gated by the `transportHeliBuildable` flag.
- **Map-only rows** (three walls, two barrel props, two mines) list both factions or the faction that lays them, because the schema needs an owner; all are tech level -1. The minelayer lays `av_mine` for the Concord and `ap_mine` for the Directorate.
- **Unused research/11 names.** Bison Rush Tank, Anvil Medium Tank, Rampart Heavy Tank, Canopy AA Track, Flak Wagon, Arc Trooper, Arc Carrier, Spike Gunner, Sentinel Battery, Bunker Cannon and Sandbag Line have no matching base-game unit or structure. Names for everything research/11 did not cover were made up in the same conventions.
- **Schema changes.** Added `note` on every definition; `builtAt` and `remap` on units; `engineer`, `disguise`, `thief` and `medic` infantry flags; `facings: 1`; on structures `remap`, `alsoSatisfies`, `crewCount`, `supportPowers` (replaces the unused `special` field), `repairsUnits`, `providesRadar`, `jammable`, `sensors`, `gapRadius`, `fakeOf`, `invisible`, `explodes` and `mine`; on weapons `targets`, `antiAir` and `antiSub`, checked against each other and against the projectile flags.
- **Rules flags renamed** to the card 104 names: `selectAllOfType` to `selectByType`, `permanentShroud` to `fogRehides` (inverted, false), `transportHelicopterBuildable` to `transportHeliBuildable`, the three `aiOmniscient*` flags to `aiOmniscientAt: ["hard"]`, and the `startingCredits` constant to the `defaultCredits` flag. New constants: `twoShooterRearmTicks` (3) and `selfHealThresholdPercent` (50).
