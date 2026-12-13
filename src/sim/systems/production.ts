/**
 * Production (card 403), written from research/01 sections 2 and 4.4,
 * research/03 sections 2 (exit cells), 3 and 6, and research/06 section 3.1.
 *
 * Every player has one queue per category (structure, infantry, vehicle,
 * aircraft, vessel), and every queue holds one item, as in the original
 * (the buildQueue flag off). The categories build at the same time. A
 * queue of more items is a data change: only the head builds, the rest
 * wait as queued and start in turn.
 *
 * Paying as you go. The price is split into `productionPaymentSteps` (54)
 * steps. Each step charges what is left over the steps left, so the steps
 * are even and the last one takes the remainder; `spent` is always exactly
 * what has been paid, and a cancel refunds exactly that into credits. When
 * a step comes due and the player cannot pay it, the step waits (the item
 * shows `waiting`, insufficientFunds fires at most once per two game
 * minutes per player) and is paid the first tick the money is there. A
 * build can start only when the first step can be paid.
 *
 * Build time. `ticks = cost x buildTicksPer1000Credits / 1000 x country
 * bias x difficulty bias / factory count`, then the low power factor of
 * card 402 (`lowPowerBuildTicks`), clamped to 1 to 255 ticks per step (54
 * to 13770 ticks). A def's own buildTimeTicks replaces the cost part. The
 * time is fixed when the item starts or resumes from hold; a power or
 * factory change during the build takes effect at the next resume, as in
 * the original. The 54 steps fall due evenly over exactly `ticks` ticks
 * (a 1000 credit unit takes 720 ticks with one factory, 360 with two).
 *
 * Hold and cancel. holdBuild pauses the head item. cancelBuild works like
 * the right click: it holds a building item, and ends a held or ready one
 * with a full refund of what was spent; `now` ends any item at once. A
 * queueBuild of the same def resumes a held item (left click).
 *
 * Finishing. A structure waits in the slot as ready until placeStructure
 * puts it down (structures.ts clears the slot). Card 801: an aircraft
 * parks on the first free pad among the capable factories (the primary
 * first) and is assigned to it; with every pad taken it starts in the air
 * over the first one and waits in line (pads.ts). Any other unit leaves from the
 * primary factory of its category when that factory can make it, else
 * from the first one (in id order) that can: it appears on the first free
 * exit cell of the factory's `exitCells` (offsets from the top-left cell,
 * tried in order; a factory without a list, and one whose listed cells
 * are all taken, falls back to the ring of cells around its footprint),
 * faces away from the building and drives one more cell clear. With every
 * exit blocked at every capable factory it waits as ready and tries again
 * next tick.
 *
 * Losing access. Each tick, before anything is paid, every item is
 * checked against the tech tree (techTree.ts): an item whose factory,
 * prerequisite or tech level is gone is cancelled with a full refund, so
 * losing the last war factory cancels the tank. The options the player has
 * are compared with last tick's and newOptions and optionsLost fire.
 *
 * Money. Every charge and refund goes through availableFunds, spendFunds
 * and refundFunds: card 404's two pools, stored ore spent first, refunds
 * into credits.
 *
 * The producing flag (StructureState.producing, card 402) is set each tick
 * on the factory that will deliver each building item and cleared on all
 * other structures of the player.
 */
import { idiv } from '../../core/fixed';
import { NO_ACTOR, type ActorId, type PlayerId } from '../../core/ids';
import type { Command } from '../commands';
import type { Rules } from '../rules/load';
import { MISSION, PRODUCTION_CATEGORIES } from '../rules/schema';
import type { Actor, PlayerState, ProductionItem, ProductionQueue, WorldState } from '../types';
import type { World } from '../world';
import { getActor } from '../world';
import { startHarvest } from './harvest';
import { setMission } from './missions';
import { orderMove } from './movement';
import { deliverAircraft } from './pads';
import { lowPowerBuildTicks } from './power';
import { canSpawnAt, spawnUnit } from './spawn';
import {
  buildableIds,
  buildCheck,
  CATEGORY,
  categoryOf,
  factoriesFor,
  factoryCount,
  holdings,
  isFactory,
  type Holdings,
  type ProductionCategory,
} from './techTree';

