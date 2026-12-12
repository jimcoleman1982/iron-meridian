import { describe, expect, it } from 'vitest';
import { structureActive, structureAnim, structureSpriteIds } from '../../src/render/actorLayer';
import { GHOST_BLOCKED, GHOST_OK, ghostCells, hatchPixels, HATCH_STEP } from '../../src/render/placementLayer';
import { bibEdges, smudgeSpriteId } from '../../src/render/smudgeLayer';
import { SMUDGE } from '../../src/sim/map/cells';
import { defaultRules } from '../../src/sim/rules/load';
import { STRUCTURE_STATE, type PlaceResult } from '../../src/sim/systems/structures';

describe('structure anims (card 401)', () => {
  const s = (state: number, progress = 0) => ({ origin: 0, state, progress });

  it('steps the build anim through its 14 frames over the build-up, and sell the same way', () => {
    expect(structureAnim(s(STRUCTURE_STATE.building, 0), 400, 400, true, 18)).toEqual({ anim: 'build', step: 0 });
    expect(structureAnim(s(STRUCTURE_STATE.building, 9), 400, 400, true, 18)).toEqual({ anim: 'build', step: 7 });
    expect(structureAnim(s(STRUCTURE_STATE.building, 17), 400, 400, true, 18)).toEqual({ anim: 'build', step: 13 });
    expect(structureAnim(s(STRUCTURE_STATE.selling, 18), 400, 400, false, 18)).toEqual({ anim: 'sell', step: 13 });
  });

  it('picks idle or active, damaged at or below half health', () => {
    expect(structureAnim(s(STRUCTURE_STATE.idle), 400, 400, false, 18).anim).toBe('idle');
    expect(structureAnim(s(STRUCTURE_STATE.idle), 400, 400, true, 18).anim).toBe('active');
    expect(structureAnim(s(STRUCTURE_STATE.idle), 201, 400, true, 18).anim).toBe('active');
    expect(structureAnim(s(STRUCTURE_STATE.idle), 200, 400, true, 18).anim).toBe('activeDamaged');
    expect(structureAnim(s(STRUCTURE_STATE.idle), 50, 400, false, 18)).toEqual({ anim: 'idleDamaged', step: -1 });
  });

  it('power plants run their active anim; buildings without output stay idle for now', () => {
    const rules = defaultRules();
    expect(structureActive(rules.structureById.power_plant)).toBe(true);
    expect(structureActive(rules.structureById.construction_yard)).toBe(false);
    expect(structureActive(rules.structureById.pillbox)).toBe(false);
  });

  it('looks a sprite up by faction, then shared, then any faction of the def', () => {
    expect(structureSpriteIds('pillbox', 'directorate', ['concord'])).toEqual([
      'directorate.pillbox.body',
      'shared.pillbox.body',
      'concord.pillbox.body',
    ]);
    expect(structureSpriteIds('power_plant', 'concord', ['concord', 'directorate'])).toEqual([
      'concord.power_plant.body',
      'shared.power_plant.body',
      'directorate.power_plant.body',
    ]);
  });
});

describe('placement ghost (card 401)', () => {
  const cell = (x: number, verdict: 'ok' | 'unit') => ({ cell: x, x, y: 0, kind: 'solid' as const, verdict });

  it('colors each cell green when it is ok and the spot is near the base, red otherwise', () => {
    const near: PlaceResult = { ok: false, reason: 'unit', near: true, cells: [cell(0, 'ok'), cell(1, 'unit')] };
    expect(ghostCells(near).map((c) => c.color)).toEqual([GHOST_OK, GHOST_BLOCKED]);
    const far: PlaceResult = { ok: false, reason: 'adjacency', near: false, cells: [cell(0, 'ok'), cell(1, 'ok')] };
    expect(ghostCells(far).map((c) => c.color)).toEqual([GHOST_BLOCKED, GHOST_BLOCKED]);
  });

  it('hatches a cell with diagonal lines and an outline, leaving the rest clear', () => {
    const px = hatchPixels();
    const lit = new Set(px.map(([x, y]) => `${x},${y}`));
    expect(lit.has('0,0')).toBe(true);
    // Inside the outline, a pixel is lit when x + y is a multiple of the step.
    expect(lit.has(`${HATCH_STEP - 1},1`)).toBe(true);
    expect(lit.has(`${HATCH_STEP},1`)).toBe(false);
    expect(lit.has(`${HATCH_STEP},${HATCH_STEP}`)).toBe(true);
    expect(lit.has('5,6')).toBe(false);
    expect(px.length).toBeLessThan(24 * 24 / 2);
  });
});

describe('smudge layer (card 401)', () => {
  it('names the theater crater and scorch tiles by variant, nothing for bibs', () => {
    expect(smudgeSpriteId('temperate', SMUDGE.crater, 5)).toBe('terrain.temperate.crater.1');
    expect(smudgeSpriteId('snow', SMUDGE.scorch, 2)).toBe('terrain.snow.scorch.2');
    expect(smudgeSpriteId('snow', SMUDGE.bib, 0)).toBeNull();
  });

  it('draws a bib rim only where the next cell is not bib', () => {
    const smudge = new Uint8Array(4 * 3);
    smudge[1 * 4 + 1] = SMUDGE.bib;
    smudge[1 * 4 + 2] = SMUDGE.bib;
    const state = { smudge, map: { w: 4, h: 3 } } as Parameters<typeof bibEdges>[0];
    expect(bibEdges(state, 1, 1)).toEqual({ left: true, right: false, top: true, bottom: true });
    expect(bibEdges(state, 2, 1)).toEqual({ left: false, right: true, top: true, bottom: true });
  });
});
