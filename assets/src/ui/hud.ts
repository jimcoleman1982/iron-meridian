/**
 * Selection and HUD pieces drawn over the map (card 605, research/06
 * section 7). Ids `ui.<name>`, sheet group `hud`. Named anims pick the
 * piece; every anim is one frame unless noted.
 *
 * - `ui.bracket_infantry`, `ui.bracket_vehicle`, `ui.bracket_structure`:
 *   white corner brackets, legs of 3, 5 and 8 px. Anims `nw`, `ne`, `sw`,
 *   `se`. Pivot [0, 0]; each frame fills the leg x leg canvas with its
 *   corner pixel at the matching canvas corner, so draw `nw` at the box's
 *   top-left, `ne` at (right - leg + 1, top), and so on.
 * - `ui.health_frame`: anims `left`, `mid`, `right`, each 1 x 5 (black
 *   border, dark interior). Draw left, mid stretched to width - 2, right.
 * - `ui.health_fill`: anims `green`, `yellow`, `red`, each 1 x 3 with a
 *   lit top row; stretch to the filled width inside the frame (offset 1, 1).
 * - `ui.pip`: 4 x 4 pips. Anims `empty`, `green`, `yellow`, `red`,
 *   `white`, `blue`, plus refs `ore` (green), `gems` (blue), `ammo`
 *   (yellow), `cargo` (white), `cargo_special` (red).
 * - `ui.group_digit`: 5 x 7 glyphs with a 1 px outline (7 x 9). Anims
 *   `d0`..`d9` and `f` (formation mark).
 * - `ui.rally_flag`: 4 frames waving at 6 fps, house colored (remap band),
 *   pivot at the foot of the pole.
 * - `ui.placement_ok`, `ui.placement_blocked`: 24 x 24 hatch cells.
 * - `ui.repair_wrench`: 4 frames at 4 fps, pivot at the center, drawn over
 *   a building under repair.
 * - `ui.power_down`: one frame, pivot at the center.
 */
import type { AnimDef } from '../../../src/render/atlasData';
import type { SpriteSource } from '../../../tools/pack';
import { KEY } from '../../../tools/effects';
import { C, IndexedCanvas, fillPoly, finish, line, ramp, rim, ring, rows, slash, toFrame, type IndexedFrame } from '../../../tools/ui-sprites';
import { wrench } from './cursors';

export const HUD_SHEET = 'hud';
export const BRACKET_LEGS = { infantry: 3, vehicle: 5, structure: 8 } as const;
export const PIP_SIZE = 4;

function sprite(id: string, canvas: [number, number], pivot: [number, number], frames: IndexedFrame[], anims: Record<string, AnimDef>): SpriteSource {
  return { id, sheet: HUD_SHEET, canvas, pivot, anims, frames };
}

function named(names: readonly string[]): Record<string, AnimDef> {
  return Object.fromEntries(names.map((n, i) => [n, { start: i, length: 1, fps: 0 }]));
}

function brackets(): SpriteSource[] {
  return Object.entries(BRACKET_LEGS).map(([kind, leg]) => {
    const frames: IndexedFrame[] = [];
    for (const [right, bottom] of [[false, false], [true, false], [false, true], [true, true]] as const) {
      const c = new IndexedCanvas(leg, leg);
      const x = right ? leg - 1 : 0;
      const y = bottom ? leg - 1 : 0;
      line(c, 0, y, leg - 1, y, C.white);
      line(c, x, 0, x, leg - 1, C.white);
      frames.push(toFrame(c));
    }
    return sprite(`ui.bracket_${kind}`, [leg, leg], [0, 0], frames, named(['nw', 'ne', 'sw', 'se']));
  });
}

function healthBar(): SpriteSource[] {
  const col = (cells: readonly number[]): IndexedFrame => {
    const c = new IndexedCanvas(1, cells.length);
    cells.forEach((v, y) => c.set(0, y, v));
    return toFrame(c);
  };
  const frame = sprite('ui.health_frame', [1, 5], [0, 0], [col([C.black, C.black, C.black, C.black, C.black]), col([C.black, C.dark, C.dark, C.dark, C.black]), col([C.black, C.black, C.black, C.black, C.black])], named(['left', 'mid', 'right']));
  const green = ramp('grass');
  const fire = ramp('fire');
  const fill = sprite(
    'ui.health_fill',
    [1, 3],
    [0, 0],
    [col([C.radar, C.green, green[8]!]), col([fire[15]!, C.yellow, fire[11]!]), col([fire[11]!, C.red, fire[4]!])],
    named(['green', 'yellow', 'red']),
  );
  return [frame, fill];
}

