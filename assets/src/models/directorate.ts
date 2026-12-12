/**
 * The Iron Directorate (card 602). Shape language from research/11 section
 * 2.2: rounded cast turrets, wide hulls, twin barrels, external fuel drums,
 * ribbed corrugated red-brown plating with rivets, tall chimneys, ochre and
 * black accents. All designs are original.
 *
 * Model space for units: x east, y forward (north at facing 0), z up, in
 * logical pixels. Structures use the plan-space helpers `P` (y south from
 * the footprint's north-west corner).
 */
import { cbox, cylinder, dome, merge, prism, rod, tiltX, translate, turnZ, vcyl, type Model, type TurretSpec, type UnitSpec } from '../../../tools/render';
import { blinkers, drum, glow, HAZARD, M, octagon, P, propeller, puff, rotor, tracks, type StructModel } from './shared';

// ---------------------------------------------------------------- vehicles

/** Rounded cast turret: house-colored drum with a domed top and twin barrels. */
function castTurret(r: number, z0: number, h: number, barrel: number, spread: number, width: number, extra?: Model): TurretSpec {
  const bz = z0 + h * 0.6;
  const model = merge(
    vcyl(0, -r * 0.15, z0, z0 + h, r, M.house, r * 0.92, 12),
    dome(0, -r * 0.15, z0 + h, r * 0.92, M.house, 0.42),
    cbox(0, r * 0.8, spread * 2 + 2.5, 2.2, z0 + 0.5, z0 + h, M.dHull, { n: 0.8 }),
    vcyl(-r * 0.35, -r * 0.45, z0 + h + r * 0.3, z0 + h + r * 0.3 + 0.8, 1.1, M.black, 1.1, 8),
    rod([-spread, r * 0.9, bz], [-spread, barrel, bz], width, M.gun),
    rod([spread, r * 0.9, bz], [spread, barrel, bz], width, M.gun),
    extra,
  );
  return { model, ringZ: z0, tip: [0, barrel + 0.6, bz] };
}

/** Wide Directorate hull: overhanging ribbed deck, hazard bow plate, fuel drums on the stern. */
function wideHull(len: number, gap: number, tw: number, th: number, hullW: number, z1: number, drums: number): Model {
  const drumParts: Model[] = [];
  const dw = (hullW - 2) / drums;
  for (let i = 0; i < drums; i++) {
    const x0 = -hullW / 2 + 1 + i * dw + 0.3;
    drumParts.push(drum(x0, x0 + dw - 0.6, -len / 2 - 0.4, z1 - 1.2, 1.5));
  }
  return merge(
    tracks(len, gap, tw, th),
    cbox(0, 0, hullW, len - 1, th - 1, z1, M.dRib, { n: 2.2, s: 1, e: 0.4, w: 0.4 }),
    cbox(0, len / 2 - 1.6, hullW - 1, 0.6, th - 0.5, z1 - 1, HAZARD),
    ...drumParts,
  );
}

const heavyTank: UnitSpec = {
  id: 'directorate.heavy_tank',
  sheet: 'units',
  canvas: [40, 40],
  pivot: [20, 22],
  facings: 32,
  body: () => wideHull(21, 7, 4, 3.5, 17, 6.5, 2),
  turret: castTurret(5.4, 6.5, 2.6, 15, 1.4, 1),
};

const superHeavyTank: UnitSpec = {
  id: 'directorate.super_heavy_tank',
  sheet: 'units',
  canvas: [52, 52],
  pivot: [26, 27],
  facings: 32,
  body: () => merge(tracks(25, 10.5, 3.5, 4), wideHull(25, 6.5, 3.5, 4, 19, 7.5, 3)),
  turret: castTurret(
    7,
    7.5,
    3,
    19,
    2,
    2,
    merge(
      cbox(-8, -1.5, 3, 7, 8, 10.5, M.dRivet, { n: 1 }),
      cbox(8, -1.5, 3, 7, 8, 10.5, M.dRivet, { n: 1 }),
      cbox(-8, 2, 2.4, 0.6, 8.5, 10, M.ochre),
      cbox(8, 2, 2.4, 0.6, 8.5, 10, M.ochre),
    ),
  ),
};

