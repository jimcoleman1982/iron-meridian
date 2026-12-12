/**
 * Sidebar cameo machinery and the card 606 review composites.
 *
 * Cameos (64 x 48) are rendered from the same procedural models as the
 * game sprites (card 602) with the same rasterizer, not scaled bitmaps:
 * the model is turned to the south-west facing, tilted toward the viewer
 * for a three-quarter look, scaled to fill the picture area (up to 2x for
 * small units, below 1x for big structures) and drawn over a faction
 * backdrop with its shadow. Infantry use their stand frame at the
 * south-west facing, pixel doubled (research models are too small to
 * re-render bigger without losing the hand overrides).
 *
 * Card 2 ruled procedural first; no AI images are used, so nothing here
 * calls a paid service or caches remote results.
 *
 * Run `npx tsx tools/cameos.ts` (last step of `npm run atlas`) to write
 * the review composites to build/preview/: `sidebar.<faction>.png`,
 * `emblems.png`, `cameos.<faction>.png`, `text.png`, `screens.png`.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import paletteJson from '../assets/palette/palette.json';
import structuresJson from '../src/content/structures.json';
import { freeNoise } from '../assets/src/tiles/kit';
import { hexToRgb, remapRgba, resolveFrameIndex, type AtlasDoc, type SpriteDef } from '../src/render/atlasData';
import { loadPacked, PREVIEW_DIR, type SheetImage } from './contact-sheet';
import { IndexedCanvas, ramp } from './effects';
import type { IndexedFrame } from './pack';
import { HEIGHT_SCALE, render, tiltX, transform, turnZ, type Model, type Vec3 } from './render';

export const CAMEO_W = 64;
export const CAMEO_H = 48;
/** Picture area inside the 1 px frame, above the 2 px label strip. */
export const PICTURE = { x: 1, y: 1, w: 62, h: 44 } as const;
export type CameoFaction = 'concord' | 'directorate';

const STEEL = ramp('steel');
const RUST = ramp('rust');
const WATER = ramp('water');
const FIRE = ramp('fire');
const GOLD = ramp('oreGold');

interface BackdropPaint {
  sky: number[];
  frame: number;
  frameDark: number;
  strip: number;
  stripLight: number;
}

const BACKDROP: Record<CameoFaction, BackdropPaint> = {
  concord: { sky: [STEEL[1]!, STEEL[2]!, STEEL[3]!, STEEL[4]!, STEEL[5]!, STEEL[6]!], frame: paletteJson.ui.brass, frameDark: GOLD[5]!, strip: WATER[9]!, stripLight: WATER[12]! },
  directorate: { sky: [ramp('smoke')[0]!, RUST[0]!, RUST[1]!, RUST[2]!, RUST[3]!, RUST[4]!], frame: GOLD[11]!, frameDark: GOLD[5]!, strip: FIRE[4]!, stripLight: FIRE[7]! },
};

/** Faction backdrop: a dithered glow behind the subject, a 1 px frame and a 2 px label strip. */
export function cameoBackdrop(faction: CameoFaction, seed: number): IndexedCanvas {
  const p = BACKDROP[faction];
  const c = new IndexedCanvas(CAMEO_W, CAMEO_H);
  for (let y = 0; y < CAMEO_H; y++) {
    for (let x = 0; x < CAMEO_W; x++) {
      // Light falls from the upper left; a soft floor band sits under the subject.
      const dx = (x - 26) / 40;
      const dy = (y - 16) / 34;
      let t = 0.8 - Math.sqrt(dx * dx + dy * dy);
      if (y > 33) t -= 0.12;
      t += (freeNoise(x, y, 6, seed) - 0.5) * 0.18;
      const v = Math.max(0, Math.min(1, t)) * (p.sky.length - 1);
      const i = Math.floor(v);
      const th = ((x & 1) * 2 + (y & 1) * 3 + 1) / 6;
      c.set(x, y, p.sky[Math.min(p.sky.length - 1, v - i > th ? i + 1 : i)]!);
    }
  }
  for (let x = 0; x < CAMEO_W; x++) {
    c.set(x, 45, p.stripLight);
    c.set(x, 46, p.strip);
  }
  for (let x = 0; x < CAMEO_W; x++) {
    c.set(x, 0, p.frame);
    c.set(x, CAMEO_H - 1, p.frameDark);
  }
  for (let y = 0; y < CAMEO_H; y++) {
    c.set(0, y, p.frame);
    c.set(CAMEO_W - 1, y, p.frameDark);
  }
  return c;
}

