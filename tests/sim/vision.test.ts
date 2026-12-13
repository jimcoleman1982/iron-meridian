import { describe, expect, it } from 'vitest';
import type { CommandInput } from '../../src/sim/commands';
import type { SimEvent } from '../../src/sim/events';
import { hashWorldState } from '../../src/sim/hash';
import {
  actorVisibleTo,
  discOf,
  discStep,
  isRevealed,
  RevealBatch,
  seenNow,
  shroudShapesLegal,
  sightDistance,
} from '../../src/sim/map/visibility';
import type { Rules } from '../../src/sim/rules/load';
import { defaultRules } from '../../src/sim/rules/load';
import { deserialize, serialize } from '../../src/sim/serialize';
import { CATEGORY } from '../../src/sim/systems/techTree';
import { PRODUCTION_STATE } from '../../src/sim/systems/production';
import { spawnStructure } from '../../src/sim/systems/structures';
import { rebuildVision, reshroudMap, revealMap } from '../../src/sim/systems/vision';
import { stepWorld } from '../../src/sim/tick';
import { createWorld, getActor, worldFromState, type World } from '../../src/sim/world';
import { cellAt, mapFromAscii, type AsciiMapOptions } from '../helpers/mapFromAscii';

const rules = defaultRules();
/** Ring counts from research/07 section 4 (the original's RadiusCount table), radius 0 to 10. */
const RADIUS_COUNT = [1, 9, 21, 37, 61, 89, 121, 161, 205, 253, 309];

function open(w: number, h: number): string {
  return Array.from({ length: h }, () => '.'.repeat(w)).join('\n');
}

function newWorld(w = 40, h = 40, opts: AsciiMapOptions = {}, r: Rules = rules, allied = false): World {
  return createWorld({
    rules: r,
    map: mapFromAscii(open(w, h), opts),
    seed: 0x1996,
    players: [
      { faction: 'concord', credits: 5000, ...(allied ? { team: 1 } : {}) },
      { faction: 'directorate', credits: 5000, ai: true, ...(allied ? { team: 1 } : {}) },
    ],
  });
}

function run(world: World, n: number): SimEvent[] {
  const out: SimEvent[] = [];
  for (let i = 0; i < n; i++) out.push(...stepWorld(world));
  return out;
}

function command(world: World, player: number, cmd: CommandInput['cmd']): SimEvent[] {
  world.enqueue({ tick: world.state.tick, player, cmd });
  return [...stepWorld(world)];
}

function spawn(world: World, def: string, owner: number, x: number, y: number): number {
  command(world, owner, { t: 'spawn', def, owner, cell: cellAt(world.state.map, x, y), mission: 'sleep' });
  return world.state.actors[world.state.actors.length - 1]!.id;
}

function revealedCount(world: World, player: number): number {
  let n = 0;
  for (let c = 0; c < world.state.revealed.length; c++) if (isRevealed(world.state, player, c)) n++;
  return n;
}

describe('sight discs (card 501)', () => {
  it('match the original ring counts for every radius 0 to 10', () => {
    for (let r = 0; r <= 10; r++) expect(discOf(r).dx.length, `radius ${r}`).toBe(RADIUS_COUNT[r]);
    expect(sightDistance(3, 1)).toBe(3);
    expect(sightDistance(-2, 4)).toBe(5);
  });

  it('step tables move a disc one cell exactly', () => {
    for (const r of [1, 4, 10]) {
      for (let dir = 0; dir < 8; dir++) {
        const s = discStep(r, dir);
        // What enters equals what leaves, and both are a small rim.
        expect(s.enter.dx.length).toBe(s.leave.dx.length);
        expect(s.enter.dx.length).toBeLessThan(discOf(r).dx.length);
        expect(s.enter.dx.length).toBeGreaterThan(0);
      }
    }
  });

  it('a lone unit and a lone structure reveal exactly their disc', () => {
    const world = newWorld();
    spawn(world, 'rifle_infantry', 0, 20, 20); // sight 4
    expect(revealedCount(world, 0)).toBe(RADIUS_COUNT[4]);
    expect(revealedCount(world, 1)).toBe(0);
    expect(shroudShapesLegal(world.state, 0)).toBe(true);

    const other = newWorld();
    spawnStructure(other, 'radar', 1, cellAt(other.state.map, 19, 19)); // sight 10, center cell (20, 20)
    stepWorld(other);
    expect(revealedCount(other, 1)).toBe(RADIUS_COUNT[10]);
    expect(isRevealed(other.state, 1, cellAt(other.state.map, 30, 20))).toBe(true);
    expect(isRevealed(other.state, 1, cellAt(other.state.map, 31, 20))).toBe(false);
  });

  it('emits one cellRevealed per player with exactly the new cells', () => {
    const world = newWorld();
    const events = command(world, 0, { t: 'spawn', def: 'rifle_infantry', owner: 0, cell: cellAt(world.state.map, 5, 5) });
    const rev = events.filter((e) => e.kind === 'cellRevealed');
    expect(rev).toHaveLength(1);
    expect(rev[0]).toMatchObject({ player: 0 });
    expect((rev[0] as { cells: number[] }).cells).toHaveLength(RADIUS_COUNT[4]!);
    // Standing still reveals nothing more.
    expect(run(world, 5).filter((e) => e.kind === 'cellRevealed')).toHaveLength(0);
  });

  it('flying aircraft do not reveal (aircraftRevealShroud off, the original)', () => {
    const world = newWorld();
    const id = spawn(world, 'medium_tank', 0, 10, 10);
    const tank = getActor(world.state, id)!;
    const before = revealedCount(world, 0);
    tank.pos!.height = 256;
    run(world, 1);
    // The look is taken away (nothing seen now) and nothing new is revealed.
    expect(seenNow(world.state, 0, tank.pos!.cell)).toBe(0);
    expect(revealedCount(world, 0)).toBe(before);
  });
});