const rocketLauncher: UnitSpec = {
  id: 'directorate.rocket_launcher',
  sheet: 'units',
  canvas: [40, 40],
  pivot: [20, 21],
  facings: 32,
  body: () => {
    const rack = merge(
      cbox(0, -3, 12, 10, 5.5, 9.5, M.house, { n: 0.4, s: 0.4 }),
      ...[-3.6, 0, 3.6].flatMap((x) => [6.6, 8.6].map((z) => rod([x, 2, z], [x, 3.8, z], 2, M.ochre))),
    );
    return merge(
      tracks(19, 7, 3.5, 3.5),
      cbox(0, 0, 15, 19, 2.5, 5.5, M.dRib, { n: 1.5, s: 1 }),
      cbox(0, 6.5, 10, 5, 5.5, 8, M.dHull, { n: 1.8 }),
      cbox(0, 8.3, 7, 0.6, 6.3, 7.4, M.glass),
      tiltX(rack, 0.32, -8, 5.5),
      drum(-7, -3, -9.8, 4.2, 1.4),
      drum(3, 7, -9.8, 4.2, 1.4),
    );
  },
};

// ---------------------------------------------------------------- aircraft

function rivetGunship(step: number): Model {
  return merge(
    cylinder([0, -4, 3], [0, 5.5, 3], 3.1, 2.6, M.dRivet, 10),
    cylinder([0, 5.5, 3], [0, 9, 2.6], 2.6, 0.8, M.glass, 10),
    cbox(0, -0.5, 4, 6, 4.8, 6.6, M.house, { n: 1, s: 1 }),
    cylinder([0, -4, 3.6], [0, -14, 4.2], 1.3, 0.6, M.dHull, 8),
    cbox(0, -13.5, 6.5, 1.6, 3.6, 4.2, M.house),
    cbox(0, -14, 0.8, 2, 4, 7, M.dHull, { n: 0.8 }),
    rod([0, 8.2, 1], [0, 11.5, 1], 2, M.gun),
    cbox(0, 0, 13, 2, 3.2, 3.8, M.dHull),
    cylinder([-6, -1.5, 2.6], [-6, 2.5, 2.6], 1.1, 1.1, M.ochre, 8),
    cylinder([6, -1.5, 2.6], [6, 2.5, 2.6], 1.1, 1.1, M.ochre, 8),
    rotor(-0.5, 7.2, 10.5, 3, step * (1 / 6) + 0.04, step),
  );
}

const attackHeli: UnitSpec = {
  id: 'directorate.attack_heli_east',
  sheet: 'air',
  canvas: [48, 48],
  pivot: [23, 22],
  facings: 32,
  body: rivetGunship,
  steps: 2,
  shadowShift: [5, 8],
};

const strikeJet: UnitSpec = {
  id: 'directorate.fighter_heavy',
  sheet: 'air',
  canvas: [48, 48],
  pivot: [23, 22],
  facings: 32,
  shadowShift: [6, 9],
  body: () =>
    merge(
      cylinder([0, -12, 2.6], [0, 8, 2.6], 2, 2, M.dRivet, 8),
      cylinder([0, 8, 2.6], [0, 14, 2.6], 2, 0.2, M.dHull, 8),
      dome(0, 5.5, 3.8, 1.5, M.glass, 1.3),
      prism(
        [
          [-10, -10],
          [10, -10],
          [1.5, 6],
          [-1.5, 6],
        ],
        2.2,
        2.9,
        M.house,
      ),
      cbox(-2.6, -10, 0.8, 4.5, 3, 7.5, M.dHull, { n: 2.5 }),
      cbox(2.6, -10, 0.8, 4.5, 3, 7.5, M.dHull, { n: 2.5 }),
      cbox(-1.1, -12.4, 1.6, 0.8, 1.5, 3.6, M.black),
      cbox(1.1, -12.4, 1.6, 0.8, 1.5, 3.6, M.black),
      rod([-6.5, -4, 1.8], [-6.5, 1, 1.8], 1, M.ochre),
      rod([6.5, -4, 1.8], [6.5, 1, 1.8], 1, M.ochre),
    ),
};

