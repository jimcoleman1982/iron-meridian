/**
 * Pure data side of the sprite atlas, shared by the build tools (Node) and
 * the runtime loader: valibot schemas for `assets/palette/palette.json` and
 * `public/assets/atlas.json` (research/11 section 3.6), cross checks, frame
 * index resolution and the house-color key swap on RGBA bytes. No PixiJS,
 * no DOM, so tests and tools import it directly.
 *
 * Conventions (research/11 section 3.6):
 * - Facing 0 is north, increasing clockwise. Sprites carry 32 drawn facings
 *   (8 for infantry); the game keeps 256 internal facings and quantizes with
 *   `facingIndex` before drawing.
 * - Range anims (`start`, `length`): frame = start + facing * length + step
 *   when `perFacing`, else start + step.
 * - List anims (`frames`): when `perFacing`, the list holds step offsets in
 *   each facing's block of `frames.length` frames, so frame =
 *   facing * frames.length + frames[step]; otherwise frame = frames[step].
 * - Ref anims (`ref`, `reverse`) replay another anim, optionally backwards.
 * - `ox`, `oy` place the trimmed frame inside the sprite canvas. Draw the
 *   frame at (worldX - pivotX + ox, worldY - pivotY + oy).
 */
import * as v from 'valibot';

export const MAX_SHEET = 2048;
export const REMAP_START = 16;
export const REMAP_LENGTH = 16;

const HEX = /^#[0-9A-F]{6}$/;
const Hex = v.pipe(v.string(), v.regex(HEX, 'color must be #RRGGBB, upper case'));
const NonNeg = v.pipe(v.number(), v.integer(), v.minValue(0));
const Positive = v.pipe(v.number(), v.integer(), v.minValue(1));
const Int = v.pipe(v.number(), v.integer());
const Size = v.tuple([Positive, Positive]);
const Point = v.tuple([Int, Int]);

// ---------------------------------------------------------------- palette

export const PaletteSchema = v.strictObject({
  version: v.literal(1),
  note: v.string(),
  grid: v.literal(4),
  colors: v.pipe(v.array(Hex), v.length(256)),
  transparent: v.literal(0),
  shadow: v.literal(1),
  ui: v.record(v.string(), v.pipe(NonNeg, v.minValue(2), v.maxValue(15))),
  remapKey: v.strictObject({ start: v.literal(REMAP_START), length: v.literal(REMAP_LENGTH) }),
  ramps: v.record(v.string(), v.strictObject({ start: NonNeg, length: v.pipe(NonNeg, v.minValue(8), v.maxValue(16)) })),
  remapRamps: v.record(v.string(), v.pipe(v.array(Hex), v.length(REMAP_LENGTH))),
  factionRamps: v.record(v.string(), v.string()),
});
export type Palette = v.InferOutput<typeof PaletteSchema>;

// ---------------------------------------------------------------- atlas

const AnimList = v.strictObject({
  frames: v.pipe(v.array(NonNeg), v.minLength(1)),
  fps: NonNeg,
  loop: v.optional(v.boolean()),
  perFacing: v.optional(v.boolean()),
});
const AnimRange = v.strictObject({
  start: NonNeg,
  length: Positive,
  fps: NonNeg,
  loop: v.optional(v.boolean()),
  perFacing: v.optional(v.boolean()),
});
const AnimRef = v.strictObject({ ref: v.string(), reverse: v.optional(v.boolean()) });
export const AnimSchema = v.union([AnimList, AnimRange, AnimRef]);
export type AnimDef = v.InferOutput<typeof AnimSchema>;

export const FrameRectSchema = v.strictObject({ x: NonNeg, y: NonNeg, w: NonNeg, h: NonNeg, ox: NonNeg, oy: NonNeg });
export type FrameRect = v.InferOutput<typeof FrameRectSchema>;

export const SpriteSchema = v.strictObject({
  sheet: v.string(),
  canvas: Size,
  pivot: Point,
  facings: v.optional(v.picklist([1, 8, 16, 32])),
  layers: v.optional(v.array(v.string())),
  shadow: v.optional(v.string()),
  mountOffset: v.optional(Point),
  barrelTip: v.optional(v.array(Point)),
  footprint: v.optional(Size),
  occupancy: v.optional(v.array(v.pipe(v.string(), v.regex(/^[x.]+$/)))),
  anims: v.record(v.string(), AnimSchema),
  frames: v.array(FrameRectSchema),
});
export type SpriteDef = v.InferOutput<typeof SpriteSchema>;

export const SheetSchema = v.strictObject({
  id: v.pipe(v.string(), v.regex(/^[a-z][a-z0-9_]*$/)),
  file: v.pipe(v.string(), v.regex(/^sheets\/[a-z][a-z0-9_]*\.png$/)),
  w: v.pipe(Positive, v.maxValue(MAX_SHEET)),
  h: v.pipe(Positive, v.maxValue(MAX_SHEET)),
  remappable: v.boolean(),
});
export type SheetDef = v.InferOutput<typeof SheetSchema>;

/** `<faction|shared>.<unit>.<part>`, lower case, plus an optional `.shadow`. */
export const SPRITE_ID = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+){1,3}$/;

export const AtlasSchema = v.strictObject({
  version: v.literal(1),
  cell: v.literal(24),
  palette: v.string(),
  remapKey: v.strictObject({
    start: v.literal(REMAP_START),
    length: v.literal(REMAP_LENGTH),
    keyColors: v.pipe(v.array(Hex), v.length(REMAP_LENGTH)),
  }),
  sheets: v.array(SheetSchema),
  sprites: v.record(v.pipe(v.string(), v.regex(SPRITE_ID)), SpriteSchema),
});
export type AtlasDoc = v.InferOutput<typeof AtlasSchema>;

