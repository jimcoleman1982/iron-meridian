import { describe, expect, it } from 'vitest';
import { CELL_PX } from '../../src/core/fixed';
import { Placement, placementOrigin } from '../../src/input/placement';
import { actorAt, enemyAt, resolveLeftClick } from '../../src/input/selection';
import { spawnStructure } from '../../src/sim/systems/structures';
import { revealMap } from '../../src/sim/systems/vision';
import { stepWorld } from '../../src/sim/tick';
import { createWorld, type World } from '../../src/sim/world';
import { debugRules } from '../helpers/debugRules';
import { cellAt, mapFromAscii } from '../helpers/mapFromAscii';

const rules = debugRules();

function newWorld(): World {
  const map = mapFromAscii(`
    . . . . . . . . . . . .
    . 1 . . . . . . . . . .
    . . . . . . . . . . . .
    . . . . . . . . . . . .
    . . . . . . . . . . . .
    . . . . . . . . . . . .
    . . . . . . . . . . . .
    . . . . . . . . . . . .`);
  return createWorld({ rules, map, seed: 1, players: [{ faction: 'concord', credits: 0 }, { faction: 'directorate', credits: 0 }] });
}

/** World pixel at the center of a cell. */
const px = (x: number, y: number) => ({ x: x * CELL_PX + CELL_PX / 2, y: y * CELL_PX + CELL_PX / 2 });

describe('placement mode (card 401)', () => {
  it('puts the cursor on the middle cell of the footprint', () => {
    expect(placementOrigin(3, 3, 5, 5)).toEqual({ x: 4, y: 4 });
    expect(placementOrigin(2, 2, 5, 5)).toEqual({ x: 5, y: 5 });
    expect(placementOrigin(1, 2, 5, 5)).toEqual({ x: 5, y: 5 });
  });

  it('shows the verdict under the cursor, places on a legal spot and leaves the mode', () => {
    const world = newWorld();
    spawnStructure(world, 'construction_yard', 0, cellAt(world.state.map, 1, 1));
    // Card 501: the yard reveals around itself at the end of the tick.
    stepWorld(world);
    const p = new Placement();
    expect(p.view(world.state, rules, 0)).toBeNull();
    p.start('power_plant');
    p.hover(px(6, 1));
    expect(p.view(world.state, rules, 0)?.reason).toBe('adjacency');
    expect(p.click(world.state, rules, 0).kind).toBe('refused');
    expect(p.active).toBe(true);
    p.hover(px(4, 1));
    const view = p.view(world.state, rules, 0)!;
    expect(view.ok).toBe(true);
    expect(view.cells).toHaveLength(6);
    const click = p.click(world.state, rules, 0);
    expect(click).toEqual({ kind: 'place', cmd: { t: 'placeStructure', def: 'power_plant', cell: cellAt(world.state.map, 4, 1) } });
    expect(p.active).toBe(false);
  });

  it('shows shrouded cells as shroud whatever is there, and refuses the spot (card 501)', () => {
    const world = newWorld();
    spawnStructure(world, 'construction_yard', 0, cellAt(world.state.map, 1, 1));
    // An enemy plant out in the shroud: the verdict must not give it away.
    spawnStructure(world, 'power_plant', 1, cellAt(world.state.map, 9, 1));
    stepWorld(world);
    const p = new Placement();
    p.start('power_plant');
    // Next to the yard: in sight, legal.
    p.hover(px(4, 1));
    expect(p.view(world.state, rules, 0)?.ok).toBe(true);
    // Over the enemy plant, out of sight: every unrevealed cell reads shroud, never building.
    p.hover(px(9, 1));
    const view = p.view(world.state, rules, 0)!;
    expect(view.ok).toBe(false);
    expect(view.reason).toBe('shroud');
    expect(view.cells.every((c) => c.verdict === 'shroud')).toBe(true);
    expect(p.click(world.state, rules, 0).kind).toBe('refused');
    expect(p.active).toBe(true);
  });

  it('cancel leaves the mode; off the view nothing is shown', () => {
    const world = newWorld();
    const p = new Placement();
    p.start('power_plant');
    p.hover(null);
    expect(p.view(world.state, rules, 0)).toBeNull();
    expect(p.click(world.state, rules, 0).kind).toBe('none');
    p.cancel();
    expect(p.active).toBe(false);
  });
});

describe('clicks on structures and the MCV (card 401)', () => {
  it('an enemy structure is under the pointer on any of its solid cells, not on its bib', () => {
    const world = newWorld();
    const plant = spawnStructure(world, 'power_plant', 1, cellAt(world.state.map, 6, 2))!;
    // Card 501: under the shroud it is not there for player 0, not even to force fire on.
    expect(enemyAt(world.state, 0, px(7, 3).x, px(7, 3).y)).toBeUndefined();
    expect(actorAt(world.state, px(6, 2).x, px(6, 2).y, 0)).toBeUndefined();
    revealMap(world, 0);
    expect(enemyAt(world.state, 0, px(7, 3).x, px(7, 3).y)).toBe(plant.id);
    expect(actorAt(world.state, px(6, 2).x, px(6, 2).y, 0)).toBe(plant.id);
    expect(actorAt(world.state, px(6, 2).x, px(6, 2).y)).toBe(plant.id);
    expect(enemyAt(world.state, 0, px(6, 4).x, px(6, 4).y)).toBeUndefined();
    expect(enemyAt(world.state, 1, px(7, 3).x, px(7, 3).y)).toBeUndefined();
  });

  it('a click on the one selected MCV deploys it; with others selected it selects', () => {
    const world = newWorld();
    world.enqueue({ tick: 0, player: 0, cmd: { t: 'spawn', def: 'mcv', owner: 0, cell: cellAt(world.state.map, 5, 5) } });
    world.enqueue({ tick: 0, player: 0, cmd: { t: 'spawn', def: 'light_tank', owner: 0, cell: cellAt(world.state.map, 9, 5) } });
    stepWorld(world);
    const deployable = (id: number) => id === 1;
    const at = px(5, 5);
    expect(resolveLeftClick(world.state, 0, [1], at.x, at.y, false, { deployable })).toEqual({ kind: 'order', cmd: { t: 'deploy', id: 1 } });
    expect(resolveLeftClick(world.state, 0, [1, 2], at.x, at.y, false, { deployable })).toEqual({ kind: 'select', ids: [1] });
    expect(resolveLeftClick(world.state, 0, [2], at.x, at.y, false, { deployable })).toEqual({ kind: 'select', ids: [1] });
    const tank = px(9, 5);
    expect(resolveLeftClick(world.state, 0, [2], tank.x, tank.y, false, { deployable })).toEqual({ kind: 'select', ids: [2] });
  });
});