/** Production item states (`ProductionItem.state`). */
export const PRODUCTION_STATE = { building: 0, held: 1, ready: 2, queued: 3 } as const;

/** Five empty queues, one per category. */
export function emptyProduction(): ProductionQueue[] {
  return PRODUCTION_CATEGORIES.map(() => ({ items: [] }));
}

/** Primary factory per category, none chosen. */
export function emptyPrimaries(): number[] {
  return PRODUCTION_CATEGORIES.map(() => NO_ACTOR);
}

// ---- Money: the two pools (card 404, research/01 section 1.6) ----

/** Money the player can spend now: credits plus stored ore. */
export function availableFunds(p: PlayerState): number {
  return p.credits + p.ore;
}

/** Spends money the player has (check availableFunds first): stored ore first, then credits. */
export function spendFunds(p: PlayerState, amount: number): void {
  const fromOre = amount < p.ore ? amount : p.ore;
  p.ore -= fromOre;
  p.credits -= amount - fromOre;
}

/** Gives money back (a cancel). Refunds always go to credits, the uncapped pool (research/01 section 2.1). */
export function refundFunds(p: PlayerState, amount: number): void {
  p.credits += amount;
}

// ---- Reading the queues ----

/** Items one category may hold: 1 in the original, buildQueueMaxItems with the buildQueue flag. */
export function queueCapacity(rules: Pick<Rules, 'flags' | 'constants'>): number {
  const n = rules.constants.buildQueueMaxItems;
  return rules.flags.buildQueue && n > 1 ? n : 1;
}

/** The head item of a category, or undefined. */
export function headItem(p: PlayerState, category: ProductionCategory): ProductionItem | undefined {
  return p.production[CATEGORY[category]]?.items[0];
}

/** True when the player's structure slot holds a finished structure of this def (placeStructure takes it). */
export function structureReadyInSlot(p: PlayerState | undefined, defId: string): boolean {
  const item = p?.production[CATEGORY.structure]?.items[0];
  return item !== undefined && item.state === PRODUCTION_STATE.ready && item.defId === defId;
}

/** Removes the finished structure from the slot after it was placed, and starts the next queued one. */
export function consumeReadyStructure(world: World, player: PlayerId): void {
  const p = world.state.players[player];
  const q = p?.production[CATEGORY.structure];
  if (!p || !q || q.items[0]?.state !== PRODUCTION_STATE.ready) return;
  q.items.shift();
  startNext(world, p, 'structure');
}

/** What the sidebar shows for an item: progress 0..steps. */
export function itemSteps(rules: Pick<Rules, 'constants'>): number {
  return rules.constants.productionPaymentSteps;
}

/** The charge for the item's next step: what is left over the steps left. */
export function stepCharge(rules: Pick<Rules, 'constants'>, item: ProductionItem): number {
  const left = itemSteps(rules) - item.step;
  return left <= 1 ? item.cost - item.spent : idiv(item.cost - item.spent, left);
}

// ---- Build time ----

/**
 * Build ticks for a def at the player's current factory count and power
 * (see the file header). Exported for the sidebar's estimates and tests.
 */
export function buildTicks(world: World, p: PlayerState, defId: string, h: Holdings = holdings(world.state, world.rules, p.id)): number {
  const rules = world.rules;
  const def = rules.unitById[defId] ?? rules.structureById[defId];
  const category = categoryOf(rules, defId);
  if (!def || !category) return 0;
  const k = rules.constants;
  const steps = k.productionPaymentSteps;
  const factories = factoryCount(rules, h, category);
  const base = def.buildTimeTicks !== undefined ? def.buildTimeTicks * 1000 : def.cost * k.buildTicksPer1000Credits;
  const biased = idiv(base * p.countryBuildPercent * p.difficultyBuildPercent, 1000 * 100 * 100 * factories);
  const powered = lowPowerBuildTicks(rules, p, biased);
  const min = steps;
  const max = steps * k.productionMaxTicksPerStep;
  return powered < min ? min : powered > max ? max : powered;
}

