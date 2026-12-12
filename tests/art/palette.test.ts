import { readFileSync } from 'node:fs';
import * as v from 'valibot';
import { describe, expect, it } from 'vitest';
import { PALETTE_PATH, buildPalette } from '../../assets/palette/generate';
import { PaletteSchema, REMAP_LENGTH, REMAP_START } from '../../src/render/atlasData';

const palette = v.parse(PaletteSchema, JSON.parse(readFileSync(PALETTE_PATH, 'utf8')));
const channels = (hex: string): number[] => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));

describe('palette', () => {
  it('is up to date with its generator', () => {
    expect(palette).toEqual(buildPalette());
  });

  it('has 256 entries on the 6-bit grid (multiples of 4, at most 252)', () => {
    expect(palette.colors).toHaveLength(256);
    for (const hex of [...palette.colors, ...Object.values(palette.remapRamps).flat()]) {
      for (const c of channels(hex)) {
        expect(c % 4).toBe(0);
        expect(c).toBeLessThanOrEqual(252);
      }
    }
  });

  it('keeps 0 transparent, 1 shadow and 2..15 for UI', () => {
    expect(palette.transparent).toBe(0);
    expect(palette.shadow).toBe(1);
    expect(Object.values(palette.ui).sort((a, b) => a - b)).toEqual(Array.from({ length: 14 }, (_, i) => i + 2));
  });

  it('has 16 unique key colors in 16..31 that appear nowhere else', () => {
    const keys = palette.colors.slice(REMAP_START, REMAP_START + REMAP_LENGTH);
    expect(new Set(keys).size).toBe(16);
    const others = palette.colors.filter((_, i) => i < REMAP_START || i >= REMAP_START + REMAP_LENGTH);
    const ramps = Object.values(palette.remapRamps).flat();
    for (const k of keys) {
      expect(others).not.toContain(k);
      expect(ramps).not.toContain(k);
      const [r, g, b] = channels(k);
      expect(r).toBe(b); // magenta family
      expect(g!).toBeLessThan(r!);
    }
  });

  it('has no duplicate colors from index 2 on, so any pixel maps back to one index', () => {
    const rest = palette.colors.slice(2);
    expect(new Set(rest).size).toBe(rest.length);
  });

  it('fills 32..255 with the fifteen material ramps of 8 to 16 steps', () => {
    const names = ['oliveDrab', 'concrete', 'rust', 'steel', 'dirt', 'grass', 'water', 'fire', 'smoke', 'oreGold', 'gemBlue', 'skin', 'clothKhaki', 'clothGrey', 'glass'];
    expect(Object.keys(palette.ramps).sort()).toEqual([...names].sort());
    const spans = Object.values(palette.ramps).sort((a, b) => a.start - b.start);
    let next = 32;
    for (const s of spans) {
      expect(s.start).toBe(next);
      next += s.length;
    }
    expect(next).toBe(256);
  });

  it('has the eight player ramps, 16 shades each, and faction defaults', () => {
    expect(Object.keys(palette.remapRamps).sort()).toEqual(['forestGreen', 'ochreGold', 'orange', 'oxblood', 'slateGrey', 'steelBlue', 'teal', 'violet']);
    expect(palette.remapRamps.steelBlue![0]).toBe('#101828');
    expect(palette.remapRamps.steelBlue![15]).toBe('#B8D0F0');
    expect(palette.remapRamps.oxblood![0]).toBe('#200808');
    expect(palette.remapRamps.oxblood![15]).toBe('#F0A070');
    expect(palette.factionRamps).toEqual({ concord: 'steelBlue', directorate: 'oxblood' });
  });
});
