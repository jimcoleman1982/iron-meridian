/**
 * The Atlantic Concord (card 602). Shape language from research/11 section
 * 2.2: low angular hulls, single long barrels, sloped glacis plates,
 * blue-grey panels with off-white and brass accents; clean concrete,
 * flat-roofed buildings with radomes. All designs are original.
 *
 * Model space for units: x east, y forward (north at facing 0), z up, in
 * logical pixels. Structures use the plan-space helpers `P` (y south from
 * the footprint's north-west corner).
 */
import { cbox, cylinder, dome, merge, prism, rod, tiltX, turnZ, vcyl, type Model, type TurretSpec, type UnitSpec } from '../../../tools/render';
import { blinkers, glow, HAZARD, M, octagon, P, rotor, shipHull, tracks, wheels, type StructModel } from './shared';

// ---------------------------------------------------------------- vehicles

/** Angular Concord turret: pointed hexagonal plate, house colored, one long barrel. */
function angularTurret(r: number, z0: number, h: number, barrel: number, width: number, extra?: Model): TurretSpec {
  const top = z0 + h;
  const bz = z0 + h * 0.55;
  const model = merge(
    prism(
      [
        [-r, -r * 0.9],
        [r, -r * 0.9],
        [r * 1.1, r * 0.2],
        [r * 0.45, r * 1.05],
        [-r * 0.45, r * 1.05],
        [-r * 1.1, r * 0.2],
      ],
      z0,
      top,
      M.house,
      0.78,
    ),
    cbox(0, r * 1.05, r * 0.7, 1.4, z0 + 0.4, top - 0.4, M.cHullDark),
    cbox(-r * 0.35, -r * 0.3, r * 0.6, r * 0.6, top, top + 0.6, M.offWhite),
    rod([0, r * 1.1, bz], [0, barrel, bz], width, M.gun),
    rod([0, barrel - 1.2, bz], [0, barrel + 0.3, bz], width, M.brass),
    extra,
  );
  return { model, ringZ: z0, tip: [0, barrel + 0.8, bz] };
}

/** Low angular tracked hull: tracks show on both sides, long sloped glacis. */
function lowHull(len: number, gap: number, tw: number, th: number, hullW: number, z1: number, glacis: number): Model {
  return merge(
    tracks(len, gap, tw, th),
    cbox(0, 0, hullW, len - 1, 1.5, z1, M.cHull, { n: glacis, s: 1, e: 0.8, w: 0.8 }),
    cbox(0, -len / 2 + 2.2, hullW - 3, 2, z1, z1 + 0.5, M.cHullDark),
  );
}

const lightTank: UnitSpec = {
  id: 'concord.light_tank',
  sheet: 'units',
  canvas: [32, 32],
  pivot: [16, 17],
  facings: 32,
  body: () => lowHull(16, 4.5, 3, 3, 7.5, 4.5, 3.5),
  turret: angularTurret(3, 4.5, 2.2, 10, 1),
};

const mediumTank: UnitSpec = {
  id: 'concord.medium_tank',
  sheet: 'units',
  canvas: [40, 40],
  pivot: [20, 21],
  facings: 32,
  body: () => merge(lowHull(19, 5.5, 3.5, 3.5, 9.5, 5.5, 4.5), cbox(-3, -7.5, 2, 1.5, 5.5, 6.5, M.brass), cbox(3, -7.5, 2, 1.5, 5.5, 6.5, M.brass)),
  turret: angularTurret(4.2, 5.5, 3, 15, 2),
};

const artillery: UnitSpec = {
  id: 'concord.artillery',
  sheet: 'units',
  canvas: [44, 44],
  pivot: [22, 24],
  facings: 32,
  body: () =>
    merge(
      tracks(17, 5, 3, 3, -1),
      cbox(0, 4, 8, 7, 1.5, 5.5, M.cHull, { n: 3, e: 0.6, w: 0.6 }),
      cbox(0, -4.5, 9, 9, 1.5, 3.8, M.cHullDark),
      cbox(0, -3.5, 5, 5, 3.8, 6.2, M.house, { n: 1 }),
      rod([0, -3, 6], [0, 17, 8.6], 2, M.gun),
      rod([0, 15.5, 8.4], [0, 17.5, 8.7], 2, M.brass),
      cbox(0, -10, 7, 1.4, 0.4, 2.6, M.cHullDark, { s: 0.8 }),
      cbox(2.4, 4.5, 2, 2, 5.5, 6.3, M.offWhite),
    ),
};