/** Darkens the backdrop under a shadow mask (two ramp steps, dithered at the edge of the subject). */
function castShadow(c: IndexedCanvas, mask: (x: number, y: number) => boolean, faction: CameoFaction): void {
  const sky = BACKDROP[faction].sky;
  for (let y = PICTURE.y; y < PICTURE.y + PICTURE.h; y++) {
    for (let x = PICTURE.x; x < PICTURE.x + PICTURE.w; x++) {
      if (!mask(x, y)) continue;
      const i = sky.indexOf(c.get(x, y));
      c.set(x, y, sky[Math.max(0, (i < 0 ? 2 : i) - 2)]!);
    }
  }
}

export interface ModelCameoOptions {
  faction: CameoFaction;
  seed: number;
  /** Clockwise turn of the model (0..1); 0.625 faces south-west. */
  turns: number;
  /** Tilt that shows more of the side (radians, lifts the north end). */
  tilt: number;
  maxScale: number;
}

function scaleModel(m: Model, s: number): Model {
  const out = transform(m, [s, 0, 0, 0, s, 0, 0, 0, s]);
  return { faces: out.faces, rods: out.rods.map((r) => ({ ...r, width: Math.min(2, Math.max(1, Math.round(r.width * Math.min(s, 1.6)))) })) };
}

/**
 * Renders a model centered on its ground origin into a cameo: turn, tilt,
 * fit, then the existing rasterizer.
 */
export function modelCameo(model: Model, o: ModelCameoOptions): IndexedCanvas {
  const posed = tiltX(turnZ(model, o.turns), o.tilt);
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  const see = (p: Vec3): void => {
    const sx = p[0];
    const sy = -p[1] - HEIGHT_SCALE * p[2];
    x0 = Math.min(x0, sx);
    x1 = Math.max(x1, sx);
    y0 = Math.min(y0, sy);
    y1 = Math.max(y1, sy);
  };
  for (const f of posed.faces) for (const p of f.pts) see(p);
  for (const r of posed.rods) {
    see(r.a);
    see(r.b);
  }
  const margin = 3;
  const s = Math.min(o.maxScale, (PICTURE.w - 2 * margin) / Math.max(1, x1 - x0), (PICTURE.h - 2 * margin) / Math.max(1, y1 - y0));
  const scaled = scaleModel(posed, s);
  // Center the projected box in the picture, sitting slightly low.
  const ox = Math.round(PICTURE.x + PICTURE.w / 2 - ((x0 + x1) / 2) * s);
  const oy = Math.round(PICTURE.y + PICTURE.h / 2 + 1 - ((y0 + y1) / 2) * s);
  const r = render(scaled, { w: CAMEO_W, h: CAMEO_H, origin: [ox, oy], seed: o.seed, grime: 0.03 });
  const c = cameoBackdrop(o.faction, o.seed);
  const sh = r.frame.shadow;
  if (sh) castShadow(c, (x, y) => sh.pixels[y * CAMEO_W + x] !== 0, o.faction);
  for (let y = PICTURE.y; y < PICTURE.y + PICTURE.h; y++) {
    for (let x = PICTURE.x; x < PICTURE.x + PICTURE.w; x++) {
      const v = r.frame.pixels[y * CAMEO_W + x]!;
      if (v) c.set(x, y, v);
    }
  }
  return c;
}

