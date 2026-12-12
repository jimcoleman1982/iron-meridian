/**
 * Every rendered model sprite (card 602), registered in `allSprites()`.
 *
 * Sprite ids follow `<faction|shared>.<contentId>.<part>`: a unit or
 * structure fielded by one faction uses that faction; units both factions
 * share use `shared` (one model, house remap); structures both factions
 * build get a Concord and a Directorate design; walls, barrels and mines
 * that both sides use are `shared`. Lookup at runtime:
 * `sprites[`${faction}.${id}.body`] ?? sprites[`shared.${id}.body`]`.
 *
 * Rendering takes a few seconds, so the result is computed once per process.
 */
import structuresJson from '../../../src/content/structures.json';
import { assignSheets, structureSprites, unitSprites, wallSprites, type RenderedSet, type UnitSpec } from '../../../tools/render';
import type { SpriteSource } from '../../../tools/pack';
import { concordStructures, concordUnits } from './concord';
import { directorateStructures, directorateUnits } from './directorate';
import { rubble, sharedProps, sharedUnits, sharedWalls, type StructModel } from './shared';

interface ContentStructure {
  id: string;
  factions: string[];
  footprint: { w: number; h: number; cells: string[] };
  fakeOf?: string;
  wall?: unknown;
}

const STRUCTURES = structuresJson as unknown as ContentStructure[];

export interface ModelReport {
  /** Worst body clipping per sprite id (pixels past the canvas edge). */
  clipped: Record<string, number>;
  shadowClipped: Record<string, number>;
}

let cache: { sprites: SpriteSource[]; report: ModelReport } | null = null;

function collect(sets: RenderedSet[], into: SpriteSource[], report: ModelReport): SpriteSource[] {
  const out: SpriteSource[] = [];
  for (const s of sets) {
    for (const sp of s.sprites) {
      if (s.clipped > 0) report.clipped[sp.id] = s.clipped;
      if (s.shadowClipped > 0) report.shadowClipped[sp.id] = s.shadowClipped;
      out.push(sp);
      into.push(sp);
    }
  }
  return out;
}

const FACTION_STRUCTURES: Record<string, Record<string, StructModel>> = {
  concord: concordStructures,
  directorate: directorateStructures,
};

function build(): { sprites: SpriteSource[]; report: ModelReport } {
  const report: ModelReport = { clipped: {}, shadowClipped: {} };
  const all: SpriteSource[] = [];

  const units: UnitSpec[] = [...concordUnits, ...directorateUnits, ...sharedUnits];
  const ground = collect(
    units.filter((u) => u.sheet === 'units').map(unitSprites),
    all,
    report,
  );
  assignSheets(ground, 'units');
  const air = collect(
    units.filter((u) => u.sheet === 'air').map(unitSprites),
    all,
    report,
  );
  assignSheets(air, 'air');

  const structSets: RenderedSet[] = [];
  for (const s of STRUCTURES) {
    if (s.wall) continue;
    const factionModels = s.factions.map((f) => [f, FACTION_STRUCTURES[f]?.[s.fakeOf ?? s.id]] as const);
    for (const [faction, model] of factionModels) {
      if (!model) continue;
      structSets.push(
        structureSprites({
          id: `${faction}.${s.id}`,
          sheet: 'structs',
          footprint: [s.footprint.w, s.footprint.h],
          occupancy: s.footprint.cells.map((row) => row.replace(/X/g, 'x').replace(/o/g, '.')),
          model: model.model,
          active: model.active,
          activeFps: model.activeFps,
          rubble: rubble(s.footprint.w, s.footprint.h, `${faction}.${s.id}`, model.rubble),
          turret: model.turret,
        }),
      );
    }
  }
  for (const p of sharedProps) {
    structSets.push(
      structureSprites({
        id: p.id,
        sheet: 'structs',
        footprint: [1, 1],
        occupancy: ['x'],
        model: () => p.model,
        active: false,
        rubble: rubble(1, 1, p.id, []),
      }),
    );
  }
  const structs = collect(structSets, all, report);
  assignSheets(structs, 'structs');

  const walls = collect(
    sharedWalls.map((w) => wallSprites({ id: w.id, sheet: 'walls', piece: w.piece })),
    all,
    report,
  );
  assignSheets(walls, 'walls');
  return { sprites: all, report };
}

/** All model sprites, rendered once per process. */
export function modelSprites(): SpriteSource[] {
  cache ??= build();
  return cache.sprites;
}

/** Clipping found while rendering (empty when every canvas is big enough). */
export function modelReport(): ModelReport {
  cache ??= build();
  return cache.report;
}