const ranger: UnitSpec = {
  id: 'concord.ranger',
  sheet: 'units',
  canvas: [28, 28],
  pivot: [14, 15],
  facings: 32,
  body: () =>
    merge(
      wheels(
        [
          [-3.9, 5.5],
          [3.9, 5.5],
          [-3.9, -3.5],
          [3.9, -3.5],
        ],
        1.6,
        1.6,
      ),
      cbox(0, 1.2, 6.4, 13.5, 1.4, 3.8, M.cHull, { n: 3.2, s: 1, e: 0.6, w: 0.6 }),
      cbox(0, 4.6, 5.2, 1, 3.8, 4.8, M.glass),
      cbox(0, -4.6, 5, 1.8, 3.8, 4.4, M.offWhite),
    ),
  turret: {
    model: merge(vcyl(0, 0, 3.8, 5.2, 1.9, M.house, 1.5, 8), rod([0, 1.4, 4.6], [0, 6.5, 4.6], 1, M.gun)),
    ringZ: 3.8,
    tip: [0, 7, 4.6],
  },
};

const apc: UnitSpec = {
  id: 'concord.apc',
  sheet: 'units',
  canvas: [32, 32],
  pivot: [16, 17],
  facings: 32,
  body: () =>
    merge(
      tracks(17, 5, 3, 3),
      cbox(0, 0, 9, 16.5, 1.5, 7, M.cHull, { n: 4.5, s: 0.4, e: 1, w: 1 }),
      cbox(0, -3, 5.5, 7, 7, 7.5, M.house),
      vcyl(-1.8, 1.8, 7, 8.4, 1.4, M.cHullDark, 1.2, 8),
      rod([-1.8, 2.8, 7.9], [-1.8, 6, 7.9], 1, M.gun),
      cbox(0, -8.4, 5, 0.6, 2, 6, M.offWhite),
    ),
};

const radarJammer: UnitSpec = {
  id: 'concord.radar_jammer',
  sheet: 'units',
  canvas: [32, 32],
  pivot: [16, 18],
  facings: 32,
  body: () =>
    merge(
      tracks(17, 5, 3, 3),
      cbox(0, 0, 9, 16.5, 1.5, 5.5, M.cHull, { n: 3.5, s: 0.5, e: 0.8, w: 0.8 }),
      cbox(0, -3, 7, 7, 5.5, 8, M.house, { n: 0.5, s: 0.5 }),
      rod([0, -3, 8], [0, -3, 10.5], 1, M.gun),
      tiltX(cbox(0, -3, 9, 0.8, 10, 15, M.offWhite), -0.55, -3, 10),
      rod([3, 2, 5.5], [3, 2, 11], 1, M.brass),
      rod([-3, 2, 5.5], [-3, 2, 9], 1, M.brass),
    ),
};

const mobileGap: UnitSpec = {
  id: 'concord.mobile_gap',
  sheet: 'units',
  canvas: [32, 32],
  pivot: [16, 17],
  facings: 32,
  body: () =>
    merge(
      wheels(
        [
          [-4, 5],
          [4, 5],
          [-4, -2.5],
          [4, -2.5],
          [-4, -5.8],
          [4, -5.8],
        ],
        1.8,
        1.8,
      ),
      cbox(0, 0, 8, 17, 1.6, 3.6, M.cHullDark),
      cbox(0, 5.5, 8, 5, 3.6, 7, M.cHull, { n: 2 }),
      cbox(0, 7.6, 6.4, 0.8, 4.8, 6.2, M.glass),
      cbox(0, -3, 7.6, 8, 3.6, 6, M.house, { n: 0.4, s: 0.4 }),
      dome(0, -3, 6, 3.2, M.offWhite, 0.85),
      rod([0, -3, 8.7], [0, -3, 10.5], 1, M.brass),
    ),
};

// ---------------------------------------------------------------- aircraft

