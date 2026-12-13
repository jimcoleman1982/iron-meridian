import { describe, expect, it } from 'vitest';
import { SIDEBAR_LAYOUT as ART_LAYOUT } from '../../assets/src/ui/chrome';
import { createGame } from '../../src/game/session';
import { harvestOrders, rightClickAction } from '../../src/input/orderResolver';
import { SidebarInput } from '../../src/input/sidebarInput';
import type { Command } from '../../src/sim/commands';
import { defaultRules } from '../../src/sim/rules/load';
import { stepWorld } from '../../src/sim/tick';
import { createWorld } from '../../src/sim/world';
import { PRODUCTION_STATE } from '../../src/sim/systems/production';
import { CATEGORY } from '../../src/sim/systems/techTree';
import { CreditsRoll, ledGlyphs, rollStep } from '../../src/ui/credits';
import { iconLeftClick, iconRightClick, iconState } from '../../src/ui/icons';
import { inSidebar, routePointer, SIDEBAR_LAYOUT, sidebarEdge, sidebarHit } from '../../src/ui/layout';
import { harvesterPips } from '../../src/ui/pips';
import { powerBarHeight, powerColor, SpringLevel } from '../../src/ui/powerBar';
import { SidebarModel, TOOLTIP_DELAY_MS } from '../../src/ui/sidebarModel';
import { clampScroll, maxScroll, Strip, stripIds, visibleIcons } from '../../src/ui/strip';
import { cellAt, mapFromAscii } from '../helpers/mapFromAscii';

const rules = defaultRules();

describe('sidebar layout', () => {
  it('matches the layout the chrome art was drawn for', () => {
    expect(SIDEBAR_LAYOUT).toEqual(ART_LAYOUT);
  });

  it('routes points: x 480 and right is the sidebar, the rest the map, off the canvas nowhere', () => {
    expect(routePointer(479, 200)).toBe('map');
    expect(routePointer(480, 200)).toBe('sidebar');
    expect(routePointer(639, 399)).toBe('sidebar');
    expect(routePointer(640, 10)).toBe('none');
    expect(routePointer(-1, 10)).toBe('none');
    expect(inSidebar(100, 100)).toBe(false);
  });

  it('hit tests icons, arrows, buttons, radar and tab', () => {
    expect(sidebarHit(400, 100)).toBeNull();
    expect(sidebarHit(496, 180)).toEqual({ kind: 'icon', column: 0, slot: 0 });
    expect(sidebarHit(559, 371)).toEqual({ kind: 'icon', column: 0, slot: 3 });
    expect(sidebarHit(566, 228)).toEqual({ kind: 'icon', column: 1, slot: 1 });
    expect(sidebarHit(562, 200)).toEqual({ kind: 'panel' });
    expect(sidebarHit(500, 380)).toEqual({ kind: 'arrow', column: 0, dir: 'up' });
    expect(sidebarHit(530, 380)).toEqual({ kind: 'arrow', column: 0, dir: 'down' });
    expect(sidebarHit(600, 390)).toEqual({ kind: 'arrow', column: 1, dir: 'down' });
    expect(sidebarHit(500, 160)).toEqual({ kind: 'button', button: 'repair' });
    expect(sidebarHit(550, 160)).toEqual({ kind: 'button', button: 'sell' });
    expect(sidebarHit(600, 160)).toEqual({ kind: 'button', button: 'map' });
    expect(sidebarHit(550, 80)).toEqual({ kind: 'radar' });
    expect(sidebarHit(550, 5)).toEqual({ kind: 'tab' });
  });

  it('edge scrolling ignores the sidebar except the right edge band', () => {
    expect(sidebarEdge({ dx: 0, dy: -1 }, 600, 0)).toEqual({ dx: 0, dy: 0 });
    expect(sidebarEdge({ dx: 0, dy: 1 }, 520, 399)).toEqual({ dx: 0, dy: 0 });
    expect(sidebarEdge({ dx: 1, dy: 0 }, 639, 200)).toEqual({ dx: 1, dy: 0 });
    expect(sidebarEdge({ dx: 0, dy: -1 }, 200, 0)).toEqual({ dx: 0, dy: -1 });
  });
});