/** Fixes the item's rate now (start or resume), keeping how far it is toward its next step. */
function fixRate(world: World, p: PlayerState, item: ProductionItem, h?: Holdings): void {
  const ticks = buildTicks(world, p, item.defId, h);
  item.clock = item.ticks > 0 ? idiv(item.clock * ticks, item.ticks) : 0;
  item.ticks = ticks;
}

// ---- Events ----

/** Raises insufficientFunds for the player, at most once per insufficientFundsAlertTicks (production, and card 405's repairs). */
export function fundsAlert(world: World, p: PlayerState): void {
  const tick = world.state.tick;
  if (p.fundsAlertTick >= 0 && tick - p.fundsAlertTick < world.rules.constants.insufficientFundsAlertTicks) return;
  p.fundsAlertTick = tick;
  world.events.push({ kind: 'insufficientFunds', tick, player: p.id });
}

function cancelItem(world: World, p: PlayerState, category: ProductionCategory, index: number, reason: string): void {
  const q = p.production[CATEGORY[category]]!;
  const item = q.items[index];
  if (!item) return;
  q.items.splice(index, 1);
  if (item.spent > 0) refundFunds(p, item.spent);
  world.events.push({ kind: 'productionCancelled', tick: world.state.tick, player: p.id, category, defId: item.defId, refund: item.spent, reason });
  if (index === 0) startNext(world, p, category);
}

/** Starts the next queued item when the head left (only with a queue longer than one). */
function startNext(world: World, p: PlayerState, category: ProductionCategory): void {
  const next = p.production[CATEGORY[category]]!.items[0];
  if (!next || next.state !== PRODUCTION_STATE.queued) return;
  next.state = PRODUCTION_STATE.building;
  fixRate(world, p, next);
  world.events.push({ kind: 'buildStarted', tick: world.state.tick, player: p.id, category, defId: next.defId, ticks: next.ticks, resumed: false });
}

// ---- Commands ----

const isCategory = (v: unknown): v is ProductionCategory => (PRODUCTION_CATEGORIES as readonly unknown[]).includes(v);

/** The queueBuild command: start, or resume a held item of the same def. */
export function queueBuildCommand(world: World, player: PlayerId, cmd: Extract<Command, { t: 'queueBuild' }>): void {
  const state = world.state;
  const p = state.players[player];
  if (!p || typeof cmd.def !== 'string') return;
  const tick = state.tick;
  const refuse = (reason: string): void => {
    world.events.push({ kind: 'buildRefused', tick, player, defId: cmd.def, reason });
  };
  const category = categoryOf(world.rules, cmd.def);
  if (!category) return refuse('unknown');
  const q = p.production[CATEGORY[category]]!;
  const head = q.items[0];
  if (head && head.defId === cmd.def && head.state === PRODUCTION_STATE.held) {
    head.state = PRODUCTION_STATE.building;
    fixRate(world, p, head);
    world.events.push({ kind: 'buildStarted', tick, player, category, defId: head.defId, ticks: head.ticks, resumed: true });
    return;
  }
  if (q.items.length >= queueCapacity(world.rules)) return refuse('busy');
  const h = holdings(state, world.rules, player);
  const reason = buildCheck(state, world.rules, p, cmd.def, h);
  if (reason !== 'ok') return refuse(reason);
  const def = world.rules.unitById[cmd.def] ?? world.rules.structureById[cmd.def]!;
  const item: ProductionItem = {
    defId: def.id,
    state: q.items.length === 0 ? PRODUCTION_STATE.building : PRODUCTION_STATE.queued,
    step: 0,
    spent: 0,
    cost: def.cost,
    ticks: 0,
    clock: 0,
    waiting: false,
  };
  if (item.state === PRODUCTION_STATE.building && availableFunds(p) < stepCharge(world.rules, item)) {
    fundsAlert(world, p);
    return refuse('funds');
  }
  q.items.push(item);
  if (item.state !== PRODUCTION_STATE.building) return;
  fixRate(world, p, item, h);
  world.events.push({ kind: 'buildStarted', tick, player, category, defId: item.defId, ticks: item.ticks, resumed: false });
}