function gunship(step: number): Model {
  return merge(
    cbox(0, 2, 4.2, 12, 1, 5, M.cHull, { n: 3, s: 1, e: 0.8, w: 0.8 }),
    cbox(0, 6.5, 3, 3.4, 3.2, 5.4, M.glass, { n: 1.6 }),
    cbox(0, 0, 2, 6, 5, 5.4, M.house),
    cbox(0, -8, 1.6, 10, 2.5, 3.9, M.cHull),
    cbox(0, -13.5, 0.8, 2.6, 2.6, 7, M.house, { n: 1 }),
    cbox(0, -13, 5, 1.4, 3, 3.6, M.cHullDark),
    cbox(0, 0.5, 11, 2.4, 2.4, 3.1, M.cHullDark, { n: 0.6 }),
    cylinder([-5.3, -1.5, 2.2], [-5.3, 3, 2.2], 0.9, 0.7, M.house, 6),
    cylinder([5.3, -1.5, 2.2], [5.3, 3, 2.2], 0.9, 0.7, M.house, 6),
    rod([0, 8, 1.3], [0, 10, 1.3], 1, M.gun),
    rotor(0, 6.5, 10.5, 2, step * 0.125 + 0.06, step),
  );
}

const attackHeli: UnitSpec = {
  id: 'concord.attack_heli_west',
  sheet: 'air',
  canvas: [48, 48],
  pivot: [23, 22],
  facings: 32,
  body: gunship,
  steps: 2,
  shadowShift: [5, 8],
};

// ---------------------------------------------------------------- ships

const destroyer: UnitSpec = {
  id: 'concord.destroyer',
  sheet: 'units',
  canvas: [48, 48],
  pivot: [24, 24],
  facings: 32,
  body: () =>
    merge(
      shipHull(8.5, -18, 18, 8, -1, 3, M.cHull),
      vcyl(0, 0, 3, 3.4, 2.6, M.cHullDark, 2.6, 10),
      cbox(0, 6.5, 6, 6, 3, 6.5, M.offWhite, { n: 1.5 }),
      cbox(0, 7.5, 4.5, 2.5, 6.5, 8.5, M.cHull, { n: 0.6 }),
      cbox(0, 8.8, 4, 0.5, 7, 8, M.glass),
      rod([0, 6, 8.5], [0, 6, 14], 1, M.gun),
      rod([-1.5, 6, 12.5], [1.5, 6, 12.5], 1, M.gun),
      cbox(0, -8, 5.5, 8, 3, 6, M.offWhite, { n: 0.5, s: 0.5 }),
      vcyl(0, -8, 6, 9, 1.4, M.house, 1.2, 8),
      cbox(0, -15, 4, 2.5, 3, 4.5, M.cHullDark),
      rod([-2, -16.5, 3.5], [2, -16.5, 3.5], 1, M.brass),
    ),
  turret: {
    model: merge(
      cbox(0, 0, 4, 4, 3.4, 5.2, M.house, { n: 0.8, s: 0.4 }),
      cylinder([-1, -1, 5.4], [-1, 3.5, 6], 0.7, 0.7, M.offWhite, 6),
      cylinder([1, -1, 5.4], [1, 3.5, 6], 0.7, 0.7, M.offWhite, 6),
    ),
    ringZ: 3.4,
    tip: [0, 4.2, 6],
  },
};

const cruiser: UnitSpec = {
  id: 'concord.cruiser',
  sheet: 'units',
  canvas: [60, 60],
  pivot: [30, 30],
  facings: 32,
  body: () =>
    merge(
      shipHull(12, -24, 24, 10, -1, 3.5, M.cHull),
      vcyl(0, 0, 3.5, 4, 3.4, M.cHullDark, 3.4, 12),
      cbox(0, 10, 8, 8, 3.5, 7.5, M.offWhite, { n: 2 }),
      cbox(0, 11, 6, 4, 7.5, 10, M.cHull, { n: 1 }),
      cbox(0, 12.6, 5, 0.6, 8, 9.2, M.glass),
      rod([0, 10, 10], [0, 10, 17], 1, M.gun),
      rod([-2, 10, 15], [2, 10, 15], 1, M.gun),
      cbox(0, -9, 7, 9, 3.5, 7, M.offWhite, { n: 0.6, s: 0.6 }),
      vcyl(-1.6, -8, 7, 10.5, 1.4, M.house, 1.2, 8),
      vcyl(1.6, -8, 7, 10.5, 1.4, M.house, 1.2, 8),
      cbox(0, -18, 6, 6, 3.5, 5.5, M.cHullDark, { n: 1, s: 1 }),
      rod([0, -18, 5.5], [0, -14, 6.5], 2, M.gun),
      cbox(0, 18.5, 4, 3, 3.5, 4.3, M.cHullDark),
    ),
  turret: {
    model: merge(
      cbox(0, 0, 6, 7, 4, 6.6, M.house, { n: 2.2, s: 0.6, e: 0.6, w: 0.6 }),
      rod([-1.3, 3, 5.3], [-1.3, 12, 5.3], 2, M.gun),
      rod([1.3, 3, 5.3], [1.3, 12, 5.3], 2, M.gun),
      cbox(-1.2, -1.5, 2, 2, 6.6, 7.1, M.offWhite),
    ),
    ringZ: 4,
    tip: [0, 12.6, 5.3],
  },
};

