import { describe, expect, it } from 'vitest';
import { ACTOR_HASH_COVERAGE, hashWorldState, MAP_HASH_COVERAGE, PLAYER_HASH_COVERAGE, STATE_HASH_COVERAGE } from '../../src/sim/hash';
import { spawnLoaner } from '../../src/sim/systems/loaners';
import { defaultRules } from '../../src/sim/rules/load';
import { deserialize, packArray, SaveError, serialize, unpackArray, type SaveBlob } from '../../src/sim/serialize';
import { applyDamage } from '../../src/sim/systems/damage';
import { stepWorld } from '../../src/sim/tick';
import type { WorldState } from '../../src/sim/types';
import { worldFromState, type World } from '../../src/sim/world';
import { GROUP_MOVE_FILE, readGolden, replayWorld } from '../helpers/golden';

const golden = readGolden(GROUP_MOVE_FILE);
const rules = defaultRules();
const RUN = 1000;
const SPLIT = 500;
const EVERY = 30;

/** The 30-unit group move scenario (the golden's map, seed and command log) as a fresh world. */
function scenario(): World {
  const world = replayWorld(golden.map, golden.seed);
  for (const c of golden.commands) world.enqueue(c);
  return world;
}

/** Runs until state.tick reaches `to`, returning the hash after every 30th tick. */
function runTo(world: World, to: number, hashes: number[] = []): number[] {
  while (world.state.tick < to) {
    stepWorld(world);
    if (world.state.tick % EVERY === 0) hashes.push(hashWorldState(world.state));
  }
  return hashes;
}

/** Two tanks on the dev map, one attacking the other, run until a shell is in flight (card 302). */
function fightWorld(): World {
  const world = replayWorld(golden.map, golden.seed);
  const w = world.state.map.w;
  world.enqueue({ tick: 0, player: 0, cmd: { t: 'spawn', def: 'medium_tank', owner: 0, cell: 13 * w + 18 } });
  world.enqueue({ tick: 0, player: 1, cmd: { t: 'spawn', def: 'light_tank', owner: 1, cell: 13 * w + 22 } });
  world.enqueue({ tick: 1, player: 0, cmd: { t: 'attack', ids: [1], target: 2 } });
  for (let t = 0; t < 200 && !world.state.actors.some((a) => a.projectile); t++) stepWorld(world);
  return world;
}

/** Saves through JSON text, as a file or IndexedDB would, and restores into a fresh world. */
function reload(world: World): World {
  const text = JSON.stringify(serialize(world.state, rules));
  return worldFromState(rules, deserialize(JSON.parse(text), rules));
}

const straight = scenario();
const uninterrupted = runTo(straight, RUN);
const finalHash = hashWorldState(straight.state);

describe('save and load mid-game (determinism test 2)', () => {
  it(`a world saved at tick ${SPLIT} and restored fresh ends with the same hash at tick ${RUN}`, () => {
    const world = scenario();
    const hashes = runTo(world, SPLIT);
    const restored = reload(world);
    expect(restored.state).not.toBe(world.state);
    expect(hashWorldState(restored.state)).toBe(hashWorldState(world.state));
    runTo(restored, RUN, hashes);
    expect(restored.state.tick).toBe(RUN);
    expect(hashWorldState(restored.state)).toBe(finalHash);
    expect(hashes).toEqual(uninterrupted);
  });

  it('holds at other split ticks too, including one with path requests waiting in the queue', () => {
    const probe = scenario();
    let queued = -1;
    while (queued < 0 && probe.state.tick < RUN) {
      stepWorld(probe);
      if (probe.state.pathQueue.length > 0) queued = probe.state.tick;
    }
    expect(queued, 'the scenario should leave path requests waiting at some tick').toBeGreaterThan(0);
    for (const split of [0, 1, queued, 999]) {
      const world = scenario();
      const hashes = runTo(world, split);
      const restored = reload(world);
      if (split === queued) expect(restored.state.pathQueue.length).toBeGreaterThan(0);
      runTo(restored, RUN, hashes);
      expect(hashes, `split at tick ${split}`).toEqual(uninterrupted);
      expect(hashWorldState(restored.state), `split at tick ${split}`).toBe(finalHash);
    }
  });

  it('the restored world shares nothing with the original', () => {
    const world = scenario();
    runTo(world, SPLIT);
    const before = hashWorldState(world.state);
    const restored = reload(world);
    runTo(restored, SPLIT + 60);
    restored.state.actors[0]!.pos!.x += 1;
    restored.state.map.baseLand[0] = 6;
    expect(hashWorldState(world.state)).toBe(before);
  });
});

