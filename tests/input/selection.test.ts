import { describe, expect, it } from 'vitest';
import { CELL_PX } from '../../src/core/fixed';
import { createGame, START_FORCE } from '../../src/game/session';
import {
  ControlGroups,
  GROUP_DOUBLE_PRESS_MS,
  GroupKeys,
  isDrag,
  normalizeRect,
  resolveLeftClick,
  Selection,
  unitAt,
  unitsInBox,
} from '../../src/input/selection';
import { createWorld } from '../../src/sim/world';
import { defaultRules } from '../../src/sim/rules/load';
import { stepWorld } from '../../src/sim/tick';
import type { WorldState } from '../../src/sim/types';
import { cellAt, mapFromAscii } from '../helpers/mapFromAscii';

const rules = defaultRules();
const px = (cell: number): number => cell * CELL_PX + CELL_PX / 2;

/**
 * Own tanks 1 and 2 at (1,1) and (3,1), own riflemen 3..7 at (1,3), enemy
 * tank 8 at (5,1). Commands in a tick apply by player first, so player 0's
 * units get the low ids.
 */
function scene(): WorldState {
  const map = mapFromAscii(`
    . . . . . . . .
    . . . . . . . .
    . . . . . . . .
    . . . . . . . .`);
  const world = createWorld({ rules, map, seed: 1, players: [{ faction: 'concord', credits: 0 }, { faction: 'directorate', credits: 0 }] });
  const spawn = (def: string, owner: number, x: number, y: number): void => {
    world.enqueue({ tick: 0, player: owner, cmd: { t: 'spawn', def, owner, cell: cellAt(map, x, y) } });
  };
  spawn('medium_tank', 0, 1, 1);
  spawn('medium_tank', 0, 3, 1);
  spawn('medium_tank', 1, 5, 1);
  for (let i = 0; i < 5; i++) spawn('rifle_infantry', 0, 1, 3);
  stepWorld(world);
  return world.state;
}

describe('modifier clicks (card 303)', () => {
  it('Ctrl + click forces fire on any actor, own units included, or on bare ground; Cmd counts as Ctrl', () => {
    const s = scene();
    // Tank 1 and rifleman 3 force fire on own tank 2.
    expect(resolveLeftClick(s, 0, [1, 3], px(3), px(1), false, { ctrl: true })).toEqual({ kind: 'order', cmd: { t: 'attack', ids: [1, 3], target: 2 } });
    expect(resolveLeftClick(s, 0, [1], px(6), px(2), false, { ctrl: true })).toEqual({
      kind: 'order',
      cmd: { t: 'attack', ids: [1], cell: cellAt(s.map, 6, 2) },
    });
    expect(resolveLeftClick(s, 0, [1], px(5), px(1), false, { ctrl: true })).toEqual({ kind: 'order', cmd: { t: 'attack', ids: [1], target: 8 } });
    // Nothing selected: a Ctrl + click on an own unit still just selects it.
    expect(resolveLeftClick(s, 0, [], px(3), px(1), false, { ctrl: true })).toEqual({ kind: 'select', ids: [2] });
  });

  it('Alt + click forces a move, even onto an enemy; Ctrl + Alt + click sets Area Guard around the cell', () => {
    const s = scene();
    const enemyCell = cellAt(s.map, 5, 1);
    expect(resolveLeftClick(s, 0, [1, 2], px(5), px(1), false, { alt: true })).toEqual({ kind: 'order', cmd: { t: 'moveGroup', ids: [1, 2], cell: enemyCell } });
    expect(resolveLeftClick(s, 0, [1, 2], px(6), px(3), false, { ctrl: true, alt: true })).toEqual({
      kind: 'order',
      cmd: { t: 'mission', ids: [1, 2], mission: 'areaGuard', cell: cellAt(s.map, 6, 3) },
    });
  });
});