const gunboat: UnitSpec = {
  id: 'concord.gunboat',
  sheet: 'units',
  canvas: [36, 36],
  pivot: [18, 18],
  facings: 32,
  body: () =>
    merge(
      shipHull(7, -13, 13, 6, -1, 2.4, M.cHull),
      vcyl(0, 0, 2.4, 2.8, 2.2, M.cHullDark, 2.2, 10),
      cbox(0, -6, 4.6, 6, 2.4, 5.4, M.offWhite, { n: 1 }),
      cbox(0, -3.2, 3.6, 0.5, 3.5, 4.6, M.glass),
      rod([0, -6, 5.4], [0, -6, 9], 1, M.gun),
      cbox(0, -11, 3, 1.6, 2.4, 3.4, M.house),
    ),
  turret: {
    model: merge(vcyl(0, 0, 2.8, 4.2, 1.9, M.house, 1.5, 8), rod([0, 1.4, 3.6], [0, 7, 3.6], 1, M.gun), rod([0, 6, 3.6], [0, 7, 3.6], 1, M.brass)),
    ringZ: 2.8,
    tip: [0, 7.5, 3.6],
  },
};

export const concordUnits: UnitSpec[] = [lightTank, mediumTank, artillery, ranger, apc, radarJammer, mobileGap, attackHeli, destroyer, cruiser, gunboat];

// ---------------------------------------------------------------- structure kit

/** Flat-roofed concrete block with a parapet, a blue-grey panel band and windows on the south face. */
function block(x: number, y: number, w: number, d: number, h: number, windows = true): Model {
  return merge(
    P.box(x, y, w, d, 0, h, M.concrete),
    P.box(x + 1.5, y + 1.5, w - 3, d - 3, h, 0.4, M.cPanel),
    P.box(x + 1, y + d, w - 2, 0.6, h * 0.35, h * 0.4, M.cPanel),
    windows && P.box(x + 3, y + d + 0.6, w - 6, 0.4, h * 0.45, h * 0.15 + 0.6, M.glass),
  );
}

function radome(cx: number, cy: number, z0: number, r: number): Model {
  return merge(P.cyl(cx, cy, z0, 1.5, r, M.cPanel, r), P.dome(cx, cy, z0 + 1.5, r, M.offWhite, 0.95));
}

function slab(x: number, y: number, w: number, d: number): Model {
  return P.box(x, y, w, d, 0, 1, M.concreteDark);
}

const CONCRETE_RUBBLE = [M.concrete, M.cHull, M.offWhite];

// ---------------------------------------------------------------- structures

const constructionYard: StructModel = {
  active: true,
  rubble: CONCRETE_RUBBLE,
  model: (state, step) => {
    const swing = state === 'active' ? [0, 0.06, 0.12, 0.06][step]! : 0;
    const boom = turnZ(merge(P.rod([16, 14, 24], [44, 14, 25], 2, M.brass), P.rod([40, 14, 25], [40, 14, 16], 1, M.gun), P.box(38.5, 12.5, 3, 3, 14, 2, M.house)), swing, 16, -14);
    return merge(
      slab(2, 2, 68, 68),
      block(4, 26, 44, 40, 12),
      P.box(6, 28, 40, 8, 12, 0.6, M.house),
      P.box(18, 65.5, 18, 0.6, 1, 9, M.cHullDark),
      block(48, 30, 20, 26, 18),
      radome(58, 40, 18.4, 6),
      P.box(13, 10, 5, 5, 0, 22, M.cPanel, { n: 0.5, e: 0.5 }),
      P.box(12, 9, 7, 7, 22, 2, M.house),
      boom,
      P.box(50, 58, 16, 10, 1, 4, M.cHullDark),
      blinkers([[66, 31, 18.6], [6, 27, 12.8]], state, step),
    );
  },
};

