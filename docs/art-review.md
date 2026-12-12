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
