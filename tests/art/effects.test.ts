import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import * as v from 'valibot';
import { describe, expect, it } from 'vitest';
import projectiles from '../../src/content/projectiles.json';
import { AtlasSchema, resolveFrameIndex, type SpriteDef } from '../../src/render/atlasData';
import { BLOB_MASKS, NEIGHBORS, reduceBlob } from '../../src/render/tileset';
import { PROJECTILE_FALLBACKS } from '../../assets/src/effects/projectiles';
import { shroudDepth } from '../../assets/src/effects/shroud';
import { CURSOR_SPECS } from '../../assets/src/ui/cursors';
import { allSprites, card605Sprites, indicesToRgba, loadPalette, packSprites } from '../../tools/pack';

const ASSETS = fileURLToPath(new URL('../../public/assets/', import.meta.url));
const atlas = v.parse(AtlasSchema, JSON.parse(readFileSync(`${ASSETS}atlas.json`, 'utf8')));
const sprite = (id: string): SpriteDef => {
  const sp = atlas.sprites[id];
  if (!sp) throw new Error(`missing sprite ${id}`);
  return sp;
};
const steps = (sp: SpriteDef, anim: string): number => {
  const a = sp.anims[anim]!;
  return 'length' in a ? a.length : 'frames' in a ? a.frames.length : -1;
};

describe('projectile sprites', () => {
  it('cover every projectile in the content, or name an explicit fallback', () => {
    for (const p of projectiles) {
      const has = atlas.sprites[`proj.${p.id}`] !== undefined;
      const fallback = PROJECTILE_FALLBACKS[p.id] !== undefined;
      expect(has !== fallback, `${p.id}: needs exactly one of a proj sprite or a fallback`).toBe(true);
    }
    for (const id of Object.keys(PROJECTILE_FALLBACKS)) expect(projectiles.some((p) => p.id === id), id).toBe(true);
  });

  it('draws rockets, missiles, the torpedo and the nuke missile at 32 facings', () => {
    for (const id of ['heat_seeker', 'laser_guided', 'aa_missile', 'long_range_rocket', 'torpedo', 'nuke_missile']) {
      const sp = sprite(`proj.${id}`);
      expect(sp.facings, id).toBe(32);
      for (let f = 0; f < 32; f++) expect(sp.frames[resolveFrameIndex(sp, 'idle', f, 0)]!.w, `${id} f${f}`).toBeGreaterThan(0);
    }
    const nuke = sprite('proj.nuke_missile');
    expect(steps(nuke, 'idle')).toBe(1);
    expect(steps(nuke, 'flame')).toBe(2);
    expect(nuke.frames).toHaveLength(96);
    expect(steps(sprite('proj.lobbed_grenade'), 'idle')).toBe(4);
    expect(steps(sprite('proj.parachute_bomb'), 'idle')).toBe(4);
    expect(steps(sprite('proj.arc_bolt'), 'idle')).toBe(3);
    expect(steps(sprite('proj.depth_charge'), 'idle')).toBe(1);
  });
});

describe('shroud edges', () => {
  it('has all 47 blob masks plus clear and solid, as 24 x 24 cells', () => {
    expect(BLOB_MASKS).toHaveLength(47);
    for (const id of ['shroud.clear', 'shroud.solid', ...BLOB_MASKS.map((m) => `shroud.${m}`)]) {
      const sp = sprite(id);
      expect(sp.canvas).toEqual([24, 24]);
      expect(sp.frames).toHaveLength(1);
    }
    expect(sprite('shroud.solid').frames[0]).toMatchObject({ w: 24, h: 24 });
    expect(sprite('shroud.clear').frames[0]!.w).toBe(0);
    expect(sprite('shroud.255').frames[0]!.w).toBe(0);
    // A mapped cell with nothing mapped around it is dark at every edge.
    const hole = sprite('shroud.0').frames[0]!;
    expect([hole.w, hole.h]).toEqual([24, 24]);
  });

  it('agrees along every shared edge between two mapped cells', () => {
    // A seeded random reveal: every pair of side-by-side mapped cells must
    // compute the same depth on both sides of their shared border.
    let seed = 0x605;
    const rand = (): number => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return seed / 4294967296;
    };
    const W = 24;
    const H = 24;
    const mapped = Array.from({ length: W * H }, () => rand() < 0.62);
    const at = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < W && y < H && mapped[y * W + x]!;
    const mask = (x: number, y: number): number => reduceBlob(NEIGHBORS.reduce((m, [dx, dy], b) => (at(x + dx, y + dy) ? m | (1 << b) : m), 0));
    let checked = 0;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (!at(x, y)) continue;
        if (at(x + 1, y)) {
          for (let k = 0; k < 24; k++) expect(shroudDepth(mask(x, y), 24, k + 0.5)).toBeCloseTo(shroudDepth(mask(x + 1, y), 0, k + 0.5), 9);
          checked++;
        }
        if (at(x, y + 1)) {
          for (let k = 0; k < 24; k++) expect(shroudDepth(mask(x, y), k + 0.5, 24)).toBeCloseTo(shroudDepth(mask(x, y + 1), k + 0.5, 0), 9);
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(200);
  });
});

