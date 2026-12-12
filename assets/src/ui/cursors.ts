/**
 * The cursor set (card 605, research/06 section 6), original shapes in
 * the white-and-yellow-with-dark-outline style of 1990s RTS cursors.
 * Ids `cursor.<name>`, sheet group `cursors`, one anim `idle` each.
 *
 * Hotspot: the atlas `pivot` IS the hotspot (the schema has no separate
 * field, and drawing at mouse - pivot is exactly what a hotspot means).
 * `CURSOR_SPECS` also lists it as `hotspot`, with the frame count and the
 * research rate in game ticks per frame (15 ticks a second); the atlas
 * `fps` is 15 / rate rounded (rate 4 is 4 fps, rate 2 is 8 fps).
 *
 * Research rows without a frame count or rate (harvest, placement, the
 * superweapon targets, chrono select, wait) are ours and tagged `ours`.
 * Research has no harvest cursor (harvesters use move); card 605 asked
 * for one, so it exists for the resolver to use or ignore.
 */
import type { SpriteSource } from '../../../tools/pack';
import {
  C,
  IndexedCanvas,
  disc,
  fillPoly,
  finish,
  line,
  over,
  quarterTurn,
  quarterTurnPoint,
  ramp,
  rim,
  ring,
  rot,
  rows,
  slash,
  tint,
  type IndexedFrame,
  type Pt,
} from '../../../tools/ui-sprites';

export const CURSOR_SHEET = 'cursors';
/** Game ticks per second, for turning research rates into fps. */
const TICKS = 15;

export interface CursorSpec {
  name: string;
  frames: number;
  /** Game ticks per frame (research/06 section 6), 0 for still cursors. */
  rate: number;
  hotspot: [number, number];
  canvas: [number, number];
  source: 'research/06' | 'ours';
  draw: (frame: number) => IndexedCanvas;
}

export const SCROLL_DIRS = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'] as const;

const GOLD = ramp('oreGold');
const GEM = ramp('gemBlue');
const OLIVE = ramp('oliveDrab');

function blank(w: number, h = w): IndexedCanvas {
  return new IndexedCanvas(w, h);
}

// ---------------------------------------------------------------- shapes

function arrow(): IndexedCanvas {
  const c = blank(13, 19);
  fillPoly(c, [[1, 1], [1, 16], [4.6, 12.6], [7.4, 17.8], [9.8, 16.6], [7.2, 11.6], [11.8, 11.6]], C.white);
  return rim(c, C.yellow);
}

function brackets(size: number, d: number, leg: number, color: number, corner: number): IndexedCanvas {
  const c = blank(size);
  const m = (size - 1) / 2;
  for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
    const x = m + sx * d;
    const y = m + sy * d;
    line(c, x, y, x - sx * leg, y, color);
    line(c, x, y, x, y - sy * leg, color);
    c.set(x, y, corner);
  }
  return c;
}

function crosshair(frame: number, frames: number, ringColor: number, tickColor: number, spin: 1 | -1): IndexedCanvas {
  const c = blank(25);
  ring(c, 12.5, 12.5, 6.5, 1.6, ringColor);
  for (let k = 0; k < 4; k++) {
    const t = spin * (frame / frames / 4) + k / 4;
    const a = rot([12.5, 12.5 - 3.5], 12.5, 12.5, t);
    const b = rot([12.5, 12.5 - 10.5], 12.5, 12.5, t);
    line(c, a[0] - 0.5, a[1] - 0.5, b[0] - 0.5, b[1] - 0.5, tickColor);
  }
  c.set(12, 12, C.white);
  return c;
}

function noSign(size: number): IndexedCanvas {
  const c = blank(size);
  const m = size / 2;
  ring(c, m, m, m - 2.5, 2, C.pureRed);
  slash(c, m - (m - 3) * 0.7 - 0.5, m - (m - 3) * 0.7 - 0.5, m + (m - 3) * 0.7 - 1.5, m + (m - 3) * 0.7 - 0.5);
  return c;
}

function crossOut(c: IndexedCanvas): IndexedCanvas {
  const out = tint(c, C.mid);
  slash(out, 2, 2, out.w - 4, out.h - 3);
  return out;
}