describe('auto-reveal in the sim layer (research/07: no illegal shapes)', () => {
  /** A world with a chosen set of cells revealed for player 0 through the batch, then settled. */
  function settle(rows: string[]): string[] {
    const w = rows[0]!.length;
    const h = rows.length;
    const world = newWorld(w, h);
    const batch = new RevealBatch(world.state);
    rows.forEach((row, y) => [...row].forEach((ch, x) => ch === '#' && batch.reveal(y * w + x, 1)));
    batch.settle();
    return Array.from({ length: h }, (_, y) => Array.from({ length: w }, (_, x) => (isRevealed(world.state, 0, y * w + x) ? '#' : '.')).join(''));
  }

  it('opens a one-cell sliver of shroud between revealed cells', () => {
    expect(settle(['#.#', '###'])).toEqual(['###', '###']);
  });

  it('opens the sides of a revealed cell pinched between shroud', () => {
    expect(settle(['.....', '..#..', '.###.', '#####'])).toEqual(['.....', '.###.', '.###.', '#####']);
  });

  it('leaves a clean reveal alone', () => {
    expect(settle(['.....', '.###.', '.###.', '.....'])).toEqual(['.....', '.###.', '.###.', '.....']);
  });

  it('makes every mask legal on random unions of sight discs, adding little', () => {
    let s = 7;
    const rnd = (n: number): number => {
      s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff;
      return s % n;
    };
    for (let trial = 0; trial < 40; trial++) {
      const world = newWorld(48, 48);
      const batch = new RevealBatch(world.state);
      let raw = 0;
      const count = 1 + (trial % 9);
      for (let k = 0; k < count; k++) {
        const cx = rnd(48);
        const cy = rnd(48);
        const d = discOf(1 + rnd(10));
        for (let i = 0; i < d.dx.length; i++) {
          const x = cx + d.dx[i]!;
          const y = cy + d.dy[i]!;
          if (x < 0 || y < 0 || x >= 48 || y >= 48) continue;
          if (!isRevealed(world.state, 0, y * 48 + x)) raw++;
          batch.reveal(y * 48 + x, 1);
        }
      }
      batch.settle();
      expect(shroudShapesLegal(world.state, 0), `trial ${trial}`).toBe(true);
      expect(revealedCount(world, 0) - raw).toBeLessThanOrEqual(12 * count);
    }
  });

  it('every mask is legal after units drive around', () => {
    const world = newWorld();
    const ids = [spawn(world, 'light_tank', 0, 3, 3), spawn(world, 'rifle_infantry', 0, 30, 5), spawn(world, 'ranger', 0, 5, 30)];
    command(world, 0, { t: 'move', ids: [ids[0]!], cell: cellAt(world.state.map, 33, 30) });
    command(world, 0, { t: 'move', ids: [ids[1]!], cell: cellAt(world.state.map, 8, 20) });
    command(world, 0, { t: 'move', ids: [ids[2]!], cell: cellAt(world.state.map, 36, 8) });
    for (let t = 0; t < 400; t += 20) {
      run(world, 20);
      expect(shroudShapesLegal(world.state, 0), `tick ${world.state.tick}`).toBe(true);
    }
  });
});