function attackPlane(step: number): Model {
  return merge(
    cylinder([0, -11, 2.8], [0, 7, 2.8], 1.6, 2.1, M.dRib, 8),
    cylinder([0, 7, 2.8], [0, 9, 2.8], 2.3, 2.3, M.black, 8),
    cbox(0, 1, 24, 4.4, 2.2, 3, M.house, { n: 1, s: 0.4 }),
    cbox(-12, 1, 1.2, 4.4, 2.2, 3, M.ochre),
    cbox(12, 1, 1.2, 4.4, 2.2, 3, M.ochre),
    cbox(0, -10, 9, 2.4, 2.6, 3.1, M.house),
    cbox(0, -10, 0.8, 3, 3, 6.5, M.dHull, { n: 2 }),
    dome(0, 0, 4.2, 1.5, M.glass, 1),
    propeller(9.6, 2.8, 3.4, step * 0.25 + 0.1),
  );
}

const attackPlaneSpec: UnitSpec = {
  id: 'directorate.fighter_light',
  sheet: 'air',
  canvas: [48, 48],
  pivot: [23, 22],
  facings: 32,
  body: attackPlane,
  steps: 2,
  shadowShift: [6, 9],
};

const cargoPlane: UnitSpec = {
  id: 'directorate.cargo_plane',
  sheet: 'air',
  canvas: [68, 68],
  pivot: [32, 32],
  facings: 32,
  shadowShift: [7, 10],
  body: () =>
    merge(
      cylinder([0, -16, 4], [0, 14, 4], 3.6, 3.6, M.dRivet, 10),
      cylinder([0, 14, 4], [0, 18.5, 3.6], 3.6, 1.2, M.dHull, 10),
      cylinder([0, 16, 5.4], [0, 18, 4.6], 1.6, 0.8, M.glass, 8),
      cylinder([0, -16, 4.2], [0, -23, 6.4], 3.6, 0.8, M.dHull, 10),
      cbox(0, 2, 46, 5, 7.2, 8, M.house, { n: 1, s: 0.4 }),
      ...[-15, -8, 8, 15].map((x) => merge(cylinder([x, -1, 6.4], [x, 6, 6.4], 1.4, 1.1, M.black, 8), rod([x - 2.4, 6.3, 6.4], [x + 2.4, 6.3, 6.4], 1, M.blade))),
      cbox(0, -20, 16, 3, 6.4, 7, M.house),
      cbox(0, -20, 0.8, 4, 6.4, 13, M.dHull, { n: 2.5 }),
      cbox(0, 0, 3, 12, 7.6, 7.9, M.ochre),
    ),
};

const reconPlane: UnitSpec = {
  id: 'directorate.spy_plane',
  sheet: 'air',
  canvas: [56, 56],
  pivot: [27, 26],
  facings: 32,
  shadowShift: [7, 10],
  body: () =>
    merge(
      cylinder([0, -13, 3.2], [0, 9, 3.2], 1.7, 1.7, M.dHull, 8),
      cylinder([0, 9, 3.2], [0, 14, 3], 1.7, 0.3, M.dHull, 8),
      dome(0, 6, 4.4, 1.3, M.glass, 1.2),
      cbox(0, 0, 36, 3.4, 3.2, 3.8, M.house, { n: 0.6 }),
      cbox(-18, 0, 1.2, 3.4, 3.2, 3.8, M.ochre),
      cbox(18, 0, 1.2, 3.4, 3.2, 3.8, M.ochre),
      cbox(0, -12, 0.8, 3, 3.2, 8, M.dHull, { n: 1.6 }),
      cbox(0, -13, 9, 2, 7.6, 8.2, M.house),
      cylinder([-5, -2, 3.6], [-5, 4, 3.6], 1.2, 0.9, M.black, 8),
      cylinder([5, -2, 3.6], [5, 4, 3.6], 1.2, 0.9, M.black, 8),
      vcyl(0, 2, 1, 1.8, 1, M.glass, 1, 8),
    ),
};

// ---------------------------------------------------------------- ships

const submarine: UnitSpec = {
  id: 'directorate.submarine',
  sheet: 'units',
  canvas: [40, 40],
  pivot: [20, 20],
  facings: 32,
  body: () =>
    merge(
      cbox(0, 0, 5.4, 26, -0.6, 1.8, M.dRivet, { n: 4, s: 3, e: 1.4, w: 1.4 }),
      cylinder([0, 12.5, 0.4], [0, 15.5, 0.2], 2.4, 0.6, M.dHull, 8),
      cylinder([0, -12.5, 0.4], [0, -15, 0.6], 2.4, 0.8, M.dHull, 8),
      cbox(0, 3, 2.6, 6, 1.8, 5, M.house, { n: 1.6, s: 0.6, e: 0.3, w: 0.3 }),
      rod([0, 4.5, 5], [0, 4.5, 7.5], 1, M.gun),
      cbox(0, -14.5, 5, 0.8, 0, 1.4, M.black),
      cbox(0, 3, 2.6, 0.6, 3, 4, M.ochre),
    ),
};