const powerPlant: StructModel = {
  active: true,
  rubble: CONCRETE_RUBBLE,
  model: (state, step) =>
    merge(
      slab(2, 2, 44, 44),
      block(4, 22, 40, 22, 9),
      P.cyl(14, 14, 0, 15, 7, M.offWhite, 5.5),
      P.cyl(34, 14, 0, 15, 7, M.offWhite, 5.5),
      P.cyl(14, 14, 10, 1.2, 6.2, M.house, 6),
      P.cyl(34, 14, 10, 1.2, 6.2, M.house, 6),
      P.rod([20, 15, 4], [28, 15, 4], 2, M.brass),
      P.rod([14, 20, 6], [14, 24, 9], 1, M.brass),
      P.box(30, 34, 10, 6, 9, 2.5, M.cHull),
      state === 'active' && P.dome(14 + step * 0.5, 13, 15 + step * 1.5, 3 + step * 0.4, M.puff, 0.7),
      state === 'active' && P.dome(34 + ((step + 2) % 4) * 0.5, 13, 15 + ((step + 2) % 4) * 1.5, 3 + ((step + 2) % 4) * 0.4, M.puff, 0.7),
      blinkers([[8, 23, 9.6], [40, 23, 9.6]], state, step),
    ),
};

const advancedPowerPlant: StructModel = {
  active: true,
  rubble: CONCRETE_RUBBLE,
  model: (state, step) =>
    merge(
      slab(2, 26, 68, 44),
      block(4, 30, 64, 38, 11),
      ...[14, 36, 58].map((cx, i) =>
        merge(
          P.cyl(cx, 28, 0, 22, 8.5, M.offWhite, 6.5),
          P.cyl(cx, 28, 16, 1.2, 7.2, M.house, 7),
          state === 'active' && P.dome(cx + ((step + i) % 4) * 0.6, 27, 22 + ((step + i) % 4) * 1.6, 3.5 + ((step + i) % 4) * 0.5, M.puff, 0.7),
        ),
      ),
      P.rod([22, 34, 6], [28, 34, 6], 2, M.brass),
      P.rod([44, 34, 6], [50, 34, 6], 2, M.brass),
      P.box(8, 52, 14, 10, 11, 3, M.cHull),
      blinkers([[6, 31, 11.6], [66, 31, 11.6], [36, 46, 11.6]], state, step),
    ),
};

const refinery: StructModel = {
  active: true,
  rubble: CONCRETE_RUBBLE,
  model: (state, step) =>
    merge(
      P.box(26, 52, 44, 18, 0, 0.8, M.concreteDark),
      P.box(28, 60, 40, 1.2, 0.8, 0.2, HAZARD),
      P.cyl(31, 12, 0, 20, 7, M.offWhite, 7),
      P.dome(31, 12, 20, 7, M.offWhite, 0.4),
      P.cyl(45, 14, 0, 16, 6, M.offWhite, 6),
      P.dome(45, 14, 16, 6, M.offWhite, 0.4),
      P.cyl(31, 12, 12, 1.2, 7.2, M.house, 7.2),
      block(2, 24, 68, 24, 11),
      P.box(4, 26, 30, 6, 11, 0.6, M.house),
      P.box(3, 48, 20, 20, 0, 6, M.cHull, { n: 0.5 }),
      P.box(5, 50, 16, 14, 6, 0.4, M.cHullDark),
      P.rod([13, 50, 6], [26, 44, 12], 2, M.brass),
      P.rod([52, 48, 4], [52, 54, 1], 2, M.brass),
      blinkers([[28, 56, 1.2], [66, 56, 1.2], [47, 25, 11.6]], state, step),
    ),
};

