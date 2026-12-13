/**
 * Card 802: the support power record, the airfield powers (spy plane and
 * paratroopers) and the off-map loaner aircraft (research/08 section 1.3,
 * research/10 section 3).
 */
import { describe, expect, it } from 'vitest';
import { playReplay, type Replay } from '../../src/game/replay';
import type { Command } from '../../src/sim/commands';
import type { SimEvent, SimEventOf } from '../../src/sim/events';
import { hashWorldState, SUPPORT_POWER_HASH_COVERAGE } from '../../src/sim/hash';
import { isRevealed } from '../../src/sim/map/visibility';
import { BUNDLED_CONTENT, defaultRules, loadRules, type Rules } from '../../src/sim/rules/load';
import type { RawContent } from '../../src/sim/rules/schema';
import { deserialize, serialize } from '../../src/sim/serialize';
import { DROP_ZONE_CELLS, LOANER_PHASE } from '../../src/sim/systems/loaners';
import { spawnStructure } from '../../src/sim/systems/structures';
import { chargeStep, heldPower, powerReady, supportPowerRecord, TARGETING_BY_POWER } from '../../src/sim/systems/supportPowers';
import { stepWorld } from '../../src/sim/tick';
import type { Actor, WorldState } from '../../src/sim/types';
import { createWorld, getActor, worldFromState, type World } from '../../src/sim/world';
import { debugRules } from '../helpers/debugRules';
import { compiledMapJson, loadCompiledMap } from '../helpers/golden';
import { airDemoCommands, createGame } from '../../src/game/session';
import { cellAt, mapFromAscii } from '../helpers/mapFromAscii';

const rules = debugRules();
const SPY = supportPowerRecord(rules, 'spy_plane')!;
const PARA = supportPowerRecord(rules, 'paratroopers')!;
const PICTURE = Array.from({ length: 40 }, () => Array.from({ length: 64 }, () => '.').join(' ')).join('\n');

function newWorld(r: Rules = rules): World {
  return createWorld({
    rules: r,
    map: mapFromAscii(PICTURE),
    seed: 0x1996,
    players: [
      { faction: 'directorate', credits: 0 },
      { faction: 'concord', credits: 0 },
    ],
  });
}

function place(world: World, defId: string, x: number, y: number, owner: number): Actor {
  const a = spawnStructure(world, defId, owner, cellAt(world.state.map, x, y));
  if (!a) throw new Error(`${defId} refused at ${x},${y}`);
  return a;
}

function command(world: World, player: number, cmd: Command): void {
  world.enqueue({ tick: world.state.tick, player, cmd });
}

function run(world: World, n: number): SimEvent[] {
  const all: SimEvent[] = [];
  for (let i = 0; i < n; i++) all.push(...stepWorld(world));
  return all;
}

function runUntil(world: World, test: () => boolean, limit: number, events: SimEvent[] = []): number {
  for (let i = 0; i < limit; i++) {
    if (test()) return world.state.tick;
    events.push(...stepWorld(world));
  }
  if (test()) return world.state.tick;
  throw new Error(`condition not met within ${limit} ticks`);
}

/** A base for player 0: a power plant and an airfield (so both airfield powers come up). */
function airBase(r: Rules = rules): { world: World; field: Actor } {
  const world = newWorld(r);
  place(world, 'power_plant', 2, 2, 0);
  const field = place(world, 'airfield', 2, 6, 0);
  return { world, field };
}

/** Runs the world until both airfield powers are charged. */
function charge(world: World): void {
  runUntil(world, () => {
    const p = world.state.players[0];
    const spy = heldPower(p, 'spy_plane');
    const para = heldPower(p, 'paratroopers');
    return spy !== undefined && para !== undefined && powerReady(rules, spy) && powerReady(rules, para);
  }, PARA.chargeTicks + 5);
}

const loaners = (s: WorldState): Actor[] => s.actors.filter((a) => a.loaner && !a.dead);