export const directorateUnits: UnitSpec[] = [heavyTank, superHeavyTank, rocketLauncher, attackHeli, strikeJet, attackPlaneSpec, cargoPlane, reconPlane, submarine];

// ---------------------------------------------------------------- structure kit

/** Ribbed corrugated shed with a gabled roof running east to west. */
function shed(x: number, y: number, w: number, d: number, h: number, rise = 3): Model {
  return merge(P.box(x, y, w, d, 0, h, M.dRib), P.roofX(x - 0.5, y - 0.5, w + 1, d + 1, h, rise, M.dRib), P.box(x, y + d, w, 0.5, 0.5, 1.5, M.black));
}

/** Tall black chimney with ochre bands, smoking when active. */
function chimney(cx: number, cy: number, h: number, r: number, smoking: boolean, step: number, seed = 0): Model {
  return merge(
    P.cyl(cx, cy, 0, h, r, M.black, r * 0.85, 10),
    P.cyl(cx, cy, h - 3, 1.3, r * 0.95, M.ochre, r * 0.92, 10),
    P.cyl(cx, cy, h * 0.45, 1, r * 0.98, M.ochre, r * 0.96, 10),
    smoking && puff(cx, cy, h, step, seed),
  );
}

function steelSlab(x: number, y: number, w: number, d: number, h = 1): Model {
  return P.box(x, y, w, d, 0, h, { ramp: 'steel', lo: 2, hi: 9, pattern: { kind: 'rivets', period: 4, amp: 2 } });
}

const IRON_RUBBLE = [M.dRib, M.dHull, M.black];

// ---------------------------------------------------------------- structures

const constructionYard: StructModel = {
  active: true,
  rubble: IRON_RUBBLE,
  model: (state, step) => {
    const on = state === 'active';
    const hook = on ? [8, 14, 20, 14][step]! : 14;
    return merge(
      steelSlab(2, 2, 68, 68),
      shed(4, 26, 44, 40, 11, 5),
      P.box(18, 65.5, 16, 0.6, 1, 8, HAZARD),
      shed(48, 34, 20, 30, 15, 4),
      chimney(58, 26, 32, 3.2, on, step, 1),
      P.box(8, 6, 3, 3, 0, 24, M.ochre),
      P.box(42, 6, 3, 3, 0, 24, M.ochre),
      P.box(7, 5, 39, 5, 24, 2, HAZARD),
      P.box(8 + hook, 5.5, 5, 4, 21, 3, M.black),
      P.rod([10.5 + hook, 7.5, 21], [10.5 + hook, 7.5, 13], 1, M.gun),
      P.box(26, 28, 20, 8, 13, 3, M.house, { n: 1, s: 1 }),
    );
  },
};

const powerPlant: StructModel = {
  active: true,
  activeFps: 5,
  rubble: IRON_RUBBLE,
  model: (state, step) => {
    const on = state === 'active';
    return merge(
      steelSlab(2, 2, 44, 44),
      shed(4, 20, 40, 24, 9, 4),
      chimney(13, 14, 26, 3, on, step, 2),
      chimney(27, 12, 29, 3, on, (step + 2) % 4, 3),
      P.box(34, 8, 9, 9, 0, 6, M.dRivet),
      P.cyl(38.5, 12.5, 6, 3, 2.4, M.ochre, 2, 8),
      P.box(6, 22, 16, 5, 13, 1.5, M.house),
    );
  },
};

