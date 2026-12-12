import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as v from 'valibot';
import { describe, expect, it } from 'vitest';
import { modelReport } from '../../assets/src/models';
import { concordUnits } from '../../assets/src/models/concord';
import structures from '../../src/content/structures.json';
import units from '../../src/content/units.json';
import { AtlasSchema, checkAtlas, resolveFrameIndex } from '../../src/render/atlasData';
import { STRUCT_OVERHANG, cbox, merge, render, rod, structCanvas, unitSprites, vcyl } from '../../tools/render';

const ATLAS_FILE = fileURLToPath(new URL('../../public/assets/atlas.json', import.meta.url));
const atlas = v.parse(AtlasSchema, JSON.parse(readFileSync(ATLAS_FILE, 'utf8')));

/** Atlas lookup rule: a faction design first, then the shared one. */
function bodyFor(id: string, faction: string): string | undefined {
  return [`${faction}.${id}.body`, `shared.${id}.body`].find((s) => atlas.sprites[s]);
}

interface ContentUnit {
  id: string;
  kind: string;
  factions: string[];
  turret?: boolean;
}
interface ContentStructure {
  id: string;
  factions: string[];
  footprint: { w: number; h: number; cells: string[] };
  turretRot?: number;
  wall?: unknown;
}

const vehicles = (units as ContentUnit[]).filter((u) => u.kind !== 'infantry');
const buildings = structures as unknown as ContentStructure[];

describe('model sprites in the committed atlas', () => {
  it('passes the atlas cross checks', () => {
    expect(checkAtlas(atlas)).toEqual([]);
  });

  it('has a body sprite for every vehicle, aircraft and ship for each faction that fields it', () => {
    expect(vehicles).toHaveLength(26);
    for (const u of vehicles) for (const f of u.factions) expect(bodyFor(u.id, f), `${f} ${u.id}`).toBeDefined();
  });

  it('has a 32-facing turret with 32 barrel tips wherever the content flags a turret', () => {
    const turreted = [
      ...vehicles.filter((u) => u.turret).flatMap((u) => u.factions.map((f) => bodyFor(u.id, f)!)),
      ...buildings.filter((s) => s.turretRot).flatMap((s) => s.factions.map((f) => bodyFor(s.id, f)!)),
    ];
    expect(turreted.length).toBeGreaterThanOrEqual(11);
    for (const body of turreted) {
      const t = atlas.sprites[body.replace(/\.body$/, '.turret')];
      expect(t, body).toBeDefined();
      expect(t!.facings).toBe(32);
      expect(t!.barrelTip).toHaveLength(32);
      expect(t!.mountOffset).toBeDefined();
      for (const [x, y] of t!.barrelTip!) {
        expect(x).toBeGreaterThanOrEqual(0);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(x).toBeLessThan(t!.canvas[0]);
        expect(y).toBeLessThan(t!.canvas[1]);
      }
    }
  });

  it('has a body sprite for every structure, sized footprint x 24 plus overhang, with matching occupancy', () => {
    expect(buildings).toHaveLength(44);
    for (const s of buildings) {
      for (const f of s.factions) {
        const id = bodyFor(s.id, f);
        expect(id, `${f} ${s.id}`).toBeDefined();
        const sp = atlas.sprites[id!]!;
        expect(sp.canvas, id).toEqual([s.footprint.w * 24 + STRUCT_OVERHANG.right, s.footprint.h * 24 + STRUCT_OVERHANG.top + STRUCT_OVERHANG.bottom]);
        expect(sp.canvas).toEqual(structCanvas([s.footprint.w, s.footprint.h]));
        expect(sp.footprint).toEqual([s.footprint.w, s.footprint.h]);
        expect(sp.pivot).toEqual([0, STRUCT_OVERHANG.top]);
        if (!s.wall) expect(sp.occupancy).toEqual(s.footprint.cells.map((r) => r.replace(/X/g, 'x').replace(/o/g, '.')));
      }
    }
  });

  it('gives buildings idle, damaged, build-up (12 to 16), sell and rubble, and walls 16 masks plus damaged', () => {
    for (const s of buildings) {
      for (const f of s.factions) {
        const sp = atlas.sprites[bodyFor(s.id, f)!]!;
        if (s.wall) {
          expect(Object.keys(sp.anims).sort()).toEqual(['damaged', 'idle']);
          expect(resolveFrameIndex(sp, 'idle', 0, 15)).toBe(15);
          expect(resolveFrameIndex(sp, 'damaged', 0, 5)).toBe(21);
          continue;
        }
        for (const a of ['idle', 'idleDamaged', 'build', 'sell', 'rubble']) expect(sp.anims[a], `${s.id} ${a}`).toBeDefined();
        const build = sp.anims.build!;
        expect('frames' in build && build.frames.length >= 12 && build.frames.length <= 16).toBe(true);
        if (sp.anims.active) expect(sp.anims.activeDamaged).toBeDefined();
      }
    }
  });

  it('every rotating defense turret has a damaged set', () => {
    for (const s of buildings.filter((b) => b.turretRot)) {
      for (const f of s.factions) {
        const t = atlas.sprites[bodyFor(s.id, f)!.replace(/\.body$/, '.turret')]!;
        expect(resolveFrameIndex(t, 'damaged', 31, 0)).toBe(63);
      }
    }
  });

  it('renders every model inside its canvas', () => {
    expect(modelReport().clipped).toEqual({});
  }, 60_000);
});