describe('the support power record (card 802)', () => {
  it('reads charge ticks, power need, source type, one-shot, auto-fire and targeting from the content', () => {
    expect(SPY).toMatchObject({ id: 'spy_plane', chargeTicks: 3 * 900, requiresPower: false, source: 'airfield', oneShot: false, autoFire: false, targeting: 'cell' });
    expect(PARA).toMatchObject({ chargeTicks: 7 * 900, source: 'airfield', targeting: 'cell' });
    expect(supportPowerRecord(rules, 'gps')).toMatchObject({ autoFire: true, oneShot: true, requiresPower: true, targeting: 'none' });
    expect(TARGETING_BY_POWER.chrono).toBe('unitThenCell');
    expect(TARGETING_BY_POWER.curtain).toBe('unit');
    expect(TARGETING_BY_POWER.nuke).toBe('cell');
  });

  it('both airfield powers appear once the airfield stands, charge in 3 and 7 game minutes and announce it once', () => {
    const { world } = airBase();
    const events = run(world, 1);
    const p = world.state.players[0]!;
    expect(p.supportPowers?.map((sp) => sp.power)).toEqual(['spy_plane', 'paratroopers']);
    expect(world.state.players[1]!.supportPowers).toBeUndefined();
    // Parabombs are campaign only: never handed out in skirmish.
    expect(heldPower(p, 'parabombs')).toBeUndefined();
    events.push(...run(world, PARA.chargeTicks + 10));
    const ready = events.filter((e): e is SimEventOf<'supportPowerReady'> => e.kind === 'supportPowerReady');
    // The airfield stood from tick 0, which charged the first tick.
    expect(ready.map((e) => [e.power, e.tick + 1])).toEqual([
      ['spy_plane', SPY.chargeTicks],
      ['paratroopers', PARA.chargeTicks],
    ]);
    expect(chargeStep(rules, heldPower(p, 'spy_plane')!, 54)).toBe(54);
  });

  it('a power that needs power pauses while the owner is short of it and resumes when power returns', () => {
    const raw = JSON.parse(JSON.stringify(BUNDLED_CONTENT)) as RawContent & {
      structures: { id: string; supportPowers: { power: string; requiresPower: boolean }[] }[];
      rules: { flags: { debugCommands: { value: boolean } } };
    };
    const field = raw.structures.find((s) => s.id === 'airfield')!;
    field.supportPowers.find((s) => s.power === 'spy_plane')!.requiresPower = true;
    raw.rules.flags.debugCommands.value = true;
    const r = loadRules(raw);
    const world = newWorld(r);
    place(world, 'airfield', 2, 6, 0);
    run(world, 100);
    const p = world.state.players[0]!;
    expect(p.supportPowerPaused).toBe(true);
    expect(heldPower(p, 'spy_plane')!.charge).toBe(0);
    // Paratroopers do not need power: they charge all the while.
    expect(heldPower(p, 'paratroopers')!.charge).toBe(100);
    place(world, 'power_plant', 2, 2, 0);
    run(world, 50);
    expect(p.supportPowerPaused).toBe(false);
    expect(heldPower(p, 'spy_plane')!.charge).toBeGreaterThan(45);
    expect(heldPower(p, 'paratroopers')!.charge).toBe(150);
  });

  it('powers vanish with their source structure, charge and all, and a fire command then does nothing', () => {
    const { world, field } = airBase();
    run(world, 200);
    expect(heldPower(world.state.players[0], 'spy_plane')!.charge).toBe(200);
    command(world, 0, { t: 'damage', id: field.id, amount: 5000, warhead: 'armor_piercing' });
    run(world, 2);
    expect(world.state.players[0]!.supportPowers).toEqual([]);
    const events = run(world, 1);
    command(world, 0, { t: 'firePower', power: 'spy_plane', cell: cellAt(world.state.map, 40, 20) });
    events.push(...run(world, 2));
    expect(events.some((e) => e.kind === 'supportPowerFired')).toBe(false);
    expect(loaners(world.state)).toHaveLength(0);
    // A new airfield starts the charge from nothing.
    place(world, 'airfield', 10, 6, 0);
    run(world, 1);
    expect(heldPower(world.state.players[0], 'spy_plane')!.charge).toBe(1);
  });

  it('a power that is not charged, or a target off the map, is refused', () => {
    const { world } = airBase();
    run(world, 10);
    command(world, 0, { t: 'firePower', power: 'spy_plane', cell: cellAt(world.state.map, 40, 20) });
    let events = run(world, 2);
    expect(events.some((e) => e.kind === 'supportPowerFired')).toBe(false);
    charge(world);
    command(world, 0, { t: 'firePower', power: 'spy_plane', cell: 64 * 40 });
    command(world, 1, { t: 'firePower', power: 'spy_plane', cell: 10 });
    events = run(world, 2);
    expect(events.some((e) => e.kind === 'supportPowerFired')).toBe(false);
  });
});