// ---------------------------------------------------------------- frames

/** Quantizes a 0..255 game facing to the nearest of `facings` drawn facings. */
export function facingIndex(facing256: number, facings: number): number {
  if (facings <= 1) return 0;
  const step = 256 / facings;
  return Math.floor((((facing256 % 256) + 256) % 256) / step + 0.5) % facings;
}

/** Number of steps in an anim, following refs. 0 if broken. */
export function animLength(sprite: SpriteDef, name: string): number {
  const a = resolveAnim(sprite, name);
  if (!a) return 0;
  return 'frames' in a.def ? a.def.frames.length : a.def.length;
}

type PlainAnim = Exclude<AnimDef, { ref: string }>;

function resolveAnim(sprite: SpriteDef, name: string): { def: PlainAnim; reverse: boolean } | null {
  let def = sprite.anims[name];
  let reverse = false;
  for (let hops = 0; def && 'ref' in def; hops++) {
    if (hops > 4) return null;
    reverse = reverse !== (def.reverse ?? false);
    def = sprite.anims[def.ref];
  }
  return def ? { def, reverse } : null;
}

/**
 * Index into `sprite.frames` for an anim at a drawn facing (0..facings-1)
 * and step. Steps wrap for looping anims and hold on the last frame
 * otherwise. Returns -1 for an unknown anim.
 */
export function resolveFrameIndex(sprite: SpriteDef, anim: string, facing: number, step: number): number {
  const a = resolveAnim(sprite, anim);
  if (!a) return -1;
  const { def } = a;
  const n = 'frames' in def ? def.frames.length : def.length;
  const loop = def.loop ?? true;
  let s = loop ? ((step % n) + n) % n : Math.min(Math.max(step, 0), n - 1);
  if (a.reverse) s = n - 1 - s;
  const facings = sprite.facings ?? 1;
  const f = def.perFacing ? ((facing % facings) + facings) % facings : 0;
  if ('frames' in def) return def.perFacing ? f * n + def.frames[s]! : def.frames[s]!;
  return def.perFacing ? def.start + f * n + s : def.start + s;
}

/**
 * Cross checks the schema cannot express. Returns a list of problems,
 * empty when the atlas is consistent.
 */
export function checkAtlas(atlas: AtlasDoc): string[] {
  const errors: string[] = [];
  const sheets = new Map(atlas.sheets.map((s) => [s.id, s]));
  if (sheets.size !== atlas.sheets.length) errors.push('duplicate sheet id');
  for (const [id, sp] of Object.entries(atlas.sprites)) {
    const sheet = sheets.get(sp.sheet);
    if (!sheet) {
      errors.push(`${id}: unknown sheet ${sp.sheet}`);
      continue;
    }
    sp.frames.forEach((f, i) => {
      if (f.x + f.w > sheet.w || f.y + f.h > sheet.h) errors.push(`${id}: frame ${i} outside sheet ${sheet.id}`);
      if (f.ox + f.w > sp.canvas[0] || f.oy + f.h > sp.canvas[1]) errors.push(`${id}: frame ${i} outside its canvas`);
    });
    if (sp.shadow !== undefined && !atlas.sprites[sp.shadow]) errors.push(`${id}: missing shadow sprite ${sp.shadow}`);
    const facings = sp.facings ?? 1;
    if (sp.barrelTip && sp.barrelTip.length !== facings) errors.push(`${id}: barrelTip needs ${facings} entries`);
    if (sp.occupancy && sp.footprint) {
      const [w, h] = sp.footprint;
      if (sp.occupancy.length !== h || sp.occupancy.some((row) => row.length !== w)) errors.push(`${id}: occupancy does not match footprint`);
    }
    for (const name of Object.keys(sp.anims)) {
      const n = animLength(sp, name);
      if (n === 0) {
        errors.push(`${id}: anim ${name} has a broken ref`);
        continue;
      }
      for (let f = 0; f < facings; f++) {
        for (let s = 0; s < n; s++) {
          const i = resolveFrameIndex(sp, name, f, s);
          if (i < 0 || i >= sp.frames.length) {
            errors.push(`${id}: anim ${name} facing ${f} step ${s} points at missing frame ${i}`);
            f = facings;
            break;
          }
        }
      }
    }
  }
  return errors;
}

// ---------------------------------------------------------------- colors

/** '#RRGGBB' to 0xRRGGBB. */
export function hexToRgb(hex: string): number {
  return Number.parseInt(hex.slice(1), 16);
}

/**
 * Replaces the 16 key colors with a player's ramp, by exact RGB match on
 * opaque pixels, in place. Returns the number of pixels changed.
 */
export function remapRgba(data: Uint8Array | Uint8ClampedArray, keys: readonly number[], ramp: readonly number[]): number {
  const lookup = new Map<number, number>();
  keys.forEach((k, i) => lookup.set(k, ramp[i] ?? k));
  let changed = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) continue;
    const rgb = (data[i]! << 16) | (data[i + 1]! << 8) | data[i + 2]!;
    const to = lookup.get(rgb);
    if (to === undefined) continue;
    data[i] = (to >> 16) & 0xff;
    data[i + 1] = (to >> 8) & 0xff;
    data[i + 2] = to & 0xff;
    changed++;
  }
  return changed;
}