describe('build strips', () => {
  it('scroll by whole icons and stop at the ends', () => {
    expect(maxScroll(3)).toBe(0);
    expect(maxScroll(7)).toBe(3);
    expect(clampScroll(9, 7)).toBe(3);
    expect(clampScroll(-2, 7)).toBe(0);
    const s = new Strip();
    s.setIds(['a', 'b', 'c', 'd', 'e', 'f']);
    expect(s.canScroll('up')).toBe(false);
    expect(s.scrollBy('up')).toBe(false);
    expect(s.scrollBy('down')).toBe(true);
    expect(s.scrollBy('down')).toBe(true);
    expect(s.scrollBy('down')).toBe(false);
    expect(s.scroll).toBe(2);
    expect(s.idAtSlot(0)).toBe('c');
    expect(s.idAtSlot(3)).toBe('f');
    expect(s.idAtSlot(4)).toBeUndefined();
    // A shorter list pulls the scroll back in.
    s.setIds(['a', 'b', 'c', 'd', 'e']);
    expect(s.scroll).toBe(1);
  });

  it('slides 12 px per game frame, 4 frames per icon, and shows the right icons', () => {
    const s = new Strip();
    s.setIds(['a', 'b', 'c', 'd', 'e', 'f']);
    s.scrollBy('down');
    s.animate(1000 / 15);
    expect(s.offsetPx).toBe(12);
    expect(s.visible().map((v) => v.id)).toEqual(['a', 'b', 'c', 'd', 'e']);
    for (let i = 0; i < 3; i++) s.animate(1000 / 15);
    expect(s.offsetPx).toBe(48);
    s.animate(1000 / 15);
    expect(s.offsetPx).toBe(48);
    expect(s.visible()).toEqual([
      { index: 1, id: 'b', y: 0 },
      { index: 2, id: 'c', y: 48 },
      { index: 3, id: 'd', y: 96 },
      { index: 4, id: 'e', y: 144 },
    ]);
    expect(visibleIcons(2, 0).map((v) => v.index)).toEqual([0, 1]);
  });

  it('lists structures left and units right, buildable or in production, in content order', () => {
    const p = {
      options: ['refinery', 'power_plant', 'rifle_infantry'],
      production: [{ items: [] }, { items: [] }, { items: [{ defId: 'light_tank' }] }, { items: [] }, { items: [] }],
    } as never;
    expect(stripIds(rules, p)).toEqual([
      ['power_plant', 'refinery'],
      ['rifle_infantry', 'light_tank'],
    ]);
  });
});

describe('icon states and click rules', () => {
  const item = (defId: string, state: number, step = 10, waiting = false) => ({ defId, state, step, waiting });
  it('resolves the state from the head item and canBuild', () => {
    expect(iconState(undefined, 'power_plant', true).kind).toBe('idle');
    expect(iconState(undefined, 'power_plant', false)).toMatchObject({ kind: 'dark', busy: false });
    expect(iconState(item('power_plant', PRODUCTION_STATE.building, 20), 'power_plant', true)).toMatchObject({ kind: 'building', step: 20 });
    expect(iconState(item('power_plant', PRODUCTION_STATE.building, 20, true), 'power_plant', true)).toMatchObject({ kind: 'building', waiting: true });
    expect(iconState(item('power_plant', PRODUCTION_STATE.held, 7), 'power_plant', true)).toMatchObject({ kind: 'held', step: 7 });
    expect(iconState(item('power_plant', PRODUCTION_STATE.ready, 54), 'power_plant', true).kind).toBe('ready');
    expect(iconState(item('refinery', PRODUCTION_STATE.building), 'power_plant', true)).toMatchObject({ kind: 'dark', busy: true });
  });

  it('left click starts, resumes, places or refuses; right click holds, then cancels', () => {
    const v = (kind: 'idle' | 'building' | 'held' | 'ready' | 'dark', busy = false) => ({ kind, step: 0, waiting: false, busy });
    expect(iconLeftClick(v('idle'), 'power_plant', 'structure')).toEqual({ kind: 'command', cmd: { t: 'queueBuild', def: 'power_plant' } });
    expect(iconLeftClick(v('held'), 'power_plant', 'structure')).toEqual({ kind: 'command', cmd: { t: 'queueBuild', def: 'power_plant' } });
    expect(iconLeftClick(v('ready'), 'power_plant', 'structure')).toEqual({ kind: 'place', defId: 'power_plant' });
    expect(iconLeftClick(v('ready'), 'light_tank', 'vehicle')).toEqual({ kind: 'none' });
    expect(iconLeftClick(v('building'), 'power_plant', 'structure')).toEqual({ kind: 'refused', reason: 'busy' });
    expect(iconLeftClick(v('dark', true), 'refinery', 'structure')).toEqual({ kind: 'refused', reason: 'busy' });
    expect(iconLeftClick(v('dark'), 'refinery', 'structure')).toEqual({ kind: 'refused', reason: 'unavailable' });
    expect(iconRightClick(v('building'), 'structure')).toEqual({ kind: 'command', cmd: { t: 'cancelBuild', category: 'structure' } });
    expect(iconRightClick(v('held'), 'structure')).toEqual({ kind: 'command', cmd: { t: 'cancelBuild', category: 'structure', now: true } });
    expect(iconRightClick(v('ready'), 'structure')).toEqual({ kind: 'command', cmd: { t: 'cancelBuild', category: 'structure', now: true } });
    expect(iconRightClick(v('idle'), 'structure')).toEqual({ kind: 'none' });
    expect(iconRightClick(v('dark', true), 'structure')).toEqual({ kind: 'none' });
  });
});