describe('same seed and command log twice (determinism test 1)', () => {
  it(`gives identical hashes every 30 ticks for ${RUN} ticks, matching the golden`, () => {
    const again = runTo(scenario(), RUN);
    expect(again).toHaveLength(Math.floor(RUN / EVERY));
    expect(again).toEqual(uninterrupted);
    expect(uninterrupted).toEqual(golden.hashes.slice(0, uninterrupted.length));
  });
});

describe('serialize format', () => {
  it('round trips byte for byte: serialize, deserialize, serialize gives the same JSON', () => {
    const world = scenario();
    for (const t of [0, 1, 250, SPLIT, 999]) {
      runTo(world, t);
      const first = JSON.stringify(serialize(world.state, rules));
      const second = JSON.stringify(serialize(deserialize(JSON.parse(first), rules), rules));
      expect(second, `tick ${t}`).toBe(first);
    }
  });

  it('carries format, version, rules hash, map id and tick', () => {
    const world = scenario();
    runTo(world, 90);
    const blob = serialize(world.state, rules);
    expect(blob).toMatchObject({ format: 'iron-meridian-save', version: 1, rulesHash: rules.hash, mapId: golden.map, tick: 90 });
  });

  it('refuses a save made with different content, with a clear error', () => {
    const blob = serialize(scenario().state, rules);
    const other: SaveBlob = { ...blob, rulesHash: (blob.rulesHash + 1) >>> 0 };
    expect(() => deserialize(other, rules)).toThrow(SaveError);
    expect(() => deserialize(other, rules)).toThrow(/different game content/);
  });

  it('refuses other formats and versions', () => {
    const blob = serialize(scenario().state, rules);
    expect(() => deserialize({ ...blob, format: 'something-else' }, rules)).toThrow(/not an Iron Meridian save/);
    expect(() => deserialize({ ...blob, version: 2 }, rules)).toThrow(/version 2/);
    expect(() => deserialize(null, rules)).toThrow(SaveError);
  });

  it('refuses arrays that do not fit the map', () => {
    const blob = serialize(scenario().state, rules);
    const bad = JSON.parse(JSON.stringify(blob)) as SaveBlob;
    bad.state.vehicleAt = packArray(new Int32Array(3));
    expect(() => deserialize(bad, rules)).toThrow(/vehicleAt/);
  });

  it('packs typed arrays as runs and checks them on the way back', () => {
    const a = Int16Array.from([-1, -1, -1, 4, 0, 0]);
    const packed = packArray(a);
    expect(packed).toEqual({ n: 6, runs: [-1, 3, 4, 1, 0, 2] });
    expect(unpackArray(Int16Array, packed, 6, 'a')).toEqual(a);
    expect(() => unpackArray(Uint8Array, { n: 2, runs: [300, 2] }, 2, 'a')).toThrow(/out of range/);
    expect(() => unpackArray(Uint8Array, { n: 3, runs: [1, 2] }, 3, 'a')).toThrow(/cover 2/);
    expect(() => unpackArray(Uint8Array, { n: 2, runs: [1, 0, 1, 2] }, 2, 'a')).toThrow(/bad run/);
  });

  it('refuses to save state that is not plain data', () => {
    const world = scenario();
    runTo(world, 2);
    (world.state.actors[0] as unknown as Record<string, unknown>).cache = new Map();
    expect(() => serialize(world.state, rules)).toThrow(/not plain data/);
  });

  it('refuses to save a world state field it does not know', () => {
    const world = scenario();
    (world.state as unknown as Record<string, unknown>).newThing = 1;
    expect(() => serialize(world.state, rules)).toThrow(/register it in serialize.ts and hash.ts/);
  });
});