/** An existing sprite frame (full canvas), trimmed, enlarged `scale` times and stood on the cameo floor. */
export function frameCameo(frame: IndexedFrame, faction: CameoFaction, seed: number, scale = 2): IndexedCanvas {
  const c = cameoBackdrop(faction, seed);
  let fx0 = frame.w;
  let fy0 = frame.h;
  let fx1 = -1;
  let fy1 = -1;
  for (let y = 0; y < frame.h; y++) {
    for (let x = 0; x < frame.w; x++) {
      if (!frame.pixels[y * frame.w + x]) continue;
      fx0 = Math.min(fx0, x);
      fx1 = Math.max(fx1, x);
      fy0 = Math.min(fy0, y);
      fy1 = Math.max(fy1, y);
    }
  }
  if (fx1 < 0) return c;
  const bw = (fx1 - fx0 + 1) * scale;
  const bh = (fy1 - fy0 + 1) * scale;
  const dx = PICTURE.x + Math.floor((PICTURE.w - bw) / 2) - fx0 * scale;
  const dy = PICTURE.y + PICTURE.h - 2 - bh - fy0 * scale;
  const sh = frame.shadow;
  if (sh) {
    castShadow(
      c,
      (x, y) => {
        const sx = Math.floor((x - dx) / scale);
        const sy = Math.floor((y - dy) / scale);
        return sx >= 0 && sy >= 0 && sx < sh.w && sy < sh.h && sh.pixels[sy * sh.w + sx] !== 0;
      },
      faction,
    );
  }
  for (let y = 0; y < frame.h; y++) {
    for (let x = 0; x < frame.w; x++) {
      const v = frame.pixels[y * frame.w + x]!;
      if (!v) continue;
      for (let sy = 0; sy < scale; sy++) {
        for (let sx = 0; sx < scale; sx++) {
          const px = dx + x * scale + sx;
          const py = dy + y * scale + sy;
          if (px >= PICTURE.x && py >= PICTURE.y && px < PICTURE.x + PICTURE.w && py < PICTURE.y + PICTURE.h) c.set(px, py, v);
        }
      }
    }
  }
  return c;
}

// ---------------------------------------------------------------- review composites

class Rgba {
  readonly data: Uint8Array;
  constructor(
    readonly w: number,
    readonly h: number,
    fill = 0x101010,
  ) {
    this.data = new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      this.data[i * 4] = (fill >> 16) & 0xff;
      this.data[i * 4 + 1] = (fill >> 8) & 0xff;
      this.data[i * 4 + 2] = fill & 0xff;
      this.data[i * 4 + 3] = 255;
    }
  }
  set(x: number, y: number, r: number, g: number, b: number): void {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const i = (y * this.w + x) * 4;
    this.data[i] = r;
    this.data[i + 1] = g;
    this.data[i + 2] = b;
  }
  save(file: string): void {
    const png = new PNG({ width: this.w, height: this.h });
    png.data = Buffer.from(this.data);
    writeFileSync(file, PNG.sync.write(png));
  }
}

interface Review {
  atlas: AtlasDoc;
  images: Map<string, SheetImage>;
}

function remappedImages(atlas: AtlasDoc, images: Map<string, SheetImage>, rampName: string): Map<string, SheetImage> {
  const keys = atlas.remapKey.keyColors.map(hexToRgb);
  const ramp = (paletteJson.remapRamps as Record<string, string[]>)[rampName]!.map(hexToRgb);
  const out = new Map<string, SheetImage>();
  for (const [id, img] of images) {
    const data = new Uint8Array(img.data);
    remapRgba(data, keys, ramp);
    out.set(id, { w: img.w, h: img.h, data });
  }
  return out;
}