function inwardArrows(frame: number): IndexedCanvas {
  const c = blank(25);
  const d = [9, 8, 7, 6][frame]!;
  for (let k = 0; k < 4; k++) {
    const t = k / 4;
    const head: Pt[] = [rot([12.5, 12.5 - d + 3], 12.5, 12.5, t), rot([12.5 - 3, 12.5 - d], 12.5, 12.5, t), rot([12.5 + 3, 12.5 - d], 12.5, 12.5, t)];
    fillPoly(c, head, C.white);
  }
  disc(c, 12.5, 12.5, 1.1, 1.1, C.yellow);
  return rim(c, C.yellow, C.white);
}

function enterArrow(frame: number): IndexedCanvas {
  const c = blank(17, 19);
  rows(c, 2, 11, ['y...........y', 'y...........y', 'y...........y', 'yyyyyyyyyyyyy'], { y: C.yellow });
  const dy = frame;
  fillPoly(c, [[6, 1 + dy], [11, 1 + dy], [11, 6 + dy], [14, 6 + dy], [8.5, 11.5 + dy], [3, 6 + dy], [6, 6 + dy]], C.white);
  return c;
}

function gear(frame: number, color: number, hub: number): IndexedCanvas {
  const c = blank(19);
  const m = 9.5;
  ring(c, m, m, 4.6, 2.2, color);
  for (let k = 0; k < 8; k++) {
    const t = k / 8 + frame / 24;
    const p = [rot([m - 1, m - 7.5], m, m, t), rot([m + 1, m - 7.5], m, m, t), rot([m + 1.2, m - 4.5], m, m, t), rot([m - 1.2, m - 4.5], m, m, t)];
    fillPoly(c, p, color);
  }
  disc(c, m, m, 1.6, 1.6, hub);
  return c;
}

function coin(frame: number, face = C.yellow): IndexedCanvas {
  const c = blank(17);
  const m = 8.5;
  const rx = Math.max(1, 6.2 * Math.abs(Math.cos((frame / 12) * Math.PI)));
  disc(c, m, m, rx, 6.2, face);
  const out = rim(c, C.brass);
  if (rx > 3) {
    // A currency bar through the face, and a lit edge at the upper left.
    line(out, 8, 4, 8, 12, C.brass);
    line(out, 7, 5, 9, 5, C.brass);
    line(out, 7, 11, 9, 11, C.brass);
    out.set(Math.round(m - rx * 0.5), 5, C.white);
  }
  return out;
}

/** A wrench on a `size` canvas (21 for the cursor), `k` scales the tool. */
export function wrench(turns: number, body: number, edge: number, size = 21, k = 1): IndexedCanvas {
  const c = blank(size);
  const m = size / 2;
  // At rest the tool points straight up: an open-jawed round head over a
  // straight handle. It is then turned an eighth clockwise plus `turns`.
  const inTool = (x: number, y: number): boolean => {
    const hx = (x - m) / k;
    const hy = (y - m) / k + 4.5;
    if (hx * hx + hy * hy <= 4.6 * 4.6) return !(Math.abs(hx) < 1.6 && hy < 0.8);
    return Math.abs(hx) <= 1.6 && hy >= 3.5 && hy <= 13.7;
  };
  const t = turns + 0.125;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const [sx, sy] = rot([x + 0.5, y + 0.5], m, m, -t);
      if (inTool(sx, sy)) c.set(x, y, body);
    }
  }
  return rim(c, edge);
}

function outwardCorners(frame: number): IndexedCanvas {
  const c = blank(23);
  const d = 3 + frame * 0.5;
  for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
    const x = 11.5 + sx * d;
    const y = 11.5 + sy * d;
    fillPoly(c, [[x + sx * 4, y + sy * 4], [x + sx * 4, y - sy * 0.5], [x - sx * 0.5, y + sy * 4]], C.yellow);
    line(c, x - sx * 1.5 - 0.5, y - sy * 1.5 - 0.5, x + sx * 2 - 0.5, y + sy * 2 - 0.5, C.white);
  }
  disc(c, 11.5, 11.5, 1.6, 1.6, C.white);
  return c;
}

function bucket(frame: number): IndexedCanvas {
  const c = blank(19);
  fillPoly(c, [[3, 9], [16, 9], [13.5, 16], [5.5, 16]], C.white);
  const out = rim(c, C.yellow);
  const hop = [0, 2, 3, 1][frame]!;
  disc(out, 7.5, 7 - hop, 1.6, 1.4, GOLD[12]!);
  disc(out, 11.5, 6 - ((hop + 2) % 4), 1.6, 1.4, GOLD[14]!);
  out.set(7, 6 - hop, GOLD[15]!);
  return out;
}