describe('exploring (card 501)', () => {
  it('a unit crossing the map reveals a corridor and its counts follow it', () => {
    const world = newWorld(70, 20);
    const id = spawn(world, 'light_tank', 0, 2, 10); // sight 4
    command(world, 0, { t: 'move', ids: [id], cell: cellAt(world.state.map, 57, 10) });
    run(world, 900);
    const tank = getActor(world.state, id)!;
    expect(tank.pos!.cell).toBe(cellAt(world.state.map, 57, 10));
    // Every cell within 4 of the row it drove along is revealed; rows 5 or more away are not.
    for (let x = 2; x <= 57; x++) {
      for (let dy = -4; dy <= 4; dy++) expect(isRevealed(world.state, 0, cellAt(world.state.map, x, 10 + dy)), `${x},${10 + dy}`).toBe(true);
      expect(isRevealed(world.state, 0, cellAt(world.state.map, x, 4))).toBe(false);
      expect(isRevealed(world.state, 0, cellAt(world.state.map, x, 16))).toBe(false);
    }
    // Only the final disc is seen now; the start is revealed but no longer seen.
    let seen = 0;
    for (let c = 0; c < world.state.revealed.length; c++) seen += seenNow(world.state, 0, c) > 0 ? 1 : 0;
    expect(seen).toBe(RADIUS_COUNT[4]);
    expect(seenNow(world.state, 0, cellAt(world.state.map, 2, 10))).toBe(0);
    expect(isRevealed(world.state, 0, cellAt(world.state.map, 2, 10))).toBe(true);
    // The incremental counts equal a rebuild from scratch.
    const counts = world.state.visibleNow.slice();
    rebuildVision(world.state, world.rules);
    expect(world.state.visibleNow).toEqual(counts);
  });

  it('a dead unit stops seeing, and what it revealed stays revealed', () => {
    const world = newWorld();
    const id = spawn(world, 'rifle_infantry', 0, 10, 10);
    const a = getActor(world.state, id)!;
    a.health!.hp = 0;
    a.dead = true;
    a.dying = { kind: 0, age: 0, ticks: 1, killer: 0, crew: [] };
    run(world, 3);
    expect(seenNow(world.state, 0, cellAt(world.state.map, 10, 10))).toBe(0);
    expect(isRevealed(world.state, 0, cellAt(world.state.map, 10, 10))).toBe(true);
  });

  it('allies share what they reveal', () => {
    const world = newWorld(40, 40, {}, rules, true);
    spawn(world, 'rifle_infantry', 1, 10, 10);
    expect(isRevealed(world.state, 0, cellAt(world.state.map, 10, 10))).toBe(true);
    expect(seenNow(world.state, 0, cellAt(world.state.map, 10, 10))).toBe(0);
  });

  it('enemies in unrevealed cells are not visible to the player; the AI side is unaffected', () => {
    const world = newWorld();
    const enemy = spawn(world, 'light_tank', 1, 20, 20);
    const e = getActor(world.state, enemy)!;
    expect(actorVisibleTo(world.state, 0, e)).toBe(false);
    expect(actorVisibleTo(world.state, 1, e)).toBe(true);
    spawn(world, 'rifle_infantry', 0, 17, 20);
    expect(actorVisibleTo(world.state, 0, e)).toBe(true);
  });
});

describe('placement needs revealed cells (card 501)', () => {
  /** Puts a finished def in the player's structure slot, as production would. */
  function ready(world: World, player: number, defId: string): void {
    const cost = world.rules.structureById[defId]!.cost;
    world.state.players[player]!.production[CATEGORY.structure]!.items = [
      { defId, state: PRODUCTION_STATE.ready, step: world.rules.constants.productionPaymentSteps, spent: cost, cost, ticks: 1, clock: 0, waiting: false },
    ];
  }

  it('refuses a legal spot with a shrouded cell, and allows it once revealed', () => {
    const world = newWorld();
    spawnStructure(world, 'construction_yard', 0, cellAt(world.state.map, 2, 2)); // sight 5 from (3, 3); bib row y 5
    run(world, 1);
    ready(world, 0, 'power_plant');
    // Two rows below the bib: adjacent, but its bib row is beyond the yard's sight.
    const cell = cellAt(world.state.map, 2, 7);
    let events = command(world, 0, { t: 'placeStructure', def: 'power_plant', cell });
    expect(events.find((e) => e.kind === 'placementRefused')).toMatchObject({ reason: 'shroud', player: 0 });
    expect(events.find((e) => e.kind === 'structurePlaced')).toBeUndefined();
    spawn(world, 'rifle_infantry', 0, 6, 9);
    expect(isRevealed(world.state, 0, cellAt(world.state.map, 2, 9))).toBe(true);
    events = command(world, 0, { t: 'placeStructure', def: 'power_plant', cell });
    expect(events.find((e) => e.kind === 'structurePlaced')).toBeDefined();
  });

  it('a structure placed earlier in the tick already counts (scenario setup, then placement)', () => {
    const world = newWorld();
    spawnStructure(world, 'construction_yard', 0, cellAt(world.state.map, 2, 2));
    ready(world, 0, 'power_plant');
    // No tick has run since the yard went down; the check brings vision up to date first.
    const events = command(world, 0, { t: 'placeStructure', def: 'power_plant', cell: cellAt(world.state.map, 5, 2) });
    expect(events.find((e) => e.kind === 'structurePlaced')).toBeDefined();
  });
});