describe('cursors', () => {
  // research/06 section 6: name, frames, game ticks per frame (0 = still).
  const RESEARCH: [string, number, number][] = [
    ['default', 1, 0],
    ...['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'].flatMap((d): [string, number, number][] => [
      [`scroll_${d}`, 1, 0],
      [`no_scroll_${d}`, 1, 0],
    ]),
    ['select', 6, 4],
    ['move', 4, 4],
    ['no_move', 1, 0],
    ['attack', 8, 4],
    ['force_attack', 8, 4],
    ['enter', 3, 4],
    ['no_enter', 1, 0],
    ['deploy', 9, 4],
    ['no_deploy', 1, 0],
    ['sell', 12, 2],
    ['sell_unit', 12, 2],
    ['no_sell', 1, 0],
    ['repair', 24, 2],
    ['no_repair', 1, 0],
    ['capture', 3, 4],
    ['engineer_repair', 24, 2],
    ['heal', 4, 4],
    ['c4', 3, 4],
    ['guard', 1, 0],
    ['radar', 1, 0],
  ];
  const SUPER = ['target_airstrike', 'target_para', 'target_nuke', 'target_curtain', 'target_chrono'];
  const ADDED = ['harvest', 'placement', 'chrono_select', 'wait'];

  it('has every research cursor with its frame count and rate', () => {
    for (const [name, frames, rate] of RESEARCH) {
      const sp = sprite(`cursor.${name}`);
      expect(sp.frames, name).toHaveLength(frames);
      const a = sp.anims.idle!;
      expect('fps' in a && a.fps, name).toBe(rate === 0 ? 0 : Math.round(15 / rate));
    }
    for (const name of SUPER) expect([7, 8], name).toContain(sprite(`cursor.${name}`).frames.length);
    for (const name of ADDED) expect(atlas.sprites[`cursor.${name}`], name).toBeDefined();
  });

  it('keeps every hotspot inside its canvas, matching the spec table', () => {
    const ids = Object.keys(atlas.sprites).filter((id) => id.startsWith('cursor.'));
    expect(ids).toHaveLength(CURSOR_SPECS.length);
    for (const s of CURSOR_SPECS) {
      const sp = sprite(`cursor.${s.name}`);
      expect(sp.pivot, s.name).toEqual(s.hotspot);
      expect(sp.pivot[0]).toBeGreaterThanOrEqual(0);
      expect(sp.pivot[1]).toBeGreaterThanOrEqual(0);
      expect(sp.pivot[0]).toBeLessThan(sp.canvas[0]);
      expect(sp.pivot[1]).toBeLessThan(sp.canvas[1]);
      for (const f of sp.frames) expect(f.w, s.name).toBeGreaterThan(0);
    }
  });

  it('puts each scroll arrow hotspot on its tip, at the matching edge', () => {
    const tip = (name: string): [number, number] => sprite(`cursor.${name}`).pivot as [number, number];
    expect(tip('scroll_n')[1]).toBe(1);
    expect(tip('scroll_s')[1]).toBe(13);
    expect(tip('scroll_w')[0]).toBe(1);
    expect(tip('scroll_e')[0]).toBe(13);
    expect(tip('scroll_ne')).toEqual([13, 1]);
    expect(tip('scroll_se')).toEqual([13, 13]);
    expect(tip('scroll_sw')).toEqual([1, 13]);
    expect(tip('scroll_nw')).toEqual([1, 1]);
  });
});

