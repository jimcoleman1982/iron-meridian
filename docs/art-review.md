# Art review

Builder review of the generated sprites. Contact sheets live in `build/preview/` (written by `npm run atlas`, not committed). Reviews were done by opening the sheets with the Read tool, plus composites of body and turret with shadows at 3x and 1x on grass, in both the steel blue and oxblood house ramps.

## Card 602: procedural vehicles, aircraft, ships and structures (2026-12-12)

Renderer: `tools/render.ts`. Models: `assets/src/models/{shared,concord,directorate}.ts`, registered through `assets/src/models/index.ts`. 184 sprites (with shadow siblings), 5736 frames, 7 sheets, the largest 2048 x 1013.

### Rules the art follows

- Camera: the ground maps 1:1 onto the screen (square grid). Height lifts a point by 0.7 px per unit, so roofs and south faces show and pure east or west walls are edge-on.
- Light from the upper left (north west, above). Shadows fall down and right: 0.6 px east and 0.4 px south per unit of height. Aircraft add a baked altitude offset of (5, 8) to (7, 10) px.
- Facing 0 is north, clockwise, 32 facings for every body and turret, including ships and the landing craft. Content lists ships at 8 facings and the landing craft at 1; 32 is a superset, so `facingIndex` works either way.
- Turret sprites share the body canvas origin: `turretPivot = bodyPivot + mountOffset`, so drawing the turret at `bodyPos + mountOffset` lines up to the pixel. Every turret sits on the body's rotation axis. `barrelTip` is in turret canvas pixels per facing.
- Structures: canvas is footprint x 24 plus 12 px on the right, 24 px on top and 8 px below (`STRUCT_OVERHANG`). The pivot is [0, 24], the footprint's north-west corner.
- Structure anims: `idle`, `active` (4 frames, where it makes sense), `idleDamaged`, `activeDamaged`, `build` (14 frames rising from the footprint with a hazard-striped cut face), `sell` (build reversed) and `rubble`. Rotating defenses add a `.turret` sprite with `idle` (32) and `damaged` (32).
- Walls: frame index = connection mask (N 1, E 2, S 4, W 8), plus 16 for the `damaged` set.
- Harvester `unload` (8 frames) is drawn at facing 8 (east). Helicopters and the attack plane have a per-facing `fly` anim (2 steps: rotor or propeller). `idle` is step 0.
- House color uses the remap band on turrets, roof bands, flags, wings and cabs. Faction identity stays in the neutral materials: Concord steel blue-grey, concrete and off-white with brass; Directorate ribbed rust with ochre, black and hazard stripes.

### What was reviewed and what changed

| Reviewed | Finding | Change |
|---|---|---|
| Concord light and medium tank, Directorate heavy and super heavy (composites, 8 facings, both ramps) | First pass: the hull covered the tracks, so tanks read as grey boxes. Yellow brass side skirts read as a stray outline. | Hulls narrowed so the ribbed tracks show on both sides. Skirts replaced by two small brass stowage boxes on the rear deck. |
| Same four at 1x | Light, medium, heavy and super heavy separate by size. Twin barrels and the round cast turret mark the Directorate; the pointed plate turret and single barrel mark the Concord. Concord grey against Directorate rust holds even in the same house color. | None. |
| Turret sheets (`concord.medium_tank.turret`, `directorate.heavy_tank.turret`, `concord.gun_turret.turret`) with barrel tips marked | Tips land on the muzzle at all 32 facings. The heavy tank tip left the canvas by 1 px at facing north. | Heavy tank pivot moved down 1 px. |
| Gunships and transport helicopter | A dithered rotor disc drawn over the body hid the fuselage, and the bare blades read as spider legs. | The rasterizer now draws see-through (sparse) faces last and only into empty pixels, so the rotor reads as a halo around a visible body. Rotor radius cut from 12 to 10.5 (10 on the transport). |
| Jets, attack plane, cargo plane, recon plane | Silhouettes are distinct: delta wing, cross with propeller, four-engine high wing, long glider wing. | None. |
| Destroyer, cruiser, gunboat, submarine, landing craft | Hulls read as ships. The landing craft read as a flat grey slab. | Landing craft got a dark cargo well deck. |
| `concord.construction_yard` full sheet (idle, active, damaged, build 14, sell, rubble, house strip) | Build-up rises cleanly with a scaffold cut. Damage clusters and rubble read. The crane swing animates. The house roof band remaps in every ramp. | None. |
| All Concord and Directorate structures, idle, side by side | The factions are distinct at a glance: concrete, radomes and flat roofs against corrugated sheds, chimneys and hazard paint. | Chimneys lowered and some moved south so smoke stays inside the top overhang. Missile silo doors slide less so they stay on the canvas. Smoke puffs no longer cast shadows. |
| Defenses (gun turret, AA gun, SAM site, flame tower, arc tower, pillboxes) and props | They read. The gun turret barrel was 2 px off the canvas at facing west. | Gun turret barrel shortened to 10.5. |
| Walls, tiled in a ring with a spur | Every connection mask joins cleanly. Sandbag end bags poked past the cell. | End bags pulled inside the cell edge. |