describe('rasterizer', () => {
  const model = merge(cbox(0, 0, 8, 12, 0, 4, { ramp: 'steel', lo: 2, hi: 13 }), vcyl(0, 0, 4, 6, 2.5, { ramp: 'house', lo: 2, hi: 14 }), rod([0, 2, 5], [0, 9, 5], 1, { ramp: 'steel', lo: 1, hi: 8 }));
  const hash = (u: Uint8Array): string => createHash('sha256').update(u).digest('hex');

  it('is deterministic: two renders hash equal', () => {
    for (const turns of [0, 0.1, 0.37]) {
      const a = render(model, { w: 32, h: 32, origin: [16, 17], turns, seed: 42 });
      const b = render(model, { w: 32, h: 32, origin: [16, 17], turns, seed: 42 });
      expect(hash(a.frame.pixels)).toBe(hash(b.frame.pixels));
      expect(hash(a.frame.shadow!.pixels)).toBe(hash(b.frame.shadow!.pixels));
    }
    const spec = concordUnits[0]!;
    const one = unitSprites(spec).sprites.map((s) => s.frames.map((f) => hash(f.pixels)).join());
    const two = unitSprites(spec).sprites.map((s) => s.frames.map((f) => hash(f.pixels)).join());
    expect(one).toEqual(two);
  });

  it('writes only palette indices: the remap band for house parts, material ramps elsewhere, and a down-right shadow', () => {
    const r = render(model, { w: 32, h: 32, origin: [16, 17], seed: 1 });
    const used = new Set(r.frame.pixels);
    expect([...used].some((i) => i >= 16 && i < 32)).toBe(true);
    expect([...used].every((i) => i === 0 || i >= 16)).toBe(true);
    // Shadow mass sits right of and below the body mass.
    let bx = 0;
    let by = 0;
    let bn = 0;
    let sx = 0;
    let sy = 0;
    let sn = 0;
    r.frame.pixels.forEach((p, i) => {
      if (p) {
        bx += i % 32;
        by += Math.floor(i / 32);
        bn++;
      }
      if (r.frame.shadow!.pixels[i]) {
        sx += i % 32;
        sy += Math.floor(i / 32);
        sn++;
      }
    });
    expect(sx / sn).toBeGreaterThan(bx / bn);
    expect(sy / sn).toBeGreaterThan(by / bn);
  });

  it('rotates clockwise from north: facing 8 of 32 points the barrel east', () => {
    const tip: [number, number, number] = [0, 9, 5];
    const north = render(model, { w: 32, h: 32, origin: [16, 17], seed: 1 }).project(tip);
    const east = render(model, { w: 32, h: 32, origin: [16, 17], turns: 0.25, seed: 1 }).project(tip);
    expect(north[1]).toBeLessThan(17);
    expect(east[0]).toBeGreaterThan(16 + 7);
  });
});