const advancedPowerPlant: StructModel = {
  active: true,
  activeFps: 5,
  rubble: IRON_RUBBLE,
  model: (state, step) => {
    const on = state === 'active';
    return merge(
      steelSlab(2, 26, 68, 44),
      shed(4, 30, 64, 38, 11, 5),
      chimney(14, 26, 40, 3.6, on, step, 4),
      chimney(30, 24, 44, 3.6, on, (step + 1) % 4, 5),
      chimney(46, 26, 40, 3.6, on, (step + 2) % 4, 6),
      ...[58, 64].map((x) => merge(P.cyl(x, 24, 0, 10, 2.6, M.dRivet, 2.2, 8), P.cyl(x, 24, 10, 2, 1.4, M.ochre, 1.4, 8))),
      P.box(8, 34, 22, 6, 16, 1.5, M.house),
    );
  },
};

const refinery: StructModel = {
  active: true,
  activeFps: 5,
  rubble: IRON_RUBBLE,
  model: (state, step) => {
    const on = state === 'active';
    return merge(
      P.box(26, 52, 44, 18, 0, 0.8, { ramp: 'steel', lo: 2, hi: 8 }),
      P.box(28, 60, 40, 1.2, 0.8, 0.2, HAZARD),
      P.box(24, 2, 24, 22, 0, 14, M.dRivet, { n: 2, s: 2, e: 2, w: 2 }),
      P.box(26, 4, 20, 18, 14, 0.5, M.black),
      chimney(50, 12, 27, 3, on, step, 7),
      shed(2, 24, 68, 24, 10, 4),
      P.box(6, 26, 26, 6, 13.5, 1.2, M.house),
      P.box(3, 48, 20, 20, 0, 7, M.dRib, { n: 1 }),
      P.box(5, 50, 16, 14, 7, 0.4, M.black),
      P.rod([13, 50, 7], [30, 24, 16], 2, M.ochre),
      blinkers([[28, 56, 1.2], [66, 56, 1.2]], state, step, M.lampRed),
    );
  },
};

const silo: StructModel = {
  active: false,
  rubble: IRON_RUBBLE,
  model: () =>
    merge(
      P.cyl(12, 13, 0, 12, 8.5, { ramp: 'rust', lo: 2, hi: 12, pattern: { kind: 'ribs', axis: 'z', period: 2, amp: 0.8 } }, 8.5, 14),
      P.cyl(12, 13, 12, 4, 8.5, M.dHull, 2, 14),
      P.cyl(12, 13, 7, 1.4, 8.7, M.ochre, 8.7, 14),
      P.cyl(12, 13, 16, 1, 2, M.house, 2, 8),
    ),
};

const barracks: StructModel = {
  active: true,
  activeFps: 5,
  rubble: IRON_RUBBLE,
  model: (state, step) =>
    merge(
      steelSlab(2, 2, 44, 44),
      P.box(4, 18, 40, 24, 0, 2, M.dHull),
      P.roofX(4, 18, 40, 24, 2, 12, M.dRib, true),
      P.box(19, 41, 10, 1.6, 0, 7, M.black),
      P.box(18, 41.5, 12, 1.2, 7, 1.2, M.ochre),
      chimney(38, 14, 18, 1.6, state === 'active', step, 8),
      P.box(8, 9, 10, 4, 0, 3, M.khaki, { n: 1, s: 1 }),
      P.rod([6, 12, 0], [6, 12, 16], 1, M.black),
      P.box(6.5, 12, 7, 0.6, 12, 4, M.house),
    ),
};

const kennel: StructModel = {
  active: false,
  rubble: [M.wood, M.dHull],
  model: () => merge(P.box(4, 8, 16, 12, 0, 6, M.wood), P.roofX(3, 7, 18, 14, 6, 5, M.dRib), P.box(10, 20, 5, 0.6, 0, 4, M.black), P.box(4, 21, 16, 2, 0, 0.6, M.dHull)),
};

const warFactory: StructModel = {
  active: true,
  rubble: IRON_RUBBLE,
  model: (state, step) => {
    const open = state === 'active' ? [0.25, 0.6, 0.9, 0.6][step]! : 0;
    return merge(
      steelSlab(1, 2, 70, 44),
      P.box(2, 6, 68, 38, 0, 13, M.dRib),
      ...[2, 19, 36, 53].map((x) => merge(P.box(x, 6, 17, 38, 13, 0.4, M.dHull), P.roofY(x, 6, 17, 38, 13, 5, M.dRib))),
      chimney(64, 12, 24, 2.6, state === 'active', step, 9),
      P.box(16, 43.4, 40, 0.6, 0, 12, M.black),
      P.box(16, 44, 40, 0.6, 12 * open, 12 * (1 - open) + 0.4, M.dHull),
      P.box(14, 44, 44, 0.8, 12.2, 1.4, HAZARD),
      P.box(3, 44, 11, 0.6, 4, 7, M.house),
      P.box(58, 44, 11, 0.6, 4, 7, M.house),
    );
  },
};

