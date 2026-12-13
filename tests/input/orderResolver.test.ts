/**
 * Card 502: the cursor action resolver (src/input/orderResolver.ts). The
 * table covers every hover target type against every selection type and
 * the modifiers that matter, plus the modes, the pointer-level cases
 * (loading, edges, sidebar, radar), the right click chain, structure
 * single selection, repair and sell map clicks, and the shroud.
 */
import { describe, expect, it } from 'vitest';
import { CELL_PX, LEPTONS_PER_CELL } from '../../src/core/fixed';
import type { ActorId } from '../../src/core/ids';
import type { Dir } from '../../src/render/camera';
import {
  connectModeClicks,
  hoverAt,
  NO_MODS,
  resolvePointer,
  resolveWorld,
  rightClickAction,
  type ActionKind,
  type CursorName,
  type Exec,
  type Mods,
  type ResolveContext,
} from '../../src/input/orderResolver';
import type { SeenPlaceResult } from '../../src/input/placement';
import { unitsInBox } from '../../src/input/selection';
import type { Command } from '../../src/sim/commands';
import { defaultRules } from '../../src/sim/rules/load';
import { STRUCTURE_STATE } from '../../src/sim/systems/structures';
import { stepWorld } from '../../src/sim/tick';
import { createWorld, getActor, type World } from '../../src/sim/world';
import type { SuperweaponTarget } from '../../src/ui/sidebarModel';
import { cellAt, mapFromAscii } from '../helpers/mapFromAscii';
import { CURSOR_SPECS } from '../../assets/src/ui/cursors';

const rules = defaultRules();
const W = 32;
const H = 16;
/** Clear ground with a two-cell water channel at x 24 and 25, so the east side is out of reach for ground units. */
const PICTURE = Array.from({ length: H }, () => Array.from({ length: W }, (_, x) => (x === 24 || x === 25 ? '~' : '.')).join(' ')).join('\n');
const RESOURCES = Array.from({ length: H }, (_, y) => Array.from({ length: W }, (_, x) => (x === 4 && y === 11 ? 'o' : '.')).join(' ')).join('\n');

const px = (c: number): number => c * CELL_PX + CELL_PX / 2;

interface Scene {
  world: World;
  /** Actor ids by role. */
  id: Record<string, ActorId>;
  /** World pixel to hover for a role or a named spot. */
  at: Record<string, { x: number; y: number }>;
}

/**
 * Player 0: tanks A (2,2) and B (3,2), rifleman R (2,4), engineer N (4,4),
 * harvester H (2,6), MCV M (6,7), power plants PP (8,1, full) and PP2
 * (11,1, damaged), pillbox P (14,2), service depot D (16,5), damaged tank
 * C (15,9). Player 1: tank E (6,2), power plant EPP (19,1), tank FAR
 * (28,12) under the shroud. Everything is revealed for player 0 except the
 * corner x >= 26, y >= 10.
 */