describe('click selection', () => {
  it('left click selects the own unit under the cursor, and only own units', () => {
    const s = scene();
    expect(resolveLeftClick(s, 0, [], px(1), px(1))).toEqual({ kind: 'select', ids: [1] });
    expect(resolveLeftClick(s, 0, [2], px(1) + 11, px(1) - 11)).toEqual({ kind: 'select', ids: [1] });
    // The enemy tank is not selectable; with nothing selected the click does nothing.
    expect(resolveLeftClick(s, 0, [], px(5), px(1))).toEqual({ kind: 'none' });
    expect(resolveLeftClick(s, 1, [], px(5), px(1))).toEqual({ kind: 'select', ids: [8] });
  });

  it('picks the infantry on the spot under the cursor', () => {
    const s = scene();
    // Spots fill in order: center (id 3), top left (4), top right (5), bottom left (6), bottom right (7).
    const cx = 1 * CELL_PX;
    const cy = 3 * CELL_PX;
    expect(unitAt(s, 0, cx + 12, cy + 12)).toBe(3);
    expect(unitAt(s, 0, cx + 5, cy + 5)).toBe(4);
    expect(unitAt(s, 0, cx + 19, cy + 5)).toBe(5);
    expect(unitAt(s, 0, cx + 5, cy + 19)).toBe(6);
    expect(unitAt(s, 0, cx + 19, cy + 19)).toBe(7);
  });

  it('where boxes overlap, the topmost (highest id, drawn last) wins', () => {
    const s = scene();
    // (8, 8) inside the cell is inside both the center box (id 3) and the top left box (id 4).
    expect(unitAt(s, 0, 1 * CELL_PX + 8, 3 * CELL_PX + 8)).toBe(4);
  });

  it('Shift + click toggles one unit in and out', () => {
    const s = scene();
    expect(resolveLeftClick(s, 0, [1], px(3), px(1), true)).toEqual({ kind: 'select', ids: [1, 2] });
    expect(resolveLeftClick(s, 0, [1, 2], px(1), px(1), true)).toEqual({ kind: 'select', ids: [2] });
  });

  it('a click on the ground with units selected sends one group move for all of them', () => {
    const s = scene();
    const cell = cellAt(s.map, 6, 2);
    expect(resolveLeftClick(s, 0, [1, 2, 4], px(6), px(2))).toEqual({ kind: 'order', cmd: { t: 'moveGroup', ids: [1, 2, 4], cell } });
    // Enemy units in the selection are not ordered.
    expect(resolveLeftClick(s, 0, [8], px(6), px(2))).toEqual({ kind: 'none' });
    expect(resolveLeftClick(s, 0, [], px(6), px(2))).toEqual({ kind: 'none' });
  });
});

describe('attack on click (card 302)', () => {
  it('a click on an enemy with armed units selected sends attack for the armed ones', () => {
    const s = scene();
    expect(resolveLeftClick(s, 0, [1, 2, 4], px(5), px(1))).toEqual({ kind: 'order', cmd: { t: 'attack', ids: [1, 2, 4], target: 8 } });
    // Nothing selected: nothing happens; the enemy is never selected.
    expect(resolveLeftClick(s, 0, [], px(5), px(1))).toEqual({ kind: 'none' });
  });
});

describe('box selection', () => {
  it('a drag counts only past 4 px', () => {
    expect(isDrag(10, 10, 14, 14)).toBe(false);
    expect(isDrag(10, 10, 15, 10)).toBe(true);
    expect(isDrag(10, 10, 10, 5)).toBe(true);
  });

  it('normalizes corners dragged in any direction', () => {
    expect(normalizeRect(50, 10, 20, 40)).toEqual({ x0: 20, y0: 10, x1: 50, y1: 40 });
  });

  it('takes every own unit whose cell center is inside, edges included', () => {
    const s = scene();
    // Covers the centers of (1,1) and (3,1) exactly on the box edges.
    expect(unitsInBox(s, 0, { x0: px(1), y0: px(1), x1: px(3), y1: px(1) })).toEqual([1, 2]);
    // One pixel short of the second center.
    expect(unitsInBox(s, 0, { x0: px(1), y0: px(1), x1: px(3) - 1, y1: px(1) })).toEqual([1]);
    // All five riflemen share one cell center; the enemy tank is never taken.
    expect(unitsInBox(s, 0, { x0: 0, y0: 0, x1: 1000, y1: 1000 })).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(unitsInBox(s, 0, { x0: 0, y0: px(2), x1: 1000, y1: 1000 })).toEqual([3, 4, 5, 6, 7]);
  });
});