function shield(): IndexedCanvas {
  const c = blank(17);
  fillPoly(c, [[2, 2], [15, 2], [15, 9], [8.5, 16], [2, 9]], C.white);
  const out = rim(c, C.yellow);
  line(out, 8, 5, 8, 11, C.yellow);
  line(out, 5, 7, 11, 7, C.yellow);
  return out;
}

function plus(frame: number): IndexedCanvas {
  const c = blank(17);
  const a = [5, 6, 7, 6][frame]!;
  fillPoly(c, [[8.5 - 1.5, 8.5 - a], [8.5 + 1.5, 8.5 - a], [8.5 + 1.5, 8.5 + a], [8.5 - 1.5, 8.5 + a]], C.green);
  fillPoly(c, [[8.5 - a, 8.5 - 1.5], [8.5 + a, 8.5 - 1.5], [8.5 + a, 8.5 + 1.5], [8.5 - a, 8.5 + 1.5]], C.green);
  return rim(c, C.white);
}

function charge(frame: number): IndexedCanvas {
  const c = blank(17, 15);
  rows(c, 2, 4, ['oooooooooooo', 'OOOOOOOOOOOO', 'oooooooooooo', 'OOOOOOOOOOOO', 'oooooooooooo', 'bbbbbbbbbbbb'], { o: OLIVE[9]!, O: OLIVE[7]!, b: OLIVE[3]! });
  line(c, 2, 6, 13, 6, C.dark);
  line(c, 7, 4, 7, 9, C.dark);
  const lit = frame === 1 ? C.pureRed : frame === 0 ? C.red : C.dark;
  rows(c, 11, 1, ['ll', 'll'], { l: lit });
  line(c, 8, 1, 10, 1, C.white);
  return c;
}

/** The north scroll arrow; the others are quarter turns of this or of the diagonal one. */
function scrollArrow(diagonal: boolean, blocked: boolean): IndexedCanvas {
  const c = blank(15);
  const fill = blocked ? C.mid : C.white;
  if (!diagonal) {
    fillPoly(c, [[7.5, 1], [13.5, 7], [9.5, 7], [9.5, 13], [5.5, 13], [5.5, 7], [1.5, 7]], fill);
  } else {
    fillPoly(c, [[13.8, 1.2], [13.8, 9.8], [10.6, 6.6], [4.4, 12.8], [2, 10.4], [8.2, 4.2], [5.2, 1.2]], fill);
  }
  const out = rim(c, blocked ? C.dark : C.yellow);
  if (blocked) {
    if (!diagonal) line(out, 3, 1, 12, 1, C.pureRed);
    else line(out, 10, 0, 14, 4, C.pureRed);
  }
  return out;
}

/** Hotspot of the north and north-east scroll arrows (the tip pixel). */
const SCROLL_TIP = { straight: [7, 1] as [number, number], diagonal: [13, 1] as [number, number] };

function scrollSpec(dir: (typeof SCROLL_DIRS)[number], i: number, blocked: boolean): CursorSpec {
  const diagonal = i % 2 === 1;
  const turns = Math.floor(i / 2);
  const tip = diagonal ? SCROLL_TIP.diagonal : SCROLL_TIP.straight;
  return {
    name: `${blocked ? 'no_scroll' : 'scroll'}_${dir}`,
    frames: 1,
    rate: 0,
    hotspot: quarterTurnPoint(tip[0], tip[1], 15, 15, turns),
    canvas: [15, 15],
    source: 'research/06',
    draw: () => quarterTurn(scrollArrow(diagonal, blocked), turns),
  };
}

function trefoil(frame: number): IndexedCanvas {
  const c = blank(25);
  ring(c, 12.5, 12.5, 9.5, 1.6, C.pureRed);
  for (let k = 0; k < 3; k++) {
    const t = k / 3 + frame / 24;
    const pts: Pt[] = [];
    for (let s = 0; s <= 6; s++) pts.push(rot([12.5, 12.5 - 7], 12.5, 12.5, t - 1 / 12 + s / 36));
    for (let s = 6; s >= 0; s--) pts.push(rot([12.5, 12.5 - 2.6], 12.5, 12.5, t - 1 / 12 + s / 36));
    fillPoly(c, pts, C.yellow);
  }
  disc(c, 12.5, 12.5, 1.3, 1.3, C.white);
  return c;
}

