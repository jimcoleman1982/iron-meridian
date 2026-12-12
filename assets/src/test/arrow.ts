/**
 * Test sprite for the art pipeline (card 601): a 16 x 16 arrow at 32
 * facings, made by rotating a small vector shape and sampling pixel
 * centers onto the palette. The head uses the house remap band so the
 * player color swap shows; the tail is steel. Light comes from the upper
 * left (research/11 section 1.4): each half of the head is a facet, lit or
 * shaded by how its normal faces the light, with a 1 px edge in the
 * darkest shade. The shadow frame is the same mask moved 2 px right and
 * 1 px down. Frames 32..35 are a non-directional pulse at facing 0 to
 * exercise a second anim form.
 */
import type { IndexedFrame, SpriteSource } from '../../../tools/pack';
import palette from '../../palette/palette.json';

const SIZE = 16;
const STEEL = palette.ramps.steel.start;
const STEEL_LIT = STEEL + 11;
const STEEL_SHADE = STEEL + 6;
const STEEL_EDGE = STEEL + 1;
const KEY = palette.remapKey.start;

/** Arrow pointing north, in pixels around the center, y down. */
const SHAPE: readonly (readonly [number, number])[] = [
  [0, -7.5],
  [5.5, -1],
  [2, -1],
  [2, 6.5],
  [-2, 6.5],
  [-2, -1],
  [-5.5, -1],
];

function inside(x: number, y: number): boolean {
  let hit = false;
  for (let i = 0, j = SHAPE.length - 1; i < SHAPE.length; j = i++) {
    const [xi, yi] = SHAPE[i]!;
    const [xj, yj] = SHAPE[j]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

type Part = 0 | 1 | 2; // none, head, tail

/** Part and facet side at a canvas pixel for a rotation of `turns` (0..1, clockwise). */
function sample(px: number, py: number, turns: number): { part: Part; local: number } {
  const a = turns * 2 * Math.PI;
  const sx = px + 0.5 - SIZE / 2;
  const sy = py + 0.5 - SIZE / 2;
  // Inverse rotation back to the north-pointing shape.
  const lx = sx * Math.cos(a) + sy * Math.sin(a);
  const ly = -sx * Math.sin(a) + sy * Math.cos(a);
  if (!inside(lx, ly)) return { part: 0, local: 0 };
  return { part: ly < -1 ? 1 : 2, local: lx };
}

function frameAt(turns: number, pulse: number): IndexedFrame {
  const parts = new Uint8Array(SIZE * SIZE);
  const sides = new Float32Array(SIZE * SIZE);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const s = sample(x, y, turns);
      parts[y * SIZE + x] = s.part;
      sides[y * SIZE + x] = s.local;
    }
  }
  // Facet normals: the left half faces local -x, the right half local +x.
  // Rotated to screen and dotted with a light from the upper left.
  const a = turns * 2 * Math.PI;
  const leftNormal: [number, number] = [-Math.cos(a), -Math.sin(a)];
  const light: [number, number] = [-Math.SQRT1_2, -Math.SQRT1_2];
  const leftLit = leftNormal[0] * light[0] + leftNormal[1] * light[1] >= 0;

  const pixels = new Uint8Array(SIZE * SIZE);
  const shadow = new Uint8Array(SIZE * SIZE);
  const solid = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < SIZE && y < SIZE && parts[y * SIZE + x] !== 0;
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const part = parts[y * SIZE + x]!;
      if (part === 0) continue;
      const edge = !solid(x - 1, y) || !solid(x + 1, y) || !solid(x, y - 1) || !solid(x, y + 1);
      const lit = sides[y * SIZE + x]! < 0 ? leftLit : !leftLit;
      let idx: number;
      if (part === 1) idx = edge ? KEY + 2 : Math.min(KEY + 15, (lit ? KEY + 12 : KEY + 7) + pulse);
      else idx = edge ? STEEL_EDGE : lit ? STEEL_LIT : STEEL_SHADE;
      pixels[y * SIZE + x] = idx;
      const sx = x + 2;
      const sy = y + 1;
      if (sx < SIZE && sy < SIZE) shadow[sy * SIZE + sx] = 1;
    }
  }
  return { w: SIZE, h: SIZE, pixels, shadow: { w: SIZE, h: SIZE, pixels: shadow } };
}

export const ARROW_ID = 'shared.test_arrow.body';

export function arrowSprite(): SpriteSource {
  const frames: IndexedFrame[] = [];
  for (let f = 0; f < 32; f++) frames.push(frameAt(f / 32, 0));
  for (const p of [0, 1, 2, 1]) frames.push(frameAt(0, p));
  return {
    id: ARROW_ID,
    sheet: 'shared',
    canvas: [SIZE, SIZE],
    pivot: [8, 8],
    facings: 32,
    layers: ['body'],
    anims: {
      idle: { frames: [0], fps: 0, loop: true, perFacing: true },
      pulse: { start: 32, length: 4, perFacing: false, fps: 4, loop: true },
    },
    frames,
  };
}
