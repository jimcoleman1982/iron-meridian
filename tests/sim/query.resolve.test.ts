import { describe, expect, it } from 'vitest';
import type { Command, ResolvedCommand, SubjectRef } from '../../src/shared/command-schema';
import type { Command as SimCommand } from '../../src/sim/commands';
import { RES } from '../../src/sim/map/types';
import { dispatch, resolveCommand, resolveEntity, resolveLocation, resolveSubject, type ResolveContext } from '../../src/sim/resolve';
import { canPlace } from '../../src/sim/systems/structures';
import { PRODUCTION_STATE } from '../../src/sim/systems/production';
import { runTicks } from '../../src/sim/tick';
import { getActor, type World } from '../../src/sim/world';
import { BASE, buildFixture } from './query.fixture';

const ME: ResolveContext = { player: 0 };

function scout(world: World): void {
  world.enqueue({ tick: world.state.tick, player: 0, cmd: { t: 'spawn', def: 'ranger', owner: 0, cell: 21 * world.state.map.w + 25 } });
  runTicks(world, 2);
}

function resolved(world: World, cmd: Command, ctx: ResolveContext = ME): ResolvedCommand {
  const r = resolveCommand(world, ctx, cmd);
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
  return r.value;
}

function errorOf(world: World, cmd: Command, ctx: ResolveContext = ME): string {
  const r = resolveCommand(world, ctx, cmd);
  if (r.ok) throw new Error(`expected an error, got ${JSON.stringify(r.value)}`);
  return r.error.code;
}

/** Dispatches and collects the sim commands instead of enqueueing them. */
function sent(world: World, cmd: ResolvedCommand): SimCommand[] {
  const out: SimCommand[] = [];
  const result = dispatch(world, cmd, { player: 0, issue: (c) => out.push(c) });
  expect(result.ok).toBe(true);
  expect(result.commands).toEqual(out);
  return out;
}

const tanksNearRefinery: SubjectRef = {
  kind: 'type',
  tags: ['tank'],
  near: { kind: 'entity', ref: { owner: 'self', structTag: 'refinery' } },
};

describe('subjects', () => {
  const f = buildFixture();
  const { world } = f;

  it('"all tanks near the refinery" picks the four tanks by the refinery, not the far one', () => {
    const r = resolveSubject(world, ME, { ...tanksNearRefinery, count: 'all' });
    expect(r).toEqual({ ok: true, value: f.nearTanks });
  });

  it('"army" selects every combat unit and no harvester, MCV, engineer or transport', () => {
    const r = resolveSubject(world, ME, { kind: 'army' });
    expect(r.ok && r.value).toEqual([...f.nearTanks, f.farTank, f.others.rifle_infantry].sort((a, b) => a - b));
  });

  it('"group 1" comes from the UI context; groups and unions combine', () => {
    const ui = { groups: [[], [f.farTank, f.nearTanks[0]!], [f.others.rifle_infantry]] };
    expect(resolveSubject(world, { player: 0, ui }, { kind: 'group', ids: [1] })).toEqual({ ok: true, value: [f.nearTanks[0], f.farTank] });
    expect(resolveSubject(world, { player: 0, ui }, { kind: 'group', ids: [1, 2] })).toEqual({
      ok: true,
      value: [f.nearTanks[0], f.farTank, f.others.rifle_infantry],
    });
    const empty = resolveSubject(world, { player: 0, ui }, { kind: 'group', ids: [3] });
    expect(empty).toEqual({ ok: false, error: { code: 'noSubject', message: 'Group 3 is empty.' } });
    const union = resolveSubject(world, { player: 0, ui }, { kind: 'union', parts: [{ kind: 'group', ids: [2] }, { kind: 'type', tags: ['harvester'] }] });
    expect(union.ok && union.value).toEqual([f.others.rifle_infantry, f.others.harvester]);
  });

  it('selection and last subject come from the UI context; empty is an error, never a fallback', () => {
    expect(resolveSubject(world, { player: 0, ui: { selection: [f.farTank] } }, { kind: 'selection' })).toEqual({ ok: true, value: [f.farTank] });
    expect(resolveSubject(world, ME, { kind: 'selection' })).toMatchObject({ ok: false, error: { code: 'noSubject' } });
    expect(resolveSubject(world, { player: 0, ui: { lastSubject: [f.yard] } }, { kind: 'lastSubject' })).toMatchObject({ ok: false });
    expect(resolveSubject(world, ME, { kind: 'type', tags: ['submarine'] })).toEqual({
      ok: false,
      error: { code: 'noSubject', message: 'You have no submarines.' },
    });
  });

  it('a count picks the nearest units, idle first; half picks half; except drops a type', () => {
    const two = resolveSubject(world, ME, { kind: 'type', tags: ['tank'], count: 2 }, { x: 12, y: 21 });
    expect(two.ok && two.value.length).toBe(2);
    expect(two.ok && two.value).toContain(f.farTank);
    const many = resolveSubject(world, ME, { kind: 'type', tags: ['tank'], count: 9 });
    expect(many).toMatchObject({ ok: true, note: 'Only 5 available.' });
    const half = resolveSubject(world, ME, { kind: 'type', tags: ['tank'], count: 'half' });
    expect(half.ok && half.value.length).toBe(3);
    const noLight = resolveSubject(world, ME, { ...tanksNearRefinery, except: ['light_tank'] });
    expect(noLight.ok && noLight.value).toEqual(f.nearTanks.slice(0, 3));
  });
});

