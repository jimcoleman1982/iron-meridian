import { describe, expect, it } from 'vitest';
import { CELL_PX } from '../../src/core/fixed';
import { isTextEntry, KeyboardInput, type KeyboardContext, type KeyLike } from '../../src/input/keyboard';
import { ControlGroups, Selection } from '../../src/input/selection';
import type { Command } from '../../src/sim/commands';
import { defaultRules } from '../../src/sim/rules/load';
import { stepWorld } from '../../src/sim/tick';
import type { WorldState } from '../../src/sim/types';
import { createWorld } from '../../src/sim/world';
import { chordOf, DEFAULT_HOTKEYS, duplicateChords, HOTKEY_ACTIONS, helpLines, type Hotkey } from '../../src/ui/hotkeys';
import { cellAt, mapFromAscii } from '../helpers/mapFromAscii';

const rules = defaultRules();

/** Own tanks 1 and 2, own MCV 3, own riflemen 4..5, enemy tank 6. */
function scene(): WorldState {
  const map = mapFromAscii(`
    . . . . . . . . . .
    . . . . . . . . . .
    . . . . . . . . . .
    . . . . . . . . . .
    . . . . . . . . . .`);
  const world = createWorld({ rules, map, seed: 1, players: [{ faction: 'concord', credits: 0 }, { faction: 'directorate', credits: 0 }] });
  const spawn = (def: string, owner: number, x: number, y: number): void => {
    world.enqueue({ tick: 0, player: owner, cmd: { t: 'spawn', def, owner, cell: cellAt(map, x, y) } });
  };
  spawn('medium_tank', 0, 1, 1);
  spawn('medium_tank', 0, 3, 1);
  spawn('mcv', 0, 6, 3);
  spawn('rifle_infantry', 0, 1, 3);
  spawn('rifle_infantry', 0, 1, 3);
  spawn('medium_tank', 1, 8, 1);
  stepWorld(world);
  return world.state;
}

interface Rig {
  kb: KeyboardInput;
  ctx: KeyboardContext;
  issued: Command[];
  calls: string[];
  centered: { x: number; y: number }[];
  clock: { t: number };
}

function rig(view: { x: number; y: number; w: number; h: number } | null = null): Rig {
  const state = scene();
  const issued: Command[] = [];
  const calls: string[] = [];
  const centered: { x: number; y: number }[] = [];
  const clock = { t: 0 };
  const ctx: KeyboardContext = {
    state: () => state,
    rules: () => rules,
    player: 0,
    selection: new Selection(),
    groups: new ControlGroups(),
    issue: (cmd) => issued.push(cmd),
    center: (x, y) => centered.push({ x, y }),
    view: () => view,
    sidebar: {
      toggle: (b) => calls.push(`toggle:${b}`),
      strips: [{ scrollBy: (d) => (calls.push(`strip0:${d}`), true) }, { scrollBy: (d) => (calls.push(`strip1:${d}`), true) }],
    },
    options: () => calls.push('options'),
    pause: () => calls.push('pause'),
    help: () => calls.push('help'),
    now: () => clock.t,
  };
  return { kb: new KeyboardInput(ctx), ctx, issued, calls, centered, clock };
}

function key(code: string, mods: Partial<KeyLike> = {}): KeyLike {
  return { code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, repeat: false, ...mods };
}

/** A key event that presses a table row's chord. */
function press(h: Hotkey): KeyLike {
  return key(h.code, { ctrlKey: !!h.ctrl, altKey: !!h.alt, shiftKey: !!h.shift });
}

