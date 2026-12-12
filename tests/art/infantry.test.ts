import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as v from 'valibot';
import { describe, expect, it } from 'vitest';
import { modelSprites } from '../../assets/src/models';
import { INFANTRY_CANVAS, INFANTRY_PIVOT, infantryClipping, infantrySpecs, infantrySpriteSources } from '../../assets/src/models/infantry';
import { DIMS, STAND_LEGS, HANG_L, HANG_R, walkLegs } from '../../assets/src/models/infantryKit';
import paletteJson from '../../assets/palette/palette.json';
import units from '../../src/content/units.json';
import { AtlasSchema, resolveFrameIndex } from '../../src/render/atlasData';
import { applyOverride, infantrySprites, poseSkeleton, renderRig } from '../../tools/render';

const ATLAS_FILE = fileURLToPath(new URL('../../public/assets/atlas.json', import.meta.url));
const atlas = v.parse(AtlasSchema, JSON.parse(readFileSync(ATLAS_FILE, 'utf8')));
const hash = (u: Uint8Array): string => createHash('sha256').update(u).digest('hex');

const infantry = (units as { id: string; kind: string; primary?: string }[]).filter((u) => u.kind === 'infantry');

const EXPECTED: Record<string, { length: number; perFacing: boolean }> = {
  stand: { length: 1, perFacing: true },
  walk: { length: 6, perFacing: true },
  fire: { length: 4, perFacing: true },
  idle: { length: 6, perFacing: false },
  dieShot: { length: 8, perFacing: false },
  dieBlast: { length: 8, perFacing: false },
};

describe('infantry sprites in the committed atlas', () => {
  it('covers all 11 infantry ids with 8 facings and every required anim', () => {
    expect(infantry).toHaveLength(11);
    for (const u of infantry) {
      const sp = atlas.sprites[`shared.${u.id}.body`];
      expect(sp, u.id).toBeDefined();
      expect(sp!.facings).toBe(8);
      expect(sp!.canvas).toEqual(INFANTRY_CANVAS);
      expect(sp!.pivot).toEqual(INFANTRY_PIVOT);
      expect(sp!.shadow).toBe(`shared.${u.id}.body.shadow`);
      for (const [name, want] of Object.entries(EXPECTED)) {
        const a = sp!.anims[name];
        expect(a, `${u.id} ${name}`).toBeDefined();
        expect('length' in a! && a.length).toBe(want.length);
        expect('perFacing' in a! && a.perFacing === true).toBe(want.perFacing);
        // Every facing and step resolves to a real, non-empty frame.
        for (let f = 0; f < 8; f++) {
          for (let s = 0; s < want.length; s++) {
            const i = resolveFrameIndex(sp!, name, f, s);
            expect(sp!.frames[i]!.w, `${u.id} ${name} f${f} s${s}`).toBeGreaterThan(0);
          }
        }
      }
    }
  });

  it('lives on remappable sheets and gives armed infantry a barrel tip per facing inside the canvas', () => {
    for (const u of infantry) {
      const sp = atlas.sprites[`shared.${u.id}.body`]!;
      expect(atlas.sheets.find((s) => s.id === sp.sheet)!.remappable, u.id).toBe(true);
      if (!u.primary || u.id === 'attack_dog' || u.id === 'medic') continue;
      expect(sp.barrelTip, u.id).toHaveLength(8);
      for (const [x, y] of sp.barrelTip!) {
        expect(x).toBeGreaterThanOrEqual(0);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(x).toBeLessThan(INFANTRY_CANVAS[0]);
        expect(y).toBeLessThan(INFANTRY_CANVAS[1]);
      }
    }
  });

  it('renders every infantry frame inside its canvas', () => {
    expect(infantryClipping()).toEqual({});
  });
});

describe('vehicle and structure art is untouched by the infantry rig', () => {
  it('model sprite pixels hash the same as before card 604', () => {
    // Recorded from the card 603 renderer before any infantry code existed.
    const all = modelSprites();
    const h = createHash('sha256');
    let frames = 0;
    for (const s of all) {
      h.update(s.id);
      for (const f of s.frames) {
        h.update(f.pixels);
        if (f.shadow) h.update(f.shadow.pixels);
        frames++;
      }
    }
    expect([all.length, frames, h.digest('hex')]).toEqual([91, 2832, '7f313bcd33421b9b5d83a26259a371b65cad88efdc840871a58399ba7a20e275']);
    const pick = (id: string, i: number): string => hash(all.find((s) => s.id === id)!.frames[i]!.pixels).slice(0, 16);
    expect(pick('concord.medium_tank.body', 0)).toBe('c4ce3e5633fd0b2a');
    expect(pick('directorate.heavy_tank.turret', 21)).toBe('2752577742ea53fb');
    expect(pick('concord.construction_yard.body', 0)).toBe('bf38182ca2ca4f7d');
    expect(pick('concord.sandbag.body', 9)).toBe('79b26ffb1d73ab48');
  }, 60_000);
});