describe('credits roll', () => {
  it('moves an eighth of the gap, at least 1 and at most 143', () => {
    expect(rollStep(0, 8000)).toBe(143);
    expect(rollStep(0, 800)).toBe(100);
    expect(rollStep(0, 5)).toBe(1);
    expect(rollStep(100, 0)).toBe(-12);
    expect(rollStep(5, 5)).toBe(0);
  });

  it('rises every 2 ticks and falls every 4, with a tick hook per step', () => {
    const r = new CreditsRoll(0);
    const sounds: number[] = [];
    r.onStep = (d) => sounds.push(d);
    expect(r.tick(800)).toBe(0);
    expect(r.tick(800)).toBe(100);
    expect(r.shown).toBe(100);
    const f = new CreditsRoll(1000);
    f.onStep = (d) => sounds.push(d);
    expect([f.tick(200), f.tick(200), f.tick(200), f.tick(200)]).toEqual([0, 0, 0, -100]);
    expect(sounds).toEqual([1, -1]);
    // It always arrives exactly.
    for (let i = 0; i < 2000; i++) r.tick(9999);
    expect(r.shown).toBe(9999);
  });

  it('sets LED glyphs right aligned after the dollar sign', () => {
    expect(ledGlyphs(300, 6)).toEqual(['dollar', 'blank', 'blank', 'blank', '3', '0', '0']);
    expect(ledGlyphs(1234567, 6)).toEqual(['dollar', '1', '2', '3', '4', '5', '6', '7']);
  });
});

describe('power bar', () => {
  it('fills a fifth of what is left per 100 units and never fills', () => {
    expect(powerBarHeight(0, 212)).toBe(0);
    expect(powerBarHeight(100, 212)).toBe(42);
    expect(powerBarHeight(50, 212)).toBe(21);
    expect(powerBarHeight(200, 212)).toBe(42 + 34);
    expect(powerBarHeight(150, 212)).toBe(42 + 17);
    let last = 0;
    for (let v = 0; v <= 5000; v += 50) {
      const h = powerBarHeight(v, 212);
      expect(h).toBeGreaterThanOrEqual(last);
      expect(h).toBeLessThan(212);
      last = h;
    }
  });

  it('is green when output meets drain, yellow when short, red when drain is over twice output', () => {
    expect(powerColor(100, 100)).toBe('green');
    expect(powerColor(0, 0)).toBe('green');
    expect(powerColor(100, 101)).toBe('yellow');
    expect(powerColor(100, 200)).toBe('yellow');
    expect(powerColor(100, 201)).toBe('red');
    expect(powerColor(0, 10)).toBe('red');
  });

  it('springs to a new level with a small bounce and settles exactly', () => {
    const s = new SpringLevel(0);
    s.set(42);
    let peak = 0;
    for (let i = 0; i < 120; i++) {
      s.update(1000 / 60);
      peak = Math.max(peak, s.value);
    }
    expect(s.value).toBe(42);
    expect(s.settled).toBe(true);
    expect(peak).toBeGreaterThan(42);
    expect(peak).toBeLessThanOrEqual(42 + 6);
  });
});

