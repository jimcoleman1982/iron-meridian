/**
 * The cursor action resolver (card 502, research/06 sections 4 and 6).
 * Every display frame, and again for each left click, this answers one
 * question: what would a left click here do? The answer names the action,
 * the cursor that shows it, and what to execute, so the cursor shown and
 * the click can never disagree.
 *
 * The 1996 scheme: left click does everything, right click only cancels
 * (`rightClickAction`). Inputs are the hover target, the selection, the
 * modifier keys and the UI modes. In order, first match wins:
 *
 * 1. loading: wait;
 * 2. the pointer on a screen edge (the outermost 2 px, sidebarEdge rules):
 *    a scroll arrow for that direction, or the crossed arrow when the
 *    camera is already at the map limit that way;
 * 3. over the sidebar: the radar cursor over the radar window while the
 *    radar is online, else the default arrow (the sidebar takes the click);
 * 4. placing a structure: placement over a legal spot, blocked otherwise;
 * 5. support power targeting (card 802): the power's cursor, and a left
 *    click fires it at the cell (spy plane, paratroopers); the powers card
 *    1002 adds (nuke, curtain, chrono) show their cursor only for now;
 * 6. repair mode: the wrench over an own structure that can be repaired,
 *    no-repair elsewhere; sell mode: the coin over an own structure that
 *    can be sold, no-sell elsewhere;
 * 7. Ctrl + Alt with movers selected: guard area; Ctrl with armed units
 *    (not structures, research/06 section 4) selected: force attack on
 *    anything, own units and bare ground included; Alt with movers: force
 *    move, ignoring whatever is under the cursor;
 * 8. the hover target. An own unit: deploy (or no-deploy) when it is the
 *    one selected unit and deploys, else select (Shift toggles it). Any
 *    structure, or another player's unit: enter for the selected units
 *    that can (engineer capture, damage or renovate, a damaged vehicle at
 *    a service depot), attack for armed ones that can hit it, else select
 *    it on its own (structures always select alone, never mixed with
 *    units; another player's object is selected to inspect it). The
 *    ground: harvest for selected harvesters on revealed ore or gems, move
 *    for movers, no-move when the cell is open ground that no selected
 *    mover can reach (another connectivity zone; a blocked cell or an
 *    unrevealed one reads move), else the default arrow.
 *
 * Hover targets go through `actorVisibleTo`, so an enemy under the shroud
 * reads as bare ground (card 501).
 *
 * UI only: reads the world, never changes it. Orders leave as commands.
 */
import { CELL_PX } from '../core/fixed';
import type { ActorId, PlayerId } from '../core/ids';
import { edgeDirection, type Dir } from '../render/camera';
import { LOGICAL_HEIGHT, LOGICAL_WIDTH } from '../render/view';
import type { Command } from '../sim/commands';
import { actorVisibleTo, isRevealed } from '../sim/map/visibility';
import { zoneOf } from '../sim/map/zones';
import type { Rules } from '../sim/rules/load';
import { canBoard } from '../sim/systems/aircraft';
import { enterAction, type EnterAction } from '../sim/systems/capture';
import { isHarvestable } from '../sim/systems/harvest';
import { canRepair } from '../sim/systems/repair';
import { canSell } from '../sim/systems/sell';
import { deployCheck } from '../sim/systems/structures';
import { powerImplemented, supportPowerRecord } from '../sim/systems/supportPowers';
import { canTargetActor } from '../sim/systems/targeting';
import { isAllied } from '../sim/systems/victory';
import type { Actor, WorldState } from '../sim/types';
import { getActor, type World } from '../sim/world';
import { routePointer, sidebarEdge, sidebarHit } from '../ui/layout';
import type { SuperweaponTarget } from '../ui/sidebarModel';
import { withShroud, type SeenPlaceResult } from './placement';
import { hitBox } from './selection';

export type { SuperweaponTarget };

export const SCROLL_DIR_NAMES = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'] as const;
export type ScrollDirName = (typeof SCROLL_DIR_NAMES)[number];