function scene(): Scene {
  const map = mapFromAscii(PICTURE, { resources: RESOURCES });
  const world = createWorld({ rules, map, seed: 0x1996, players: [{ faction: 'concord', credits: 5000 }, { faction: 'directorate', credits: 5000 }] });
  const spawns: [string, string, number, number, number][] = [
    ['A', 'medium_tank', 0, 2, 2],
    ['B', 'medium_tank', 0, 3, 2],
    ['R', 'rifle_infantry', 0, 2, 4],
    ['N', 'engineer', 0, 4, 4],
    ['H', 'harvester', 0, 2, 6],
    ['M', 'mcv', 0, 6, 7],
    ['PP', 'power_plant', 0, 8, 1],
    ['PP2', 'power_plant', 0, 11, 1],
    ['P', 'pillbox', 0, 14, 2],
    ['D', 'service_depot', 0, 16, 5],
    ['C', 'medium_tank', 0, 15, 9],
    ['E', 'medium_tank', 1, 6, 2],
    ['EPP', 'power_plant', 1, 19, 1],
    ['FAR', 'medium_tank', 1, 28, 12],
  ];
  for (const [, def, owner, x, y] of spawns) world.enqueue({ tick: 0, player: owner, cmd: { t: 'spawn', def, owner, cell: cellAt(map, x, y) } });
  stepWorld(world);
  const state = world.state;
  const id: Record<string, ActorId> = {};
  const at: Record<string, { x: number; y: number }> = {};
  for (const [role, def, owner, x, y] of spawns) {
    const cell = cellAt(map, x, y);
    const a = state.actors.find((b) => b.defId === def && b.owner === owner && (b.structure ? b.structure.origin === cell : b.pos?.cell === cell));
    if (!a) throw new Error(`${role} did not spawn`);
    id[role] = a.id;
    // A unit is hovered at its own position (infantry stand on spots); a structure at the middle of its position cell (always solid).
    at[role] = a.structure ? { x: px(a.pos!.cell % W), y: px(Math.floor(a.pos!.cell / W)) } : { x: (a.pos!.x * CELL_PX) / LEPTONS_PER_CELL, y: (a.pos!.y * CELL_PX) / LEPTONS_PER_CELL };
  }
  for (const role of ['A', 'B', 'C', 'E', 'H']) getActor(state, id[role]!)!.health!.hp = getActor(state, id[role]!)!.health!.max;
  getActor(state, id.PP2!)!.health!.hp = 300;
  getActor(state, id.C!)!.health!.hp = 100;
  for (let c = 0; c < W * H; c++) {
    const x = c % W;
    const y = Math.floor(c / W);
    if (x >= 26 && y >= 10) state.revealed[c]! &= ~1;
    else state.revealed[c]! |= 1;
  }
  at.ground = { x: px(10), y: px(8) };
  at.ore = { x: px(4), y: px(11) };
  at.beyondWater = { x: px(28), y: px(4) };
  at.water = { x: px(24), y: px(4) };
  at.shrouded = at.FAR!;
  return { world, id, at };
}

const S = scene();
const cell = (p: { x: number; y: number }): number => Math.floor(p.y / CELL_PX) * W + Math.floor(p.x / CELL_PX);

function ctx(selection: readonly ActorId[], over: Partial<Omit<ResolveContext, 'world' | 'player' | 'selection'>> = {}): ResolveContext {
  return {
    world: S.world,
    player: 0,
    selection,
    placement: null,
    modes: { repair: false, sell: false, target: null },
    radarOnline: false,
    canScroll: () => true,
    ...over,
  };
}

const mods = (s: string): Mods => ({ ctrl: s.includes('ctrl'), alt: s.includes('alt'), shift: s.includes('shift') });