describe('places', () => {
  const f = buildFixture();
  const { world } = f;

  it('"the ore field to the north" is the field north of my base', () => {
    const r = resolveLocation(world, ME, { kind: 'landmark', name: 'ore', dir: 'n' });
    if (!r.ok) throw new Error(r.error.message);
    const map = world.state.map;
    expect(map.resType[r.value.y * map.w + r.value.x]).toBe(RES.ore);
    expect(r.value.y).toBeLessThanOrEqual(6);
    expect(r.value.x).toBeLessThanOrEqual(6);
    const south = resolveLocation(world, ME, { kind: 'landmark', name: 'ore', dir: 's' });
    expect(south.ok && south.value.y).toBeGreaterThanOrEqual(27);
    expect(resolveLocation(world, ME, { kind: 'landmark', name: 'gems', dir: 'w' })).toEqual({
      ok: false,
      error: { code: 'noTarget', message: 'There is no gems to the west.' },
    });
  });

  it('"enemy base" is the enemy start before anything is seen, then the known structures', () => {
    const g = buildFixture();
    expect(resolveLocation(g.world, ME, { kind: 'landmark', name: 'enemyBase' })).toEqual({ ok: true, value: { x: 26, y: 25 } });
    scout(g.world);
    expect(resolveLocation(g.world, ME, { kind: 'landmark', name: 'enemyBase' })).toEqual({ ok: true, value: { x: 28, y: 19 } });
  });

  it('offsets, edges, between, groups, grid, points and the cursor', () => {
    expect(resolveLocation(world, ME, { kind: 'offset', from: { kind: 'landmark', name: 'myBase' }, dir: 'e' })).toEqual({ ok: true, value: { x: 15, y: 9 } });
    expect(resolveLocation(world, ME, { kind: 'landmark', name: 'myBase', dir: 's' })).toEqual({ ok: true, value: { x: 5, y: 19 } });
    const north = resolveLocation(world, ME, { kind: 'edge', dir: 'n' });
    expect(north.ok && north.value.y).toBeLessThan(8);
    expect(
      resolveLocation(world, ME, { kind: 'between', a: { kind: 'point', x: 2, y: 2 }, b: { kind: 'point', x: 10, y: 6 } }),
    ).toEqual({ ok: true, value: { x: 6, y: 4 } });
    const ui = { groups: [[], [f.nearTanks[0]!, f.nearTanks[2]!]], cursor: { x: 9, y: 9 } };
    expect(resolveLocation(world, { player: 0, ui }, { kind: 'group', id: 1 })).toEqual({ ok: true, value: { x: 3, y: 13 } });
    expect(resolveLocation(world, { player: 0, ui }, { kind: 'landmark', name: 'cursor' })).toEqual({ ok: true, value: { x: 9, y: 9 } });
    expect(resolveLocation(world, ME, { kind: 'landmark', name: 'cursor' })).toMatchObject({ ok: false, error: { code: 'noTarget' } });
    // The playable area is 30 cells from (1,1): grid B 3 is the second column, third row.
    expect(resolveLocation(world, ME, { kind: 'grid', col: 'bravo', row: 3 })).toEqual({ ok: true, value: { x: 6, y: 10 } });
    expect(resolveLocation(world, ME, { kind: 'grid', col: 'z', row: 3 })).toMatchObject({ ok: false, error: { code: 'noTarget' } });
    expect(resolveLocation(world, ME, { kind: 'point', x: 99, y: 3 })).toMatchObject({ ok: false, error: { code: 'noTarget' } });
  });
});