const radar: StructModel = {
  active: true,
  activeFps: 5,
  rubble: IRON_RUBBLE,
  model: (state, step) => {
    const spin = state === 'active' ? step * 0.25 : 0;
    const dish = turnZ(tiltX(merge(vcyl(0, 0, -0.4, 0.4, 9, M.dRivet, 9, 14), vcyl(0, 0, 0.4, 4, 0.6, M.gun, 0.4, 6)), 0.75, 0, 0), spin, 0, 0);
    return merge(
      steelSlab(2, 2, 44, 44),
      shed(6, 24, 36, 18, 7, 3),
      ...[
        [18, 10],
        [30, 10],
        [18, 22],
        [30, 22],
      ].map(([x, y]) => P.rod([x!, y!, 0], [24, 16, 18], 1, M.black)),
      P.cyl(24, 16, 16, 3, 1.6, M.ochre, 1.6, 8),
      translate(dish, [24, -16, 21]),
      blinkers([[40, 25, 7.6]], state, step, M.lampRed),
    );
  },
};

const serviceDepot: StructModel = {
  active: true,
  rubble: IRON_RUBBLE,
  model: (state, step) => {
    const arm = state === 'active' ? [-6, -2, 2, -2][step]! : 0;
    return merge(
      steelSlab(24, 1, 24, 70, 1.5),
      steelSlab(1, 24, 70, 24, 1.5),
      P.box(26, 26, 20, 20, 1.5, 0.6, HAZARD),
      P.box(28, 28, 16, 16, 2.1, 0.4, M.black),
      P.box(25, 24, 3, 3, 1.5, 13, M.ochre),
      P.box(44, 24, 3, 3, 1.5, 13, M.ochre),
      P.box(24, 24, 24, 3, 14.5, 2, M.dRib),
      P.box(34 + arm, 24, 4, 4, 9, 5.5, M.house),
      P.rod([36 + arm, 26, 9], [36 + arm, 30, 5], 1, M.gun),
      blinkers([[26, 2, 1.6], [46, 2, 1.6], [2, 26, 1.6], [70, 46, 1.6]], state, step, M.lampRed),
    );
  },
};

const helipad: StructModel = {
  active: true,
  activeFps: 3,
  rubble: IRON_RUBBLE,
  model: (state, step) =>
    merge(
      steelSlab(3, 6, 42, 40, 2),
      P.prism(octagon(24, 26, 17), 2, 2.3, HAZARD),
      P.prism(octagon(24, 26, 14.5), 2.3, 2.5, { ramp: 'steel', lo: 2, hi: 8 }),
      P.cyl(24, 26, 2.5, 0.3, 6, M.house, 6, 12),
      P.cyl(24, 26, 2.8, 0.2, 3.5, { ramp: 'steel', lo: 2, hi: 8 }, 3.5, 12),
      P.box(37, 1, 8, 8, 0, 9, M.dRib),
      P.box(36.5, 0.5, 9, 9, 9, 1.2, M.black),
      blinkers([[4, 7, 2.2], [44, 45, 2.2], [4, 45, 2.2], [44, 7, 2.2]], state, step, M.lampRed),
    ),
};

const missileSilo: StructModel = {
  active: true,
  activeFps: 4,
  rubble: IRON_RUBBLE,
  model: (state, step) => {
    const open = state === 'active' ? [2, 4, 5, 5][step]! : 0;
    return merge(
      steelSlab(1, 2, 46, 21, 2),
      P.box(5, 5, 26, 15, 1.4, 0.6, M.black),
      P.box(5 - open, 5, 13, 15, 2, 0.7, HAZARD),
      P.box(18 + open, 5, 13, 15, 2, 0.7, HAZARD),
      open > 3 && P.dome(18, 12.5, 2, 3.5, M.dHull, 1.3 * (open / 5)),
      P.box(34, 5, 11, 14, 0, 7, M.dRib),
      P.roofX(34, 5, 11, 14, 7, 2, M.dRib),
    );
  },
};