describe('spy plane (card 802)', () => {
  it('enters at the edge nearest the airfield, flies to the target, reveals a 9-cell disc there once, flies off the far edge and is gone', () => {
    const { world } = airBase();
    charge(world);
    const map = world.state.map;
    const target = cellAt(map, 50, 20);
    expect(isRevealed(world.state, 0, target)).toBe(false);
    command(world, 0, { t: 'firePower', power: 'spy_plane', cell: target });
    const events = run(world, 1);
    const fired = events.find((e): e is SimEventOf<'supportPowerFired'> => e.kind === 'supportPowerFired')!;
    expect(fired).toMatchObject({ player: 0, power: 'spy_plane', cell: target });
    // The charge restarted: the houses phase of the firing tick already added one.
    expect(heldPower(world.state.players[0], 'spy_plane')!.charge).toBe(1);
    const plane = getActor(world.state, fired.aircraft)!;
    expect(plane.defId).toBe('spy_plane');
    // The airfield (2..4, 6..7) is nearest the west edge: the plane comes in there, in the air, not selectable.
    // It entered at x 0 on the firing tick and has flown one tick since.
    expect(plane.pos!.x).toBeLessThanOrEqual(rules.unitById.spy_plane!.maxSpeed);
    expect(plane.pos!.height).toBeGreaterThan(0);
    expect(plane.mobile).toBeUndefined();
    // It ignores orders.
    command(world, 0, { t: 'move', ids: [plane.id], cell: cellAt(map, 5, 30) });
    const arrived: SimEvent[] = [];
    runUntil(world, () => arrived.some((e) => e.kind === 'loanerArrived'), 400, arrived);
    expect(plane.loaner!.phase).toBe(LOANER_PHASE.outbound);
    // The disc around the target is revealed for good; cells well outside are not.
    expect(isRevealed(world.state, 0, target)).toBe(true);
    expect(isRevealed(world.state, 0, cellAt(map, 58, 20))).toBe(true);
    expect(isRevealed(world.state, 0, cellAt(map, 50, 29))).toBe(true);
    expect(isRevealed(world.state, 0, cellAt(map, 50, 38))).toBe(false);
    const revealed = arrived.filter((e): e is SimEventOf<'cellRevealed'> => e.kind === 'cellRevealed' && e.player === 0);
    expect(revealed.length).toBeGreaterThan(0);
    const gone: SimEvent[] = [];
    runUntil(world, () => getActor(world.state, plane.id) === undefined, 200, gone);
    expect(gone.some((e) => e.kind === 'removed' && e.id === plane.id)).toBe(true);
    expect(gone.some((e) => e.kind === 'destroyed')).toBe(false);
    expect(world.state.players[0]!.liveObjects).toBe(2);
  });
});