const silo: StructModel = {
  active: false,
  rubble: CONCRETE_RUBBLE,
  model: () => merge(P.cyl(12, 13, 0, 11, 8.5, M.offWhite, 8.5, 14), P.dome(12, 13, 11, 8.5, M.offWhite, 0.35), P.cyl(12, 13, 6, 1.4, 8.7, M.house, 8.7, 14), P.box(10, 21, 4, 1, 0, 4, M.cHullDark)),
};

const barracks: StructModel = {
  active: true,
  activeFps: 4,
  rubble: CONCRETE_RUBBLE,
  model: (state, step) => {
    const wave = state === 'active' ? [0, 1, 0, -1][step]! : 0;
    return merge(
      slab(2, 2, 44, 44),
      block(6, 16, 36, 26, 8),
      P.box(10, 18, 28, 6, 8, 0.6, M.house),
      P.box(20, 41.5, 8, 0.6, 1, 6, M.cHullDark),
      P.rod([9, 10, 0], [9, 10, 18], 1, M.metal),
      P.box(9.5, 10 + wave * 0.5, 8, 0.6, 13.5 + wave * 0.6, 4, M.house),
      ...[4, 10, 16].map((x) => P.box(x, 44, 5, 2.5, 0, 2, M.khaki, { n: 0.6, s: 0.6 })),
    );
  },
};

const warFactory: StructModel = {
  active: true,
  rubble: CONCRETE_RUBBLE,
  model: (state, step) => {
    const open = state === 'active' ? [0.25, 0.6, 0.9, 0.6][step]! : 0;
    return merge(
      slab(1, 2, 70, 44),
      P.box(2, 4, 68, 40, 0, 15, M.concrete),
      ...[6, 22, 38, 54].map((x) => P.box(x, 6, 12, 36, 15, 2, M.cPanel, { n: 1, s: 1 })),
      P.box(16, 43.4, 40, 0.6, 0, 14, M.black),
      P.box(16, 44, 40, 0.6, 13 * open, 13 * (1 - open) + 0.6, M.cHullDark),
      P.box(14, 44, 44, 0.8, 13.6, 1.2, M.house),
      P.box(3, 44, 11, 0.6, 3, 8, M.cPanel),
      P.box(58, 44, 11, 0.6, 3, 8, M.cPanel),
      blinkers([[15, 45, 12], [57, 45, 12]], state, step),
    );
  },
};

const radar: StructModel = {
  active: true,
  rubble: CONCRETE_RUBBLE,
  model: (state, step) => {
    const spin = state === 'active' ? step * 0.125 : 0;
    const dish = turnZ(merge(P.box(30, 11, 12, 2, 16, 4, M.offWhite), P.box(35, 11, 2, 2, 13, 3, M.gun)), spin, 36, -12);
    return merge(slab(2, 2, 44, 44), block(4, 20, 40, 24, 8), radome(16, 22, 8.4, 8), P.rod([36, 12, 0], [36, 12, 13], 2, M.cPanel), P.box(33, 9, 6, 6, 0, 2, M.concreteDark), dish, blinkers([[42, 21, 8.6]], state, step, M.lampRed));
  },
};

const serviceDepot: StructModel = {
  active: true,
  rubble: CONCRETE_RUBBLE,
  model: (state, step) => {
    const arm = state === 'active' ? [-6, -2, 2, -2][step]! : 0;
    return merge(
      P.box(24, 1, 24, 70, 0, 1.5, M.concrete),
      P.box(1, 24, 70, 24, 0, 1.5, M.concrete),
      P.box(26, 26, 20, 20, 1.5, 0.6, HAZARD),
      P.box(28, 28, 16, 16, 2.1, 0.4, M.cHullDark),
      P.box(25, 24, 2.5, 2.5, 1.5, 13, M.cPanel),
      P.box(44.5, 24, 2.5, 2.5, 1.5, 13, M.cPanel),
      P.box(25, 24, 22, 2.5, 14.5, 1.6, M.house),
      P.box(34 + arm, 24, 4, 4, 9, 5.5, M.brass),
      P.rod([36 + arm, 26, 9], [36 + arm, 30, 5], 1, M.gun),
      blinkers([[26, 2, 1.6], [46, 2, 1.6], [2, 26, 1.6], [70, 46, 1.6]], state, step),
    );
  },
};

