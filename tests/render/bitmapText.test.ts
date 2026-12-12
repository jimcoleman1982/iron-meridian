import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { AtlasDoc } from '../../src/render/atlasData';
import { FALLBACK_CODE, layoutText, wrapText, type FontMetrics } from '../../src/render/bitmapText';

const atlas = JSON.parse(readFileSync(fileURLToPath(new URL('../../public/assets/atlas.json', import.meta.url)), 'utf8')) as AtlasDoc;

/** A toy font: every printable ASCII is 6 wide except "i" (2) and space (4); no "~". */
const toy: FontMetrics = {
  advance: (c) => (c === 126 || c < 32 || c > 126 ? undefined : c === 105 ? 2 : c === 32 ? 4 : 6),
  lineHeight: 11,
};

/** The m5x7 metrics straight from the atlas fields. */
const m5x7: FontMetrics = {
  advance: (c) => atlas.sprites[`font.m5x7.${c}`]?.canvas[0],
  lineHeight: atlas.sprites['font.m5x7.65']!.canvas[1],
};

describe('bitmap text layout (card 607)', () => {
  it('advances the pen per glyph, skips spaces and breaks lines', () => {
    const l = layoutText('Hi A\nB', toy);
    expect(l.glyphs).toEqual([
      { code: 72, x: 0, y: 0 },
      { code: 105, x: 6, y: 0 },
      { code: 65, x: 12, y: 0 },
      { code: 66, x: 0, y: 11 },
    ]);
    expect(l.width).toBe(18);
    expect(l.height).toBe(22);
  });

  it('draws "?" for characters the font lacks', () => {
    const l = layoutText('a~', toy);
    expect(l.glyphs[1]).toEqual({ code: FALLBACK_CODE, x: 6, y: 0 });
  });

  it('wraps at spaces to a width, keeping long words whole', () => {
    expect(wrapText('aa bb cc', toy, 30)).toBe('aa bb\ncc');
    expect(wrapText('aaaaaaaaaa b', toy, 30)).toBe('aaaaaaaaaa\nb');
    expect(wrapText('one\ntwo', toy, 300)).toBe('one\ntwo');
  });

  it('m5x7 from the atlas: every printable ASCII glyph, line height 10, baseline 7 (the atlas fields)', () => {
    for (let c = 32; c <= 126; c++) expect(m5x7.advance(c), String(c)).toBeGreaterThan(0);
    expect(m5x7.lineHeight).toBe(10);
    expect(atlas.sprites['font.m5x7.65']!.pivot[1]).toBe(7);
    const l = layoutText('FPS 60.0', m5x7);
    expect(l.glyphs).toHaveLength(7);
    expect(l.width).toBeGreaterThan(30);
  });
});
