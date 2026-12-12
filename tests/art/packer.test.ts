import { describe, expect, it } from 'vitest';
import { packSprites, shelfPack, trimBox, loadPalette, type IndexedFrame, type SpriteSource } from '../../tools/pack';

/** Small deterministic generator for test sizes. */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function overlaps(a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }, pad: number): boolean {
  return a.x < b.x + b.w + pad && b.x < a.x + a.w + pad && a.y < b.y + b.h + pad && b.y < a.y + a.h + pad;
}

function checkNoOverlap(sizes: { w: number; h: number }[], maxSize: number, pad: number): number {
  const { placements, sheets } = shelfPack(sizes, maxSize, pad);
  for (const s of sheets) {
    expect(s.w).toBeLessThanOrEqual(maxSize);
    expect(s.h).toBeLessThanOrEqual(maxSize);
  }
  const rects = sizes.map((s, i) => ({ ...s, ...placements[i]! })).filter((r) => r.w > 0);
  for (const r of rects) {
    const sheet = sheets[r.sheet]!;
    expect(r.x + r.w).toBeLessThanOrEqual(sheet.w);
    expect(r.y + r.h).toBeLessThanOrEqual(sheet.h);
  }
  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      if (rects[i]!.sheet !== rects[j]!.sheet) continue;
      expect(overlaps(rects[i]!, rects[j]!, pad), `frames ${i} and ${j} overlap`).toBe(false);
    }
  }
  return sheets.length;
}

describe('shelf packer', () => {
  it('never overlaps frames, padding included, across mixed sizes', () => {
    const rnd = lcg(601);
    const sizes = Array.from({ length: 400 }, () => ({ w: 1 + Math.floor(rnd() * 72), h: 1 + Math.floor(rnd() * 96) }));
    expect(checkNoOverlap(sizes, 2048, 1)).toBe(1);
  });

  it('respects the 2048 cap by starting new sheets', () => {
    const sizes = Array.from({ length: 120 }, (_, i) => ({ w: 300 + (i % 7) * 10, h: 290 + (i % 5) * 12 }));
    expect(checkNoOverlap(sizes, 2048, 1)).toBeGreaterThan(1);
  });

  it('honors a smaller cap and skips empty frames', () => {
    const sizes = [{ w: 0, h: 0 }, ...Array.from({ length: 50 }, () => ({ w: 30, h: 30 }))];
    expect(checkNoOverlap(sizes, 128, 1)).toBeGreaterThan(1);
  });

  it('refuses a frame larger than the cap', () => {
    expect(() => shelfPack([{ w: 2049, h: 4 }])).toThrow(/larger than/);
  });
});

describe('packSprites', () => {
  const palette = loadPalette();
  const box = (w: number, h: number, x0: number, y0: number, bw: number, bh: number, idx: number): IndexedFrame => {
    const pixels = new Uint8Array(w * h);
    for (let y = y0; y < y0 + bh; y++) for (let x = x0; x < x0 + bw; x++) pixels[y * w + x] = idx;
    return { w, h, pixels };
  };

  it('trims transparent borders and records offsets inside the canvas', () => {
    expect(trimBox(box(10, 8, 3, 2, 4, 5, 40))).toEqual({ x: 3, y: 2, w: 4, h: 5 });
    expect(trimBox(box(4, 4, 0, 0, 0, 0, 1))).toBeNull();
    const sprite: SpriteSource = {
      id: 'shared.box.body',
      sheet: 'test',
      canvas: [12, 10],
      pivot: [6, 5],
      anims: { idle: { frames: [0, 1, 2], fps: 1 } },
      frames: [box(10, 8, 3, 2, 4, 5, 40), { ...box(10, 8, 0, 0, 2, 2, 41), ox: 2, oy: 1 }, box(10, 8, 0, 0, 0, 0, 0)],
    };
    const { atlas, sheets } = packSprites([sprite], palette);
    const frames = atlas.sprites['shared.box.body']!.frames;
    expect(frames[0]).toMatchObject({ w: 4, h: 5, ox: 3, oy: 2 });
    expect(frames[1]).toMatchObject({ w: 2, h: 2, ox: 2, oy: 1 });
    expect(frames[2]).toMatchObject({ w: 0, h: 0 });
    expect(sheets).toHaveLength(1);
    expect(sheets[0]!.remappable).toBe(false);
  });

  it('shares one rectangle for identical frames and marks key-color sheets remappable', () => {
    const f = box(8, 8, 1, 1, 5, 5, 20);
    const sprite: SpriteSource = { id: 'shared.dup.body', sheet: 'test', canvas: [8, 8], pivot: [4, 4], anims: { idle: { frames: [0, 1], fps: 1 } }, frames: [f, { ...f }] };
    const { atlas, sheets } = packSprites([sprite], palette);
    const [a, b] = atlas.sprites['shared.dup.body']!.frames;
    expect(a).toEqual(b);
    expect(sheets[0]!.remappable).toBe(true);
  });

  it('rejects frames outside the canvas and duplicate ids', () => {
    const bad: SpriteSource = { id: 'shared.bad.body', sheet: 'test', canvas: [4, 4], pivot: [0, 0], anims: { idle: { frames: [0], fps: 0 } }, frames: [box(8, 8, 0, 0, 1, 1, 40)] };
    expect(() => packSprites([bad], palette)).toThrow(/canvas/);
    const ok: SpriteSource = { ...bad, canvas: [8, 8] };
    expect(() => packSprites([ok, ok], palette)).toThrow(/duplicate/);
  });

  it('fails the atlas check when an anim points past the frames', () => {
    const s: SpriteSource = { id: 'shared.short.body', sheet: 'test', canvas: [4, 4], pivot: [0, 0], facings: 8, anims: { idle: { frames: [0], fps: 0, perFacing: true } }, frames: [box(4, 4, 0, 0, 2, 2, 40)] };
    expect(() => packSprites([s], palette)).toThrow(/missing frame/);
  });
});
