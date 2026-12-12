import { describe, expect, it } from 'vitest';
import { ammoPips, boxClass, bracketCorners, healthColor, healthFill, pipAnim, selectionBox } from '../../src/render/selectionLayer';
import { defaultRules } from '../../src/sim/rules/load';

describe('selection marks (card 607 sprites)', () => {
  it('puts the four bracket pieces in the box corners', () => {
    expect(bracketCorners(10, 20, 24, 24, 5)).toEqual([
      { anim: 'nw', x: 10, y: 20 },
      { anim: 'ne', x: 29, y: 20 },
      { anim: 'sw', x: 10, y: 39 },
      { anim: 'se', x: 29, y: 39 },
    ]);
  });

  it('picks the bracket class by actor', () => {
    const rules = defaultRules();
    const at = { x: 128, y: 128, cell: 0, height: 0 };
    expect(boxClass(rules, { id: 1, defId: 'light_tank', typeIndex: 0, owner: 0, pos: at })).toBe('vehicle');
    expect(boxClass(rules, { id: 2, defId: 'rifle_infantry', typeIndex: 0, owner: 0, pos: { ...at, spot: 0 } })).toBe('infantry');
    expect(boxClass(rules, { id: 3, defId: 'war_factory', typeIndex: 0, owner: 0, pos: at })).toBe('structure');
  });

  it('draws empty pips as empty and filled ones in their kind', () => {
    expect(pipAnim({ kind: 'ammo', filled: true })).toBe('ammo');
    expect(pipAnim({ kind: 'ore', filled: false })).toBe('empty');
  });
});

describe('health bars (card 304, research/06 section 7)', () => {
  it('green above half, yellow at half or below, red at a quarter or below', () => {
    expect(healthColor(100, 100)).toBe('green');
    expect(healthColor(51, 100)).toBe('green');
    expect(healthColor(50, 100)).toBe('yellow');
    expect(healthColor(26, 100)).toBe('yellow');
    expect(healthColor(25, 100)).toBe('red');
    expect(healthColor(1, 100)).toBe('red');
    // Odd max HP: 201 of 400 is above half, 200 is half.
    expect(healthColor(201, 400)).toBe('green');
    expect(healthColor(200, 400)).toBe('yellow');
    expect(healthColor(100, 400)).toBe('red');
    // The thresholds come from the rules constants.
    const rules = defaultRules();
    expect(healthColor(50, 100, rules.constants)).toBe('yellow');
    expect(healthColor(25, 100, rules.constants)).toBe('red');
  });

  it('fills the bar in proportion, never empty while alive', () => {
    expect(healthFill(100, 100, 22)).toBe(22);
    expect(healthFill(50, 100, 22)).toBe(11);
    expect(healthFill(1, 400, 22)).toBe(1);
    expect(healthFill(0, 400, 22)).toBe(0);
  });

  it('sizes the box by actor class', () => {
    const rules = defaultRules();
    const at = { x: 128, y: 128, cell: 0, height: 0 };
    expect(selectionBox(rules, { id: 1, defId: 'light_tank', typeIndex: 0, owner: 0, pos: at })).toEqual({ w: 24, h: 24 });
    expect(selectionBox(rules, { id: 2, defId: 'rifle_infantry', typeIndex: 0, owner: 0, pos: { ...at, spot: 0 } })).toEqual({ w: 10, h: 12 });
    expect(selectionBox(rules, { id: 3, defId: 'war_factory', typeIndex: 0, owner: 0, pos: at })).toEqual({ w: 72, h: 48 });
  });

  it('shows ammo pips for aircraft only (the harvest and cargo pips come through the same hook)', () => {
    const rules = defaultRules();
    const heli = rules.units.find((u) => u.kind === 'aircraft' && u.ammo > 0)!;
    const a = { id: 1, defId: heli.id, typeIndex: 0, owner: 0, weapon: { rearm: 0, barrel: 0, ammo: 1, reload: 0, setup: 0 } };
    const pips = ammoPips(rules, a);
    expect(pips).toHaveLength(heli.ammo);
    expect(pips.filter((p) => p.filled)).toHaveLength(1);
    expect(ammoPips(rules, { ...a, defId: 'light_tank' })).toEqual([]);
  });
});