/** Cursor names: the `<name>` of the atlas sprite `cursor.<name>` (assets/src/ui/cursors.ts CURSOR_SPECS). */
export type CursorName =
  | 'default'
  | `scroll_${ScrollDirName}`
  | `no_scroll_${ScrollDirName}`
  | 'select'
  | 'move'
  | 'no_move'
  | 'attack'
  | 'force_attack'
  | 'enter'
  | 'no_enter'
  | 'deploy'
  | 'no_deploy'
  | 'sell'
  | 'sell_unit'
  | 'no_sell'
  | 'repair'
  | 'no_repair'
  | 'capture'
  | 'engineer_repair'
  | 'heal'
  | 'c4'
  | 'guard'
  | 'target_airstrike'
  | 'target_para'
  | 'target_nuke'
  | 'target_curtain'
  | 'target_chrono'
  | 'radar'
  | 'harvest'
  | 'placement'
  | 'chrono_select'
  | 'wait';

/** What a left click would do. */
export type ActionKind =
  | 'none'
  | 'sidebar'
  | 'wait'
  | 'radar'
  | 'scroll'
  | 'noScroll'
  | 'place'
  | 'placeBlocked'
  | 'superweapon'
  | 'chronoSelect'
  | 'repair'
  | 'noRepair'
  | 'sell'
  | 'noSell'
  | 'guard'
  | 'forceAttack'
  | 'forceMove'
  | 'select'
  | 'deploy'
  | 'noDeploy'
  | 'enter'
  | 'capture'
  | 'damage'
  | 'renovate'
  | 'attack'
  | 'harvest'
  | 'move'
  | 'noMove';

/** What the mouse does with a click: a new selection, commands to issue, or nothing it handles here. */
export type Exec = { kind: 'none' } | { kind: 'select'; ids: ActorId[] } | { kind: 'commands'; cmds: Command[] };

export interface Resolution {
  action: ActionKind;
  cursor: CursorName;
  exec: Exec;
}

/** Modifier keys. `ctrl` is Ctrl or Cmd (a Mac turns Ctrl + click into a right click). */
export interface Mods {
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
}

export const NO_MODS: Mods = { ctrl: false, alt: false, shift: false };

/** The UI state the resolver reads, gathered fresh each frame by the session. */
export interface ResolveContext {
  readonly world: World;
  readonly player: PlayerId;
  readonly selection: readonly ActorId[];
  /** Non-null while a structure is being placed: the verdict at the cursor (null when the footprint is off the map). */
  readonly placement: { view: SeenPlaceResult | null } | null;
  readonly modes: { readonly repair: boolean; readonly sell: boolean; readonly target: SuperweaponTarget | null };
  readonly radarOnline: boolean;
  /** True until the map and the session are ready. */
  readonly loading?: boolean;
  /** Can the camera still move this way (false gives the no-scroll cursor)? */
  canScroll(dir: Dir): boolean;
}

/** Where the pointer is: logical screen pixels, and the world pixel under it (null off the tactical view). */
export interface PointerAt {
  lx: number;
  ly: number;
  world: { x: number; y: number } | null;
}

const NONE: Exec = { kind: 'none' };
const res = (action: ActionKind, cursor: CursorName, exec: Exec = NONE): Resolution => ({ action, cursor, exec });
const cmds = (...list: Command[]): Exec => ({ kind: 'commands', cmds: list });

// ---------------------------------------------------------------- hover target

/** What is under a world pixel, as the local player may know it. */
export type Hover =
  | { kind: 'off' }
  | { kind: 'ground'; cell: number }
  | { kind: 'unit'; id: ActorId; own: boolean; cell: number }
  | { kind: 'structure'; id: ActorId; own: boolean; cell: number };

function fogOf(rules: Pick<Rules, 'flags'> | undefined): boolean {
  return rules?.flags.fogRehides === true;
}

/**
 * The hover target at a world pixel. Units draw over structures, so a unit
 * wins; among units an own one wins, then the topmost (highest id). A
 * structure counts over its solid cells. Projectiles, dying actors and
 * anything the player cannot see (`actorVisibleTo`) do not count.
 */
