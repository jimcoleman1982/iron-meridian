import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import * as v from 'valibot';
import { afterAll, describe, expect, it } from 'vitest';
import { ARROW_ID, arrowSprite } from '../../assets/src/test/arrow';
import { AtlasSchema, resolveFrameIndex } from '../../src/render/atlasData';
import { loadPalette, packSprites, writePack, type IndexedFrame } from '../../tools/pack';
import { renderPreview, loadPacked } from '../../tools/contact-sheet';

const dir = mkdtempSync(join(tmpdir(), 'im-atlas-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** RGBA of a palette index as the sheet stores it. */
function rgbaOf(idx: number, colors: string[]): [number, number, number, number] {
  if (idx === 0) return [0, 0, 0, 0];
  const c = Number.parseInt(colors[idx]!.slice(1), 16);
  return [(c >> 16) & 255, (c >> 8) & 255, c & 255, 255];
}

describe('arrow sprite round trip', () => {
  const palette = loadPalette();
  const source = arrowSprite();
  writePack(packSprites([source], palette), palette, dir);
  const atlas = v.parse(AtlasSchema, JSON.parse(readFileSync(join(dir, 'atlas.json'), 'utf8')));
  const sheets = new Map(atlas.sheets.map((s) => [s.id, PNG.sync.read(readFileSync(join(dir, s.file)))]));

  /** Rebuilds a frame's full canvas from the decoded sheet and compares to the source pixels. */
  function expectSame(id: string, index: number, expected: IndexedFrame, shadow: boolean): void {
    const sp = atlas.sprites[id]!;
    const png = sheets.get(sp.sheet)!;
    const f = sp.frames[index]!;
    for (let y = 0; y < sp.canvas[1]; y++) {
      for (let x = 0; x < sp.canvas[0]; x++) {
        let idx = expected.pixels[y * expected.w + x] ?? 0;
        if (shadow && idx !== 0) idx = palette.shadow;
        const inside = x >= f.ox && y >= f.oy && x < f.ox + f.w && y < f.oy + f.h;
        let got: number[] = [0, 0, 0, 0];
        if (inside) {
          const i = ((f.y + y - f.oy) * png.width + f.x + x - f.ox) * 4;
          got = [...png.data.subarray(i, i + 4)];
        }
        expect(got, `${id} frame ${index} pixel ${x},${y}`).toEqual(rgbaOf(idx, palette.colors));
      }
    }
  }

  it('reproduces every body frame pixel for pixel after PNG decode', () => {
    expect(atlas.sprites[ARROW_ID]!.frames).toHaveLength(36);
    source.frames.forEach((f, i) => expectSame(ARROW_ID, i, f, false));
  });

  it('reproduces every shadow frame as pure black', () => {
    source.frames.forEach((f, i) => expectSame(`${ARROW_ID}.shadow`, i, f.shadow!, true));
  });

  it('maps every facing of the idle anim to its own frame and keeps key colors in the sheet', () => {
    const sp = atlas.sprites[ARROW_ID]!;
    const seen = new Set<number>();
    for (let f = 0; f < 32; f++) seen.add(resolveFrameIndex(sp, 'idle', f, 0));
    expect(seen.size).toBe(32);
    expect(atlas.sheets[0]!.remappable).toBe(true);
  });

  it('draws a contact sheet from the packed files', () => {
    const { atlas: a, images } = loadPacked(dir);
    const c = renderPreview(a, images, ARROW_ID, palette);
    expect(c.w).toBeGreaterThan(16 * 3 * 8);
    expect(c.h).toBeGreaterThan(16 * 3 * 4);
  });
});