/** Draws a sprite frame with its pivot at (x, y) in logical pixels, at `scale`; `stretch` widens or heightens the frame. */
function blit(out: Rgba, r: Review, id: string, anim: string, step: number, x: number, y: number, scale: number, stretch?: { w?: number; h?: number }): number {
  const sp: SpriteDef | undefined = r.atlas.sprites[id];
  if (!sp) throw new Error(`review: missing sprite ${id}`);
  const img = r.images.get(sp.sheet)!;
  const f = sp.frames[resolveFrameIndex(sp, anim, 0, step)];
  if (!f) throw new Error(`review: ${id} has no frame for ${anim} ${step}`);
  const tw = stretch?.w ?? f.w;
  const th = stretch?.h ?? f.h;
  for (let ty = 0; ty < th; ty++) {
    for (let tx = 0; tx < tw; tx++) {
      const sx = Math.min(f.w - 1, Math.floor((tx * f.w) / tw));
      const sy = Math.min(f.h - 1, Math.floor((ty * f.h) / th));
      const i = ((f.y + sy) * img.w + f.x + sx) * 4;
      if (img.data[i + 3] === 0) continue;
      const px = x - sp.pivot[0] + f.ox + tx;
      const py = y - sp.pivot[1] + f.oy + ty;
      for (let a = 0; a < scale; a++) for (let b = 0; b < scale; b++) out.set(px * scale + b, py * scale + a, img.data[i]!, img.data[i + 1]!, img.data[i + 2]!);
    }
  }
  return sp.canvas[0] - sp.pivot[0];
}

/** Sets text from the glyph sprites: the runtime convention, exercised. */
function text(out: Rgba, r: Review, font: 'm5x7' | 'heading', x: number, lineTop: number, s: string, scale: number): void {
  let pen = x;
  for (const ch of s) {
    const id = `font.${font}.${ch.codePointAt(0)}`;
    const sp = r.atlas.sprites[id] ?? r.atlas.sprites[`font.${font}.63`]!;
    blit(out, r, r.atlas.sprites[id] ? id : `font.${font}.63`, 'idle', 0, pen, lineTop + sp.pivot[1], scale);
    pen += sp.canvas[0];
  }
}

function led(out: Rgba, r: Review, x: number, y: number, s: string, scale: number): void {
  let pen = x;
  for (const ch of s) {
    const name = ch === '-' ? 'minus' : ch === '$' ? 'dollar' : ch === ' ' ? 'blank' : ch;
    pen += blit(out, r, `font.led.${name}`, 'idle', 0, pen, y + 9, scale);
  }
}

function sidebar(r: Review, skin: CameoFaction, cameos: { structures: string[]; units: string[] }): Rgba {
  const S = 3;
  const W = 160;
  const H = 400;
  const out = new Rgba(W * S, H * S);
  const X = 0;
  const at = (id: string, anim: string, x: number, y: number, step = 0, stretch?: { w?: number; h?: number }): void => {
    blit(out, r, id, anim, step, x - 480 + X, y, S, stretch);
  };
  const c = `ui.chrome.${skin}`;
  at(`${c}.tab`, 'normal', 480, 0);
  led(out, r, 96, 3, '$ 10000', S);
  at(`${c}.radar_frame`, 'idle', 480, 16);
  if (skin === 'concord') at(`ui.emblem.${skin}.128`, 'idle', 487 + 9, 20 + 1);
  else at('ui.chrome.shared.radar_static', 'idle', 487, 20, 3);
  at(`${c}.panel_top`, 'idle', 480, 154);
  at(`${c}.repair`, skin === 'concord' ? 'pressed' : 'normal', 497, 156);
  at(`${c}.sell`, 'normal', 545, 156);
  at(`${c}.map`, 'disabled', 593, 156);
  at(`${c}.panel_strip`, 'idle', 480, 180);
  cameos.structures.slice(0, 4).forEach((id, i) => at(id, 'idle', 496, 180 + i * 48));
  cameos.units.slice(0, 4).forEach((id, i) => at(id, 'idle', 566, 180 + i * 48));
  at('ui.chrome.shared.clock', 'wipe', 496, 180 + 48, 20);
  at('ui.chrome.shared.ready', 'idle', 496, 180);
  at('ui.chrome.shared.clock', 'wipe', 566, 180 + 48, 40);
  at('ui.chrome.shared.hold', 'idle', 566, 180 + 48);
  for (const i of [2, 3]) at('ui.chrome.shared.dark', 'idle', 566, 180 + i * 48);
  at(`${c}.panel_bottom`, 'idle', 480, 372);
  at(`${c}.arrow_up`, 'normal', 496, 374);
  at(`${c}.arrow_down`, 'pressed', 528, 374);
  at(`${c}.arrow_up`, 'disabled', 566, 374);
  at(`${c}.arrow_down`, 'normal', 598, 374);
  // Power bar: frame, then fill, then the drain marker.
  at(`${c}.power_frame`, 'top', 480, 180);
  at(`${c}.power_frame`, 'mid', 480, 184, 0, { h: 212 });
  at(`${c}.power_frame`, 'bottom', 480, 396);
  const fillTop = skin === 'concord' ? 250 : 300;
  at('ui.chrome.shared.power_fill', skin === 'concord' ? 'green' : 'yellow', 484, fillTop, 0, { h: 396 - fillTop });
  at('ui.chrome.shared.power_marker', 'idle', 480, skin === 'concord' ? 290 : 270);
  return out;
}