A clipping report (`modelReport()`) is checked by the tests and is empty. Shadow clipping remains on two sprites (artillery 3 px, cargo plane 4 px at a few facings).

### Weakest, for a later pass

1. Structures are very top-down: a 12-unit-tall block shows an 8 px south face, so big flat roofs carry most of the look. Taller walls or more roof detail would help.
2. North-south fence runs (chain, wire, wood, barbed) are one pixel wide at 1x.
3. The scout car and the small vehicles (light tank, APC, minelayer) are only a few pixels of detail at 1x. Shape and size separate them, but they are close.
4. Directorate corrugation is a 2 px stripe, which turns busy on large roofs at 1x.
5. Cameos are still not done (card 606).

### For the runtime

- Sprite lookup: `sprites[`${faction}.${id}.body`] ?? sprites[`shared.${id}.body`]`. Structures that both factions build have a design per faction. Shared units, walls, barrels and mines are `shared`, except `concord.sandbag`, `directorate.wire_fence`, `concord.av_mine` and `directorate.ap_mine`.
- The cruiser has one rotating turret amidships. Its second gun position is not modeled, because the atlas has one `mountOffset` per turret and no per-facing mount table.
- `npm run atlas` renders in about 3 s. The contact sheets take most of the remaining minute or so.

## Card 603: terrain autotiles, two theaters (2026-12-12)

Generator: `assets/src/tiles/{kit,ground,props,index}.ts`, registered in `tools/pack.ts`. Autotiler: `src/render/tileset.ts`. Review composites: `npm run preview:tiles` (last step of `npm run atlas`) writes `build/preview/tiles.<theater>.{shore,river,cliff,sand,road,props,bridges,mix}.png` and `devmap.<theater>.png` (1x) plus `.2x`. 407 sprites per theater (shore, river and ford at 4 frames, ore and gems at 3 variants as frames), one sheet each (`terrain_temperate0`, `terrain_snow0`, 1024 x 523).

### Rules the tiles follow

- All transitions (shore, river, ford, sand, cliff, sand fringe) use the 47-mask blob set, including cliffs (the card asked for 16; 47 removes the inner-corner notch a 16-mask set leaves). Roads use 16 connection masks.
- One distance field per mask, built per tile quarter from the three neighbors at that corner, so two tiles always agree along a shared edge (a unit test checks every 4 x 3 neighborhood). Edge noise and all ground noise are periodic over 24 px; noise lattices share their border rows between variants.
- Snow is the same shapes through repainted ramps picked from the existing palette (`PAINTS` in kit.ts). The palette is unchanged.
- Trees are 36 x 48 with pivot [0, 24]: trunk in the object cell, canopy over the cell to the north, shadow 12 px east. Tree shadows are their own sprites (`treeshadow.<k>`) because `<id>.shadow` would break the four-part id rule.