function pips(): SpriteSource {
  const gem = ramp('gemBlue');
  const colors: [string, number, number][] = [
    ['empty', C.dark, C.dark],
    ['green', C.radar, C.green],
    ['yellow', ramp('fire')[15]!, C.yellow],
    ['red', ramp('fire')[11]!, C.red],
    ['white', C.white, C.light],
    ['blue', gem[13]!, gem[9]!],
  ];
  const frames = colors.map(([, lit, base]) => {
    const c = new IndexedCanvas(PIP_SIZE, PIP_SIZE);
    rows(c, 0, 0, ['kkkk', 'klbk', 'kbbk', 'kkkk'], { k: C.black, l: lit, b: base });
    return toFrame(c);
  });
  const anims: Record<string, AnimDef> = named(colors.map(([n]) => n));
  anims.ore = { ref: 'green' };
  anims.gems = { ref: 'blue' };
  anims.ammo = { ref: 'yellow' };
  anims.cargo = { ref: 'white' };
  anims.cargo_special = { ref: 'red' };
  return sprite('ui.pip', [PIP_SIZE, PIP_SIZE], [0, 0], frames, anims);
}

/** 5 x 7 digit glyphs, our own drawing. */
export const DIGITS: readonly (readonly string[])[] = [
  ['.###.', '#...#', '#..##', '#.#.#', '##..#', '#...#', '.###.'],
  ['..#..', '.##..', '..#..', '..#..', '..#..', '..#..', '.###.'],
  ['.###.', '#...#', '....#', '...#.', '..#..', '.#...', '#####'],
  ['####.', '....#', '....#', '.###.', '....#', '....#', '####.'],
  ['...#.', '..##.', '.#.#.', '#..#.', '#####', '...#.', '...#.'],
  ['#####', '#....', '####.', '....#', '....#', '#...#', '.###.'],
  ['..##.', '.#...', '#....', '####.', '#...#', '#...#', '.###.'],
  ['#####', '....#', '...#.', '..#..', '.#...', '.#...', '.#...'],
  ['.###.', '#...#', '#...#', '.###.', '#...#', '#...#', '.###.'],
  ['.###.', '#...#', '#...#', '.####', '....#', '...#.', '.##..'],
  ['#####', '#....', '#....', '####.', '#....', '#....', '#....'],
];

function digits(): SpriteSource {
  const frames = DIGITS.map((g) => {
    const c = new IndexedCanvas(7, 9);
    rows(c, 1, 1, g, { '#': C.white });
    return finish(c);
  });
  return sprite('ui.group_digit', [7, 9], [0, 0], frames, named([...DIGITS.slice(0, 10).map((_, i) => `d${i}`), 'f']));
}

function rallyFlag(): SpriteSource {
  const frames: IndexedFrame[] = [];
  for (let f = 0; f < 4; f++) {
    const c = new IndexedCanvas(13, 17);
    // Pole, with a knob.
    line(c, 1, 2, 1, 16, C.light);
    c.set(1, 1, C.white);
    // Cloth: a wave travels along it, shading by the slope of the wave.
    for (let x = 2; x <= 11; x++) {
      const ph = (x - 2) / 9;
      const off = Math.round(1.4 * Math.sin((ph * 1.5 - f / 4) * 2 * Math.PI) * ph);
      const slope = Math.cos((ph * 1.5 - f / 4) * 2 * Math.PI);
      const shade = KEY + 8 + Math.round(slope * 4);
      for (let y = 2; y <= 7; y++) c.set(x, y + off, y === 2 ? KEY + 13 : shade);
    }
    frames.push(toFrame(rim(c, KEY + 3, undefined)));
  }
  return sprite('ui.rally_flag', [13, 17], [1, 16], frames, { idle: { start: 0, length: 4, fps: 6, loop: true } });
}

function hatch(color: number): IndexedFrame {
  const c = new IndexedCanvas(24, 24);
  for (let y = 0; y < 24; y++) for (let x = 0; x < 24; x++) if ((x + y) % 4 === 0) c.set(x, y, color);
  return toFrame(c);
}

function repairWrench(): SpriteSource {
  const frames: IndexedFrame[] = [];
  const turn = [0, 0.04, 0, -0.04];
  const edge = [C.yellow, C.white, C.yellow, C.brass];
  for (let f = 0; f < 4; f++) frames.push(finish(wrench(turn[f]!, f % 2 ? C.yellow : C.white, edge[f]!, 15, 0.68)));
  return sprite('ui.repair_wrench', [15, 15], [7, 7], frames, { idle: { start: 0, length: 4, fps: 4, loop: true } });
}

function powerDown(): SpriteSource {
  const c = new IndexedCanvas(15, 15);
  fillPoly(c, [[8.5, 2], [4, 8.2], [7.2, 8.2], [6, 13], [11, 6.6], [7.8, 6.6], [9.6, 2]], C.yellow);
  ring(c, 7.5, 7.5, 6, 1.6, C.pureRed);
  slash(c, 3, 3, 11, 12);
  return sprite('ui.power_down', [15, 15], [7, 7], [finish(c)], { idle: { start: 0, length: 1, fps: 0 } });
}

let cache: SpriteSource[] | null = null;

export function hudSprites(): SpriteSource[] {
  cache ??= [
    ...brackets(),
    ...healthBar(),
    pips(),
    digits(),
    rallyFlag(),
    sprite('ui.placement_ok', [24, 24], [0, 0], [hatch(C.white)], { idle: { start: 0, length: 1, fps: 0 } }),
    sprite('ui.placement_blocked', [24, 24], [0, 0], [hatch(C.pureRed)], { idle: { start: 0, length: 1, fps: 0 } }),
    repairWrench(),
    powerDown(),
  ];
  return cache;
}