/** A menu panel, buttons in three states, slider, checkboxes, dropdowns and the radar doors, assembled from the 9-slices. */
function controls(r: Review, skin: CameoFaction): Rgba {
  const S = 3;
  const out = new Rgba(320 * S, 150 * S, 0x000000);
  const c = `ui.chrome.${skin}`;
  const nine = (id: string, prefix: string, piece: number, x: number, y: number, w: number, h: number): void => {
    const n = (p: string): string => `${prefix}${p}`;
    blit(out, r, id, n('nw'), 0, x, y, S);
    blit(out, r, id, n('ne'), 0, x + w - piece, y, S);
    blit(out, r, id, n('sw'), 0, x, y + h - piece, S);
    blit(out, r, id, n('se'), 0, x + w - piece, y + h - piece, S);
    for (let k = piece; k < w - piece; k += piece) {
      blit(out, r, id, n('n'), 0, x + k, y, S, { w: Math.min(piece, w - piece - k) });
      blit(out, r, id, n('s'), 0, x + k, y + h - piece, S, { w: Math.min(piece, w - piece - k) });
    }
    for (let k = piece; k < h - piece; k += piece) {
      blit(out, r, id, n('w'), 0, x, y + k, S, { h: Math.min(piece, h - piece - k) });
      blit(out, r, id, n('e'), 0, x + w - piece, y + k, S, { h: Math.min(piece, h - piece - k) });
      for (let j = piece; j < w - piece; j += piece) blit(out, r, id, n('c'), 0, x + j, y + k, S, { w: Math.min(piece, w - piece - j), h: Math.min(piece, h - piece - k) });
    }
  };
  nine(`${c}.panel`, '', 8, 2, 2, 150, 140);
  ['normal', 'pressed', 'disabled'].forEach((st, i) => {
    nine(`${c}.button`, `${st}_`, 4, 14, 14 + i * 22, 80, 16);
    text(out, r, 'm5x7', 30 + (st === 'pressed' ? 1 : 0), 16 + i * 22 + (st === 'pressed' ? 1 : 0), st.toUpperCase(), S);
  });
  blit(out, r, `${c}.slider_track`, 'left', 0, 14, 90, S);
  blit(out, r, `${c}.slider_track`, 'mid', 0, 18, 90, S, { w: 72 });
  blit(out, r, `${c}.slider_track`, 'right', 0, 90, 90, S);
  blit(out, r, `${c}.slider_knob`, 'normal', 0, 40, 87, S);
  blit(out, r, `${c}.slider_knob`, 'pressed', 0, 60, 87, S);
  ['off', 'on', 'disabled_off', 'disabled_on'].forEach((st, i) => blit(out, r, `${c}.checkbox`, st, 0, 14 + i * 14, 106, S));
  ['normal', 'pressed', 'disabled'].forEach((st, i) => blit(out, r, `${c}.dropdown`, st, 0, 80 + i * 16, 106, S));
  text(out, r, 'heading', 14, 122, 'OPTIONS', S);
  // Radar doors, the four steps of `on`, at half size over a dark window.
  for (let f = 0; f < 4; f++) blit(out, r, `${c}.radar_doors`, 'on', f, 160 + (f % 2) * 76, 4 + Math.floor(f / 2) * 70, S, { w: 73, h: 65 });
  return out;
}