describe('hotkey table (card 503)', () => {
  it('binds no chord twice', () => {
    expect(duplicateChords(DEFAULT_HOTKEYS)).toEqual([]);
  });

  it('every row names a known action and every action has a key', () => {
    for (const h of DEFAULT_HOTKEYS) expect(HOTKEY_ACTIONS).toContain(h.action);
    for (const a of HOTKEY_ACTIONS) expect(DEFAULT_HOTKEYS.some((h) => h.action === a)).toBe(true);
  });

  it('has the original defaults and none of the left-out conveniences', () => {
    const chord = (action: string): string[] => DEFAULT_HOTKEYS.filter((h) => h.action === action).map(chordOf);
    expect(chord('stop')).toEqual(['KeyS']);
    expect(chord('scatter')).toEqual(['KeyX']);
    expect(chord('guard')).toEqual(['KeyG']);
    expect(chord('deploy')).toEqual(['KeyD']);
    expect(chord('centerYard')).toEqual(['KeyH']);
    expect(chord('assignGroup')).toHaveLength(10);
    expect(chord('centerGroup')).toContain('Alt+Digit5');
    expect(chord('repairMode')).toEqual(['KeyT']);
    expect(chord('sellMode')).toEqual(['KeyY']);
    expect(chord('mapMode')).toEqual(['KeyU']);
    const bound = new Set(DEFAULT_HOTKEYS.map(chordOf));
    // No attack-move (A), select by type (W), waypoints (Q), select all (E).
    for (const c of ['KeyA', 'KeyW', 'KeyQ', 'KeyE']) expect(bound.has(c)).toBe(false);
  });

  it('every row the keyboard owns does something when pressed; the others are left to their owners', () => {
    for (const h of DEFAULT_HOTKEYS) {
      const r = rig();
      // Something to act on: tanks 1 and 2 and the MCV selected, the tanks in a group.
      r.ctx.selection.set([1, 2, 3]);
      r.ctx.groups.assign(1, [1, 2]);
      r.ctx.groups.assign(h.group ?? 0, [1, 2]);
      const before = JSON.stringify(r.ctx.selection.ids);
      const took = r.kb.handle(press(h));
      if (h.handledBy) {
        expect(took, chordOf(h)).toBe(false);
        continue;
      }
      expect(took, chordOf(h)).toBe(true);
      const acted = r.issued.length + r.calls.length + r.centered.length > 0 || JSON.stringify(r.ctx.selection.ids) !== before || h.action === 'assignGroup' || h.action === 'selectGroup' || h.action === 'addGroup';
      expect(acted, `${chordOf(h)} (${h.action}) did nothing`).toBe(true);
    }
  });

  it('lists every key on the help panel', () => {
    const lines = helpLines(DEFAULT_HOTKEYS).join('\n');
    for (const w of ['Stop', 'Scatter', 'Guard', 'Deploy', 'Ctrl+0 to 9', 'Alt+0 to 9', 'Tab', 'Esc', 'Pause', 'F1', 'F3', 'Arrows']) expect(lines).toContain(w);
  });
});