describe('entities', () => {
  const f = buildFixture();
  const { world } = f;

  it('own structures by tag and ordinal; an entity with no tag is ambiguous', () => {
    expect(resolveEntity(world, ME, { owner: 'self', structTag: 'refinery' })).toEqual({ ok: true, value: { x: 3, y: 9, entityId: f.refinery } });
    expect(resolveEntity(world, ME, { owner: 'self', structTag: 'refinery', ordinal: 2 })).toMatchObject({ ok: false, error: { code: 'noTarget' } });
    expect(resolveEntity(world, ME, { owner: 'self' })).toMatchObject({ ok: false, error: { code: 'ambiguous' } });
  });

  it('enemy structures only once they are known', () => {
    const g = buildFixture();
    const ref = { owner: 'enemy', structTag: 'construction_yard' } as const;
    expect(resolveEntity(g.world, ME, ref)).toMatchObject({ ok: false, error: { code: 'noTarget' } });
    scout(g.world);
    expect(resolveEntity(g.world, ME, ref)).toEqual({ ok: true, value: { x: 28, y: 21, entityId: g.enemyYard } });
  });
});

describe('commands and dispatch', () => {
  it('move all tanks near the refinery to the ore field to the north: one group move, and they drive', () => {
    const f = buildFixture();
    const { world } = f;
    const cmd = resolved(world, { op: 'move', subject: tanksNearRefinery, to: { kind: 'landmark', name: 'ore', dir: 'n' } });
    expect(cmd).toMatchObject({ op: 'move', unitIds: f.nearTanks });
    if (cmd.op !== 'move') throw new Error('not a move');
    const cell = cmd.to.y * world.state.map.w + cmd.to.x;
    expect(sent(world, cmd)).toEqual([{ t: 'moveGroup', ids: f.nearTanks, cell }]);
    const before = f.nearTanks.map((id) => getActor(world.state, id)!.pos!.cell);
    const result = dispatch(world, cmd, { player: 0 });
    expect(result.ok).toBe(true);
    runTicks(world, 60);
    const after = f.nearTanks.map((id) => getActor(world.state, id)!.pos!.cell);
    expect(after.filter((c, i) => c !== before[i]).length).toBeGreaterThan(0);
    for (const id of f.nearTanks) expect(getActor(world.state, id)!.mobile!.dest).toBeGreaterThanOrEqual(0);
  });

  it('harvesters sent to ore go harvesting', () => {
    const f = buildFixture();
    const cmd = resolved(f.world, { op: 'move', subject: { kind: 'type', tags: ['harvester'] }, to: { kind: 'landmark', name: 'ore' } });
    const out = sent(f.world, cmd);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ t: 'harvest', ids: [f.others.harvester] });
  });

  it('retreat is a group move to my base; attack-move, rally and keep production are not available yet', () => {
    const f = buildFixture();
    const { world } = f;
    const retreat = resolved(world, { op: 'retreat', subject: { kind: 'army' } });
    expect(retreat).toMatchObject({ op: 'retreat', to: { x: 5, y: 9 } });
    expect(sent(world, retreat)[0]).toMatchObject({ t: 'moveGroup', cell: 9 * world.state.map.w + 5 });
    expect(errorOf(world, { op: 'attackMove', subject: { kind: 'army' }, to: { kind: 'landmark', name: 'enemyBase' } })).toBe('notAvailable');
    expect(errorOf(world, { op: 'rally', to: { kind: 'landmark', name: 'front' } })).toBe('notAvailable');
    expect(errorOf(world, { op: 'setProduction', unit: 'rifle_infantry', keep: 5 })).toBe('notAvailable');
  });

  it('stop, scatter, guard and deploy map onto the sim commands', () => {
    const f = buildFixture();
    const { world } = f;
    const army: SubjectRef = { kind: 'army' };
    expect(sent(world, resolved(world, { op: 'stop', subject: army }))[0]).toMatchObject({ t: 'stop' });
    expect(sent(world, resolved(world, { op: 'scatter', subject: army }))[0]).toMatchObject({ t: 'scatter' });
    const guard = sent(world, resolved(world, { op: 'guard', subject: army, at: { owner: 'self', structTag: 'refinery' } }));
    expect(guard[0]).toEqual({ t: 'mission', ids: expect.any(Array), mission: 'areaGuard', cell: 9 * world.state.map.w + 3 });
    expect(sent(world, resolved(world, { op: 'guard', subject: army }))[0]).toMatchObject({ t: 'mission', mission: 'guard' });
    expect(sent(world, resolved(world, { op: 'deploy', subject: { kind: 'type', tags: ['mcv'] } }))).toEqual([{ t: 'deploy', id: f.others.mcv }]);
    expect(errorOf(world, { op: 'deploy', subject: { kind: 'type', tags: ['tank'] } })).toBe('noSubject');
  });

  it('attack the enemy yard once it is known; armed units attack, an engineer enters', () => {
    const f = buildFixture();
    const { world } = f;
    const target = { owner: 'enemy', structTag: 'construction_yard' } as const;
    expect(errorOf(world, { op: 'attack', subject: { kind: 'army' }, target })).toBe('noTarget');
    scout(world);
    const subject: SubjectRef = { kind: 'union', parts: [{ kind: 'army' }, { kind: 'type', tags: ['engineer'] }] };
    const cmd = resolved(world, { op: 'attack', subject, target });
    expect(cmd).toMatchObject({ op: 'attack', target: { entityId: f.enemyYard } });
    const out = sent(world, cmd);
    expect(out[0]).toMatchObject({ t: 'attack', target: f.enemyYard });
    expect(out[1]).toEqual({ t: 'enter', ids: [f.others.engineer], target: f.enemyYard });
    // Attack on a place picks the nearest visible enemy there.
    const atPlace = resolved(world, { op: 'attack', subject: { kind: 'army' }, target: { kind: 'landmark', name: 'enemyBase' } });
    expect(atPlace).toMatchObject({ target: { entityId: expect.any(Number) } });
    expect(errorOf(world, { op: 'attack', subject: { kind: 'army' }, target: { kind: 'point', x: 3, y: 28 } })).toBe('notAvailable');
  });

  it('build and train go through the tech tree and the money', () => {
    const f = buildFixture();
    const { world } = f;
    const build = resolved(world, { op: 'build', struct: 'power_plant' });
    expect(build).toEqual({ op: 'build', def: 'power_plant', count: 1 });
    expect(sent(world, build)).toEqual([{ t: 'queueBuild', def: 'power_plant' }]);
    // No barracks yet.
    expect(errorOf(world, { op: 'train', unit: 'rifle_infantry', count: 1 })).toBe('notAvailable');
    const noFactory = resolveCommand(world, ME, { op: 'train', unit: 'medium_tank', count: 1 });
    expect(noFactory).toMatchObject({ ok: false, error: { code: 'notAvailable' } });
    const p = world.state.players[0]!;
    p.credits = 0;
    p.ore = 0;
    expect(errorOf(world, { op: 'build', struct: 'barracks' })).toBe('cannotAfford');
  });

  it('place puts the finished structure at a legal spot near the named place; nothing ready is notAvailable', () => {
    const f = buildFixture();
    const { world } = f;
    const near = { kind: 'landmark', name: 'myBase' } as const;
    expect(errorOf(world, { op: 'place', at: near })).toBe('notAvailable');
    world.enqueue({ tick: world.state.tick, player: 0, cmd: { t: 'queueBuild', def: 'power_plant' } });
    for (let i = 0; i < 2000 && world.state.players[0]!.production[0]!.items[0]?.state !== PRODUCTION_STATE.ready; i++) runTicks(world, 1);
    expect(world.state.players[0]!.production[0]!.items[0]?.state).toBe(PRODUCTION_STATE.ready);
    expect(errorOf(world, { op: 'place', struct: 'barracks', at: near })).toBe('notAvailable');
    expect(errorOf(world, { op: 'place', at: { kind: 'point', x: 28, y: 28 } })).toBe('cannotPlace');
    const cmd = resolved(world, { op: 'place', struct: 'power', at: near });
    if (cmd.op !== 'place') throw new Error('not a place');
    const origin = cmd.at.y * world.state.map.w + cmd.at.x;
    expect(canPlace(world.state, world.rules, 'power_plant', origin, 0).ok).toBe(true);
    dispatch(world, cmd, { player: 0 });
    runTicks(world, 2);
    expect(world.state.buildingAt[origin]).not.toBe(0);
    expect(getActor(world.state, world.state.buildingAt[origin]!)?.defId).toBe('power_plant');
    expect(BASE.power).toBeDefined();
  });

  it('sell, repair and cancel production', () => {
    const f = buildFixture();
    const { world } = f;
    expect(sent(world, resolved(world, { op: 'sell', target: { owner: 'self', structTag: 'refinery' } }))).toEqual([{ t: 'sellStructure', id: f.refinery }]);
    expect(errorOf(world, { op: 'sell', target: { owner: 'enemy', structTag: 'refinery' } })).toBe('noTarget');
    expect(errorOf(world, { op: 'repair', target: { all: true } })).toBe('noTarget');
    getActor(world.state, f.power)!.health!.hp -= 50;
    expect(sent(world, resolved(world, { op: 'repair', target: { all: true } }))).toEqual([{ t: 'toggleRepair', id: f.power }]);
    expect(errorOf(world, { op: 'cancelProduction', item: 'power_plant' })).toBe('noTarget');
    world.enqueue({ tick: world.state.tick, player: 0, cmd: { t: 'queueBuild', def: 'power_plant' } });
    runTicks(world, 1);
    expect(sent(world, resolved(world, { op: 'cancelProduction', item: 'power' }))).toEqual([{ t: 'cancelBuild', category: 'structure', now: true }]);
    expect(sent(world, resolved(world, { op: 'setProduction', unit: 'power_plant', keep: 'off' }))).toEqual([{ t: 'holdBuild', category: 'structure' }]);
  });

  it('select, groups, camera, game, query and meta come back as UI actions', () => {
    const f = buildFixture();
    const { world } = f;
    const sel = dispatch(world, resolved(world, { op: 'select', subject: { kind: 'army' }, additive: true }), { player: 0, issue: () => {} });
    expect(sel.commands).toEqual([]);
    expect(sel.ui).toEqual([{ kind: 'select', ids: expect.any(Array), additive: true }]);
    const cam = dispatch(world, resolved(world, { op: 'camera', to: { kind: 'landmark', name: 'myBase' } }), { player: 0, issue: () => {} });
    expect(cam.ui).toEqual([{ kind: 'camera', to: { x: 5, y: 9 } }]);
    expect(dispatch(world, resolved(world, { op: 'game', action: 'pause' }), { player: 0 }).ui).toEqual([{ kind: 'game', action: 'pause' }]);
    expect(dispatch(world, resolved(world, { op: 'query', what: 'credits' }), { player: 0 }).ui).toEqual([{ kind: 'query', what: 'credits' }]);
    expect(errorOf(world, { op: 'assignGroup', subject: { kind: 'army' }, group: 12 })).toBe('noTarget');
  });
});