export function hoverAt(state: WorldState, player: PlayerId, wx: number, wy: number, fog = false): Hover {
  const map = state.map;
  const cx = Math.floor(wx / CELL_PX);
  const cy = Math.floor(wy / CELL_PX);
  if (cx < 0 || cy < 0 || cx >= map.w || cy >= map.h) return { kind: 'off' };
  const cell = cy * map.w + cx;
  let own: Actor | undefined;
  let other: Actor | undefined;
  for (const a of state.actors) {
    // Card 802: a support power's loaner aircraft cannot be selected or ordered.
    if (a.structure || !a.health || a.projectile || a.dead || !a.pos || a.loaner) continue;
    const b = hitBox(a);
    if (!b || wx < b.x0 || wx >= b.x1 || wy < b.y0 || wy >= b.y1) continue;
    if (!actorVisibleTo(state, player, a, fog)) continue;
    if (a.owner === player) own = a;
    else other = a;
  }
  const unit = own ?? other;
  if (unit) return { kind: 'unit', id: unit.id, own: unit.owner === player, cell };
  const bid = state.buildingAt[cell] ?? 0;
  const b = bid !== 0 ? getActor(state, bid) : undefined;
  if (b && !b.dead && b.health && actorVisibleTo(state, player, b, fog)) return { kind: 'structure', id: b.id, own: b.owner === player, cell };
  return { kind: 'ground', cell };
}

// ---------------------------------------------------------------- the selection

interface SelectionInfo {
  /** Own, live actors in the selection, in selection order. */
  own: Actor[];
  /** Own units that can take a move order. */
  movers: Actor[];
  /** Own units (not structures) that carry a weapon: force fire. */
  forceFirers: Actor[];
  harvesters: Actor[];
}

function selectionInfo(state: WorldState, rules: Rules, player: PlayerId, ids: readonly ActorId[]): SelectionInfo {
  const own: Actor[] = [];
  for (const id of ids) {
    const a = getActor(state, id);
    if (a && !a.dead && a.owner === player) own.push(a);
  }
  const movers = own.filter((a) => a.mobile !== undefined && a.pos !== undefined);
  return {
    own,
    movers,
    forceFirers: movers.filter((a) => a.weapon !== undefined),
    harvesters: movers.filter((a) => rules.unitById[a.defId]?.special?.harvester !== undefined),
  };
}

const idsOf = (list: readonly Actor[]): ActorId[] => list.map((a) => a.id);

/**
 * False when no mover can get to the cell's area: the cell is open ground
 * for a mover but in a different connectivity zone from where it stands
 * (across water with no crossing). A blocked cell itself (a tree, water,
 * rock) still reads move, as in the original: the pathfinder takes the
 * unit to the nearest cell it can reach. An unrevealed cell tells the
 * player nothing, so it always reads move.
 */
function reachable(state: WorldState, player: PlayerId, movers: readonly Actor[], cell: number): boolean {
  if (!isRevealed(state, player, cell)) return true;
  const zones = state.map.zones;
  for (const a of movers) {
    const z = zoneOf(zones, a.mobile!.loco, cell);
    if (z === 0 || z === zoneOf(zones, a.mobile!.loco, a.pos!.cell)) return true;
  }
  return false;
}

/**
 * Card 404 harvest order: on an ore or gem cell, the selected harvesters
 * get `harvest` there and every other mover the group move. Null when the
 * move is not on ore or there are no harvesters in it.
 */
export function harvestOrders(state: WorldState, rules: Pick<Rules, 'unitById'>, player: PlayerId, move: Command): Command[] | null {
  if (move.t !== 'moveGroup' || !isHarvestable(state, move.cell)) return null;
  const harvesters: number[] = [];
  const others: number[] = [];
  for (const id of move.ids) {
    const a = getActor(state, id);
    if (a && a.owner === player && !a.dead && rules.unitById[a.defId]?.special?.harvester) harvesters.push(id);
    else others.push(id);
  }
  if (harvesters.length === 0) return null;
  const out: Command[] = [{ t: 'harvest', ids: harvesters, cell: move.cell }];
  if (others.length > 0) out.push({ t: 'moveGroup', ids: others, cell: move.cell });
  return out;
}

// ---------------------------------------------------------------- pieces

