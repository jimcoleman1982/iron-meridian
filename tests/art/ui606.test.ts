import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as v from 'valibot';
import { describe, expect, it } from 'vitest';
import structures from '../../src/content/structures.json';
import units from '../../src/content/units.json';
import { AtlasSchema, resolveFrameIndex, type SpriteDef } from '../../src/render/atlasData';
import { buildableItems } from '../../assets/src/ui/cameos';
import { CLOCK_STEPS, SKINS } from '../../assets/src/ui/chrome';
import { EMBLEM_FACTIONS, EMBLEM_SIZES } from '../../assets/src/ui/emblems';
import { ASCII_CODES, rasterFont } from '../../assets/src/ui/font';
import { allSprites, card606Sprites, loadPalette, packSprites } from '../../tools/pack';

const ASSETS = fileURLToPath(new URL('../../public/assets/', import.meta.url));
const atlas = v.parse(AtlasSchema, JSON.parse(readFileSync(`${ASSETS}atlas.json`, 'utf8')));
const sprite = (id: string): SpriteDef => {
  const sp = atlas.sprites[id];
  if (!sp) throw new Error(`missing sprite ${id}`);
  return sp;
};
const frame = (id: string, anim = 'idle', step = 0) => {
  const sp = sprite(id);
  return sp.frames[resolveFrameIndex(sp, anim, 0, step)]!;
};

describe('cameos', () => {
  it('exist for every buildable unit and structure of each faction, and nothing else', () => {
    const expected = new Set<string>();
    for (const faction of ['concord', 'directorate']) {
      for (const item of [...units, ...structures] as { id: string; factions: string[]; techLevel: number }[]) {
        if (item.techLevel >= 0 && item.factions.includes(faction)) expected.add(`cameo.${faction}.${item.id}`);
      }
    }
    expect(expected.size).toBeGreaterThan(80);
    expect(new Set(buildableItems().map((e) => `cameo.${e.faction}.${e.id}`))).toEqual(expected);
    const present = new Set(Object.keys(atlas.sprites).filter((id) => id.startsWith('cameo.')));
    expect(present).toEqual(expected);
    for (const id of expected) {
      const sp = sprite(id);
      expect(sp.canvas, id).toEqual([64, 48]);
      const f = frame(id);
      // The backdrop fills the whole cameo, frame included.
      expect([f.w, f.h, f.ox, f.oy], id).toEqual([64, 48, 0, 0]);
    }
  });

  it('are all different pictures (no two items share a cameo), fakes aside', () => {
    const rects = new Map<string, string>();
    for (const id of Object.keys(atlas.sprites).filter((k) => k.startsWith('cameo.'))) {
      const f = frame(id);
      const key = `${sprite(id).sheet}:${f.x},${f.y}`;
      expect(rects.get(key), `${id} shares its rectangle with ${rects.get(key)}`).toBeUndefined();
      rects.set(key, id);
    }
  });
});

describe('emblems, title and loading screen', () => {
  it('has both emblems at 16, 32, 64 and 128 px, filling most of the canvas', () => {
    for (const f of EMBLEM_FACTIONS) {
      for (const s of EMBLEM_SIZES) {
        const id = `ui.emblem.${f}.${s}`;
        expect(sprite(id).canvas, id).toEqual([s, s]);
        const fr = frame(id);
        expect(fr.w, id).toBeGreaterThanOrEqual(s * 0.8);
        expect(fr.h, id).toBeGreaterThanOrEqual(s * 0.8);
      }
    }
  });

  it('has the title plate and both loading backdrops at their sizes', () => {
    expect(sprite('ui.title').canvas).toEqual([320, 64]);
    expect(sprite('ui.loading').canvas).toEqual([640, 400]);
    for (const a of ['concord', 'directorate']) expect(frame('ui.loading', a).w).toBe(640);
  });
});