describe('the resolver table: hover target x selection x modifiers (card 502)', () => {
  const sel = (...roles: string[]): ActorId[] => roles.map((r) => S.id[r]!);
  // [what, selection roles, hover, modifiers, action, cursor]
  const rows: [string, string[], string, string, ActionKind, CursorName][] = [
    // Nothing selected.
    ['none / own unit', [], 'A', '', 'select', 'select'],
    ['none / enemy unit (inspect)', [], 'E', '', 'select', 'select'],
    ['none / own structure', [], 'PP', '', 'select', 'select'],
    ['none / own defense', [], 'P', '', 'select', 'select'],
    ['none / enemy structure (inspect)', [], 'EPP', '', 'select', 'select'],
    ['none / ground', [], 'ground', '', 'none', 'default'],
    ['none / ore', [], 'ore', '', 'none', 'default'],
    ['none / shrouded enemy', [], 'shrouded', '', 'none', 'default'],
    ['none / ctrl ground', [], 'ground', 'ctrl', 'none', 'default'],
    ['none / ctrl own unit', [], 'A', 'ctrl', 'select', 'select'],
    // Two tanks.
    ['tanks / ground', ['A', 'B'], 'ground', '', 'move', 'move'],
    ['tanks / shift ground', ['A', 'B'], 'ground', 'shift', 'move', 'move'],
    ['tanks / ore', ['A', 'B'], 'ore', '', 'move', 'move'],
    ['tanks / enemy unit', ['A', 'B'], 'E', '', 'attack', 'attack'],
    ['tanks / enemy structure', ['A', 'B'], 'EPP', '', 'attack', 'attack'],
    ['tanks / own unit', ['A', 'B'], 'R', '', 'select', 'select'],
    ['tanks / own structure', ['A', 'B'], 'PP', '', 'select', 'select'],
    ['tanks / shrouded enemy reads as ground', ['A', 'B'], 'shrouded', '', 'move', 'move'],
    ['tanks / revealed cell out of reach', ['A', 'B'], 'beyondWater', '', 'noMove', 'no_move'],
    ['tanks / water (blocked: the nearest reachable cell, so move)', ['A', 'B'], 'water', '', 'move', 'move'],
    ['tanks / ctrl ground', ['A', 'B'], 'ground', 'ctrl', 'forceAttack', 'force_attack'],
    ['tanks / ctrl own unit', ['A', 'B'], 'R', 'ctrl', 'forceAttack', 'force_attack'],
    ['tanks / ctrl own structure', ['A', 'B'], 'PP', 'ctrl', 'forceAttack', 'force_attack'],
    ['tanks / ctrl enemy', ['A', 'B'], 'E', 'ctrl', 'forceAttack', 'force_attack'],
    ['tanks / alt enemy', ['A', 'B'], 'E', 'alt', 'forceMove', 'move'],
    ['tanks / alt own unit', ['A', 'B'], 'R', 'alt', 'forceMove', 'move'],
    ['tanks / ctrl alt ground', ['A', 'B'], 'ground', 'ctrl+alt', 'guard', 'guard'],
    ['tanks / ctrl alt enemy', ['A', 'B'], 'E', 'ctrl+alt', 'guard', 'guard'],
    // Harvester with a tank.
    ['harvester / ore', ['H', 'A'], 'ore', '', 'harvest', 'harvest'],
    ['harvester / ground', ['H', 'A'], 'ground', '', 'move', 'move'],
    ['harvester / enemy', ['H'], 'E', '', 'select', 'select'],
    // Engineer.
    ['engineer / enemy structure above 25%', ['N'], 'EPP', '', 'damage', 'capture'],
    ['engineer / own damaged structure', ['N'], 'PP2', '', 'renovate', 'engineer_repair'],
    ['engineer / own full structure', ['N'], 'PP', '', 'select', 'select'],
    ['engineer / enemy unit', ['N'], 'E', '', 'select', 'select'],
    ['engineer / ground', ['N'], 'ground', '', 'move', 'move'],
    ['engineer / ctrl ground (unarmed: a plain move)', ['N'], 'ground', 'ctrl', 'move', 'move'],
    ['engineer first, tank second / enemy structure', ['N', 'A'], 'EPP', '', 'damage', 'capture'],
    ['tank first, engineer second / enemy structure', ['A', 'N'], 'EPP', '', 'attack', 'attack'],
    // Deployer.
    ['MCV alone / itself', ['M'], 'M', '', 'deploy', 'deploy'],
    ['MCV alone / shift itself', ['M'], 'M', 'shift', 'select', 'select'],
    ['MCV with a tank / itself', ['M', 'A'], 'M', '', 'select', 'select'],
    // A damaged vehicle and the service depot.
    ['damaged tank / own depot', ['C'], 'D', '', 'enter', 'enter'],
    ['healthy tank / own depot', ['A'], 'D', '', 'select', 'select'],
    // A structure (a defense) selected alone.
    ['defense / enemy unit', ['P'], 'E', '', 'attack', 'attack'],
    ['defense / ground', ['P'], 'ground', '', 'none', 'default'],
    ['defense / ctrl ground (no force fire for structures)', ['P'], 'ground', 'ctrl', 'none', 'default'],
    ['defense / own unit', ['P'], 'A', '', 'select', 'select'],
    ['defense / shift own unit', ['P'], 'A', 'shift', 'select', 'select'],
    // An enemy selected to inspect it.
    ['inspected enemy / ground', ['E'], 'ground', '', 'none', 'default'],
    ['inspected enemy / own unit', ['E'], 'A', '', 'select', 'select'],
  ];
  it.each(rows)('%s', (_what, roles, hover, m, action, cursor) => {
    const p = S.at[hover]!;
    const r = resolveWorld(ctx(sel(...roles)), p.x, p.y, mods(m));
    expect({ action: r.action, cursor: r.cursor }).toEqual({ action, cursor });
  });

  it('every cursor the resolver names is in the cursor set', () => {
    const names = new Set(CURSOR_SPECS.map((s) => s.name));
    for (const [, , , , , cursor] of rows) expect(names.has(cursor)).toBe(true);
  });

  it('carries the right commands and selections', () => {
    const { id, at } = S;
    const exec = (roles: string[], hover: string, m = ''): Exec => resolveWorld(ctx(sel(...roles)), at[hover]!.x, at[hover]!.y, mods(m)).exec;
    const commands = (list: Command[]): Exec => ({ kind: 'commands', cmds: list });
    expect(exec(['A', 'B'], 'ground')).toEqual(commands([{ t: 'moveGroup', ids: [id.A!, id.B!], cell: cell(at.ground!) }]));
    expect(exec(['A', 'B'], 'E')).toEqual(commands([{ t: 'attack', ids: [id.A!, id.B!], target: id.E! }]));
    expect(exec(['A', 'B'], 'ground', 'ctrl')).toEqual(commands([{ t: 'attack', ids: [id.A!, id.B!], cell: cell(at.ground!) }]));
    expect(exec(['A', 'B'], 'R', 'ctrl')).toEqual(commands([{ t: 'attack', ids: [id.A!, id.B!], target: id.R! }]));
    expect(exec(['A', 'B'], 'E', 'alt')).toEqual(commands([{ t: 'moveGroup', ids: [id.A!, id.B!], cell: cell(at.E!) }]));
    expect(exec(['A', 'B'], 'ground', 'ctrl+alt')).toEqual(commands([{ t: 'mission', ids: [id.A!, id.B!], mission: 'areaGuard', cell: cell(at.ground!) }]));
    expect(exec(['A', 'B'], 'beyondWater')).toEqual({ kind: 'none' });
    expect(exec(['A', 'B'], 'shrouded')).toEqual(commands([{ t: 'moveGroup', ids: [id.A!, id.B!], cell: cell(at.shrouded!) }]));
    expect(exec(['H', 'A'], 'ore')).toEqual(commands([{ t: 'harvest', ids: [id.H!], cell: cell(at.ore!) }, { t: 'moveGroup', ids: [id.A!], cell: cell(at.ore!) }]));
    expect(exec(['N'], 'EPP')).toEqual(commands([{ t: 'enter', ids: [id.N!], target: id.EPP! }]));
    expect(exec(['A', 'N'], 'EPP')).toEqual(commands([{ t: 'enter', ids: [id.N!], target: id.EPP! }, { t: 'attack', ids: [id.A!], target: id.EPP! }]));
    expect(exec(['C'], 'D')).toEqual(commands([{ t: 'enter', ids: [id.C!], target: id.D! }]));
    expect(exec(['M'], 'M')).toEqual(commands([{ t: 'deploy', id: id.M! }]));
    expect(exec(['P'], 'E')).toEqual(commands([{ t: 'attack', ids: [id.P!], target: id.E! }]));
    // Selections: replace, Shift toggles, structures and inspected enemies select alone and never mix with units.
    expect(exec(['A', 'B'], 'R')).toEqual({ kind: 'select', ids: [id.R!] });
    expect(exec(['A', 'B'], 'R', 'shift')).toEqual({ kind: 'select', ids: [id.A!, id.B!, id.R!] });
    expect(exec(['A', 'B'], 'B', 'shift')).toEqual({ kind: 'select', ids: [id.A!] });
    expect(exec(['A', 'B'], 'PP')).toEqual({ kind: 'select', ids: [id.PP!] });
    expect(exec(['A', 'B'], 'PP', 'shift')).toEqual({ kind: 'select', ids: [id.PP!] });
    expect(exec(['P'], 'A', 'shift')).toEqual({ kind: 'select', ids: [id.A!] });
    expect(exec(['E'], 'A', 'shift')).toEqual({ kind: 'select', ids: [id.A!] });
    expect(exec([], 'E')).toEqual({ kind: 'select', ids: [id.E!] });
    expect(exec(['M'], 'M', 'shift')).toEqual({ kind: 'select', ids: [] });
  });

  it('an engineer captures at or below 25% and damages above it', () => {
    const epp = getActor(S.world.state, S.id.EPP!)!;
    const full = epp.health!.hp;
    try {
      epp.health!.hp = Math.floor((epp.health!.max * 25) / 100);
      const r = resolveWorld(ctx([S.id.N!]), S.at.EPP!.x, S.at.EPP!.y, NO_MODS);
      expect({ action: r.action, cursor: r.cursor }).toEqual({ action: 'capture', cursor: 'capture' });
    } finally {
      epp.health!.hp = full;
    }
  });

  it('a deployer that cannot unfold where it stands shows no-deploy, and the click still asks (the advisor says why)', () => {
    const map = mapFromAscii(PICTURE);
    const world = createWorld({ rules, map, seed: 1, players: [{ faction: 'concord', credits: 0 }] });
    world.enqueue({ tick: 0, player: 0, cmd: { t: 'spawn', def: 'mcv', owner: 0, cell: cellAt(map, 23, 4) } });
    stepWorld(world);
    const mcv = world.state.actors.find((a) => a.defId === 'mcv')!;
    world.state.revealed.fill(1);
    const r = resolveWorld({ ...ctx([mcv.id]), world }, px(23), px(4), NO_MODS);
    expect({ action: r.action, cursor: r.cursor, exec: r.exec }).toEqual({ action: 'noDeploy', cursor: 'no_deploy', exec: { kind: 'commands', cmds: [{ t: 'deploy', id: mcv.id }] } });
  });
});