describe('click routing', () => {
  it('right click cancels placement first, then the sidebar, repair, sell, a drag, the selection', () => {
    const base = { placing: false, overSidebar: false, repair: false, sell: false, targeting: false, dragging: false };
    expect(rightClickAction({ ...base, placing: true, overSidebar: true, repair: true })).toBe('cancelPlacement');
    expect(rightClickAction({ ...base, overSidebar: true, repair: true })).toBe('sidebar');
    expect(rightClickAction({ ...base, repair: true, sell: true })).toBe('cancelRepair');
    expect(rightClickAction({ ...base, sell: true, dragging: true })).toBe('cancelSell');
    expect(rightClickAction({ ...base, dragging: true })).toBe('cancelDrag');
    expect(rightClickAction(base)).toBe('clearSelection');
  });

  it('a harvester click on ore sends harvest, others still move', () => {
    const map = mapFromAscii(`
      . . . . . .
      . 1 . . o .
      . . . . . .
      . . . . . 2`);
    const world = createWorld({ rules, map, seed: 1, players: [{ faction: 'concord', credits: 0, ai: false }] });
    world.enqueue({ tick: 0, player: 0, cmd: { t: 'spawn', def: 'harvester', owner: 0, cell: cellAt(map, 0, 3) } });
    world.enqueue({ tick: 0, player: 0, cmd: { t: 'spawn', def: 'medium_tank', owner: 0, cell: cellAt(map, 1, 3) } });
    stepWorld(world);
    const state = world.state;
    const harv = state.actors.find((a) => a.defId === 'harvester')!;
    const tank = state.actors.find((a) => a.defId === 'medium_tank')!;
    const ore = cellAt(map, 4, 1);
    expect(state.map.resType[ore]).not.toBe(0);
    expect(harvestOrders(state, rules, 0, { t: 'moveGroup', ids: [harv.id, tank.id], cell: ore })).toEqual([
      { t: 'harvest', ids: [harv.id], cell: ore },
      { t: 'moveGroup', ids: [tank.id], cell: ore },
    ]);
    expect(harvestOrders(state, rules, 0, { t: 'moveGroup', ids: [tank.id], cell: ore })).toBeNull();
    expect(harvestOrders(state, rules, 0, { t: 'moveGroup', ids: [harv.id], cell: cellAt(map, 2, 2) })).toBeNull();
  });
});

