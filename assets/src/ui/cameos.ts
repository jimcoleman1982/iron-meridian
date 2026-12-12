/**
 * Sidebar cameos (card 606, research/06 section 2.1): 64 x 48, one per
 * buildable unit and structure per faction, id `cameo.<faction>.<contentId>`,
 * sheet group `cameos`, one frame, anim `idle`, pivot [0, 0].
 *
 * Buildable means `techLevel >= 0` in the content (research: -1 is not
 * buildable), for each faction the content lists. Fakes show their real
 * structure with a small "FAKE" mark; walls show a short L-shaped run.
 *
 * House color: units keep the remap band, so the `cameos` sheet is
 * remappable; draw cameos through the player's ramp like unit sprites.
 * Backdrop, frame and label strip use fixed faction colors.
 */
import structuresJson from '../../../src/content/structures.json';
import unitsJson from '../../../src/content/units.json';
import type { SpriteSource } from '../../../tools/pack';
import { frameCameo, modelCameo, type CameoFaction } from '../../../tools/cameos';
import { merge, seedOf, translate, type Model, type UnitSpec } from '../../../tools/render';
import { C, IndexedCanvas, outline, over, toFrame } from '../../../tools/ui-sprites';
import { concordStructures, concordUnits } from '../models/concord';
import { directorateStructures, directorateUnits } from '../models/directorate';
import { infantrySpriteSources } from '../models/infantry';
import { sharedUnits, sharedWalls, type StructModel } from '../models/shared';
import { drawText } from './font';

export const CAMEO_SHEET = 'cameos';
export const CAMEO_FACTIONS = ['concord', 'directorate'] as const;

interface ContentItem {
  id: string;
  factions: string[];
  techLevel: number;
  kind?: string;
  fakeOf?: string;
  wall?: unknown;
  footprint?: { w: number; h: number };
}

const UNITS = unitsJson as unknown as ContentItem[];
const STRUCTURES = structuresJson as unknown as ContentItem[];

export interface CameoEntry {
  faction: CameoFaction;
  id: string;
  kind: 'unit' | 'structure';
}

/** Every buildable item per faction, units then structures, in content order. */
export function buildableItems(): CameoEntry[] {
  const out: CameoEntry[] = [];
  for (const faction of CAMEO_FACTIONS) {
    for (const s of STRUCTURES) if (s.techLevel >= 0 && s.factions.includes(faction)) out.push({ faction, id: s.id, kind: 'structure' });
    for (const u of UNITS) if (u.techLevel >= 0 && u.factions.includes(faction)) out.push({ faction, id: u.id, kind: 'unit' });
  }
  return out;
}

const UNIT_SPECS = new Map<string, UnitSpec>([...concordUnits, ...directorateUnits, ...sharedUnits].map((u) => [u.id, u]));
const FACTION_STRUCTURES: Record<CameoFaction, Record<string, StructModel>> = { concord: concordStructures, directorate: directorateStructures };
const WALLS = new Map(sharedWalls.map((w) => [w.id, w]));

/** Clockwise turn for every model cameo: the south-west facing. */
export const CAMEO_TURNS = 0.625;
/**
 * Tilt for the three-quarter look. Negative tips the roof away from the
 * viewer, so the south and west sides show more than in game view.
 */
export const CAMEO_TILT = { unit: -0.55, structure: -0.5 } as const;
/** Structures turn only a little, so their footprints stay square to the frame. */
export const STRUCTURE_TURNS = -0.06;

function unitModel(spec: UnitSpec): Model {
  return merge(spec.body(0), spec.turret?.model);
}

function structureModel(m: StructModel, fw: number, fh: number): Model {
  const turret = m.turret ? translate(m.turret.model, [m.turret.center[0], -m.turret.center[1], 0]) : null;
  // Plan space has its origin at the footprint's north-west corner, y south; center it.
  return translate(merge(m.model('idle', 0), turret), [-fw * 12, fh * 12, 0]);
}

function wallModel(piece: (mask: number) => Model): Model {
  // An L: three cells east to west, then one south (masks N 1, E 2, S 4, W 8).
  const cells: [number, number, number][] = [
    [0, 0, 2],
    [1, 0, 10],
    [2, 0, 12],
    [2, 1, 1],
  ];
  return translate(merge(...cells.map(([x, y, m]) => translate(piece(m), [x * 24, -y * 24, 0]))), [-36, 24, 0]);
}

function fakeMark(c: IndexedCanvas): void {
  const ink = new IndexedCanvas(c.w, c.h);
  drawText(ink, 'm5x7', 4, 10, 'FAKE', C.yellow);
  over(c, outline(ink, C.black, true));
}

function cameo(e: CameoEntry): IndexedCanvas {
  const seed = seedOf(`cameo.${e.faction}.${e.id}`);
  if (e.kind === 'unit') {
    const inf = infantrySpriteSources().find((s) => s.id === `shared.${e.id}.body`);
    if (inf) {
      const stand = inf.anims.stand;
      if (!stand || !('start' in stand)) throw new Error(`${inf.id}: no stand anim`);
      // Facing 5 of 8 is south-west.
      return frameCameo(inf.frames[stand.start + 5 * stand.length]!, e.faction, seed, 2);
    }
    const spec = UNIT_SPECS.get(`${e.faction}.${e.id}`) ?? UNIT_SPECS.get(`shared.${e.id}`);
    if (!spec) throw new Error(`cameo: no model for unit ${e.faction}.${e.id}`);
    return modelCameo(unitModel(spec), { faction: e.faction, seed, turns: CAMEO_TURNS, tilt: CAMEO_TILT.unit, maxScale: 2.6 });
  }
  const s = STRUCTURES.find((x) => x.id === e.id)!;
  if (s.wall) {
    const w = WALLS.get(`${e.faction}.${e.id}`) ?? WALLS.get(`shared.${e.id}`);
    if (!w) throw new Error(`cameo: no wall model for ${e.id}`);
    return modelCameo(wallModel(w.piece), { faction: e.faction, seed, turns: STRUCTURE_TURNS, tilt: CAMEO_TILT.structure, maxScale: 1.25 });
  }
  const model = FACTION_STRUCTURES[e.faction][s.fakeOf ?? s.id];
  if (!model) throw new Error(`cameo: no model for structure ${e.faction}.${e.id}`);
  const c = modelCameo(structureModel(model, s.footprint!.w, s.footprint!.h), { faction: e.faction, seed, turns: STRUCTURE_TURNS, tilt: CAMEO_TILT.structure, maxScale: 1.25 });
  if (s.fakeOf) fakeMark(c);
  return c;
}

let cache: SpriteSource[] | null = null;

export function cameoSprites(): SpriteSource[] {
  cache ??= buildableItems().map((e) => ({
    id: `cameo.${e.faction}.${e.id}`,
    sheet: CAMEO_SHEET,
    canvas: [64, 48],
    pivot: [0, 0],
    anims: { idle: { start: 0, length: 1, fps: 0 } },
    frames: [toFrame(cameo(e))],
  }));
  return cache;
}