describe('modes (card 502)', () => {
  const at = (role: string): { x: number; y: number } => S.at[role]!;
  const modes = (m: Partial<ResolveContext['modes']>): ResolveContext['modes'] => ({ repair: false, sell: false, target: null, ...m });
  const rows: [string, Partial<ResolveContext['modes']>, string, ActionKind, CursorName][] = [
    ['repair / own damaged structure', { repair: true }, 'PP2', 'repair', 'repair'],
    ['repair / own full structure', { repair: true }, 'PP', 'noRepair', 'no_repair'],
    ['repair / enemy structure', { repair: true }, 'EPP', 'noRepair', 'no_repair'],
    ['repair / own unit', { repair: true }, 'A', 'noRepair', 'no_repair'],
    ['repair / ground', { repair: true }, 'ground', 'noRepair', 'no_repair'],
    ['sell / own structure', { sell: true }, 'PP', 'sell', 'sell'],
    ['sell / own defense', { sell: true }, 'P', 'sell', 'sell'],
    ['sell / enemy structure', { sell: true }, 'EPP', 'noSell', 'no_sell'],
    ['sell / own unit', { sell: true }, 'A', 'noSell', 'no_sell'],
    ['sell / ground', { sell: true }, 'ground', 'noSell', 'no_sell'],
    ['nuke', { target: { power: 'nuke', picked: null } }, 'ground', 'superweapon', 'target_nuke'],
    ['curtain', { target: { power: 'curtain', picked: null } }, 'A', 'superweapon', 'target_curtain'],
    ['chrono, no unit picked yet', { target: { power: 'chrono', picked: null } }, 'A', 'chronoSelect', 'chrono_select'],
    ['chrono, unit picked', { target: { power: 'chrono', picked: 1 } as SuperweaponTarget }, 'ground', 'superweapon', 'target_chrono'],
  ];
  it.each(rows)('%s', (_what, m, hover, action, cursor) => {
    const r = resolveWorld(ctx([S.id.A!], { modes: modes(m) }), at(hover).x, at(hover).y, NO_MODS);
    expect({ action: r.action, cursor: r.cursor }).toEqual({ action, cursor });
    if (action === 'superweapon' || action === 'chronoSelect') expect(r.exec).toEqual({ kind: 'none' });
  });

  it('placement shows placement over a legal spot and blocked otherwise', () => {
    const ok = { ok: true } as SeenPlaceResult;
    const bad = { ok: false } as SeenPlaceResult;
    const p = at('ground');
    expect(resolveWorld(ctx([], { placement: { view: ok } }), p.x, p.y, NO_MODS).action).toBe('place');
    expect(resolveWorld(ctx([], { placement: { view: ok } }), p.x, p.y, NO_MODS).cursor).toBe('placement');
    expect(resolveWorld(ctx([], { placement: { view: bad } }), p.x, p.y, NO_MODS).action).toBe('placeBlocked');
    expect(resolveWorld(ctx([], { placement: { view: null } }), p.x, p.y, NO_MODS).cursor).toBe('no_deploy');
  });
});