describe('infantry rig', () => {
  it('is deterministic: the same spec renders the same pixels twice', () => {
    for (const spec of [infantrySpecs()[0]!, infantrySpecs().at(-1)!]) {
      const one = infantrySprites(spec).sprites[0]!.frames.map((f) => hash(f.pixels) + hash(f.shadow!.pixels));
      const two = infantrySprites(spec).sprites[0]!.frames.map((f) => hash(f.pixels) + hash(f.shadow!.pixels));
      expect(one).toEqual(two);
    }
    const prims = infantrySpecs()[1]!.figure('fire', 1).prims;
    const a = renderRig(prims, { w: 48, h: 44, origin: INFANTRY_PIVOT, turns: 3 / 8, seed: 9 });
    const b = renderRig(prims, { w: 48, h: 44, origin: INFANTRY_PIVOT, turns: 3 / 8, seed: 9 });
    expect(hash(a.frame.pixels)).toBe(hash(b.frame.pixels));
  });

  it('matches the committed atlas frames', () => {
    const fresh = infantrySpriteSources();
    expect(fresh).toHaveLength(11);
    for (const s of fresh) expect(atlas.sprites[s.id]!.frames).toHaveLength(s.frames.length);
  });

  it('walks without moonwalking: a planted foot only ever slides backward, and each foot is planted for part of the cycle', () => {
    const n = 6;
    const skel = Array.from({ length: n }, (_, s) => {
      const w = walkLegs(s, n);
      return poseSkeleton(DIMS, { ...STAND_LEGS, legL: w.legL, legR: w.legR, armL: HANG_L, armR: HANG_R });
    });
    const low = (sk: (typeof skel)[number], i: number): number => Math.min(sk.ankle[i]![2], sk.toe[i]![2] + 0.3);
    const grounded = (sk: (typeof skel)[number], i: number): boolean => low(sk, i) < DIMS.ankleZ + 0.15;
    const backSteps = [0, 0];
    for (let s = 0; s < n; s++) {
      const a = skel[s]!;
      const b = skel[(s + 1) % n]!;
      // Something always touches the ground (no float, no sink).
      expect(Math.min(low(a, 0), low(a, 1))).toBeCloseTo(DIMS.ankleZ, 5);
      for (const i of [0, 1]) {
        if (!grounded(a, i) || !grounded(b, i)) continue;
        expect(b.ankle[i]![1], `step ${s} leg ${i}`).toBeLessThan(a.ankle[i]![1] + 1e-9);
        backSteps[i]!++;
      }
    }
    expect(backSteps[0]).toBeGreaterThanOrEqual(2);
    expect(backSteps[1]).toBeGreaterThanOrEqual(2);
  });

  it('applies hand pixel overrides: the south-facing rifleman has painted eyes', () => {
    const sp = infantrySpriteSources().find((s) => s.id === 'shared.rifle_infantry.body')!;
    const stand = sp.frames[4]!;
    const skin = paletteJson.ramps.skin.start;
    expect(stand.pixels[(INFANTRY_PIVOT[1] - 14) * INFANTRY_CANVAS[0] + INFANTRY_PIVOT[0] - 1]).toBe(skin);
    const frame = { w: 4, h: 4, pixels: new Uint8Array(16) };
    expect(applyOverride(frame, [1, 1], { anim: 'stand', at: [0, 0], rows: ['a.', '_a'], key: { a: ['skin', 3] } })).toBe(2);
    expect([...frame.pixels.slice(4, 8)]).toEqual([0, skin + 3, 0, 0]);
    expect(() => applyOverride(frame, [1, 1], { anim: 'stand', at: [5, 5], rows: ['a'], key: { a: ['skin', 3] } })).toThrow();
  });

  it('keeps the rifleman and the rocket trooper apart at 1x: silhouettes differ at every facing', () => {
    const src = infantrySpriteSources();
    const mask = (id: string, f: number): Uint8Array => src.find((s) => s.id === `shared.${id}.body`)!.frames[f]!.pixels.map((p) => (p ? 1 : 0));
    for (let f = 0; f < 8; f++) {
      const a = mask('rifle_infantry', f);
      const b = mask('rocket_infantry', f);
      let diff = 0;
      for (let i = 0; i < a.length; i++) diff += a[i]! ^ b[i]!;
      expect(diff, `facing ${f}`).toBeGreaterThanOrEqual(8);
    }
    // All eleven standing figures are pairwise different at the south facing.
    const keys = new Set(src.map((s) => hash(s.frames[4]!.pixels)));
    expect(keys.size).toBe(11);
  });
});
