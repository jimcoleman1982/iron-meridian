/**
 * Map previews (card 1301). Renders every compiled map
 * `public/assets/maps/<id>.json` through the terrain autotiler
 * (src/render/tileset.ts, drawn by composeMap in tools/tiles.ts from the
 * packed atlas, exactly what the game loads) and writes:
 *
 *   public/assets/maps/previews/<id>.png   2 px per cell, the whole grid, for
 *                                          the skirmish setup screen (card 1302).
 *                                          Each 2 x 2 block is the average of
 *                                          the cell's 24 x 24 pixels, so ore,
 *                                          water and cliffs keep their colors.
 *   build/preview/maps/<id>.png            1:1 review composite (24 px cells) with
 *                                          start boxes, ore mine markers and
 *                                          waypoint dots drawn on top.
 *
 * The plain previews are committed; tools/map-manifest.ts copies each to a
 * content-hashed name at build time and lists it in the map manifest, and
 * the game finds it through `resolveMapPreviewUrl` (src/game/assetUrls.ts).
 *
 * Run: npm run maps:preview   (after npm run maps; needs the packed atlas)
 *      npm run maps:preview -- twin-rivers   (one map)
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { loadMap } from '../src/sim/map/load';
import type { GameMap } from '../src/sim/map/types';
import { OUT_DIR, readMapContent } from './compile-map';
import { PREVIEW_DIR, loadPacked } from './contact-sheet';
import { composeMap, type Rgba } from './tiles';

/** Pixels per cell in the setup screen preview. */
export const PREVIEW_PX_PER_CELL = 2;
const CELL = 24;
export const PREVIEWS_DIR = join(OUT_DIR, 'previews');
const REVIEW_DIR = join(PREVIEW_DIR, 'maps');
const PLAIN_MAP = /^([a-z0-9][a-z0-9-]*)\.json$/;
const HASHED_MAP = /^[a-z0-9][a-z0-9-]*\.[0-9a-f]{8,}\.json$/;

/** Ids of every compiled map in public/assets/maps, sorted. */
export function compiledMapIds(dir: string = OUT_DIR): string[] {
  return readdirSync(dir)
    .filter((f) => PLAIN_MAP.test(f) && !HASHED_MAP.test(f) && f !== 'manifest.json')
    .map((f) => PLAIN_MAP.exec(f)![1]!)
    .sort();
}

/** Box-averages an image down by an integer factor. */
export function downsample(img: Rgba, k: number): Rgba {
  const w = Math.floor(img.w / k);
  const h = Math.floor(img.h / k);
  const data = new Uint8Array(w * h * 4);
  const area = k * k;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let sy = 0; sy < k; sy++) {
        for (let sx = 0; sx < k; sx++) {
          const i = ((y * k + sy) * img.w + x * k + sx) * 4;
          r += img.data[i]!;
          g += img.data[i + 1]!;
          b += img.data[i + 2]!;
        }
      }
      const o = (y * w + x) * 4;
      data[o] = Math.round(r / area);
      data[o + 1] = Math.round(g / area);
      data[o + 2] = Math.round(b / area);
      data[o + 3] = 255;
    }
  }
  return { w, h, data };
}

function setPx(img: Rgba, x: number, y: number, rgb: readonly [number, number, number]): void {
  if (x < 0 || y < 0 || x >= img.w || y >= img.h) return;
  const i = (y * img.w + x) * 4;
  img.data[i] = rgb[0];
  img.data[i + 1] = rgb[1];
  img.data[i + 2] = rgb[2];
}

function box(img: Rgba, x0: number, y0: number, x1: number, y1: number, rgb: readonly [number, number, number], thick = 2): void {
  for (let t = 0; t < thick; t++) {
    for (let x = x0; x <= x1; x++) {
      setPx(img, x, y0 + t, rgb);
      setPx(img, x, y1 - t, rgb);
    }
    for (let y = y0; y <= y1; y++) {
      setPx(img, x0 + t, y, rgb);
      setPx(img, x1 - t, y, rgb);
    }
  }
}