const helipad: StructModel = {
  active: true,
  activeFps: 3,
  rubble: CONCRETE_RUBBLE,
  model: (state, step) =>
    merge(
      P.box(3, 6, 42, 40, 0, 2, M.concrete),
      P.box(5, 8, 38, 36, 2, 0.3, M.concreteDark),
      P.box(16, 15, 3, 18, 2.3, 0.3, M.house),
      P.box(29, 15, 3, 18, 2.3, 0.3, M.house),
      P.box(19, 22.5, 10, 3, 2.3, 0.3, M.house),
      P.box(36, 1, 9, 8, 0, 7, M.concrete),
      P.box(36.5, 1.5, 8, 7, 7, 2, M.glass),
      blinkers([[4, 7, 2.2], [44, 45, 2.2], [4, 45, 2.2], [44, 7, 2.2]], state, step, M.lampRed),
    ),
};

const missileSilo: StructModel = {
  active: true,
  activeFps: 4,
  rubble: CONCRETE_RUBBLE,
  model: (state, step) => {
    const open = state === 'active' ? [2, 4, 5, 5][step]! : 0;
    return merge(
      P.box(1, 2, 46, 21, 0, 2, M.concrete),
      P.box(5, 5, 26, 15, 1.4, 0.6, M.black),
      P.box(5 - open, 5, 13, 15, 2, 0.7, HAZARD),
      P.box(18 + open, 5, 13, 15, 2, 0.7, HAZARD),
      open > 3 && P.dome(18, 12.5, 2, 3.5, M.offWhite, 1.3 * (open / 5)),
      open > 3 && P.cyl(18, 12.5, 2 + 3.5 * 1.3 * (open / 5) - 1, 1.2, 1, M.house, 0.3),
      block(34, 5, 11, 14, 6, false),
    );
  },
};

const navalYard: StructModel = {
  active: true,
  rubble: [M.concrete, M.cHull],
  model: (state, step) => {
    const trolley = state === 'active' ? [10, 24, 38, 24][step]! : 24;
    return merge(
      P.box(0, 0, 72, 12, 0, 4, M.concrete),
      P.box(0, 12, 10, 60, 0, 3, M.concrete),
      P.box(62, 12, 10, 60, 0, 3, M.concrete),
      P.box(10, 12, 52, 2, 0, 3, M.concreteDark),
      block(2, 1, 18, 9, 8),
      P.box(4, 14, 3, 3, 3, 16, M.cPanel),
      P.box(65, 14, 3, 3, 3, 16, M.cPanel),
      P.box(4, 14, 64, 3, 19, 2, M.house),
      P.box(4 + trolley, 13.5, 6, 4, 17, 2.5, M.brass),
      P.rod([7 + trolley, 16, 17], [7 + trolley, 16, 8], 1, M.gun),
      P.box(64, 44, 6, 6, 3, 5, M.cHull),
      blinkers([[5, 70, 3.6], [67, 70, 3.6]], state, step, M.lampRed),
    );
  },
};

const techCenter: StructModel = {
  active: true,
  activeFps: 4,
  rubble: CONCRETE_RUBBLE,
  model: (state, step) =>
    merge(
      slab(2, 2, 44, 44),
      block(4, 18, 40, 26, 11),
      P.box(4, 18, 40, 1.5, 11, 1.2, M.brass),
      radome(15, 18, 11.4, 9),
      P.rod([35, 10, 0], [35, 10, 22], 1, M.metal),
      P.rod([32, 13, 18], [38, 7, 18], 1, M.metal),
      tiltPanel(36, 30, 11),
      blinkers([[35, 10, 22.4], [42, 19, 11.6]], state, step, M.lampRed),
    ),
};

function tiltPanel(x: number, y: number, z: number): Model {
  return tiltX(P.box(x - 4, y - 0.5, 8, 1, z, 6, M.offWhite), 0.6, -y, z);
}

const gapGenerator: StructModel = {
  active: true,
  rubble: CONCRETE_RUBBLE,
  model: (state, step) => {
    const spin = state === 'active' ? step * 0.0625 : 0;
    const fins = turnZ(merge(...[0, 0.25, 0.5, 0.75].map((a) => turnZ(P.box(11.3, 28, 1.4, 5, 22, 4, M.brass), a, 12, -34))), spin, 12, -34);
    return merge(P.box(2, 26, 20, 20, 0, 6, M.concrete), P.box(3.5, 27.5, 17, 17, 6, 0.4, M.cPanel), P.cyl(12, 34, 6, 18, 2.6, M.cHull, 2.2), fins, P.cyl(12, 34, 24, 2, 5.5, M.house, 5.5), P.dome(12, 34, 26, 5.5, M.offWhite, 0.8));
  },
};

