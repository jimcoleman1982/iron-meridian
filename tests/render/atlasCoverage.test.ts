/**
 * Card 607: every def in the content resolves to an atlas sprite through
 * the renderer's own lookup with its fallbacks, and every effect, HUD and
 * shroud id the renderer names exists with the anims it plays. Headless:
 * reads the committed atlas.json and the bundled content.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { FX_SPECS } from '../../assets/src/effects/fx';
import { PROJECTILE_FALLBACKS as ART_FALLBACKS } from '../../assets/src/effects/projectiles';
import { BRACKET_LEGS as ART_LEGS } from '../../assets/src/ui/hud';
import { animLength, type AtlasDoc } from '../../src/render/atlasData';
import { BRACKET_LEGS } from '../../src/render/selectionLayer';
import {
  EFFECT_IDS,
  firstKnown,
  impactFx,
  muzzleType,
  partSpriteIds,
  PROJECTILE_FALLBACKS,
  projectileSpriteId,
  wallSpriteIds,
  type Surface,
} from '../../src/render/spriteLookup';
import { defaultRules } from '../../src/sim/rules/load';

const atlas = JSON.parse(readFileSync(fileURLToPath(new URL('../../public/assets/atlas.json', import.meta.url)), 'utf8')) as AtlasDoc;
const has = (id: string): boolean => atlas.sprites[id] !== undefined;
const rules = defaultRules();

describe('every content def resolves to a sprite (card 607)', () => {
  it('units: a body for every faction that builds them, a turret when turreted, with the anims the renderer plays', () => {
    for (const u of rules.units) {
      for (const faction of ['concord', 'directorate']) {
        const body = firstKnown(has, partSpriteIds(u.id, 'body', faction, u.factions));
        expect(body, `${u.id} body for ${faction}`).not.toBeNull();
        const sp = atlas.sprites[body!]!;
        expect(sp.shadow ?? (has(`${body}.shadow`) ? 'yes' : undefined), `${u.id} shadow`).toBeDefined();
        if (u.kind === 'infantry') {
          expect(sp.facings).toBe(8);
          for (const [anim, n] of [['stand', 1], ['walk', 6], ['fire', 4], ['idle', 6], ['dieShot', 8], ['dieBlast', 8]] as const) {
            expect(animLength(sp, anim), `${u.id} ${anim}`).toBe(n);
          }
        } else {
          expect(sp.facings, u.id).toBe(32);
          expect(animLength(sp, 'idle'), u.id).toBeGreaterThan(0);
        }
        if (u.turret) {
          const turret = firstKnown(has, partSpriteIds(u.id, 'turret', faction, u.factions));
          expect(turret, `${u.id} turret`).not.toBeNull();
          expect(atlas.sprites[turret!]!.mountOffset, `${u.id} mountOffset`).toBeDefined();
          expect(atlas.sprites[turret!]!.barrelTip, `${u.id} barrelTip`).toHaveLength(32);
        }
      }
    }
  });

  it('structures: a body per faction with build and rubble; walls by type with 16 masks undamaged and damaged', () => {
    for (const s of rules.structures) {
      if (s.wall) {
        const id = firstKnown(has, wallSpriteIds(s.id));
        expect(id, `wall ${s.id}`).not.toBeNull();
        expect(animLength(atlas.sprites[id!]!, 'idle')).toBe(16);
        expect(animLength(atlas.sprites[id!]!, 'damaged')).toBe(16);
        continue;
      }
      for (const faction of ['concord', 'directorate']) {
        const id = firstKnown(has, partSpriteIds(s.id, 'body', faction, s.factions));
        expect(id, `${s.id} for ${faction}`).not.toBeNull();
        const sp = atlas.sprites[id!]!;
        for (const anim of ['idle', 'idleDamaged', 'build', 'sell', 'rubble']) expect(animLength(sp, anim), `${s.id} ${anim}`).toBeGreaterThan(0);
        expect(sp.footprint, s.id).toEqual([s.footprint.w, s.footprint.h]);
      }
    }
  });

  it('projectiles: a flight sprite for each, or a named fallback (the same list as the art)', () => {
    expect([...PROJECTILE_FALLBACKS].sort()).toEqual(Object.keys(ART_FALLBACKS).sort());
    for (const p of rules.projectiles) {
      const id = projectileSpriteId(p.id, p.invisible === true);
      if (id === null) expect(PROJECTILE_FALLBACKS.includes(p.id) || p.invisible, p.id).toBeTruthy();
      else expect(has(id), id).toBe(true);
    }
  });

  it('weapons: every muzzle flash and impact effect they can show exists', () => {
    for (const w of rules.weapons) {
      const m = muzzleType(w.projectile, w.warhead);
      if (m) expect(has(`fx.muzzle_${m}`), w.id).toBe(true);
      for (const surface of ['dirt', 'water', 'armor'] as Surface[]) {
        const fx = impactFx(w.projectile, w.warhead, w.damage, surface);
        if (fx) expect(has(fx), `${w.id} on ${surface}: ${fx}`).toBe(true);
      }
    }
  });
});

describe('every effect, HUD and shroud id the renderer names exists', () => {
  it('effects match the card 605 specs', () => {
    const specs = new Map(FX_SPECS.map((s) => [s.id, s]));
    for (const id of EFFECT_IDS) {
      expect(has(id), id).toBe(true);
      const spec = specs.get(id);
      if (spec) expect(animLength(atlas.sprites[id]!, 'idle'), id).toBe(spec.frames);
    }
    for (const m of ['small', 'cannon', 'rocket']) expect(atlas.sprites[`fx.muzzle_${m}`]!.facings).toBe(8);
  });

  it('HUD pieces carry the anims the selection layer draws', () => {
    expect(BRACKET_LEGS).toEqual(ART_LEGS);
    for (const [cls, leg] of Object.entries(BRACKET_LEGS)) {
      const sp = atlas.sprites[`ui.bracket_${cls}`]!;
      expect(sp.canvas).toEqual([leg, leg]);
      for (const a of ['nw', 'ne', 'sw', 'se']) expect(animLength(sp, a)).toBe(1);
    }
    for (const a of ['left', 'mid', 'right']) expect(animLength(atlas.sprites['ui.health_frame']!, a)).toBe(1);
    for (const a of ['green', 'yellow', 'red']) expect(animLength(atlas.sprites['ui.health_fill']!, a)).toBe(1);
    for (let d = 0; d <= 9; d++) expect(animLength(atlas.sprites['ui.group_digit']!, `d${d}`)).toBe(1);
    for (const a of ['empty', 'ammo', 'ore', 'gems', 'cargo', 'cargo_special']) expect(animLength(atlas.sprites['ui.pip']!, a)).toBe(1);
    expect(has('ui.placement_ok') && has('ui.placement_blocked')).toBe(true);
  });
});