describe('radar events (card 501)', () => {
  it('radarOnline with a finished dome and power, radarOffline when power drops', () => {
    const world = newWorld();
    spawnStructure(world, 'power_plant', 0, cellAt(world.state.map, 2, 2));
    const events = (() => {
      spawnStructure(world, 'radar', 0, cellAt(world.state.map, 6, 2));
      return run(world, 2);
    })();
    expect(events.filter((e) => e.kind === 'radarOnline')).toEqual([{ kind: 'radarOnline', tick: 0, player: 0 }]);
    expect(world.state.players[0]!.radarOnline).toBe(true);
    // A war factory and a second radar drain more than one plant makes.
    spawnStructure(world, 'war_factory', 0, cellAt(world.state.map, 10, 2));
    spawnStructure(world, 'radar', 0, cellAt(world.state.map, 15, 2));
    const down = run(world, 1);
    expect(world.state.players[0]!.lowPower).toBe(true);
    expect(down.filter((e) => e.kind === 'radarOffline')).toEqual([{ kind: 'radarOffline', tick: 2, player: 0 }]);
    expect(world.state.players[0]!.radarOnline).toBe(false);
  });
});

describe('re-shroud (card 501)', () => {
  it('Shroud Regrows creeps the unseen edge back on its timer, never under current sight', () => {
    const world = newWorld(40, 40, { rules: { shroudRegrows: true } });
    const id = spawn(world, 'light_tank', 0, 5, 20);
    command(world, 0, { t: 'move', ids: [id], cell: cellAt(world.state.map, 30, 20) });
    run(world, 600);
    const every = world.rules.constants.shroudRegrowTicks;
    const before = revealedCount(world, 0);
    const seenCell = getActor(world.state, id)!.pos!.cell;
    const events = run(world, every - (world.state.tick % every) + 1);
    const shrouded = events.filter((e) => e.kind === 'cellShrouded');
    expect(shrouded.length).toBe(1);
    expect(revealedCount(world, 0)).toBeLessThan(before);
    expect(isRevealed(world.state, 0, seenCell)).toBe(true);
    expect(shroudShapesLegal(world.state, 0)).toBe(true);
  });

  it('is off by default: the shroud never comes back', () => {
    const world = newWorld();
    spawn(world, 'rifle_infantry', 0, 5, 5);
    const before = revealedCount(world, 0);
    run(world, world.rules.constants.shroudRegrowTicks + 2);
    expect(revealedCount(world, 0)).toBe(before);
  });

  it('the blackout and GPS hooks shroud and reveal the whole map', () => {
    const world = newWorld(20, 20);
    spawn(world, 'rifle_infantry', 0, 5, 5);
    revealMap(world, 0);
    expect(revealedCount(world, 0)).toBe(400);
    reshroudMap(world, 0);
    // Only what the rifleman sees now comes back.
    expect(revealedCount(world, 0)).toBe(RADIUS_COUNT[4]);
    expect(world.events.some((e) => e.kind === 'cellShrouded')).toBe(true);
  });
});

describe('hash and save (card 501)', () => {
  function scenario(): World {
    const world = newWorld();
    spawn(world, 'light_tank', 0, 3, 3);
    spawn(world, 'rifle_infantry', 1, 30, 30);
    command(world, 0, { t: 'move', ids: [1], cell: cellAt(world.state.map, 35, 20) });
    command(world, 1, { t: 'move', ids: [2], cell: cellAt(world.state.map, 4, 30) });
    return world;
  }

  it('the revealed layer is hashed and the same run gives the same hashes', () => {
    const a = scenario();
    const b = scenario();
    for (let t = 0; t < 300; t += 30) {
      run(a, 30);
      run(b, 30);
      expect(hashWorldState(a.state)).toBe(hashWorldState(b.state));
    }
    const h = hashWorldState(a.state);
    a.state.revealed[0] = a.state.revealed[0]! ^ 1;
    expect(hashWorldState(a.state)).not.toBe(h);
  });

  it('a save restores the revealed layer, the counts and the looks, and plays on identically', () => {
    const world = scenario();
    run(world, 120);
    const blob = JSON.parse(JSON.stringify(serialize(world.state, world.rules))) as unknown;
    const restored = worldFromState(world.rules, deserialize(blob, world.rules));
    expect(restored.state.revealed).toEqual(world.state.revealed);
    expect(restored.state.visibleNow).toEqual(world.state.visibleNow);
    expect(restored.state.looks).toEqual(world.state.looks);
    for (let t = 0; t < 200; t += 20) {
      run(world, 20);
      run(restored, 20);
      expect(hashWorldState(restored.state)).toBe(hashWorldState(world.state));
      expect(restored.state.visibleNow).toEqual(world.state.visibleNow);
    }
  });
});