describe('paratroopers (card 802)', () => {
  it('a cargo plane drops 5 riflemen of the owner by parachute, each on a free spot near the target', () => {
    const { world } = airBase();
    charge(world);
    const map = world.state.map;
    const target = cellAt(map, 40, 20);
    // An enemy rifleman and an own tank already stand on the target cell's neighbors.
    command(world, 1, { t: 'spawn', def: 'rifle_infantry', owner: 1, cell: target, mission: 'sleep' });
    command(world, 0, { t: 'spawn', def: 'medium_tank', owner: 0, cell: cellAt(map, 41, 20), mission: 'sleep' });
    run(world, 1);
    command(world, 0, { t: 'firePower', power: 'paratroopers', cell: target });
    const events: SimEvent[] = [];
    runUntil(world, () => events.filter((e) => e.kind === 'paradropped').length === 5, 600, events);
    const drops = events.filter((e): e is SimEventOf<'paradropped'> => e.kind === 'paradropped');
    const plane = getActor(world.state, drops[0]!.from)!;
    expect(plane.defId).toBe('cargo_plane');
    for (const d of drops) {
      const man = getActor(world.state, d.id)!;
      expect(man.defId).toBe('rifle_infantry');
      expect(man.owner).toBe(0);
      expect(d.height).toBeGreaterThan(0);
      // Not the enemy's cell, not the tank's cell, inside the drop zone.
      expect(d.cell).not.toBe(target);
      expect(d.cell).not.toBe(cellAt(map, 41, 20));
      const dx = (d.cell % map.w) - 40;
      const dy = Math.floor(d.cell / map.w) - 20;
      expect(dx * dx + dy * dy).toBeLessThanOrEqual(DROP_ZONE_CELLS * DROP_ZONE_CELLS);
      expect(man.pos!.spot).toBeDefined();
      expect(world.state.infantrySpots[d.cell * 5 + man.pos!.spot!]).toBe(man.id);
    }
    // Five fit in one cell's five spots: they all land on the first free cell nearest the target.
    expect(new Set(drops.map((d) => `${d.cell}.${getActor(world.state, d.id)!.pos!.spot}`)).size).toBe(5);
    expect(plane.loaner!.phase).toBe(LOANER_PHASE.outbound);
    expect(plane.loaner!.payload).toBe(0);
    runUntil(world, () => getActor(world.state, plane.id) === undefined, 300);
  });

  it('a loaner shot down despawns cleanly: no more drops, nothing left holding it, the game runs on', () => {
    const { world } = airBase();
    charge(world);
    const map = world.state.map;
    // SAM sites under the flight path, with power.
    place(world, 'power_plant', 30, 2, 1);
    place(world, 'power_plant', 30, 34, 1);
    for (const x of [14, 20, 26]) {
      place(world, 'sam_site', x, 4, 1);
      place(world, 'sam_site', x, 10, 1);
    }
    command(world, 0, { t: 'firePower', power: 'paratroopers', cell: cellAt(map, 58, 7) });
    const events: SimEvent[] = [];
    run(world, 1).forEach((e) => events.push(e));
    const plane = loaners(world.state)[0]!;
    runUntil(world, () => getActor(world.state, plane.id) === undefined, 600, events);
    expect(events.some((e) => e.kind === 'destroyed' && e.victim === plane.id)).toBe(true);
    expect(events.filter((e) => e.kind === 'paradropped')).toHaveLength(0);
    expect(world.state.vehicleAt.every((id) => id !== plane.id)).toBe(true);
    for (const b of world.state.buckets) expect(b.includes(plane.id)).toBe(false);
    // The power was used: it charges again from the start.
    expect(heldPower(world.state.players[0], 'paratroopers')!.charge).toBeLessThan(600);
    run(world, 30);
  });
});