/** Every leaf the coverage tables mark hashed must move the hash when it changes. */
describe('hash coverage', () => {
  const base = scenario();
  runTo(base, SPLIT);
  const baseHash = hashWorldState(base.state);
  const fresh = (): WorldState => deserialize(JSON.parse(JSON.stringify(serialize(base.state, rules))), rules);

  /** Changes a value so it is still valid integer state but different. */
  function bump(obj: Record<string, unknown>, key: string): void {
    const v = obj[key];
    if (typeof v === 'number') obj[key] = v + 1;
    else if (typeof v === 'string') obj[key] = `${v}x`;
    else if (typeof v === 'boolean') obj[key] = !v;
    else if (Array.isArray(v)) v.push(7);
    else if (ArrayBuffer.isView(v)) (v as unknown as Int32Array)[1] = ((v as unknown as Int32Array)[1]! + 1) & 0x7f;
    else throw new Error(`no way to change ${key}`);
  }

  it('every hashed world state field', () => {
    for (const [key, how] of Object.entries(STATE_HASH_COVERAGE)) {
      if (how !== 'hashed') continue;
      const s = fresh();
      if (key === 'rng') s.rng.seed = (s.rng.seed + 1) >>> 0;
      else if (key === 'players') s.players[0]!.credits += 1;
      else if (key === 'actors') s.actors.pop();
      else if (key === 'pathQueue') s.pathQueue.push({ id: 1, tick: s.tick });
      else if (key === 'oreScan') s.oreScan.phase += 1;
      else if (key === 'victory') s.victory.counted += 1;
      else bump(s as unknown as Record<string, unknown>, key);
      expect(hashWorldState(s), key).not.toBe(baseHash);
    }
  });

  it('every hashed player field', () => {
    for (const [key, how] of Object.entries(PLAYER_HASH_COVERAGE)) {
      if (how !== 'hashed') continue;
      const s = fresh();
      if (key === 'id') s.players.push({ ...s.players[s.players.length - 1]!, id: s.players.length });
      else bump(s.players[0] as unknown as Record<string, unknown>, key);
      expect(hashWorldState(s), `players.${key}`).not.toBe(baseHash);
    }
  });

  it('every hashed map field', () => {
    for (const [key, how] of Object.entries(MAP_HASH_COVERAGE)) {
      if (how !== 'hashed') continue;
      const s = fresh();
      if (key === 'bridges') {
        expect(s.map.bridges.length, 'the dev map has a bridge').toBeGreaterThan(0);
        s.map.bridges[0]!.hp -= 1;
      } else bump(s.map as unknown as Record<string, unknown>, key);
      expect(hashWorldState(s), `map.${key}`).not.toBe(baseHash);
    }
  });

  /** Bumps every hashed actor field present on the listed actors of a state; records what moved the hash. */
  function coverActors(make: () => WorldState, indices: number[], covered: Set<string>, wanted: Set<string>): void {
    const hash0 = hashWorldState(make());
    for (const index of indices) {
      for (const [component, fields] of Object.entries(ACTOR_HASH_COVERAGE)) {
        for (const [key, how] of Object.entries(fields as Record<string, string>)) {
          if (how !== 'hashed') continue;
          wanted.add(`${component}.${key}`);
          const s = make();
          const a = s.actors[index]! as unknown as Record<string, Record<string, unknown> | undefined>;
          const target = component === 'actor' ? (a as unknown as Record<string, unknown>) : a[component];
          if (component === 'actor' && key === 'id') {
            // Ids must stay ascending; move the last actor's id up instead.
            const last = s.actors[s.actors.length - 1]!;
            last.id += 1;
            expect(hashWorldState(s), 'actor.id').not.toBe(hash0);
            covered.add('actor.id');
            continue;
          }
          // Components and optional fields an actor does not have are covered by another actor.
          if (target?.[key] === undefined) continue;
          bump(target, key);
          expect(hashWorldState(s), `${component}.${key} on actor ${index}`).not.toBe(hash0);
          covered.add(`${component}.${key}`);
        }
      }
    }
  }

  it('every hashed actor and component field, on a moving tank and rifleman, in a fight, on a structure, a harvester, a docked unit and aircraft', () => {
    const s0 = fresh();
    const tank = s0.actors.findIndex((a) => a.pos?.spot === undefined && (a.mobile?.path.length ?? 0) > 0);
    const rifle = s0.actors.findIndex((a) => a.pos?.spot !== undefined && (a.mobile?.path.length ?? 0) > 0);
    expect(tank).toBeGreaterThanOrEqual(0);
    expect(rifle).toBeGreaterThanOrEqual(0);
    const covered = new Set<string>();
    const wanted = new Set<string>();
    coverActors(fresh, [tank, rifle], covered, wanted);
    // Card 302: an attacker with an order, and a shell in flight.
    const fight = fightWorld();
    const f0 = fight.state;
    const attacker = f0.actors.findIndex((a) => (a.mission?.target ?? 0) !== 0);
    const shell = f0.actors.findIndex((a) => a.projectile !== undefined);
    expect(attacker).toBeGreaterThanOrEqual(0);
    expect(shell).toBeGreaterThanOrEqual(0);
    const text = JSON.stringify(serialize(f0, rules));
    coverActors(() => deserialize(JSON.parse(text), rules), [attacker, shell], covered, wanted);
    // Card 304: a tank in its dying period.
    const dying = fightWorld();
    applyDamage(dying, 2, 5000, 'armor_piercing', 1, 0);
    const dead = dying.state.actors.findIndex((a) => a.dying !== undefined);
    expect(dead).toBeGreaterThanOrEqual(0);
    const dyingText = JSON.stringify(serialize(dying.state, rules));
    coverActors(() => deserialize(JSON.parse(dyingText), rules), [dead], covered, wanted);
    // Card 401: a structure set down by scenario setup.
    const base401 = replayWorld(golden.map, golden.seed);
    const w = base401.state.map.w;
    base401.enqueue({ tick: 0, player: 0, cmd: { t: 'spawn', def: 'power_plant', owner: 0, cell: 13 * w + 18 } });
    stepWorld(base401);
    const plant = base401.state.actors.findIndex((a) => a.structure !== undefined);
    expect(plant).toBeGreaterThanOrEqual(0);
    const plantText = JSON.stringify(serialize(base401.state, rules));
    coverActors(() => deserialize(JSON.parse(plantText), rules), [plant], covered, wanted);
    // Card 404: a harvester.
    const base404 = replayWorld(golden.map, golden.seed);
    base404.enqueue({ tick: 0, player: 0, cmd: { t: 'spawn', def: 'harvester', owner: 0, cell: 13 * w + 18 } });
    stepWorld(base404);
    const harv = base404.state.actors.findIndex((a) => a.harvester !== undefined);
    expect(harv).toBeGreaterThanOrEqual(0);
    const harvText = JSON.stringify(serialize(base404.state, rules));
    coverActors(() => deserialize(JSON.parse(harvText), rules), [harv], covered, wanted);
    // Card 405: a captured structure with its wrench on, and a damaged tank docked at a service depot.
    const base405 = replayWorld(golden.map, golden.seed);
    base405.enqueue({ tick: 0, player: 0, cmd: { t: 'spawn', def: 'service_depot', owner: 0, cell: 13 * w + 18 } });
    base405.enqueue({ tick: 0, player: 0, cmd: { t: 'spawn', def: 'medium_tank', owner: 0, cell: 16 * w + 19 } });
    stepWorld(base405);
    const depotActor = base405.state.actors.find((a) => a.structure !== undefined)!;
    const tankActor = base405.state.actors.find((a) => a.defId === 'medium_tank')!;
    depotActor.health!.hp -= 100;
    depotActor.structure!.repairing = true;
    depotActor.structure!.repairTimer = 3;
    depotActor.structure!.captured = true;
    tankActor.health!.hp -= 100;
    tankActor.service = { depot: depotActor.id, timer: 2 };
    const depotIndex = base405.state.actors.indexOf(depotActor);
    const tankIndex = base405.state.actors.indexOf(tankActor);
    const svcText = JSON.stringify(serialize(base405.state, rules));
    coverActors(() => deserialize(JSON.parse(svcText), rules), [depotIndex, tankIndex], covered, wanted);
    // Card 902: a submarine's dive state. The golden map has no sea, so a tank carries the component here; the
    // hash mixes it in for any actor that has it.
    const base902 = replayWorld(golden.map, golden.seed);
    base902.enqueue({ tick: 0, player: 0, cmd: { t: 'spawn', def: 'medium_tank', owner: 0, cell: 16 * w + 19 } });
    stepWorld(base902);
    const diver = base902.state.actors.find((a) => a.defId === 'medium_tank')!;
    diver.stealth = { state: 1, stage: 5, timer: 3, sonar: 7 };
    const diveText = JSON.stringify(serialize(base902.state, rules));
    coverActors(() => deserialize(JSON.parse(diveText), rules), [base902.state.actors.indexOf(diver)], covered, wanted);
    // Card 801: a helipad holding a helicopter with one waiting, and a transport carrying a rifleman.
    const base801 = replayWorld(golden.map, golden.seed);
    base801.enqueue({ tick: 0, player: 0, cmd: { t: 'spawn', def: 'helipad', owner: 0, cell: 13 * w + 18 } });
    base801.enqueue({ tick: 0, player: 0, cmd: { t: 'spawn', def: 'attack_heli_west', owner: 0, cell: 17 * w + 18 } });
    base801.enqueue({ tick: 0, player: 0, cmd: { t: 'spawn', def: 'transport_heli', owner: 0, cell: 17 * w + 20 } });
    base801.enqueue({ tick: 0, player: 0, cmd: { t: 'spawn', def: 'rifle_infantry', owner: 0, cell: 17 * w + 22 } });
    stepWorld(base801);
    const padActor = base801.state.actors.find((a) => a.pad !== undefined)!;
    const heliActor = base801.state.actors.find((a) => a.defId === 'attack_heli_west')!;
    const tranActor = base801.state.actors.find((a) => a.defId === 'transport_heli')!;
    const rifleActor = base801.state.actors.find((a) => a.defId === 'rifle_infantry')!;
    padActor.pad!.dock = heliActor.id;
    padActor.pad!.queue = [tranActor.id];
    heliActor.air!.pad = padActor.id;
    tranActor.cargo = [rifleActor.id];
    rifleActor.carrier = tranActor.id;
    const airIndices = [padActor, heliActor, tranActor, rifleActor].map((a) => base801.state.actors.indexOf(a));
    const airText = JSON.stringify(serialize(base801.state, rules));
    coverActors(() => deserialize(JSON.parse(airText), rules), airIndices, covered, wanted);
    // Card 802: a cargo plane on a paratrooper run (the loaner component).
    const base802 = replayWorld(golden.map, golden.seed);
    const plane = spawnLoaner(base802, 0, 'cargo_plane', 'paratroopers', 20 * w + 30, undefined, 5)!;
    plane.loaner!.timer = 2;
    const loanerText = JSON.stringify(serialize(base802.state, rules));
    coverActors(() => deserialize(JSON.parse(loanerText), rules), [base802.state.actors.indexOf(plane)], covered, wanted);
    expect([...covered].sort()).toEqual([...wanted].sort());
  });
});
