# Maps

The five v1 skirmish maps (card 1301), laid out after the designs in research/07 section 7. All are our own layouts. Each source is one ASCII file in `maps/`, compiled to `public/assets/maps/<id>.json`. Load one in the game with `?map=<id>`.

| Map | Id (`?map=`) | Players | Size | Theater | Symmetry | Credits nearest each start | Spread |
|---|---|---|---|---|---|---|---|
| Twin Rivers | `twin-rivers` | 2 | 64 x 64 | temperate | point | 39,575 each | 0% |
| Long Valley | `long-valley` | 2 | 96 x 96 | temperate | point | 80,700 each | 0% |
| Inland Sea | `inland-sea` | 2, naval | 96 x 96 | temperate | mirror-x | 57,025 each | 0% |
| Four Corners Crossing | `four-corners-crossing` | 2 to 4 | 96 x 96 | temperate | mirror-xy | 40,150 each | 0% |
| Frostline | `frostline` | 2 | 80 x 80 | snow | mirror-x | 43,100 each | 0% |

"Credits nearest each start" is the compiler's ore report: every ore and gem cell is credited to its nearest start, valued at what a harvester collects (ore 25 per bale, gems 50 per bale with 4 bales per scoop, rules.json). Every map is symmetric, so the numbers match exactly; the test allows 10%.

## Working on maps

- `npm run maps` compiles every `maps/*.map.txt`, checks that every start reaches every other (by foot, wheel and track; by a shared sea within the naval yard radius on naval maps) and prints the report below.
- `npx tsx tools/map-preview.ts` (or `npm run maps:preview`) renders each compiled map through the terrain autotiler: `public/assets/maps/previews/<id>.png` at 2 px per cell for the skirmish setup screen, and a 1:1 review composite in `build/preview/maps/<id>.png` with start boxes (3 x 3 and the 7 x 7 keep-clear zone), ore mine rings and waypoint dots. Rerun it after a map or tile change; the previews are committed.
- At build time `tools/map-manifest.ts` hashes the maps and the previews into `assets/maps/manifest.json`; the game finds a preview with `resolveMapPreviewUrl(id)` (src/game/assetUrls.ts).
- Symmetry: `point` and `mirror-x` sources hold half the map, `mirror-xy` (added for this card) holds the top-left quarter and mirrors it across x, y and both. The compiler generates the rest, so the starts are fair by construction. Waypoints are not mirrored and are listed in full.
- `tests/maps/` checks every rule above plus: no start within 3 cells of water, river or rock; an ore mine nearest each start within 24 cells; a gem patch near the middle; every ore cell reachable by a harvester.

## The maps

### Twin Rivers (`twin-rivers`)

A river runs corner to corner. Player 1 starts in the north-east corner, player 2 in the south-west. A ring road joins the bases; each base's road crosses the river on its own bridge into the enemy half, and a ford sits in the center with a gem patch on each bank. Each player has a home field with a mine in the corner and a natural field with a mine at the top (or bottom) center on their own side. Fast and small: the AI test bed.

```
twin-rivers: 64x64, bounds 62x62, 2 starts, 2 bridge(s), zones foot 7, wheel 7, track 7, float 0, wing 1
  resources: 290 ore cells, 36 gem cells, 79150 credits harvestable
  player 1 at (54,7): 39575 credits nearest
  player 2 at (9,56): 39575 credits nearest
```

### Long Valley (`long-valley`)

Player 1 starts top center-right, player 2 bottom center-left. Each base row holds a home field with a mine, a side field in the near corner and a far corner field. Rock ridges split the middle into three lanes: a flank road down each side and a central basin, walled by a broken rock ring, with gems in the middle and a gap at the north and south ends. A flank field with a mine sits in each side lane. No bridges.

```
long-valley: 96x96, bounds 94x94, 2 starts, 0 bridge(s), zones foot 27, wheel 27, track 27, float 0, wing 1
  resources: 572 ore cells, 70 gem cells, 161400 credits harvestable
  player 1 at (60,5): 80700 credits nearest
  player 2 at (35,90): 80700 credits nearest
```

### Inland Sea (`inland-sea`, naval)

Player 1 on the west shore, player 2 on the east, each about 6 cells from a shared sea (the naval yard radius is 8). Home fields with mines lie north and south of each base along the coast; corner fields with mines sit on the north and south land strips. Inlets run from the sea to the north and south map edges, each crossed by one bridge: those two bridges are the only land route between the bases, so destroying both leaves the war to the sea and the air. The gem island in the middle is reachable only by transport or air (by design, research/07); it counts in the ore report but the harvester test skips it.

```
inland-sea: 96x96, bounds 94x94, 2 starts, 2 bridge(s), zones foot 110, wheel 110, track 110, float 3, wing 1
  resources: 400 ore cells, 56 gem cells, 114050 credits harvestable
  player 1 at (12,47): 57025 credits nearest
  player 2 at (83,47): 57025 credits nearest
```

### Four Corners Crossing (`four-corners-crossing`, 2 to 4 players)

One start per corner: player 1 top-left, 2 top-right, 3 bottom-left, 4 bottom-right (the mirror-xy slot order). Each corner shelf is closed by rock arms with two exits, east and south, and holds a home field with a mine. Neighbors share a field with a mine on each side between them (top and bottom center) and an ore pocket (west and east middle). The center lake holds a gem island with four mines, reached by a bridge from the west and one from the east. The bridges cross the map's middle row, so each deck is two cells wide. A ring road joins the four corner exits.

```
four-corners-crossing: 96x96, bounds 94x94, 4 starts, 2 bridge(s), zones foot 21, wheel 21, track 21, float 2, wing 1
  resources: 580 ore cells, 68 gem cells, 160600 credits harvestable
  player 1 at (11,10): 40150 credits nearest
  player 2 at (84,10): 40150 credits nearest
  player 3 at (11,85): 40150 credits nearest
  player 4 at (84,85): 40150 credits nearest
```

### Frostline (`frostline`, snow)

Player 1 west, player 2 east, at the same latitude. A frozen river (river land, impassable to everything but aircraft) runs north to south, wide at the bends. The perimeter road crosses it on a bridge at each end, and a ford in the middle has a gem patch on each bank. Rock outcrops at the bends narrow the ford approaches. Each player has a home field with a mine north-west of the base, one in the west (east) middle and one in the south corner, all with mines.

```
frostline: 80x80, bounds 78x78, 2 starts, 2 bridge(s), zones foot 29, wheel 29, track 29, float 0, wing 1
  resources: 302 ore cells, 46 gem cells, 86200 credits harvestable
  player 1 at (9,24): 43100 credits nearest
  player 2 at (70,24): 43100 credits nearest
```

## Known gaps

- The renderer draws no sprite for ore mines or civilian buildings yet. Mines block their cell and regrow ore, but they show as a bare cell in the ore field. No map places civilian buildings for that reason.
- Frostline's ice floes from the research sketch are left out: the tileset has no floe object.
- The card asks for an AI versus AI soak per map; the skirmish AI (Phase 11) does not exist yet.