const subPen: StructModel = {
  active: true,
  rubble: [M.concrete, M.dHull],
  model: (state, step) =>
    merge(
      P.box(0, 0, 72, 14, 0, 4, M.concrete),
      P.box(0, 14, 12, 58, 0, 3, M.concrete),
      P.box(60, 14, 12, 58, 0, 3, M.concrete),
      P.box(10, 4, 52, 46, 3, 8, M.dRivet),
      P.roofY(8, 4, 56, 46, 11, 10, M.concrete, true),
      P.box(16, 49.4, 40, 0.6, 2, 12, M.black),
      P.box(14, 50, 44, 0.8, 15, 1.4, HAZARD),
      chimney(4, 6, 20, 2, state === 'active', step, 10),
      blinkers([[6, 70, 3.6], [66, 70, 3.6]], state, step, M.lampRed),
    ),
};

const airfield: StructModel = {
  active: true,
  activeFps: 3,
  rubble: [M.concreteDark, M.dHull],
  model: (state, step) =>
    merge(
      P.box(0, 14, 72, 30, 0, 1, M.concreteDark),
      ...[4, 16, 28, 40, 52, 64].map((x) => P.box(x, 28.5, 6, 1, 1, 0.2, M.offWhite)),
      P.box(2, 16, 68, 0.8, 1, 0.2, M.ochre),
      P.box(2, 41, 68, 0.8, 1, 0.2, M.ochre),
      P.box(4, 2, 24, 12, 0, 2, M.dHull),
      P.roofX(4, 2, 24, 12, 2, 9, M.dRib, true),
      P.box(58, 3, 9, 9, 0, 12, M.dRib),
      P.box(57, 2, 11, 11, 12, 3, M.glass),
      P.box(56.5, 1.5, 12, 12, 15, 0.8, M.black),
      P.box(34, 4, 14, 7, 0, 5, M.house, { n: 1 }),
      blinkers([[1, 15, 1.4], [71, 15, 1.4], [1, 43, 1.4], [71, 43, 1.4]], state, step, M.lampRed),
    ),
};

const techCenter: StructModel = {
  active: true,
  activeFps: 4,
  rubble: IRON_RUBBLE,
  model: (state, step) =>
    merge(
      steelSlab(2, 26, 68, 44),
      shed(6, 30, 60, 36, 13, 4),
      P.cyl(24, 30, 0, 10, 12, M.dRivet, 12, 16),
      P.dome(24, 30, 10, 12, M.dRib, 0.8),
      P.cyl(24, 30, 9, 1.5, 12.2, M.ochre, 12.2, 16),
      P.rod([52, 26, 0], [52, 26, 36], 1, M.black),
      P.rod([49, 26, 30], [55, 26, 30], 1, M.black),
      P.rod([50, 26, 24], [54, 26, 24], 1, M.black),
      chimney(62, 26, 30, 2.4, state === 'active', step, 11),
      P.box(36, 34, 24, 6, 17, 1.4, M.house),
      blinkers([[52, 26, 36.4], [8, 31, 13.6]], state, step, M.lampRed),
    ),
};

const curtainDevice: StructModel = {
  active: true,
  rubble: IRON_RUBBLE,
  model: (state, step) => {
    const g = state === 'active' ? [3, 5, 7, 5][step]! : 1;
    return merge(
      steelSlab(2, 24, 44, 22, 3),
      ...[11, 37].map((cx) =>
        merge(
          P.prism(
            [
              [cx - 4, 26],
              [cx + 4, 26],
              [cx + 4, 34],
              [cx - 4, 34],
            ],
            3,
            30,
            M.dRivet,
            0.45,
          ),
          P.cyl(cx, 30, 12, 1.4, 4.3, M.ochre, 4.1, 8),
          P.cyl(cx, 30, 22, 1.4, 3.3, M.ochre, 3.1, 8),
          P.box(cx - 1, 29, 2, 2, 30, 2, glow(g)),
        ),
      ),
      P.box(15, 28, 18, 4, 3, 16, M.black),
      P.box(16, 32, 16, 0.6, 5, 12, glow(Math.max(0, g - 2))),
      P.box(8, 38, 32, 6, 3, 3, M.house),
    );
  },
};

