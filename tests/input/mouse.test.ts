import { describe, expect, it } from 'vitest';
import { createGame } from '../../src/game/session';
import { resolveLeftClick } from '../../src/input/mouse';
import { cellAt, mapFromAscii } from '../helpers/mapFromAscii';

describe('card 201 mouse orders', () => {
  const map = mapFromAscii(`
    . . . . . .
    . 1 . . . .
    . . . . 2 .`);

  it('the session spawns a medium tank for player 0 on its start', () => {
    const game = createGame(map);
    game.step();
    const tank = game.world.state.actors[0]!;
    expect(tank).toMatchObject({ id: 1, defId: 'medium_tank', owner: 0 });
    expect(tank.pos!.cell).toBe(cellAt(map, 1, 1));
  });

  it('clicking an own unit selects it; clicking ground with it selected orders a move', () => {
    const game = createGame(map);
    game.step();
    const state = game.world.state;
    expect(resolveLeftClick(state, 0, [], cellAt(map, 1, 1))).toEqual({ kind: 'select', id: 1 });
    expect(resolveLeftClick(state, 0, [], cellAt(map, 3, 0))).toEqual({ kind: 'none' });
    expect(resolveLeftClick(state, 0, [1], cellAt(map, 3, 0))).toEqual({ kind: 'order', cmd: { t: 'move', ids: [1], cell: cellAt(map, 3, 0) } });
    expect(resolveLeftClick(state, 1, [1], cellAt(map, 3, 0))).toEqual({ kind: 'none' });
  });

  it('an issued move reaches the tank on the next tick', () => {
    const game = createGame(map);
    game.step();
    game.issue({ t: 'move', ids: [1], cell: cellAt(map, 4, 1) });
    for (let i = 0; i < 120; i++) game.step();
    expect(game.world.state.actors[0]!.pos!.cell).toBe(cellAt(map, 4, 1));
  });
});