describe('control groups', () => {
  function keys(s: WorldState) {
    const groups = new ControlGroups();
    const selection = new Selection();
    const centered: { x: number; y: number }[] = [];
    let clock = 1000;
    const handler = new GroupKeys(groups, selection, () => s, (x, y) => centered.push({ x, y }), () => clock);
    const press = (code: string, mods: Partial<Record<'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey', boolean>> = {}, wait = 1000): boolean => {
      clock += wait;
      return handler.handle({ code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods });
    };
    return { groups, selection, centered, press };
  }

  it('Ctrl + digit assigns, the digit recalls, and a unit is in one group at a time', () => {
    const s = scene();
    const k = keys(s);
    k.selection.set([2, 1]);
    expect(k.press('Digit1', { ctrlKey: true })).toBe(true);
    k.selection.set([2, 4]);
    k.press('Digit2', { ctrlKey: true });
    k.selection.clear();
    k.press('Digit1');
    expect(k.selection.ids).toEqual([1]);
    k.press('Digit2');
    expect(k.selection.ids).toEqual([2, 4]);
    expect(k.groups.groupOf(2)).toBe(2);
    expect(k.groups.groupOf(8)).toBe(-1);
    expect(k.centered).toEqual([]);
    // Not a group key.
    expect(k.press('KeyA')).toBe(false);
  });

  it('an empty group leaves the selection alone', () => {
    const k = keys(scene());
    k.selection.set([1]);
    k.press('Digit7');
    expect(k.selection.ids).toEqual([1]);
  });

  it('Alt + digit, or a second press within half a second, centers the view on the group', () => {
    const s = scene();
    const k = keys(s);
    k.selection.set([1, 2]);
    k.press('Digit3', { ctrlKey: true });
    k.press('Digit3', { altKey: true });
    expect(k.centered).toEqual([{ x: (px(1) + px(3)) / 2, y: px(1) }]);
    k.press('Digit3');
    k.press('Digit3', {}, GROUP_DOUBLE_PRESS_MS + 1);
    expect(k.centered).toHaveLength(1);
    k.press('Digit3', {}, GROUP_DOUBLE_PRESS_MS);
    expect(k.centered).toHaveLength(2);
  });

  it('recall drops units that died', () => {
    const s = scene();
    const groups = new ControlGroups();
    groups.assign(1, [1, 2]);
    s.actors = s.actors.filter((a) => a.id !== 2);
    expect(groups.members(1, s)).toEqual([1]);
  });
});

describe('the session test force', () => {
  it('gives player 0 an MCV on its start and the start force south of it, clear of the yard it deploys into (card 401)', () => {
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
    const game = createGame(map);
    game.step();
    const actors = game.world.state.actors.filter((a) => a.owner === 0);
    const size = START_FORCE.reduce((n, f) => n + f.count, 0);
    expect(actors).toHaveLength(size + 1);
    expect(actors[0]!.defId).toBe('mcv');
    expect(actors[0]!.pos!.cell).toBe(cellAt(map, 5, 2));
    const count = (def: string): number => actors.filter((a) => a.defId === def).length;
    expect([count('medium_tank'), count('light_tank'), count('rifle_infantry')]).toEqual(START_FORCE.map((f) => f.count));
    const vehicleCells = actors.filter((a) => a.pos!.spot === undefined).map((a) => a.pos!.cell);
    expect(new Set(vehicleCells).size).toBe(vehicleCells.length);
    // Nobody stands in the 3 x 4 box (yard plus bib) the MCV deploys into.
    for (const a of actors.slice(1)) {
      const x = a.pos!.cell % map.w;
      const y = Math.floor(a.pos!.cell / map.w);
      expect(x >= 4 && x <= 6 && y >= 1 && y <= 4, `${a.defId} at ${x},${y}`).toBe(false);
    }
    // And the MCV can deploy where it stands.
    game.issue({ t: 'deploy', id: actors[0]!.id });
    game.step();
    game.step();
    expect(game.world.state.actors.some((a) => a.defId === 'construction_yard' && a.owner === 0)).toBe(true);
  });

  it('player 1 gets the card 302 enemy force at the second start: 6 light tanks and 6 riflemen', () => {
    const map = mapFromAscii(`
      . . . . . . . . . . . .
      . 1 . . . . . . . . . .
      . . . . . . . . . . . .
      . . . . . . . . . . . .
      . . . . . . . . . . . .
      . . . . . . . . . 2 . .
      . . . . . . . . . . . .`);
    const game = createGame(map);
    game.step();
    const enemy = game.world.state.actors.filter((a) => a.owner === 1);
    expect(enemy.filter((a) => a.defId === 'light_tank')).toHaveLength(6);
    expect(enemy.filter((a) => a.defId === 'rifle_infantry')).toHaveLength(6);
  });

  it('an issued group move applies on the tick after the next', () => {
    const map = mapFromAscii(`
      . . . . . . . . . . . . . . . .
      . 1 . . . . . . . . . . . . . .
      . . . . . . . . . . . . . . . .
      . . . . . . . . . . . . . . . .
      . . . . . . . . . . . . . . . .
      . . . . . . . . . . . . . . . 2`);
    const game = createGame(map);
    game.step();
    game.issue({ t: 'moveGroup', ids: [1], cell: cellAt(map, 14, 1) });
    expect(game.world.state.actors[0]!.mobile!.dest).toBe(-1);
    game.step();
    game.step();
    expect(game.world.state.actors[0]!.mobile!.dest).toBe(cellAt(map, 14, 1));
  });
});