describe('pointer-level cases (card 502)', () => {
  const p = (lx: number, ly: number): { lx: number; ly: number; world: { x: number; y: number } | null } => ({ lx, ly, world: lx < 480 ? { x: lx, y: ly } : null });
  it('wait while loading, default off the canvas and over the sidebar, radar over the online radar', () => {
    expect(resolvePointer(ctx([], { loading: true }), p(100, 100), NO_MODS).cursor).toBe('wait');
    expect(resolvePointer(ctx([]), p(-5, 10), NO_MODS).cursor).toBe('default');
    expect(resolvePointer(ctx([]), p(560, 300), NO_MODS)).toMatchObject({ action: 'sidebar', cursor: 'default' });
    expect(resolvePointer(ctx([], { radarOnline: true }), p(560, 80), NO_MODS)).toMatchObject({ action: 'radar', cursor: 'radar' });
    expect(resolvePointer(ctx([], { radarOnline: false }), p(560, 80), NO_MODS)).toMatchObject({ action: 'sidebar', cursor: 'default' });
  });

  it('scrolls in 8 directions on the edges, and shows no-scroll where the map ends', () => {
    const edges: [number, number, string][] = [
      [240, 0, 'n'],
      [639, 0, 'ne'],
      [639, 200, 'e'],
      [639, 399, 'se'],
      [240, 399, 's'],
      [0, 399, 'sw'],
      [0, 200, 'w'],
      [0, 0, 'nw'],
    ];
    for (const [lx, ly, dir] of edges) {
      expect(resolvePointer(ctx([]), p(lx, ly), NO_MODS)).toMatchObject({ action: 'scroll', cursor: `scroll_${dir}` });
      expect(resolvePointer(ctx([], { canScroll: () => false }), p(lx, ly), NO_MODS)).toMatchObject({ action: 'noScroll', cursor: `no_scroll_${dir}` });
    }
    // Only the screen's right edge scrolls over the sidebar: its top row over the credits does not.
    expect(resolvePointer(ctx([]), p(560, 0), NO_MODS).action).toBe('sidebar');
    // A camera that can still go left but not up shows a plain arrow on the left edge.
    const leftOnly = (d: Dir): boolean => d.dx < 0;
    expect(resolvePointer(ctx([], { canScroll: leftOnly }), p(0, 200), NO_MODS).cursor).toBe('scroll_w');
    expect(resolvePointer(ctx([], { canScroll: leftOnly }), p(240, 0), NO_MODS).cursor).toBe('no_scroll_n');
  });
});