function diamonds(frame: number): IndexedCanvas {
  const c = blank(25);
  for (const base of [3, 7]) {
    const r = base + (frame % 4);
    const pts: Pt[] = [[12.5, 12.5 - r], [12.5 + r, 12.5], [12.5, 12.5 + r], [12.5 - r, 12.5]];
    for (let k = 0; k < 4; k++) line(c, pts[k]![0] - 0.5, pts[k]![1] - 0.5, pts[(k + 1) % 4]![0] - 0.5, pts[(k + 1) % 4]![1] - 0.5, base === 3 ? C.yellow : C.pureRed);
  }
  c.set(12, 12, C.white);
  return c;
}

function clock(frame: number): IndexedCanvas {
  const c = blank(25);
  ring(c, 12.5, 12.5, 8.5, 1.6, GEM[11]!);
  for (let k = 0; k < 4; k++) {
    const p = rot([12.5, 12.5 - 10.5], 12.5, 12.5, k / 4);
    c.set(Math.floor(p[0]), Math.floor(p[1]), C.white);
  }
  const tip = rot([12.5, 12.5 - 6.5], 12.5, 12.5, frame / 8);
  line(c, 12, 12, tip[0] - 0.5, tip[1] - 0.5, C.white);
  disc(c, 12.5, 12.5, 1.3, 1.3, GEM[14]!);
  return c;
}

function airstrike(frame: number): IndexedCanvas {
  const c = blank(25);
  ring(c, 12.5, 12.5, 9.5, 1.4, C.yellow);
  for (let k = 0; k < 2; k++) {
    const y = 4 + ((frame + k * 3.5) % 7) * 1.4;
    line(c, 8, y, 12, y + 3, C.white);
    line(c, 16, y, 12, y + 3, C.white);
  }
  c.set(12, 18, C.pureRed);
  return c;
}

function chute(frame: number): IndexedCanvas {
  const c = blank(25);
  ring(c, 12.5, 12.5, 10, 1.4, C.yellow);
  const bob = [0, 1, 2, 2, 1, 0, -1][frame]!;
  const top = 6 + bob;
  const canopy = blank(25);
  disc(canopy, 12.5, top + 4, 6, 4, C.white);
  for (let y = top + 4; y < 25; y++) for (let x = 0; x < 25; x++) canopy.set(x, y, 0);
  over(c, canopy);
  for (const dx of [-5, 0, 5]) line(c, 12 + dx, top + 4, 12, top + 9, C.light);
  rows(c, 11, top + 9, ['bb', 'bb'], { b: C.white });
  return c;
}

function waitRing(frame: number): IndexedCanvas {
  const c = blank(15);
  for (let k = 0; k < 8; k++) {
    const p = rot([7.5, 2.2], 7.5, 7.5, k / 8);
    const age = (frame - k + 8) % 8;
    const color = age === 0 ? C.white : age === 1 ? C.yellow : age === 2 ? C.brass : C.mid;
    disc(c, p[0], p[1], 1.2, 1.2, color);
  }
  return c;
}

function radarBox(): IndexedCanvas {
  const c = blank(11);
  rows(c, 1, 1, ['www.w.www', 'w.......w', 'w.......w', '.........', 'w...y...w', '.........', 'w.......w', 'w.......w', 'www.w.www'], { w: C.white, y: C.yellow });
  return c;
}

function placementCross(): IndexedCanvas {
  const c = blank(11);
  rows(c, 1, 1, ['....w....', '....w....', '....y....', '.........', 'wwy...yww', '.........', '....y....', '....w....', '....w....'], { w: C.white, y: C.yellow });
  return c;
}

// ---------------------------------------------------------------- table

function still(name: string, canvas: [number, number], hotspot: [number, number], draw: () => IndexedCanvas, source: CursorSpec['source'] = 'research/06'): CursorSpec {
  return { name, frames: 1, rate: 0, hotspot, canvas, source, draw: () => draw() };
}

function anim(name: string, frames: number, rate: number, canvas: [number, number], hotspot: [number, number], draw: (f: number) => IndexedCanvas, source: CursorSpec['source'] = 'research/06'): CursorSpec {
  return { name, frames, rate, hotspot, canvas, source, draw };
}

const C25: [number, number] = [25, 25];
const MID25: [number, number] = [12, 12];