/** Repair mode at a hover target: the wrench and a toggleRepair, or no-repair. */
function repairAt(state: WorldState, rules: Rules, player: PlayerId, hover: Hover): Resolution {
  const a = hover.kind === 'structure' ? getActor(state, hover.id) : undefined;
  return a && canRepair(state, rules, player, a) ? res('repair', 'repair', cmds({ t: 'toggleRepair', id: a.id })) : res('noRepair', 'no_repair');
}

/** Sell mode at a hover target: the coin and a sellStructure, or no-sell. */
function sellAt(state: WorldState, rules: Rules, player: PlayerId, hover: Hover): Resolution {
  const a = hover.kind === 'structure' ? getActor(state, hover.id) : undefined;
  return a && canSell(state, rules, player, a) ? res('sell', 'sell', cmds({ t: 'sellStructure', id: a.id })) : res('noSell', 'no_sell');
}

/** The targeting cursor of each support power (card 502's set). */
const POWER_CURSOR: Readonly<Record<string, CursorName>> = {
  nuke: 'target_nuke',
  curtain: 'target_curtain',
  chrono: 'target_chrono',
  spy_plane: 'target_airstrike',
  paratroopers: 'target_para',
  parabombs: 'target_airstrike',
};

/**
 * Support power targeting (card 802): the power's cursor, and for a power
 * the sim can fire, the firePower command at the hovered cell. Powers card
 * 1002 has not built yet show their cursor only (the click does nothing).
 */
function superweaponAt(world: World, target: SuperweaponTarget, hover: Hover): Resolution {
  if (target.power === 'chrono' && target.picked === null) return res('chronoSelect', 'chrono_select');
  const cursor = POWER_CURSOR[target.power] ?? 'target_airstrike';
  if (!powerImplemented(target.power) || hover.kind === 'off') return res('superweapon', cursor);
  const mode = supportPowerRecord(world.rules, target.power)?.targeting;
  if (mode !== 'cell') return res('superweapon', cursor);
  return res('superweapon', cursor, cmds({ t: 'firePower', power: target.power, cell: hover.cell }));
}

const ENTER_RESULT: Record<Exclude<EnterAction, 'none'>, { action: ActionKind; cursor: CursorName }> = {
  capture: { action: 'capture', cursor: 'capture' },
  damage: { action: 'damage', cursor: 'capture' },
  renovate: { action: 'renovate', cursor: 'engineer_repair' },
  depot: { action: 'enter', cursor: 'enter' },
};

/**
 * Orders the selection would take on a target actor: enter for the units
 * that can enter it, attack for armed ones that can hit it (never allies
 * without force fire). The first selected unit with something to do sets
 * the action and cursor. Null when no one has anything to do.
 */
function ordersOn(world: World, player: PlayerId, sel: SelectionInfo, target: Actor): Resolution | null {
  const enter: ActorId[] = [];
  const attack: ActorId[] = [];
  let lead: { action: ActionKind; cursor: CursorName } | null = null;
  const hostile = !isAllied(world.state, player, target.owner);
  for (const a of sel.own) {
    const e = a.mobile ? enterAction(world, a, target) : 'none';
    if (e !== 'none') {
      enter.push(a.id);
      lead ??= ENTER_RESULT[e];
    } else if (hostile && a.weapon && canTargetActor(world, a, target)) {
      attack.push(a.id);
      lead ??= { action: 'attack', cursor: 'attack' };
    }
  }
  if (!lead) return null;
  const list: Command[] = [];
  if (enter.length > 0) list.push({ t: 'enter', ids: enter, target: target.id });
  if (attack.length > 0) list.push({ t: 'attack', ids: attack, target: target.id });
  return res(lead.action, lead.cursor, cmds(...list));
}

/** Selecting an own unit: replace, or with Shift toggle it (a selection holding a structure or someone else's object starts over). */
function selectUnit(state: WorldState, player: PlayerId, selection: readonly ActorId[], id: ActorId, shift: boolean): Resolution {
  if (!shift) return res('select', 'select', { kind: 'select', ids: [id] });
  const unitsOnly = selection.every((s) => {
    const a = getActor(state, s);
    return a !== undefined && a.owner === player && a.mobile !== undefined;
  });
  if (!unitsOnly) return res('select', 'select', { kind: 'select', ids: [id] });
  const ids = selection.includes(id) ? selection.filter((s) => s !== id) : [...selection, id];
  return res('select', 'select', { kind: 'select', ids });
}

