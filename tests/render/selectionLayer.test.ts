import { describe, expect, it } from 'vitest';
import {
  ammoPips,
  bracketRects,
  digitPixels,
  HEALTH_GREEN,
  HEALTH_RED,
  HEALTH_YELLOW,
  healthColor,
  healthFill,
  selectionBox,
} from '../../src/render/selectionLayer';
import { defaultRules } from '../../src/sim/rules/load';

describe('selection marks', () => {
  it('draws four corner brackets, each arm a fifth of the box side', () => {
    const rects = bracketRects(0, 0, 24, 24);
    expect(rects).toHaveLength(8);
    // 24 / 5 rounds to 5 px arms; every rect sits on the box edge.
    for (const [x, y, w, h] of rects) {
      expect(Math.max(w, h)).toBe(5);
      expect(Math.min(w, h)).toBe(1);
      expect(x === 0 || x + w === 24).toBe(true);
      expect(y === 0 || y + h === 24).toBe(true);
    }
  });

  it('has a 3 x 5 pixel digit for every control group', () => {
    for (let d = 0; d <= 9; d++) {
      const px = digitPixels(d);
      expect(px.length).toBeGreaterThan(4);
      for (const [x, y] of px) {
        expect(x).toBeGreaterThanOrEqual(0);
        expect(x).toBeLessThan(3);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(y).toBeLessThan(5);
      }
    }
    // A "1" is a center stroke with a foot.
    expect(digitPixels(1)).toEqual([[1, 0], [0, 1], [1, 1], [1, 2], [1, 3], [0, 4], [1, 4], [2, 4]]);
  });
});

describe('health bars (card 304, research/06 section 7)', () => {
  it('green above half, yellow at half or below, red at a quarter or below', () => {
    expect(healthColor(100, 100)).toBe(HEALTH_GREEN);
    expect(healthColor(51, 100)).toBe(HEALTH_GREEN);
    expect(healthColor(50, 100)).toBe(HEALTH_YELLOW);
    expect(healthColor(26, 100)).toBe(HEALTH_YELLOW);
    expect(healthColor(25, 100)).toBe(HEALTH_RED);
    expect(healthColor(1, 100)).toBe(HEALTH_RED);
    // Odd max HP: 201 of 400 is above half, 200 is half.
    expect(healthColor(201, 400)).toBe(HEALTH_GREEN);
    expect(healthColor(200, 400)).toBe(HEALTH_YELLOW);
    expect(healthColor(100, 400)).toBe(HEALTH_RED);
    // The thresholds come from the rules constants.
    const rules = defaultRules();
    expect(healthColor(50, 100, rules.constants)).toBe(HEALTH_YELLOW);
    expect(healthColor(25, 100, rules.constants)).toBe(HEALTH_RED);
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
