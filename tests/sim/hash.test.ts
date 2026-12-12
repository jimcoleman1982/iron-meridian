import { describe, expect, it } from 'vitest';
import { fnv1a32, fnvInit, fnvString } from '../../src/core/hash';
import { createRng } from '../../src/core/rng';
import { hashWorld, type HashableWorld } from '../../src/sim/hash';

const bytes = (s: string): number[] => Array.from(s, (c) => c.charCodeAt(0));

function sampleWorld(): HashableWorld {
  return {
    tick: 450,
    rng: createRng(7),
    players: [
      { id: 1, credits: 10000, ore: 350, firepowerPercent: 100, armorPercent: 100 },
      { id: 2, credits: 9500, ore: 0, firepowerPercent: 100, armorPercent: 100 },
    ],
    actors: [
      { id: 1, typeIndex: 0, owner: 1, x: 2688, y: 2688, cell: 110, spot: 0, height: 0, facing: 64, hp: 50, maxHp: 50, turretFacing: -1 },
      { id: 4, typeIndex: 1, owner: 2, x: 5000, y: 1200, cell: 260, spot: -1, height: 0, facing: 200, hp: 300, maxHp: 400, turretFacing: 32 },
    ],
    ore: Uint8Array.from([0, 0, 3, 11, 0, 7]),
  };
}

describe('FNV-1a 32', () => {
  it('matches the published test vectors', () => {
    expect(fnv1a32([])).toBe(0x811c9dc5);
    expect(fnv1a32(bytes('a'))).toBe(0xe40c292c);
    expect(fnv1a32(bytes('foobar'))).toBe(0xbf9cf968);
  });

  it('string mixing separates different strings', () => {
    expect(fnvString(fnvInit(), 'ab')).not.toBe(fnvString(fnvInit(), 'ba'));
    expect(fnvString(fnvInit(), 'ā')).not.toBe(fnvString(fnvInit(), '\u0001\u0001'));
  });
});

describe('hashWorld', () => {
  it('is stable for equal state', () => {
    expect(hashWorld(sampleWorld())).toBe(hashWorld(sampleWorld()));
  });

  it('changes when any hashed field changes', () => {
    const base = hashWorld(sampleWorld());
    const variants: ((w: HashableWorld) => HashableWorld)[] = [
      (w) => ({ ...w, tick: w.tick + 1 }),
      (w) => ({ ...w, rng: { seed: w.rng.seed + 1 } }),
      (w) => ({ ...w, players: [{ ...w.players[0]!, credits: 10001 }, w.players[1]!] }),
      (w) => ({ ...w, players: [{ ...w.players[0]!, ore: 351 }, w.players[1]!] }),
      (w) => ({ ...w, players: [{ ...w.players[0]!, firepowerPercent: 110 }, w.players[1]!] }),
      (w) => ({ ...w, players: [{ ...w.players[0]!, armorPercent: 110 }, w.players[1]!] }),
      (w) => ({ ...w, actors: [{ ...w.actors[0]!, hp: 49 }, w.actors[1]!] }),
      (w) => ({ ...w, actors: [{ ...w.actors[0]!, facing: 65 }, w.actors[1]!] }),
      (w) => ({ ...w, actors: [{ ...w.actors[0]!, spot: 3 }, w.actors[1]!] }),
      (w) => ({ ...w, actors: [{ ...w.actors[0]!, cell: 111 }, w.actors[1]!] }),
      (w) => ({ ...w, actors: [{ ...w.actors[0]!, maxHp: 51 }, w.actors[1]!] }),
      (w) => ({ ...w, actors: [{ ...w.actors[0]!, height: 256 }, w.actors[1]!] }),
      (w) => ({ ...w, actors: [w.actors[0]!, { ...w.actors[1]!, path: [5] }] }),
      (w) => ({ ...w, nextId: 9 }),
      (w) => ({ ...w, bridges: [1000] }),
      (w) => ({ ...w, ore: Uint8Array.from([0, 0, 3, 11, 0, 8]) }),
      (w) => ({ ...w, layers: [Uint8Array.from([0, 0, 0, 0, 0, 0])] }),
      (w) => ({ ...w, pathQueue: [{ id: 1, tick: 3 }] }),
    ];
    for (const change of variants) expect(hashWorld(change(sampleWorld()))).not.toBe(base);
  });

  it('ignores fields that are not on the explicit list', () => {
    const w = sampleWorld();
    const withExtra = { ...w, actors: w.actors.map((a) => ({ ...a, renderAlpha: 0.5 })) };
    expect(hashWorld(withExtra)).toBe(hashWorld(w));
  });

  it('refuses actors out of id order', () => {
    const w = sampleWorld();
    expect(() => hashWorld({ ...w, actors: [w.actors[1]!, w.actors[0]!] })).toThrow(/ascending id order/);
  });

  it('refuses non-integer state', () => {
    const w = sampleWorld();
    expect(() => hashWorld({ ...w, actors: [{ ...w.actors[0]!, x: 1.5 }, w.actors[1]!] })).toThrow(TypeError);
  });
});