describe('effects', () => {
  // The card 605 spec: frames per facing (or in total), and facings.
  const SPEC: [string, number, number][] = [
    ['fx.explosion_tiny', 10, 1],
    ['fx.explosion_small', 12, 1],
    ['fx.explosion_medium', 14, 1],
    ['fx.explosion_large', 16, 1],
    ['fx.explosion_huge', 18, 1],
    ['fx.muzzle_small', 3, 8],
    ['fx.muzzle_cannon', 3, 8],
    ['fx.muzzle_rocket', 3, 8],
    ['fx.smoke_puff', 8, 1],
    ['fx.fire', 8, 1],
    ['fx.hit_dirt', 6, 1],
    ['fx.hit_armor', 6, 1],
    ['fx.hit_water', 6, 1],
    ['fx.ore_sparkle', 4, 1],
    ['fx.arc_hit', 6, 1],
    ['fx.shell_impact', 6, 1],
    ['fx.collapse_dust', 10, 1],
    ['fx.water_splash', 6, 1],
    ['fx.nuke_blast', 20, 1],
  ];

  it('match the frame counts in the spec, average about 14 for explosions', () => {
    for (const [id, n, facings] of SPEC) {
      const sp = sprite(id);
      expect(sp.facings ?? 1, id).toBe(facings);
      expect(steps(sp, 'idle'), id).toBe(n);
      expect(sp.frames, id).toHaveLength(n * facings);
      for (let f = 0; f < facings; f++) expect(sp.frames[resolveFrameIndex(sp, 'idle', f, 0)]!.w, `${id} f${f}`).toBeGreaterThan(0);
    }
    const explosions = SPEC.filter(([id]) => id.startsWith('fx.explosion_'));
    expect(explosions).toHaveLength(5);
    expect(explosions.reduce((s, [, n]) => s + n, 0) / 5).toBe(14);
    const chute = sprite('fx.parachute');
    expect([steps(chute, 'open'), steps(chute, 'sway')]).toEqual([3, 4]);
    expect(chute.anims.sway).toMatchObject({ loop: true });
    expect(sprite('fx.fire').anims.idle).toMatchObject({ loop: true });
  });

  it('fire loops seamlessly: the last frame steps into the first like any other pair', () => {
    const src = card605Sprites().find((s) => s.id === 'fx.fire')!;
    const diff = (a: number, b: number): number => src.frames[a]!.pixels.reduce((n, p, i) => n + (p !== src.frames[b]!.pixels[i] ? 1 : 0), 0);
    const pairs = Array.from({ length: 7 }, (_, i) => diff(i, i + 1));
    expect(diff(7, 0)).toBeLessThanOrEqual(Math.max(...pairs) * 1.25);
  });
});

describe('earlier art is untouched by card 605', () => {
  it('packs every earlier sheet and sprite identically with or without the card 605 sprites', () => {
    const palette = loadPalette();
    const mine = new Set(card605Sprites().map((s) => s.id));
    const before = packSprites(allSprites().filter((s) => !mine.has(s.id)), palette);
    const after = packSprites(allSprites(), palette);
    for (const s of before.sheets) {
      const same = after.sheets.find((t) => t.id === s.id)!;
      expect([same.w, same.h], s.id).toEqual([s.w, s.h]);
      expect(Buffer.from(same.indices).equals(Buffer.from(s.indices)), s.id).toBe(true);
    }
    for (const [id, def] of Object.entries(before.atlas.sprites)) expect(after.atlas.sprites[id], id).toEqual(def);
    expect(after.sheets.length - before.sheets.length).toBe(5);
  }, 120_000);

  it('the committed sheet PNGs decode to exactly the fresh pack', () => {
    const palette = loadPalette();
    const fresh = packSprites(allSprites(), palette);
    for (const s of fresh.sheets) {
      const png = PNG.sync.read(readFileSync(`${ASSETS}sheets/${s.id}.png`));
      expect([png.width, png.height], s.id).toEqual([s.w, s.h]);
      expect(Buffer.from(png.data).equals(Buffer.from(indicesToRgba(s.indices, palette))), s.id).toBe(true);
    }
  }, 120_000);
});