describe('the sidebar on a live game', () => {
  /** A game where player 0's MCV has deployed, a sidebar model and input on it, and the commands it sent. */
  function setup() {
    const map = mapFromAscii(`
      . . . . . . . . . . . .
      . . . . . . . . . . . .
      . . . . . 1 . . . . . .
      . . . . . . . . . . . .
      . . . . . . . . . . . .
      . . . . . . . . . . . .
      . . . . . . . . . . . .
      . . . . . . . . . . . .
      . . . . . . . . . . . .
      . . . . . . . . . . . .
      . . . . . . . . . . . .
      . . . . . . . . . . . 2`);
    const game = createGame(map, rules);
    game.step();
    const mcv = game.world.state.actors.find((a) => a.defId === 'mcv' && a.owner === 0)!;
    game.issue({ t: 'deploy', id: mcv.id });
    // Deploy, then the yard's build-up.
    for (let i = 0; i < 200; i++) game.step();
    const sent: Command[] = [];
    const placed: string[] = [];
    const sidebarGame = { world: game.world, localPlayer: 0, issue: (cmd: Command) => (sent.push(cmd), game.issue(cmd)) };
    const model = new SidebarModel(0);
    const input = new SidebarInput(model, sidebarGame, { active: false, start: (id: string) => placed.push(id) });
    const frame = (): void => model.update(game.world.state, game.world.rules, 1000 / 60);
    frame();
    return { game, model, input, sent, placed, frame };
  }

  it('lists what the yard can build and starts the power plant from its icon', () => {
    const { game, model, input, sent, frame } = setup();
    const p = game.world.state.players[0]!;
    expect(model.strips[0].ids).toContain('power_plant');
    const slot = model.strips[0].ids.indexOf('power_plant');
    // A left click on the tactical view's side of the line never reaches the sidebar.
    expect(routePointer(479, 180 + slot * 48)).toBe('map');
    input.down(500, 180 + slot * 48 + 10, 0);
    expect(sent).toEqual([{ t: 'queueBuild', def: 'power_plant' }]);
    game.step();
    game.step();
    frame();
    expect(p.production[CATEGORY.structure]!.items[0]).toMatchObject({ defId: 'power_plant', state: PRODUCTION_STATE.building });
    expect(model.iconView(game.world.state, rules, 'power_plant').kind).toBe('building');
    // The busy category darkens the other structures; a click on one is refused with a flash.
    const other = model.strips[0].ids.findIndex((id) => id !== 'power_plant');
    if (other >= 0 && other < 4) {
      let refused = '';
      input.onRefused = (_id, line) => (refused = line);
      input.down(500, 180 + other * 48 + 10, 0);
      expect(refused).toBe('buildingInProgress');
      expect(model.refusedFlash(model.strips[0].ids[other]!)).toBeGreaterThan(0);
    }
  });

  it('right click holds, a second right click cancels with a full refund', () => {
    const { game, model, input, sent, frame } = setup();
    const p = game.world.state.players[0]!;
    const before = p.credits;
    const slot = model.strips[0].ids.indexOf('power_plant');
    const y = 180 + slot * 48 + 10;
    input.down(500, y, 0);
    for (let i = 0; i < 60; i++) game.step();
    frame();
    const item = p.production[CATEGORY.structure]!.items[0]!;
    expect(item.spent).toBeGreaterThan(0);
    input.down(500, y, 2);
    game.step();
    game.step();
    frame();
    expect(item.state).toBe(PRODUCTION_STATE.held);
    expect(model.iconView(game.world.state, rules, 'power_plant').kind).toBe('held');
    input.down(500, y, 2);
    game.step();
    game.step();
    frame();
    expect(sent.slice(1)).toEqual([
      { t: 'cancelBuild', category: 'structure' },
      { t: 'cancelBuild', category: 'structure', now: true },
    ]);
    expect(p.production[CATEGORY.structure]!.items).toHaveLength(0);
    expect(p.credits).toBe(before);
    expect(model.iconView(game.world.state, rules, 'power_plant').kind).toBe('idle');
  });

  it('a ready structure enters placement; buttons toggle sticky modes; the tooltip waits a second', () => {
    const { game, model, input, placed, frame } = setup();
    const slot = model.strips[0].ids.indexOf('power_plant');
    input.down(500, 180 + slot * 48 + 10, 0);
    for (let i = 0; i < 400; i++) game.step();
    frame();
    expect(model.iconView(game.world.state, rules, 'power_plant').kind).toBe('ready');
    input.down(500, 180 + slot * 48 + 10, 0);
    expect(placed).toEqual(['power_plant']);
    input.down(500, 160, 0);
    expect(model.modes).toMatchObject({ repair: true, sell: false });
    input.down(550, 160, 0);
    expect(model.modes).toMatchObject({ repair: false, sell: true });
    input.down(550, 160, 0);
    expect(model.modes.sell).toBe(false);
    input.down(600, 160, 0);
    expect(model.modes.mapZoom).toBe(false); // no radar yet
    input.move(500, 180 + slot * 48 + 10);
    expect(model.tooltip()).toBeNull();
    for (let t = 0; t < TOOLTIP_DELAY_MS + 50; t += 1000 / 60) frame();
    expect(model.tooltip()).toMatchObject({ id: 'power_plant', column: 0 });
    input.leave();
    expect(model.tooltip()).toBeNull();
  });
});

describe('harvester pips', () => {
  it('scale 28 bales to 7 pips, ore first, gems in blue', () => {
    expect(harvesterPips(28, 0, 0).filter((p) => p.filled)).toHaveLength(0);
    expect(harvesterPips(28, 1, 0).filter((p) => p.filled)).toHaveLength(1);
    expect(harvesterPips(28, 28, 0).every((p) => p.filled && p.kind === 'ore')).toBe(true);
    const mixed = harvesterPips(28, 28, 14);
    expect(mixed.map((p) => p.kind)).toEqual(['ore', 'ore', 'ore', 'gems', 'gems', 'gems', 'gems']);
  });
});