/** Every cursor: research/06 section 6 rows first, then the ones card 605 adds. */
export const CURSOR_SPECS: readonly CursorSpec[] = [
  still('default', [13, 19], [1, 1], arrow),
  ...SCROLL_DIRS.map((d, i) => scrollSpec(d, i, false)),
  ...SCROLL_DIRS.map((d, i) => scrollSpec(d, i, true)),
  anim('select', 6, 4, C25, MID25, (f) => brackets(25, [9, 8, 7, 6, 7, 8][f]!, 3, C.white, C.yellow)),
  anim('move', 4, 4, C25, MID25, inwardArrows),
  still('no_move', [17, 17], [8, 8], () => noSign(17)),
  anim('attack', 8, 4, C25, MID25, (f) => crosshair(f, 8, C.pureRed, C.white, 1)),
  anim('force_attack', 8, 4, C25, MID25, (f) => crosshair(f, 8, C.yellow, C.pureRed, -1)),
  anim('enter', 3, 4, [17, 19], [8, 9], enterArrow),
  still('no_enter', [17, 19], [8, 9], () => crossOut(enterArrow(0))),
  anim('deploy', 9, 4, [23, 23], [11, 11], outwardCorners),
  still('no_deploy', [23, 23], [11, 11], () => crossOut(outwardCorners(4))),
  anim('sell', 12, 2, [17, 17], [8, 8], (f) => coin(f)),
  anim('sell_unit', 12, 2, [17, 17], [8, 8], (f) => {
    const c = coin(f);
    rows(c, 11, 12, ['www', 'w.w', 'www'], { w: C.white });
    return c;
  }),
  still('no_sell', [17, 17], [8, 8], () => crossOut(coin(0))),
  anim('repair', 24, 2, [21, 21], [10, 10], (f) => wrench(Math.sin((f / 24) * 2 * Math.PI) * 0.07, C.white, C.yellow)),
  still('no_repair', [21, 21], [10, 10], () => crossOut(wrench(0, C.white, C.yellow))),
  anim('capture', 3, 4, [19, 19], [9, 9], (f) => gear(f, C.yellow, C.white)),
  anim('engineer_repair', 24, 2, [21, 21], [10, 10], (f) => wrench(Math.sin((f / 24) * 2 * Math.PI) * 0.07, C.white, C.green)),
  anim('heal', 4, 4, [17, 17], [8, 8], plus),
  anim('c4', 3, 4, [17, 15], [8, 7], charge),
  still('guard', [17, 17], [8, 8], shield),
  anim('target_airstrike', 7, 4, C25, MID25, airstrike),
  anim('target_para', 7, 4, C25, MID25, chute),
  anim('target_nuke', 8, 4, C25, MID25, trefoil),
  anim('target_curtain', 8, 4, C25, MID25, diamonds),
  anim('target_chrono', 8, 4, C25, MID25, clock),
  still('radar', [11, 11], [5, 5], radarBox),
  // Added by card 605 (not rows in the research table).
  anim('harvest', 4, 4, [19, 19], [9, 9], bucket, 'ours'),
  still('placement', [11, 11], [5, 5], placementCross, 'ours'),
  anim('chrono_select', 8, 4, C25, MID25, (f) => {
    const c = brackets(25, [9, 8, 7, 6, 6, 7, 8, 9][f]!, 3, GEM[13]!, C.white);
    const p = rot([12.5, 4.5], 12.5, 12.5, f / 8);
    c.set(Math.floor(p[0]), Math.floor(p[1]), GEM[11]!);
    return c;
  }, 'ours'),
  anim('wait', 8, 2, [15, 15], [7, 7], waitRing, 'ours'),
];

/** Frames per second for a research rate (game ticks per frame). */
export function cursorFps(rate: number): number {
  return rate > 0 ? Math.round(TICKS / rate) : 0;
}

let cache: SpriteSource[] | null = null;

export function cursorSprites(): SpriteSource[] {
  cache ??= CURSOR_SPECS.map((s) => {
    const frames: IndexedFrame[] = [];
    for (let f = 0; f < s.frames; f++) {
      const c = s.draw(f);
      if (c.w !== s.canvas[0] || c.h !== s.canvas[1]) throw new Error(`cursor ${s.name}: drawn ${c.w}x${c.h}, spec ${s.canvas.join('x')}`);
      frames.push(finish(c));
    }
    return {
      id: `cursor.${s.name}`,
      sheet: CURSOR_SHEET,
      canvas: s.canvas,
      pivot: s.hotspot,
      anims: { idle: { start: 0, length: s.frames, fps: cursorFps(s.rate), loop: true } },
      frames,
    };
  });
  return cache;
}