/** Deploy at the one selected deployable unit: deploy when the spot is legal as the player sees it, else no-deploy (the click still asks, so the advisor says why). */
function deployAt(state: WorldState, rules: Rules, player: PlayerId, a: Actor): Resolution | null {
  const check = deployCheck(state, rules, a, player);
  if (!check) return null;
  const ok = check.result.cells.length > 0 && withShroud(state, player, check.result).ok;
  return res(ok ? 'deploy' : 'noDeploy', ok ? 'deploy' : 'no_deploy', cmds({ t: 'deploy', id: a.id }));
}

// ---------------------------------------------------------------- the resolver

/** The action at a world pixel on the tactical view (steps 4 to 8 of the file header). */
export function resolveWorld(ctx: ResolveContext, wx: number, wy: number, mods: Mods): Resolution {
  const { world, player } = ctx;
  const { state, rules } = world;
  if (ctx.placement) {
    const v = ctx.placement.view;
    return v?.ok ? res('place', 'placement') : res('placeBlocked', 'no_deploy');
  }
  const hover = hoverAt(state, player, wx, wy, fogOf(rules));
  if (hover.kind === 'off') return res('none', 'default');
  if (ctx.modes.target) return superweaponAt(world, ctx.modes.target, hover);
  if (ctx.modes.repair) return repairAt(state, rules, player, hover);
  if (ctx.modes.sell) return sellAt(state, rules, player, hover);

  const sel = selectionInfo(state, rules, player, ctx.selection);
  const target = hover.kind === 'unit' || hover.kind === 'structure' ? getActor(state, hover.id) : undefined;
  if (mods.ctrl && mods.alt) {
    if (sel.movers.length > 0) return res('guard', 'guard', cmds({ t: 'mission', ids: idsOf(sel.movers), mission: 'areaGuard', cell: hover.cell }));
  } else if (mods.ctrl) {
    if (sel.forceFirers.length > 0) {
      const ids = idsOf(sel.forceFirers);
      return res('forceAttack', 'force_attack', cmds(target ? { t: 'attack', ids, target: target.id } : { t: 'attack', ids, cell: hover.cell }));
    }
  } else if (mods.alt) {
    if (sel.movers.length > 0) return res('forceMove', 'move', cmds({ t: 'moveGroup', ids: idsOf(sel.movers), cell: hover.cell }));
  }

  if (hover.kind === 'unit' && hover.own && target) {
    // Card 801's transport, wired for its live check (card 802): selected infantry board it; a loaded one clicked alone unloads.
    if (!mods.shift && target.cargo) {
      const boarders = sel.own.filter((a) => a.id !== target.id && canBoard(world, a, target));
      if (boarders.length > 0) return res('enter', 'enter', cmds({ t: 'enter', ids: idsOf(boarders), target: target.id }));
      if (ctx.selection.length === 1 && ctx.selection[0] === target.id && target.cargo.length > 0) return res('deploy', 'deploy', cmds({ t: 'unload', ids: [target.id] }));
    }
    const only = ctx.selection.length === 1 && ctx.selection[0] === target.id;
    if (only && !mods.shift && rules.unitById[target.defId]?.deploysTo !== undefined) {
      const d = deployAt(state, rules, player, target);
      if (d) return d;
    }
    return selectUnit(state, player, ctx.selection, target.id, mods.shift);
  }
  if (target) {
    const orders = ordersOn(world, player, sel, target);
    if (orders) return orders;
    // Structures select alone, and another player's object is selected to inspect it (health bar, no orders).
    return res('select', 'select', { kind: 'select', ids: [target.id] });
  }

  // Bare ground (or a shrouded enemy, which reads as ground).
  const cell = hover.cell;
  if (sel.movers.length === 0) return res('none', 'default');
  const move: Command = { t: 'moveGroup', ids: idsOf(sel.movers), cell };
  if (sel.harvesters.length > 0 && isRevealed(state, player, cell)) {
    const harvest = harvestOrders(state, rules, player, move);
    if (harvest) return res('harvest', 'harvest', cmds(...harvest));
  }
  if (!reachable(state, player, sel.movers, cell)) return res('noMove', 'no_move');
  return res('move', 'move', cmds(move));
}