function dot(img: Rgba, cx: number, cy: number, r: number, rgb: readonly [number, number, number]): void {
  for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) if (x * x + y * y <= r * r) setPx(img, cx + x, cy + y, rgb);
}

const START_COLORS: readonly (readonly [number, number, number])[] = [
  [255, 64, 64],
  [64, 160, 255],
  [255, 220, 64],
  [96, 255, 96],
  [255, 128, 255],
  [255, 160, 64],
  [160, 255, 255],
  [255, 255, 255],
];

/**
 * Review marks, 1:1 only: a 3 x 3 cell box on each start, a 7 x 7 box
 * (the 3-cell keep-clear zone), a ring on each ore mine (the game draws no
 * mine sprite yet) and a dot on each waypoint.
 */
function markReview(img: Rgba, map: GameMap): void {
  map.starts.forEach((s, i) => {
    const rgb = START_COLORS[i % START_COLORS.length]!;
    box(img, (s.x - 1) * CELL, (s.y - 1) * CELL, (s.x + 2) * CELL - 1, (s.y + 2) * CELL - 1, rgb, 3);
    box(img, (s.x - 3) * CELL, (s.y - 3) * CELL, (s.x + 4) * CELL - 1, (s.y + 4) * CELL - 1, rgb, 1);
  });
  for (const o of map.objects) {
    if (o.kind !== 'oreMine') continue;
    const cx = o.x * CELL + CELL / 2;
    const cy = o.y * CELL + CELL / 2;
    dot(img, cx, cy, 9, [70, 52, 30]);
    dot(img, cx, cy, 6, [200, 160, 40]);
    dot(img, cx, cy, 2, [70, 52, 30]);
  }
  for (const p of Object.values(map.waypoints)) dot(img, p.x * CELL + CELL / 2, p.y * CELL + CELL / 2, 4, [255, 255, 255]);
}

export function writePng(file: string, img: Rgba): void {
  const png = new PNG({ width: img.w, height: img.h });
  png.data = Buffer.from(img.data);
  writeFileSync(file, PNG.sync.write(png));
}

export interface PreviewResult {
  id: string;
  preview: string;
  review: string;
  missing: string[];
}

/** Renders one compiled map's preview and review composite. */
export function renderMapPreview(id: string, packed = loadPacked()): PreviewResult {
  const content = readMapContent();
  const map = loadMap(JSON.parse(readFileSync(join(OUT_DIR, `${id}.json`), 'utf8')), content.terrain);
  const { image, report } = composeMap(map, packed.atlas, packed.images, 0);
  mkdirSync(PREVIEWS_DIR, { recursive: true });
  mkdirSync(REVIEW_DIR, { recursive: true });
  const preview = join(PREVIEWS_DIR, `${id}.png`);
  writePng(preview, downsample(image, CELL / PREVIEW_PX_PER_CELL));
  markReview(image, map);
  const review = join(REVIEW_DIR, `${id}.png`);
  writePng(review, image);
  return { id, preview, review, missing: report.missing };
}

function main(args: string[]): number {
  const ids = args.length > 0 ? args : compiledMapIds();
  const packed = loadPacked();
  let missing = 0;
  for (const id of ids) {
    const r = renderMapPreview(id, packed);
    missing += r.missing.length;
    if (r.missing.length > 0) console.error(`${id}: missing tiles ${r.missing.slice(0, 8).join(', ')}`);
    console.log(`${id}: ${r.preview.slice(OUT_DIR.length - 'public/assets/maps/'.length)} and ${r.review.slice(PREVIEW_DIR.length - 'build/preview/'.length)}`);
  }
  console.log(`${ids.length} map preview(s) written.${missing > 0 ? ` ${missing} missing tile(s).` : ''}`);
  return missing > 0 ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = main(process.argv.slice(2));
}