const chronoDevice: StructModel = {
  active: true,
  rubble: CONCRETE_RUBBLE,
  model: (state, step) => {
    const g = state === 'active' ? [3, 5, 7, 5][step]! : 2;
    return merge(
      P.box(3, 4, 42, 40, 0, 3, M.concrete),
      P.prism(octagon(24, 24, 15), 3, 4.5, M.cPanel),
      ...[
        [9, 9],
        [39, 9],
        [9, 39],
        [39, 39],
      ].map(([x, y]) => merge(P.cyl(x!, y!, 3, 15, 2.2, M.brass, 1.6, 8), P.cyl(x!, y!, 18, 1.5, 1.4, glow(g), 1.4, 8))),
      P.cyl(24, 24, 4.5, 6, 4, M.offWhite, 3),
      P.dome(24, 24, 10.5, 3.5, glow(g), 1.1),
      P.rod([9, 9, 17], [24, 24, 12], 1, M.brass),
      P.rod([39, 9, 17], [24, 24, 12], 1, M.brass),
    );
  },
};

function pillboxModel(camo: boolean): Model {
  const shell = camo ? M.olive : M.concrete;
  return merge(
    P.prism(octagon(12, 13, 9.5), 0, 6, shell, 0.8),
    P.box(5, 19.5, 14, 0.6, 2.6, 1.2, M.black),
    P.box(9, 9, 6, 6, 6, 0.7, camo ? M.grass : M.cPanel),
    camo && P.dome(6, 8, 3, 4, M.grass, 0.6),
    camo && P.dome(18, 10, 2.5, 3.5, M.grass, 0.7),
    camo && P.dome(9, 18, 1.5, 3, M.grass, 0.6),
  );
}

const pillbox: StructModel = { active: false, rubble: [M.concrete], model: () => pillboxModel(false) };
const camoPillbox: StructModel = { active: false, rubble: [M.olive, M.grass], model: () => pillboxModel(true) };

const gunTurret: StructModel = {
  active: false,
  rubble: CONCRETE_RUBBLE,
  model: () => merge(P.prism(octagon(12, 13, 10.5), 0, 4, M.concrete, 0.9), P.prism(octagon(12, 13, 7), 4, 4.6, M.cPanel)),
  turret: { ...angularTurret(3.8, 4.6, 3, 10.5, 2), center: [12, 13] },
};

const aaGun: StructModel = {
  active: false,
  rubble: CONCRETE_RUBBLE,
  model: () =>
    merge(
      P.prism(octagon(12, 36, 10.5), 0, 3, M.concrete, 0.92),
      ...[
        [3, 27],
        [17, 27],
        [3, 41],
        [17, 41],
      ].map(([x, y]) => P.box(x!, y!, 4, 4, 0, 2.5, M.khaki, { n: 0.8, s: 0.8, e: 0.8, w: 0.8 })),
    ),
  turret: {
    center: [12, 36],
    ringZ: 3,
    model: merge(
      vcyl(0, 0, 3, 5, 3.6, M.house, 3.2, 10),
      cbox(0, 0.5, 5, 4, 5, 7, M.cHull, { n: 1 }),
      ...[-1.6, -0.6, 0.6, 1.6].map((x) => rod([x, 1.5, 6.5], [x, 9, 12], 1, M.gun)),
    ),
    tip: [0, 9.4, 12.2],
  },
};

export const concordStructures: Record<string, StructModel> = {
  construction_yard: constructionYard,
  power_plant: powerPlant,
  advanced_power_plant: advancedPowerPlant,
  refinery,
  silo,
  barracks_west: barracks,
  war_factory: warFactory,
  radar,
  service_depot: serviceDepot,
  helipad,
  missile_silo: missileSilo,
  naval_yard: navalYard,
  tech_center_west: techCenter,
  gap_generator: gapGenerator,
  chrono_device: chronoDevice,
  pillbox,
  camo_pillbox: camoPillbox,
  gun_turret: gunTurret,
  aa_gun: aaGun,
};