const SCROLL_VECTORS: readonly Dir[] = [
  { dx: 0, dy: -1 },
  { dx: 1, dy: -1 },
  { dx: 1, dy: 0 },
  { dx: 1, dy: 1 },
  { dx: 0, dy: 1 },
  { dx: -1, dy: 1 },
  { dx: -1, dy: 0 },
  { dx: -1, dy: -1 },
];

/** Cursor name for a scroll direction. */
export function scrollCursor(dir: Dir, blocked: boolean): CursorName {
  const i = SCROLL_DIR_NAMES.findIndex((_, k) => SCROLL_VECTORS[k]!.dx === dir.dx && SCROLL_VECTORS[k]!.dy === dir.dy);
  const name = SCROLL_DIR_NAMES[i < 0 ? 0 : i]!;
  return blocked ? `no_scroll_${name}` : `scroll_${name}`;
}

/** The full resolver for a pointer on the canvas (all eight steps of the file header). */
export function resolvePointer(ctx: ResolveContext, at: PointerAt, mods: Mods): Resolution {
  if (ctx.loading) return res('wait', 'wait');
  const route = routePointer(at.lx, at.ly);
  if (route === 'none') return res('none', 'default');
  const edge = sidebarEdge(edgeDirection(at.lx, at.ly, LOGICAL_WIDTH, LOGICAL_HEIGHT), at.lx, at.ly);
  if (edge.dx !== 0 || edge.dy !== 0) {
    const can = ctx.canScroll(edge);
    return res(can ? 'scroll' : 'noScroll', scrollCursor(edge, !can));
  }
  if (route === 'sidebar') {
    return sidebarHit(at.lx, at.ly)?.kind === 'radar' && ctx.radarOnline ? res('radar', 'radar') : res('sidebar', 'default');
  }
  if (!at.world) return res('none', 'default');
  return resolveWorld(ctx, at.world.x, at.world.y, mods);
}

// ---------------------------------------------------------------- right click

/** What a right click does, first match wins. Never an order. */
export type RightClick = 'cancelPlacement' | 'sidebar' | 'cancelRepair' | 'cancelSell' | 'cancelTargeting' | 'cancelDrag' | 'clearSelection';

/**
 * The right click cancel chain (research/06 section 4): placement first
 * (anywhere), then a press over the sidebar goes to the sidebar (hold or
 * cancel a build, card 406), then repair mode, sell mode, superweapon
 * targeting, a drag box in progress, and last the selection.
 */
export function rightClickAction(ctx: { placing: boolean; overSidebar: boolean; repair: boolean; sell: boolean; targeting: boolean; dragging: boolean }): RightClick {
  if (ctx.placing) return 'cancelPlacement';
  if (ctx.overSidebar) return 'sidebar';
  if (ctx.repair) return 'cancelRepair';
  if (ctx.sell) return 'cancelSell';
  if (ctx.targeting) return 'cancelTargeting';
  if (ctx.dragging) return 'cancelDrag';
  return 'clearSelection';
}

// ---------------------------------------------------------------- repair and sell on the map

/** The command a left click on the map sends in repair or sell mode at a world pixel, or null (no-repair, no-sell). */
export function modeClickCommand(world: World, player: PlayerId, mode: 'repair' | 'sell', at: { x: number; y: number }): Command | null {
  const hover = hoverAt(world.state, player, at.x, at.y, fogOf(world.rules));
  const r = mode === 'repair' ? repairAt(world.state, world.rules, player, hover) : sellAt(world.state, world.rules, player, hover);
  return r.exec.kind === 'commands' ? (r.exec.cmds[0] ?? null) : null;
}

/** Connects the mouse's repair and sell map clicks (card 405's `onModeClick`) to the game's commands. */
export function connectModeClicks(
  mouse: { onModeClick: ((mode: 'repair' | 'sell', at: { x: number; y: number }) => void) | null },
  game: { readonly world: World; readonly localPlayer: PlayerId; issue(cmd: Command): void },
): void {
  mouse.onModeClick = (mode, at) => {
    const cmd = modeClickCommand(game.world, game.localPlayer, mode, at);
    if (cmd) game.issue(cmd);
  };
}