/** The holdBuild command. */
export function holdBuildCommand(world: World, player: PlayerId, cmd: Extract<Command, { t: 'holdBuild' }>): void {
  const p = world.state.players[player];
  if (!p || !isCategory(cmd.category)) return;
  const item = headItem(p, cmd.category);
  if (!item || item.state !== PRODUCTION_STATE.building) return;
  item.state = PRODUCTION_STATE.held;
  item.waiting = false;
  world.events.push({ kind: 'productionHeld', tick: world.state.tick, player, category: cmd.category, defId: item.defId });
}

/** The cancelBuild command: hold a building item first (unless `now`), end a held or ready one with a refund. */
export function cancelBuildCommand(world: World, player: PlayerId, cmd: Extract<Command, { t: 'cancelBuild' }>): void {
  const p = world.state.players[player];
  if (!p || !isCategory(cmd.category)) return;
  const q = p.production[CATEGORY[cmd.category]]!;
  // With a queue, a cancel takes the last item first (the newest), as queues usually do.
  const index = q.items.length - 1;
  const item = q.items[index];
  if (!item) return;
  if (item.state === PRODUCTION_STATE.building && cmd.now !== true) {
    holdBuildCommand(world, player, { t: 'holdBuild', category: cmd.category });
    return;
  }
  cancelItem(world, p, cmd.category, index, 'player');
}

/** The setPrimary command: a finished factory of the player's becomes primary for its category. */
export function setPrimaryCommand(world: World, player: PlayerId, cmd: Extract<Command, { t: 'setPrimary' }>): void {
  const state = world.state;
  const p = state.players[player];
  if (!p || !Number.isInteger(cmd.id)) return;
  const a = getActor(state, cmd.id);
  const category = a ? world.rules.structureById[a.defId]?.produces : undefined;
  if (!a || !category) return;
  if (isFactory(world.rules, a, player, category) === NO_ACTOR) return;
  p.primaryFactory[CATEGORY[category]] = a.id;
}

// ---- Delivery ----

/** Facing (0..255, 0 north, clockwise) for a one-cell step dx, dy in -1..1. */
function stepFacing(dx: number, dy: number): number {
  if (dx === 0) return dy < 0 ? 0 : 128;
  if (dy === 0) return dx > 0 ? 64 : 192;
  if (dx > 0) return dy < 0 ? 32 : 96;
  return dy < 0 ? 224 : 160;
}

const sign = (v: number): number => (v > 0 ? 1 : v < 0 ? -1 : 0);

/** The eight neighbor steps, clockwise from north. */
const STEPS: readonly (readonly [number, number])[] = [
  [0, -1],
  [1, -1],
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [-1, -1],
];

/**
 * Cells a factory's units may appear on, in order: its exitCells, then the
 * ring of cells around its footprint (bib row included), bottom row first.
 */
export function exitCellsOf(state: WorldState, rules: Rules, factory: Actor): number[] {
  const def = rules.structureById[factory.defId];
  if (!def || !factory.structure) return [];
  const w = state.map.w;
  const h = state.map.h;
  const origin = factory.structure.origin;
  const ox = origin % w;
  const oy = (origin - ox) / w;
  const out: number[] = [];
  const add = (x: number, y: number): void => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const c = y * w + x;
    if (!out.includes(c)) out.push(c);
  };
  for (const [dx, dy] of def.exitCells) add(ox + dx, oy + dy);
  const x0 = ox - 1;
  const x1 = ox + def.footprint.w;
  const y0 = oy - 1;
  const y1 = oy + def.footprint.h + (def.footprint.bib ? 1 : 0);
  for (let x = x0; x <= x1; x++) add(x, y1);
  for (let y = y1 - 1; y > y0; y--) {
    add(x0, y);
    add(x1, y);
  }
  for (let x = x0; x <= x1; x++) add(x, y0);
  return out;
}

/**
 * The cell one step clear of the exit: straight away from the factory's
 * center when free, else the free neighbor nearest that direction, else
 * -1. Returns the step too, for the unit's facing.
 */