function emblems(r: Review): Rgba {
  const S = 3;
  const out = new Rgba((16 + 32 + 64 + 128 + 50) * S, (128 * 2 + 30) * S, 0x506070);
  ['concord', 'directorate'].forEach((f, row) => {
    let x = 6;
    for (const s of [16, 32, 64, 128]) {
      blit(out, r, `ui.emblem.${f}.${s}`, 'idle', 0, x, 6 + row * 140, S);
      x += s + 10;
    }
  });
  return out;
}

function cameoStrip(r: Review, ids: string[]): Rgba {
  const S = 2;
  const cols = 8;
  const rows = Math.ceil(ids.length / cols);
  const out = new Rgba((cols * 66 + 2) * S, (rows * 50 + 2) * S, 0x202020);
  ids.forEach((id, i) => blit(out, r, id, 'idle', 0, 2 + (i % cols) * 66, 2 + Math.floor(i / cols) * 50, S));
  return out;
}

function textSample(r: Review): Rgba {
  const S = 3;
  const out = new Rgba(330 * S, 120 * S, 0x182028);
  const lines = ['THE QUICK BROWN FOX JUMPS OVER THE LAZY DOG', 'the quick brown fox jumps over the lazy dog.', '0123456789 $1,250 (Power 84%) [Ready] {hold}', '!"#%&\'*+-/:;<=>?@\\^_`|~ © ° ×'];
  lines.forEach((s, i) => text(out, r, 'm5x7', 4, 4 + i * 11, s, S));
  text(out, r, 'heading', 4, 52, 'SKIRMISH SETUP', S);
  text(out, r, 'heading', 4, 64, 'Options 1234 !?', S);
  led(out, r, 4, 80, '$ 10000', S);
  led(out, r, 80, 80, '-0123456789', S);
  return out;
}

function screens(r: Review): Rgba {
  const out = new Rgba(640, 400 * 2 + 80);
  blit(out, r, 'ui.title', 'idle', 0, 160, 8, 1);
  blit(out, r, 'ui.loading', 'concord', 0, 0, 80, 1);
  blit(out, r, 'ui.loading', 'directorate', 0, 0, 480, 1);
  // A third of the bar filled, as the game would draw it.
  blit(out, r, 'ui.chrome.shared.progress_fill', 'idle', 0, 202, 80 + 334, 1, { w: 80 });
  return out;
}

export function writeReview(outDir: string = PREVIEW_DIR): string[] {
  const { atlas, images } = loadPacked();
  mkdirSync(outDir, { recursive: true });
  const written: string[] = [];
  const save = (name: string, img: Rgba): void => {
    const f = join(outDir, `${name}.png`);
    img.save(f);
    written.push(f);
  };
  for (const skin of ['concord', 'directorate'] as const) {
    const review = { atlas, images: remappedImages(atlas, images, (paletteJson.factionRamps as Record<string, string>)[skin]!) };
    const mine = Object.keys(atlas.sprites).filter((id) => id.startsWith(`cameo.${skin}.`));
    const structureIds = new Set((structuresJson as { id: string }[]).map((s) => s.id));
    const structures = mine.filter((id) => structureIds.has(id.split('.')[2]!));
    const units = mine.filter((id) => !structureIds.has(id.split('.')[2]!));
    save(`sidebar.${skin}`, sidebar(review, skin, { structures: [`cameo.${skin}.power_plant`, `cameo.${skin}.refinery`, `cameo.${skin}.war_factory`, `cameo.${skin}.radar`].filter((id) => atlas.sprites[id]), units }));
    save(`cameos.${skin}`, cameoStrip(review, [...structures, ...units]));
    save(`controls.${skin}`, controls(review, skin));
  }
  const plain = { atlas, images };
  save('emblems', emblems(plain));
  save('text', textSample(plain));
  save('screens', screens(plain));
  return written;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const files = writeReview();
  console.log(`Card 606 review composites written: ${files.length} in build/preview/.`);
}