describe('determinism with support powers (card 802)', () => {
  it('every support power field moves the hash', () => {
    const { world } = airBase();
    run(world, 20);
    const base = hashWorldState(world.state);
    const text = JSON.stringify(serialize(world.state, rules));
    for (const key of Object.keys(SUPPORT_POWER_HASH_COVERAGE)) {
      const s = deserialize(JSON.parse(text), rules);
      const sp = s.players[0]!.supportPowers![0]! as unknown as Record<string, unknown>;
      const v = sp[key];
      sp[key] = typeof v === 'number' ? v + 1 : typeof v === 'boolean' ? !v : `${String(v)}x`;
      expect(hashWorldState(s), key).not.toBe(base);
    }
  });

  it('a world saved mid-charge and one saved mid-flight both restore and run on to the same hashes', () => {
    const { world } = airBase();
    run(world, 500);
    const check = (w: World, ticks: number): void => {
      const text = JSON.stringify(serialize(w.state, rules));
      const restored = worldFromState(rules, deserialize(JSON.parse(text), rules));
      expect(hashWorldState(restored.state)).toBe(hashWorldState(w.state));
      expect(JSON.stringify(serialize(restored.state, rules))).toBe(text);
      for (let i = 0; i < ticks; i++) {
        stepWorld(w);
        stepWorld(restored);
        expect(hashWorldState(restored.state), `tick ${w.state.tick}`).toBe(hashWorldState(w.state));
      }
    };
    check(world, 50);
    charge(world);
    command(world, 0, { t: 'firePower', power: 'paratroopers', cell: cellAt(world.state.map, 40, 20) });
    command(world, 0, { t: 'firePower', power: 'spy_plane', cell: cellAt(world.state.map, 50, 30) });
    run(world, 30);
    expect(loaners(world.state)).toHaveLength(2);
    check(world, 300);
  });

  it('a replay with both powers fired gives the same hashes every time', () => {
    const shipped = defaultRules();
    const probe = playReplay({ map: 'dev-flat', seed: 0x1996, rulesHash: shipped.hash, ticks: 0, hashEvery: 30, commands: [], hashes: [] }, compiledMapJson('dev-flat'), shipped).world;
    const map = probe.state.map;
    const at = (x: number, y: number): number => cellAt(map, x, y);
    const c = (tick: number, player: number, cmd: Command): Replay['commands'][number] => ({ tick, player, cmd });
    const commands: Replay['commands'] = [
      c(0, 0, { t: 'spawn', def: 'power_plant', owner: 0, cell: at(2, 8) }),
      c(0, 0, { t: 'spawn', def: 'airfield', owner: 0, cell: at(2, 12) }),
      c(0, 1, { t: 'spawn', def: 'power_plant', owner: 1, cell: at(22, 26) }),
      c(0, 1, { t: 'spawn', def: 'sam_site', owner: 1, cell: at(20, 21) }),
      c(SPY.chargeTicks + 2, 0, { t: 'firePower', power: 'spy_plane', cell: at(24, 24) }),
      c(PARA.chargeTicks + 2, 0, { t: 'firePower', power: 'paratroopers', cell: at(14, 14) }),
    ];
    const replay: Replay = { description: 'card 802 powers', map: 'dev-flat', seed: 0x1996, rulesHash: shipped.hash, ticks: PARA.chargeTicks + 600, hashEvery: 30, commands, hashes: [] };
    const first = playReplay(replay, compiledMapJson('dev-flat'), shipped);
    const second = playReplay({ ...replay, hashes: first.hashes }, compiledMapJson('dev-flat'), shipped);
    expect(second.divergence).toBeNull();
    expect(second.hashes).toEqual(first.hashes);
    // Both powers really fired: riflemen of player 0 stand near the drop cell.
    const dropped = first.world.state.actors.filter((a) => a.owner === 0 && a.defId === 'rifle_infantry');
    expect(dropped.length).toBe(5);
  });
});

describe('dev session air demo (card 802)', () => {
  it('every air demo spawn takes on the dev map, and player 0 holds both airfield powers', () => {
    const shipped = defaultRules();
    const map = loadCompiledMap('dev-flat');
    const game = createGame(map, shipped);
    const before = game.world.state.nextId;
    const cmds = airDemoCommands(map);
    for (const c of cmds) game.enqueue(c);
    for (let i = 0; i < 3; i++) game.step();
    const added = game.world.state.actors.filter((a) => a.id >= before).map((a) => a.defId);
    for (const c of cmds) expect(added, (c.cmd as { def: string }).def).toContain((c.cmd as { def: string }).def);
    expect(game.world.state.players[0]!.supportPowers?.map((sp) => sp.power)).toEqual(['spy_plane', 'paratroopers']);
  });
});