describe('fonts', () => {
  it('covers printable ASCII in both fonts with sane advances and the line metrics in the canvas', () => {
    for (const [name, minAdv, maxAdv] of [
      ['m5x7', 2, 8],
      ['heading', 8, 8],
    ] as const) {
      const lineHeight = sprite(`font.${name}.65`).canvas[1];
      const baseline = sprite(`font.${name}.65`).pivot[1];
      for (const code of ASCII_CODES) {
        const id = `font.${name}.${code}`;
        const sp = sprite(id);
        expect(sp.canvas[0], id).toBeGreaterThanOrEqual(minAdv);
        expect(sp.canvas[0], id).toBeLessThanOrEqual(maxAdv);
        expect(sp.canvas[1], id).toBe(lineHeight);
        expect(sp.pivot, id).toEqual([0, baseline]);
        const f = sp.frames[0]!;
        if (code === 32) expect(f.w, id).toBe(0);
        else expect(f.w * f.h, id).toBeGreaterThan(0);
        expect(f.ox + f.w, id).toBeLessThanOrEqual(sp.canvas[0]);
      }
    }
    // Proportional body font: "i" is narrower than "M".
    expect(sprite('font.m5x7.105').canvas[0]).toBeLessThan(sprite('font.m5x7.77').canvas[0]);
  });

  it('rasterizes m5x7 at its native size pixel for pixel', () => {
    const a = rasterFont('m5x7').glyphs.find((g) => g.code === 65)!;
    const rows = Array.from({ length: a.h }, (_, y) => [...a.ink.slice(y * a.w, (y + 1) * a.w)].map((p) => (p ? '#' : '.')).join(''));
    expect(rows).toEqual(['.###.', '#...#', '#...#', '#...#', '#####', '#...#', '#...#']);
    expect([a.bearing, a.top, a.advance]).toEqual([0, 7, 6]);
  });

  it('has 6 x 9 LED glyphs for every digit, minus, dollar and blank', () => {
    for (const n of ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'minus', 'dollar', 'blank']) {
      const id = `font.led.${n}`;
      const sp = sprite(id);
      expect(sp.canvas, id).toEqual([7, 9]);
      const f = sp.frames[0]!;
      expect(f.w, id).toBeLessThanOrEqual(6);
      expect(f.h, id).toBe(9);
    }
  });
});

describe('chrome', () => {
  const PIECES: Record<string, string[]> = {
    tab: ['normal', 'pressed', 'flash'],
    tab_bar: ['idle'],
    radar_frame: ['idle'],
    radar_doors: ['on', 'off'],
    panel_top: ['idle'],
    panel_strip: ['idle'],
    panel_bottom: ['idle'],
    repair: ['normal', 'pressed', 'disabled'],
    sell: ['normal', 'pressed', 'disabled'],
    map: ['normal', 'pressed', 'disabled'],
    arrow_up: ['normal', 'pressed', 'disabled'],
    arrow_down: ['normal', 'pressed', 'disabled'],
    power_frame: ['top', 'mid', 'bottom'],
    panel: ['nw', 'n', 'ne', 'w', 'c', 'e', 'sw', 's', 'se'],
    button: ['normal_nw', 'pressed_c', 'disabled_se'],
    slider_track: ['left', 'mid', 'right'],
    slider_knob: ['normal', 'pressed', 'disabled'],
    checkbox: ['off', 'on', 'disabled_off', 'disabled_on'],
    dropdown: ['normal', 'pressed', 'disabled'],
  };

  it('has every piece in both skins, with the same sizes', () => {
    for (const [piece, anims] of Object.entries(PIECES)) {
      const sizes = SKINS.map((skin) => sprite(`ui.chrome.${skin}.${piece}`).canvas);
      expect(sizes[0], piece).toEqual(sizes[1]);
      for (const skin of SKINS) for (const a of anims) expect(sprite(`ui.chrome.${skin}.${piece}`).anims[a], `${skin}.${piece}.${a}`).toBeDefined();
    }
    expect(sprite('ui.chrome.concord.radar_frame').canvas).toEqual([160, 138]);
    expect(sprite('ui.chrome.concord.repair').canvas).toEqual([46, 22]);
    expect(sprite('ui.chrome.concord.arrow_up').canvas).toEqual([32, 24]);
  });

  it('has the shared clock wipe in 54 steps that uncovers the icon clockwise', () => {
    const clock = sprite('ui.chrome.shared.clock');
    expect(clock.frames).toHaveLength(CLOCK_STEPS);
    const area = clock.frames.map((f) => f.w * f.h);
    expect(area[0]).toBe(64 * 48);
    expect(area[CLOCK_STEPS - 1]!).toBeLessThan(area[CLOCK_STEPS / 2]!);
    for (const id of ['hold', 'ready', 'dark', 'power_fill', 'power_marker', 'progress_fill']) expect(atlas.sprites[`ui.chrome.shared.${id}`], id).toBeDefined();
    expect(sprite('ui.chrome.shared.radar_static').frames).toHaveLength(8);
  });
});

describe('earlier art is untouched by card 606', () => {
  it('packs every earlier sheet and sprite identically with or without the card 606 sprites', () => {
    const palette = loadPalette();
    const mine = new Set(card606Sprites().map((s) => s.id));
    const before = packSprites(
      allSprites().filter((s) => !mine.has(s.id)),
      palette,
    );
    const after = packSprites(allSprites(), palette);
    for (const s of before.sheets) {
      const same = after.sheets.find((t) => t.id === s.id)!;
      expect([same.w, same.h], s.id).toEqual([s.w, s.h]);
      expect(Buffer.from(same.indices).equals(Buffer.from(s.indices)), s.id).toBe(true);
    }
    for (const [id, def] of Object.entries(before.atlas.sprites)) expect(after.atlas.sprites[id], id).toEqual(def);
    expect(after.sheets.map((s) => s.id).filter((id) => !before.sheets.some((b) => b.id === id))).toEqual(['cameos0', 'chrome0', 'emblems0', 'font0', 'screens0']);
  }, 120_000);
});