describe('right click (card 502)', () => {
  it('cancels in the fixed order and never orders: placement, the sidebar, repair, sell, targeting, a drag, the selection', () => {
    const base = { placing: false, overSidebar: false, repair: false, sell: false, targeting: false, dragging: false };
    const rows: [Partial<typeof base>, string][] = [
      [{ placing: true, overSidebar: true, repair: true, sell: true, targeting: true, dragging: true }, 'cancelPlacement'],
      [{ placing: true }, 'cancelPlacement'],
      [{ overSidebar: true, repair: true, sell: true, targeting: true, dragging: true }, 'sidebar'],
      [{ repair: true, sell: true, targeting: true, dragging: true }, 'cancelRepair'],
      [{ sell: true, targeting: true, dragging: true }, 'cancelSell'],
      [{ targeting: true, dragging: true }, 'cancelTargeting'],
      [{ dragging: true }, 'cancelDrag'],
      [{}, 'clearSelection'],
    ];
    for (const [over, want] of rows) expect(rightClickAction({ ...base, ...over })).toBe(want);
  });
});

describe('structure selection (card 502)', () => {
  it('structures, defenses included, select by single click only: a box never takes them', () => {
    const { id, at, world } = S;
    expect(resolveWorld(ctx([]), at.P!.x, at.P!.y, NO_MODS).exec).toEqual({ kind: 'select', ids: [id.P!] });
    const box = unitsInBox(world.state, 0, { x0: 0, y0: 0, x1: 24 * CELL_PX, y1: 10 * CELL_PX });
    for (const role of ['PP', 'PP2', 'P', 'D']) expect(box).not.toContain(id[role]);
    expect(box).toContain(id.A);
  });
});