### What was reviewed and what changed

| Reviewed | Finding | Change |
|---|---|---|
| Shore mask sheet, temperate | Joins were continuous, but grass showed a 24 px grid and the lake read as a square pool with a straight sand edge. | Weaker shared-edge noise octaves; larger corner radius (11) and noisier bands; a sand fringe overlay on land next to water or beach so the lip never ends on a cell edge. |
| Water in the dev map lake | Wave crests repeated the same figure in every tile. | Crests replaced by short shimmering dashes placed per variant. |
| Cliff mask sheet | Continuous, but plateau tops showed a waffle pattern. | Flatter top texture; cracks only on interior variants. |
| Beach against grass | A thin light outline along the border. | Beach side no longer draws grass; the fringe on the grass side makes the ragged edge. |
| River, ford, road, bridges, ore 0..11, gems, trees, craters, scorch | Read at 1x. Ore grows from a few specks to a dense field. Trees are distinct by silhouette. | Road widened to 13 px; dirt patches made larger, rarer and mixed with grass. |
| Snow theater, all sets and the dev map | White and grey-blue snow, dark pines with snow caps, dark roads, blue-cast water. Snow dirt patches were too dark. | Lighter snow dirt and water ramps. |
| Mixed seeded map, both theaters | A river stepping only diagonally shows as separate pools: blob masks never join cells through a corner. | None in the tiles. Map authors must join river cells through an edge (worth a compiler warning). |

### Weakest, for a later pass

1. Rock reads as rounded boulders more than stepped cliff ridges.
2. Water touching rock or road draws a sand lip; there is no shore-cliff set.
3. Ore at high stages stains the full cell, so dense fields show cell edges.
4. The radar still uses placeholder land colors.

## Card 604: infantry, posed mannequins plus pixel overrides (2026-12-12)

Rig: `renderRig`, `poseSkeleton` and `infantrySprites` in `tools/render.ts` (appended; the vehicle and structure paths are unchanged and a test hashes all 2832 of their frames against the card 603 output). Archetypes: `assets/src/models/infantry.ts` (ten human archetypes, carry styles, overrides), `infantryKit.ts` (materials, proportions, dressed mannequin, headgear, props, pose library), `infantryDog.ts` (quadruped). Registered in `allSprites()`, one sheet `inf_a0` (remap). 11 sprites plus shadow siblings, 110 frames each for humans and the hound.

### Rules the infantry follow