function clearCell(world: World, defId: string, owner: PlayerId, factory: Actor, exit: number): { cell: number; dx: number; dy: number } {
  const state = world.state;
  const w = state.map.w;
  const def = world.rules.structureById[factory.defId]!;
  const origin = factory.structure!.origin;
  const ox = origin % w;
  const oy = (origin - ox) / w;
  const ex = exit % w;
  const ey = (exit - ex) / w;
  // Away from the building's center, in half cells.
  const vx = (ex - ox) * 2 + 1 - def.footprint.w;
  const vy = (ey - oy) * 2 + 1 - def.footprint.h;
  const ax = vx < 0 ? -vx : vx;
  const ay = vy < 0 ? -vy : vy;
  const sx = ax * 2 >= ay ? sign(vx) : 0;
  const sy = ay * 2 >= ax ? sign(vy) : 0;
  let first = STEPS.findIndex(([dx, dy]) => dx === sx && dy === sy);
  if (first < 0) first = 4;
  // The preferred step, then alternately one more turn each way.
  for (let k = 0; k < 8; k++) {
    const turn = k === 0 ? 0 : (k & 1) === 1 ? (k + 1) >> 1 : -(k >> 1);
    const [dx, dy] = STEPS[(first + turn + 8) % 8]!;
    const x = ex + dx;
    const y = ey + dy;
    if (x < 0 || y < 0 || x >= w || y >= state.map.h) continue;
    const c = y * w + x;
    if (canSpawnAt(world, defId, owner, c)) return { cell: c, dx, dy };
  }
  return { cell: -1, dx: sx, dy: sy === 0 && sx === 0 ? 1 : sy };
}

/** The factory a unit leaves from: the primary when it can make the def, else the first capable one. */
function deliveringFactories(world: World, p: PlayerState, category: ProductionCategory, defId: string, h: Holdings): Actor[] {
  const capable = factoriesFor(world.rules, h, defId);
  const primaryId = p.primaryFactory[CATEGORY[category]] ?? NO_ACTOR;
  const i = capable.findIndex((a) => a.id === primaryId);
  if (i > 0) capable.unshift(...capable.splice(i, 1));
  return capable;
}

/** Puts a finished unit out of a factory. True when it left. */
function deliverUnit(world: World, p: PlayerState, category: ProductionCategory, item: ProductionItem, h: Holdings): boolean {
  const factories = deliveringFactories(world, p, category, item.defId, h);
  if (world.rules.unitById[item.defId]?.kind === 'aircraft') {
    // Card 801: an aircraft parks on a free pad of its factory type (the primary first) and is assigned to it.
    const unit = deliverAircraft(world, item.defId, p.id, factories);
    if (!unit) return false;
    const factory = unit.air?.pad ? unit.air.pad : (factories[0]?.id ?? NO_ACTOR);
    world.events.push({ kind: 'unitProduced', tick: world.state.tick, id: unit.id, owner: p.id, defId: unit.defId, factory });
    return true;
  }
  for (const factory of factories) {
    for (const exit of exitCellsOf(world.state, world.rules, factory)) {
      if (!canSpawnAt(world, item.defId, p.id, exit)) continue;
      const clear = clearCell(world, item.defId, p.id, factory, exit);
      const unit = spawnUnit(world, item.defId, p.id, exit, { facing: stepFacing(clear.dx, clear.dy), mission: MISSION.guard, home: clear.cell >= 0 ? clear.cell : exit });
      if (!unit) continue;
      // Card 404: a new harvester goes straight to work.
      if (unit.harvester) startHarvest(world, unit);
      else if (clear.cell >= 0 && unit.mobile) {
        setMission(unit, MISSION.move);
        orderMove(world, unit, clear.cell);
      }
      world.events.push({ kind: 'unitProduced', tick: world.state.tick, id: unit.id, owner: p.id, defId: unit.defId, factory: factory.id });
      return true;
    }
  }
  return false;
}

// ---- The factories phase ----