describe('the shroud (card 501 rule, card 502 hover)', () => {
  it('an enemy in an unrevealed cell reads as ground; revealed, it is a unit', () => {
    const state = S.world.state;
    const far = S.at.FAR!;
    expect(hoverAt(state, 0, far.x, far.y)).toEqual({ kind: 'ground', cell: cell(far) });
    const c = cell(far);
    state.revealed[c]! |= 1;
    try {
      expect(hoverAt(state, 0, far.x, far.y)).toMatchObject({ kind: 'unit', id: S.id.FAR, own: false });
    } finally {
      state.revealed[c]! &= ~1;
    }
    expect(hoverAt(state, 1, far.x, far.y)).toMatchObject({ kind: 'unit', id: S.id.FAR, own: true });
  });
});

describe('repair and sell on the map (card 502 connects card 405)', () => {
  it('map clicks in repair and sell mode reach toggleRepair and sellStructure, and the sim acts on them', () => {
    const { world, id, at } = scene();
    const issued: Command[] = [];
    const game = { world, localPlayer: 0, issue: (cmd: Command) => issued.push(cmd) };
    const mouse: { onModeClick: ((mode: 'repair' | 'sell', at: { x: number; y: number }) => void) | null } = { onModeClick: null };
    connectModeClicks(mouse, game);
    mouse.onModeClick!('repair', at.PP2!);
    mouse.onModeClick!('sell', at.PP!);
    mouse.onModeClick!('sell', at.ground!);
    mouse.onModeClick!('repair', at.PP!);
    mouse.onModeClick!('sell', at.EPP!);
    expect(issued).toEqual([
      { t: 'toggleRepair', id: id.PP2! },
      { t: 'sellStructure', id: id.PP! },
    ]);
    for (const cmd of issued) world.enqueue({ tick: world.state.tick, player: 0, cmd });
    stepWorld(world);
    expect(getActor(world.state, id.PP2!)!.structure!.repairing).toBe(true);
    expect(getActor(world.state, id.PP!)!.structure!.state).toBe(STRUCTURE_STATE.selling);
  });
});