- Polygons fail at this size (a two pixel limb flickers between one and three pixels as it turns), so the rig ray-casts smooth primitives instead: tapered capsules for limbs and torso, oriented ellipsoids for heads, headgear, hands and packs, oriented boxes for cases, and one pixel rods for barrels. Same camera (0.7 px per unit of height), same light, same palette ramps as the vehicles.
- The 1 px selective outline sits outside the silhouette: each outline pixel takes the outline step of the ramp it borders (dark khaki on khaki, dark house on the vest). A dark contact step marks where a nearer part overlaps another (arms over the vest).
- Skeleton: pelvis, two-part legs and arms, torso with lean, roll and twist, head with yaw and pitch, per-joint angles; hands that hold a weapon are placed by two-bone IK on grip points along the weapon, so the hands follow the prop. The lowest foot is grounded automatically; fallen bodies `settle` onto the ground.
- Canvas 48 x 44, pivot [22, 32] at the feet (2 px left of center and low because the shadow falls right and down). Shadow is a separate frame at half the vehicle light slope (a full-length figure shadow reads as a second figure). Facing 0 north, clockwise, 8 facings.
- Anims (research/11 section 1.2): `stand` 1, `walk` 6 (10 fps), `fire` 4 per facing; `idle` 6 at the south facing; `dieShot` 8 at the south facing (crumples onto the right side, lying west to east); `dieBlast` 8 at the south-east facing (flung up and back, charred, landing on the back). The hound draws idle at the south-east and dieShot at the east facing, because a hound seen head-on is a thin bar. Range anims, so frame = start + facing x length + step.
- Prone is left out (research/11 cuts it from v1, and a prone figure is 25 px long, wider than a cell).
- House color: the vest (the largest flat area) plus a band on the headgear (helmet crown stripe, hard hat stripe, cap band, hat band, the beret and peaked cap themselves, the hound's harness). Everything else is neutral: khaki, olive, grey, black, skin.
- `barrelTip` per facing for the armed archetypes (rifle, rocket, grenadier hand, flame wand, pistols), from fire step 0, for card 605 muzzle flashes. The medic, engineer, spy, thief and hound have none.
- Hand pixel overrides: `PixelOverride` (anim, optional facing and step, an anchor relative to the pivot, rows of chars, a key of ramp steps; `.` keeps the render, `_` clears). Used once: two eye pixels and a chin under the helmet brim at the south facing for the rifleman, rocket trooper and medic (stand and the two square-on idle frames).

### Silhouettes (what tells them apart at 1x)

| Archetype | Tell |
|---|---|
| Rifleman | Helmet with crown stripe; rifle at port arms, a diagonal line across the vest with the muzzle over the left shoulder |
| Rocket trooper | Long launcher slung near-vertical over the right shoulder, ochre warhead above the head; pack with two rocket noses |
| Grenadier | Soft cap, olive uniform, right arm cocked at the shoulder holding a grenade, pouches and hip bag |
| Flamethrower | Dark suit, grey hood with goggles, two ochre tanks standing above the shoulders, wand and hose |
| Engineer | Yellow hard hat, grey coveralls, rust toolbox in the right hand; fire is a crouch working a wrench |
| Medic | White helmet, white bag in the left hand; fire kneels over the opened bag |
| Spy | Black fedora, tan trench coat to the knees, house scarf, binoculars (raised to the eyes as the fire anim) |
| Thief | All black, beanie, dark house vest, big pale loot sack humped over the back, crouched stance |
| Commando | Broad build, house beret, bare arms, chest strap, demolition satchel, pistol |
| Field marshal | Commando body with a house peaked cap and khaki sleeves |
| Hound | Quadruped, tan coat, black saddle and muzzle, house harness band; trot with diagonal leg pairs, lunge and bite |

### What was reviewed and what changed

Reviewed with the Read tool: contact sheets `build/preview/shared.rifle_infantry.body.png`, `shared.rocket_infantry.body.png`, `shared.attack_dog.body.png` (including both death sets and the house ramp strip), and scratch composites of all 11 standing at the south and north-east facings at 1x, 3x and 6x on grass, in the steel blue and oxblood ramps.

| Reviewed | Finding | Change |
|---|---|---|
| First composite, 1x | Every archetype read as the same thin stick; props were too small to see. | Shorter, broader proportions (about 10 x 18 px), thicker limbs, bigger packs, tanks, cases and sack. |
| Rifleman versus rocket trooper | The tube pointed forward and foreshortened to a blob at the south facing; in olive it merged with the helmet. | Tube slung near-vertical over the right shoulder, dark steel with a khaki band and an ochre warhead that clears the head; the rifle moved to high port so its muzzle clears the left shoulder. Now apart at every facing (a test checks the silhouettes differ by at least 8 px per facing). |
| Faces at the south facing | The helmet and the top of the vest hid the face completely. | Lower torso cap, longer neck, flatter helmet set higher; plus the eye override. Still a 2 px face. |
| Helmet band | A rim band was hidden under the brim. | Band moved to a front-to-back crown stripe, visible from every facing. |
| Deaths | Bodies fell toward the bottom edge and clipped; prone clipped at every facing. | Shot death drawn at the south facing falling sideways (west to east); blast death drawn at the south-east falling back toward the upper left; canvas grown from 40 to 44 rows; prone cut. |
| Walk cycle at the east facing | Sampling on the symmetric points made the forward leg land early and slide forward (a moonwalk), caught by the new test. | Gait sampled half a step off, knee folds only during the swing; the planted foot now only slides back (tested). |
| Hound | Read well side-on and diagonal; a thin bar head-on. | Bulkier body, bigger head and ears, dark muzzle; idle and dieShot drawn side-on. |
| House strip, all ramps | The vest and headgear band remap cleanly in every player ramp. | None. |

### Weakest, for a later pass

1. The hound at the north and south facings is a narrow bar; only the harness band and the head blob separate it from a post.
2. Faces are 2 px and only exist at the south-ish facings; the commando and marshal caps cover the same area, so the marshal mostly differs by sleeves.
3. The blast death goes fully black from step 1, so the tumble reads as a dark shape more than a body.
4. Weapons fire straight at the viewer at the south facing and vanish behind the body (rifle, pistol).
5. Small shadow clipping remains on a few frames (hound blast up to 13 px, fire frames 1 to 4 px).

### For the runtime (card 605)

- Lookup `shared.<id>.body` for all 11 ids; draw the `.shadow` sibling first. Convert the 0..255 facing with `facingIndex(f, 8)`.
- `idle`, `dieShot` and `dieBlast` are not per facing; play them whatever the unit faces. Walk at 10 fps loops; fire and deaths hold the last frame.
- Nothing in the game draws infantry from the atlas yet.

## Card 605: effects, projectiles, shroud edges, cursors and HUD pieces (2026-12-12)

Assets only; nothing draws them yet (card 607 wires them in). Generators: `tools/effects.ts` (fire, smoke and spark fields, the explosion builder, a rotated shape kit) with `assets/src/effects/{fx,projectiles,shroud}.ts`; `tools/ui-sprites.ts` (lines, rings, polygons, rims, quarter turns) with `assets/src/ui/{cursors,hud}.ts`. Registered through `card605Sprites()` in `allSprites()`. Five new sheets, one per group: `fx0` (1021 x 308), `proj0`, `shroud0`, `cursors0`, `hud0` (remap, for the rally flag). Every earlier sheet is byte-identical (a test packs with and without these sprites and compares).

### Rules the art follows

- Effects are fields, not hand frames: soft blobs with noisy edges that move with each blob. Heat maps to the fire ramp (white core, yellow, orange, dark red); smoke and dust are shaded per blob as a sphere lit from the upper left, so overlapping puffs read as billows; thin smoke fades by ordered dither, never alpha. Cooling flame sinks into its own smoke instead of leaving flat dark red.
- Explosion sizes: tiny 4, small 7, medium 11, large 16, huge 23 px fireball radius; 10, 12, 14, 16, 18 frames at 15 fps (average 14). Pivot on the impact point, with room above for rising smoke.
- Muzzle flashes pivot on the barrel tip: draw them at the unit's `barrelTip`. 8 facings x 3 steps, perFacing.
- Projectiles: rockets and missiles 32 facings with 2 exhaust flicker steps; torpedo 32 facings, lower side tinted as under water, foam wake; nuke missile `idle` (no flame) and `flame` (2 steps). Shells are dots, the grenade tumbles in 4, the bomb sways in 4 under its parachute point.
- Shroud: id `shroud.<reduceBlob(mask of MAPPED neighbors)>`, plus `shroud.solid` (unmapped cell) and `shroud.clear` (same as `shroud.255`). Black within 7 px of unmapped neighbors as a smooth union (convex corners of a reveal come out rounded), then a 2 px dither fringe. A test checks both sides of every shared edge on a random reveal compute the same depth.
- Cursors: white with a yellow inner rim and a near-black outline, red for "not allowed". The atlas `pivot` is the hotspot. fps is 15 / research rate, rounded (rate 4 is 4 fps, rate 2 is 8 fps).

### What was reviewed and what changed

| Reviewed | Finding | Change |
|---|---|---|
| `fx.explosion_large`, first pass | Smoke was one flat grey slab; cooling fire left large flat dark red patches. | Per-blob sphere lighting with noise; heat mottled and shrinking to each blob's center as it cools; dull flame dithers into smoke. |
| Same, second pass | Reads as flash, fireball, billowing smoke, dither fade. Debris sparks arc out. | None. |
| `fx.nuke_blast` | The ground surge was a ring of separate beads; the fireball shrank after the flash. | 26 surge blobs, larger; flash grows into the fireball. Reads as a rising fireball, stem, rolling cap and surge. |
| Fire loop | Stray flame specks beside the fire. | Flame masked to its envelope. The loop wraps seamlessly (tested). |
| Arc hit | The first frames were a white blob that hid the forks. | Smaller core, blue glow instead of pale glass. |
| Collapse dust | Two separate clouds with a gap. | Blobs spread evenly over the footprint. |
| Rockets, missiles, torpedo strip at 32 facings | Rotate cleanly; nose and flame read at 1x; torpedo wake reads. | None. |
| `shroud.ring` composite, first pass | Seamless, but every convex corner of a reveal was square. | Smooth-union depth with diagonal rules that keep shared edges exact. Corners now round. |
| `cursor.set` composite | Everything read except the wrench, which was a blob with no jaw. | Wrench redrawn as an open jaw on a straight handle; it rocks over 24 frames. |
| HUD sheet at 6x | Brackets, health frame and fills, pips, digits, hatch and the house-colored flag read. | None. |

### Weakest, for a later pass

1. The power-down icon is busy at 15 px: bolt, ring and slash compete.
2. Single isolated revealed cells come out fully black (the smooth union covers them); RA auto-reveals neighbors to avoid such shapes, so the shroud card should too.
3. The torpedo reads as a dark dart; the "half submerged" cue is only a darker side.
4. No mini cursors for the radar (research marks some cursors "mini"); `cursor.radar` covers the radar box itself.

### For the runtime (card 607)

- Lookups: `fx.<name>`, `proj.<projectile id>` (fallbacks in `PROJECTILE_FALLBACKS`: invisible, flak, dog_leap), `shroud.<mask>`, `cursor.<name>`, `ui.<name>`. Specs to import: `FX_SPECS`, `EXPLOSION_SIZES`, `CURSOR_SPECS` (rate, hotspot), `BRACKET_LEGS`.
- Directional sprites: `facingIndex(f, 32)` for projectiles, `facingIndex(f, 8)` for muzzle flashes.

## Card 606: UI chrome, bitmap fonts, emblems, screens and cameos (2026-12-12)

Assets only; nothing draws them yet (cards 406 and 607). Definitions: `assets/src/ui/{chrome,font,emblems,cameos}.ts`. Machinery: `tools/font.ts` (TTF to glyph bitmaps, opentype.js 2.0.2 for parsing, our own pixel-center rasterizer), `tools/cameos.ts` (cameo renderer and the review composites). Registered through `card606Sprites()` in `allSprites()`. Five new sheets: `chrome0`, `font0`, `emblems0`, `screens0`, `cameos0` (remap). Every earlier sheet is byte-identical (tested).

Review composites (`npx tsx tools/cameos.ts`, last step of `npm run atlas`): `build/preview/sidebar.<faction>.png` (the whole 160 x 400 sidebar assembled at 3x with cameos, clock, hold, ready and dark overlays, power bar and LED credits), `controls.<faction>.png` (menu 9-slice, buttons in three states, slider, checkboxes, dropdowns, radar doors), `cameos.<faction>.png`, `emblems.png` (3x), `text.png` (text set from the glyph sprites through the atlas convention), `screens.png` (title plate and both loading backdrops).

### Rules the art follows

- Skins: Concord is mottled concrete with a light top-left bevel, off-white and brass inlay lines and brass corner brackets. Directorate is 4 px ribbed rust with rivets, ochre trim and ochre-and-black hazard bands. Pieces have the same sizes in both skins.
- Layout follows research/06 section 2.1; `SIDEBAR_LAYOUT` in chrome.ts holds every position. Radar frame 160 x 138 at (480, 16) with the 146 x 130 window at (487, 20). Button row 154..180: repair, sell, map at x 497, 545, 593 (46 x 22, icons: wrench, dollar, globe). Strip 180..372 with columns at 496 and 566. Arrows at y 374, 32 x 24. Power bar x 480..495 from y 180 down.
- The clock wipe, hold, ready and dark overlays shade by a pure black checkerboard (the palette has no alpha), so they work over any cameo.
- Glyph metrics ride in the atlas fields because the schema allows no extra fields: advance = `canvas[0]`, line height = `canvas[1]`, baseline = `pivot[1]`, bearing = frame `ox`. No sidecar file, so the content-hash manifest needed no change. m5x7: line 11, baseline 8. Heading: line 9, baseline 8, advance 8.
- Cameos are re-rendered from the models with the card 602 rasterizer, not scaled sprites: turned to the south-west facing, tilted 0.55 rad (0.5 for structures) so the roof tips away and the sides show, scaled to fit (up to 2.6x for small units, below 1x for large structures), shadow cast on the backdrop. Infantry use the stand frame at the south-west facing, pixel doubled. Fakes carry a "FAKE" mark; walls show an L-shaped run.

### What was reviewed and what changed

| Reviewed | Finding | Change |
|---|---|---|
| Cameo strips, first pass | The tilt had the wrong sign: everything showed more roof than in game, vehicles were flat slabs on the diagonal. | Tilt reversed. Vehicles, ships and aircraft now read in three-quarter view, structures show two walls. |
| Cameo strips, second pass | Small units (scout car, gap generator) filled a third of the box. Directorate units, red in their ramp, sank into a red backdrop. | Unit scale cap raised from 2 to 2.6; both backdrops darkened, the Directorate one starts from near-black. |
| Emblems at 3x | Concord star, dot ring and shield read at every size; top dots touched the rim. The Directorate bolt with a brace read as a letter A. | Star and ring moved down. Bolt redrawn as strokes that fork into two splayed legs with feet (a pylon), with a dark keyline so it separates from the gear. |
| Sidebar composites | Both skins read as one machine each. Disabled icons in mid grey vanished on the grey disabled plate. | Disabled icons and arrows drawn in the dark UI grey. |
| Loading backdrop | Medium grey and blotchy, not dark concrete. | Darker steps, larger softer mottling, black pour seams with tie holes. |
| Text sample | Every ASCII glyph of both fonts sets correctly through the atlas convention; the LED digits read, unlit segments show as dark ghosts. | None. |

### Weakest, for a later pass

1. The 16 px Directorate emblem is a yellow mark in a gear; the forked base is lost at that size.
2. Helicopter rotor discs are a dither halo at 2.6x, busier than in game.
3. Large structures render below 1x, so their roof detail is thin, and simple shapes like the silo look plain.
4. The radar door transition is 4 frames, much shorter than the research's 41-frame activation.
5. LED ghost segments make a blank digit read as a dark "8" (deliberate, like a real readout).

### For the runtime (cards 406 and 607)

- Chrome: `ui.chrome.<concord|directorate>.<piece>` with state anims, `ui.chrome.shared.<piece>`; positions in `SIDEBAR_LAYOUT`. Repair and sell show `pressed` while their mode is on. Before radar comes online, draw `ui.emblem.<faction>.128` centered in the radar window, or `radar_static` when jammed; play `radar_doors` `on` then show the map.
- Clock: `ui.chrome.shared.clock` anim `wipe`, step = production step 0..53; draw nothing when done.
- Text: `font.m5x7.<codepoint>`, `font.heading.<codepoint>` (decimal code points), white, tint at draw time; unknown characters fall back to `63` ("?"). Credits: `font.led.<0..9|minus|dollar|blank>`, advance 7.
- Cameos: `cameo.<faction>.<contentId>`; the `cameos0` sheet is remappable, so draw it through the player's ramp like unit sprites.
- Screens: `ui.title` (320 x 64), `ui.loading` anims `concord` and `directorate`, fill `ui.chrome.shared.progress_fill` across `LOADING_BAR` (x 202, y 334, 236 x 6).