const forwardCommand: StructModel = {
  active: true,
  activeFps: 3,
  rubble: [M.khaki, M.dHull],
  model: (state, step) =>
    merge(
      P.box(3, 26, 42, 18, 0, 5, M.dRivet),
      P.roofX(5, 26, 38, 18, 5, 8, M.tarp),
      ...[4, 14, 24, 34].map((x) => P.box(x, 44, 7, 3, 0, 2.5, M.khaki, { n: 0.8, s: 0.8 })),
      P.rod([10, 24, 0], [10, 24, 30], 1, M.black),
      P.rod([38, 24, 0], [38, 24, 24], 1, M.black),
      P.rod([36, 24, 20], [40, 24, 20], 1, M.black),
      P.box(10.5, 24, 8, 0.6, 24, 5, M.house),
      blinkers([[38, 24, 24.4]], state, step, M.lampRed),
    ),
};

const flameTower: StructModel = {
  active: false,
  rubble: IRON_RUBBLE,
  model: () =>
    merge(
      P.prism(octagon(12, 13, 10), 0, 7, M.dRivet, 0.85),
      P.cyl(12, 13, 7, 3, 5, M.ochre, 4.5, 10),
      P.dome(12, 13, 10, 4.5, M.ochre, 0.6),
      P.box(8, 21, 8, 1.2, 1.5, 2, M.black),
      P.rod([12, 21, 3], [12, 24, 3], 2, M.gun),
      P.box(4, 20.5, 16, 0.6, 5, 1.2, HAZARD),
    ),
};

const arcTower: StructModel = {
  active: true,
  activeFps: 8,
  rubble: IRON_RUBBLE,
  model: (state, step) => {
    const g = state === 'active' ? [2, 4, 6, 7][step]! : 1;
    return merge(
      steelSlab(2, 26, 20, 20, 5),
      P.cyl(12, 36, 5, 22, 4.2, M.dRivet, 2, 10),
      ...[10, 15, 20].map((z, i) => P.cyl(12, 36, z, 1.2, 4.6 - i * 0.8, i % 2 === 0 ? M.ochre : M.black, 4.4 - i * 0.8, 10)),
      P.cyl(12, 36, 26, 1.5, 3.5, M.black, 4, 10),
      P.dome(12, 36, 27.5, 4, glow(g), 1),
      P.box(3, 44, 18, 0.6, 1, 2.5, HAZARD),
    );
  },
};

const samSite: StructModel = {
  active: false,
  rubble: IRON_RUBBLE,
  model: () =>
    merge(
      steelSlab(1, 3, 46, 20, 2),
      ...[2, 10, 30, 38].map((x) => P.box(x, 19, 8, 3, 0, 2.5, M.khaki, { n: 0.8, s: 0.8 })),
      P.prism(octagon(24, 13, 8), 2, 3, M.black),
    ),
  turret: {
    center: [24, 13],
    ringZ: 3,
    model: merge(
      vcyl(0, 0, 3, 5, 3.5, M.house, 3.2, 10),
      cbox(0, -0.5, 8, 4, 5, 6.5, M.dHull, { n: 0.6 }),
      tiltX(merge(cylinder([-2.4, -4, 7.5], [-2.4, 7, 7.5], 0.9, 0.9, M.offWhite, 6), cylinder([-2.4, 7, 7.5], [-2.4, 9, 7.5], 0.9, 0.1, M.ochre, 6), cylinder([2.4, -4, 7.5], [2.4, 7, 7.5], 0.9, 0.9, M.offWhite, 6), cylinder([2.4, 7, 7.5], [2.4, 9, 7.5], 0.9, 0.1, M.ochre, 6)), 0.3, 0, 6.5),
    ),
    tip: [0, 8.6, 10.1],
  },
};

export const directorateStructures: Record<string, StructModel> = {
  construction_yard: constructionYard,
  power_plant: powerPlant,
  advanced_power_plant: advancedPowerPlant,
  refinery,
  silo,
  barracks_east: barracks,
  kennel,
  war_factory: warFactory,
  radar,
  service_depot: serviceDepot,
  helipad,
  missile_silo: missileSilo,
  sub_pen: subPen,
  airfield,
  tech_center_east: techCenter,
  curtain_device: curtainDevice,
  forward_command: forwardCommand,
  flame_tower: flameTower,
  arc_tower: arcTower,
  sam_site: samSite,
};