describe('keyboard actions', () => {
  it('S, X and G order the selected own units; D deploys the MCV', () => {
    const r = rig();
    r.ctx.selection.set([1, 2, 6]);
    r.kb.handle(key('KeyS'));
    r.kb.handle(key('KeyX'));
    r.kb.handle(key('KeyG'));
    r.ctx.selection.set([1, 3]);
    r.kb.handle(key('KeyD'));
    expect(r.issued).toEqual([
      { t: 'stop', ids: [1, 2] },
      { t: 'scatter', ids: [1, 2] },
      { t: 'mission', ids: [1, 2], mission: 'guard' },
      { t: 'deploy', id: 3 },
    ]);
  });

  it('Ctrl + digit assigns, digit selects, Shift + digit adds, Alt + digit selects and centers; numpad digits count', () => {
    const r = rig();
    r.ctx.selection.set([1, 2]);
    r.kb.handle(key('Digit1', { ctrlKey: true }));
    r.ctx.selection.set([4, 5]);
    r.kb.handle(key('Digit2', { ctrlKey: true }));
    r.ctx.selection.clear();
    r.kb.handle(key('Numpad1'));
    expect(r.ctx.selection.ids).toEqual([1, 2]);
    r.kb.handle(key('Digit2', { shiftKey: true }));
    expect(r.ctx.selection.ids).toEqual([1, 2, 4, 5]);
    expect(r.centered).toEqual([]);
    r.clock.t = 5000;
    r.kb.handle(key('Digit2', { altKey: true }));
    expect(r.ctx.selection.ids).toEqual([4, 5]);
    expect(r.centered).toHaveLength(1);
  });

  it('Tab cycles through own units on screen, Shift + Tab goes back', () => {
    // A view over the left half: tanks 1 and 2 and the riflemen, not the MCV at x = 6.
    const r = rig({ x: 0, y: 0, w: 5 * CELL_PX, h: 5 * CELL_PX });
    expect(r.kb.unitsOnScreen()).toEqual([1, 2, 4, 5]);
    const seq: number[] = [];
    for (let i = 0; i < 5; i++) {
      r.kb.handle(key('Tab'));
      seq.push(r.ctx.selection.ids[0]!);
    }
    expect(seq).toEqual([1, 2, 4, 5, 1]);
    r.kb.handle(key('Tab', { shiftKey: true }));
    expect(r.ctx.selection.ids).toEqual([5]);
  });

  it('H centers on the MCV when there is no construction yard', () => {
    const r = rig();
    r.kb.handle(key('KeyH'));
    expect(r.centered).toEqual([{ x: 6 * CELL_PX + CELL_PX / 2, y: 3 * CELL_PX + CELL_PX / 2 }]);
  });

  it('T, Y, U, Page Up and Page Down drive the sidebar; Esc, P and F1 the panels', () => {
    const r = rig();
    for (const c of ['KeyT', 'KeyY', 'KeyU', 'PageUp', 'PageDown', 'Escape', 'KeyP', 'F1']) r.kb.handle(key(c));
    expect(r.calls).toEqual(['toggle:repair', 'toggle:sell', 'toggle:map', 'strip0:up', 'strip1:up', 'strip0:down', 'strip1:down', 'options', 'pause', 'help']);
  });

  it('ignores auto-repeat except strip scrolling, and leaves Cmd chords to the browser', () => {
    const r = rig();
    r.ctx.selection.set([1]);
    expect(r.kb.handle(key('KeyS', { repeat: true }))).toBe(true);
    expect(r.issued).toEqual([]);
    r.kb.handle(key('PageDown', { repeat: true }));
    expect(r.calls).toEqual(['strip0:down', 'strip1:down']);
    expect(r.kb.handle(key('Digit1', { metaKey: true }))).toBe(false);
  });
});

describe('keys while a text field has focus', () => {
  it('recognizes text entry targets', () => {
    expect(isTextEntry({ tagName: 'INPUT', type: 'text' })).toBe(true);
    expect(isTextEntry({ tagName: 'input', type: 'search' })).toBe(true);
    expect(isTextEntry({ tagName: 'TEXTAREA' })).toBe(true);
    expect(isTextEntry({ tagName: 'DIV', isContentEditable: true })).toBe(true);
    expect(isTextEntry({ tagName: 'INPUT', type: 'checkbox' })).toBe(false);
    expect(isTextEntry({ tagName: 'INPUT', type: 'text', readOnly: true })).toBe(false);
    expect(isTextEntry({ tagName: 'CANVAS' })).toBe(false);
    expect(isTextEntry(null)).toBe(false);
  });

  it('acts on no key at all while typing', () => {
    const r = rig();
    r.ctx.selection.set([1, 2]);
    r.ctx.groups.assign(1, [1, 2]);
    const field = { tagName: 'INPUT', type: 'text' } as unknown as EventTarget;
    for (const h of DEFAULT_HOTKEYS) {
      const e = { ...press(h), target: field };
      expect(r.kb.handle(e), chordOf(h)).toBe(false);
    }
    expect(r.issued).toEqual([]);
    expect(r.calls).toEqual([]);
    expect(r.centered).toEqual([]);
    expect(r.ctx.selection.ids).toEqual([1, 2]);
  });
});