/** Pays the due steps of a building item. */
function advance(world: World, p: PlayerState, category: ProductionCategory, item: ProductionItem): void {
  const steps = itemSteps(world.rules);
  item.clock += steps;
  while (item.step < steps && item.clock >= item.ticks) {
    const charge = stepCharge(world.rules, item);
    if (availableFunds(p) < charge) {
      // Hold the due step; it is paid the first tick the money is there.
      // Back off one tick's worth so next tick's add brings it due again.
      item.clock = item.ticks - steps;
      if (!item.waiting) fundsAlert(world, p);
      item.waiting = true;
      return;
    }
    item.waiting = false;
    spendFunds(p, charge);
    item.spent += charge;
    item.step++;
    item.clock -= item.ticks;
    world.events.push({ kind: 'buildProgress', tick: world.state.tick, player: p.id, category, defId: item.defId, step: item.step, steps });
  }
  if (item.step >= steps) {
    item.state = PRODUCTION_STATE.ready;
    item.clock = 0;
    if (category === 'structure') world.events.push({ kind: 'structureReady', tick: world.state.tick, owner: p.id, defId: item.defId });
  }
}

/** The factory each building item would come out of, for the producing flags. */
function producingFactory(world: World, p: PlayerState, category: ProductionCategory, item: ProductionItem, h: Holdings): ActorId {
  return deliveringFactories(world, p, category, item.defId, h)[0]?.id ?? NO_ACTOR;
}

/** Keeps the primary factory of each category pointing at a live, finished factory: the first one built when unset or lost. */
function refreshPrimaries(world: World, p: PlayerState, h: Holdings): void {
  PRODUCTION_CATEGORIES.forEach((category, i) => {
    const id = p.primaryFactory[i] ?? NO_ACTOR;
    if (id !== NO_ACTOR && isFactory(world.rules, getActor(world.state, id), p.id, category) !== NO_ACTOR) return;
    const first = h.structures.find((a) => world.rules.structureById[a.defId]?.produces === category);
    p.primaryFactory[i] = first?.id ?? NO_ACTOR;
  });
}

function updatePlayer(world: World, p: PlayerState): void {
  const state = world.state;
  const rules = world.rules;
  const h = holdings(state, rules, p.id);
  refreshPrimaries(world, p, h);
  // Access lost: cancel what can no longer be built, newest first so a queue's head goes last.
  PRODUCTION_CATEGORIES.forEach((category, ci) => {
    const items = p.production[ci]!.items;
    for (let i = items.length - 1; i >= 0; i--) {
      const reason = buildCheck(state, rules, p, items[i]!.defId, h);
      if (reason !== 'ok') cancelItem(world, p, category, i, reason);
    }
  });
  const producing = new Set<ActorId>();
  PRODUCTION_CATEGORIES.forEach((category, ci) => {
    const item = p.production[ci]!.items[0];
    if (!item) return;
    if (item.state === PRODUCTION_STATE.building) {
      advance(world, p, category, item);
      if (item.state === PRODUCTION_STATE.building) producing.add(producingFactory(world, p, category, item, h));
    }
    if (item.state === PRODUCTION_STATE.ready && category !== 'structure' && deliverUnit(world, p, category, item, h)) {
      p.production[ci]!.items.shift();
      startNext(world, p, category);
    }
  });
  for (const a of state.actors) if (a.structure && a.owner === p.id) a.structure.producing = producing.has(a.id);
  // Options: what the player can build now against last tick.
  const now = buildableIds(state, rules, p, h);
  const before = new Set(p.options);
  const after = new Set(now);
  const added = now.filter((id) => !before.has(id));
  const lost = p.options.filter((id) => !after.has(id));
  if (added.length > 0) world.events.push({ kind: 'newOptions', tick: state.tick, player: p.id, ids: added });
  if (lost.length > 0) world.events.push({ kind: 'optionsLost', tick: state.tick, player: p.id, ids: lost });
  if (added.length > 0 || lost.length > 0) p.options = now;
}

/** The factories phase: every player's production, in player order. */
export function updateProduction(world: World): void {
  for (const p of world.state.players) updatePlayer(world, p);
}
