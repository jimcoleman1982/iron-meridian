import { describe, expect, it } from 'vitest';
import { SFX_BY_ID, SFX_DEFS } from '../../assets/src/sfx';
import {
  DEFAULT_VOLUMES,
  HEAR_FULL_PX,
  HEAR_MAX_PX,
  loadVolumes,
  SAME_SOUND_CAP,
  SFX_CAPS,
  SfxEngine,
  SoundPool,
  spatialize,
  VOLUME_KEY,
} from '../../src/audio/sfx';
import { ambientCue, deathSound, fireSounds, impactSound, moveSounds, sfxCuesFor, WEAPON_FIRE_SFX, type SfxContext } from '../../src/audio/sfxMap';
import { analyze, renderSfx, sfxFrames, SFX_SAMPLE_RATE } from '../../src/audio/synth';
import type { Surface } from '../../src/render/spriteLookup';
import { DEATH, DEATH_NAMES } from '../../src/sim/systems/death';
import { BUNDLED_CONTENT, loadRules } from '../../src/sim/rules/load';
import type { SimEvent } from '../../src/sim/events';
import type { WorldState } from '../../src/sim/types';

const rules = loadRules(BUNDLED_CONTENT);
const renders = new Map(SFX_DEFS.map((d) => [d.id, renderSfx(d)]));

describe('sound parameter sets (card 701)', () => {
  it('has about 45 sounds or more, with unique ids, in every category', () => {
    expect(SFX_DEFS.length).toBeGreaterThanOrEqual(45);
    expect(new Set(SFX_DEFS.map((d) => d.id)).size).toBe(SFX_DEFS.length);
    expect(new Set(SFX_DEFS.map((d) => d.category))).toEqual(new Set(Object.keys(SFX_CAPS)));
  });

  it('renders every set to a non-silent buffer of sane length at its peak', () => {
    for (const def of SFX_DEFS) {
      const s = renders.get(def.id)!;
      const a = analyze(s);
      expect(s.length, def.id).toBe(sfxFrames(def));
      expect(a.seconds, def.id).toBeGreaterThan(0.02);
      expect(a.seconds, def.id).toBeLessThan(4);
      expect(a.rms, def.id).toBeGreaterThan(0.01);
      expect(a.peak, def.id).toBeCloseTo(def.peak ?? 0.7, 1);
      expect(s.every(Number.isFinite), def.id).toBe(true);
    }
  });

  it('is deterministic from the seed', () => {
    for (const id of ['machine_gun', 'explosion_large', 'radar_static']) expect(renderSfx(SFX_BY_ID[id]!)).toEqual(renders.get(id));
  });

  it('puts the energy roughly where it belongs: booms low, clicks and cracks high', () => {
    const c = (id: string): number => analyze(renders.get(id)!).centroidHz;
    expect(c('explosion_large')).toBeLessThan(c('pistol'));
    expect(c('engine_heavy')).toBeLessThan(c('ui_click'));
    expect(c('power_down')).toBeLessThan(c('sell_cash'));
    expect(c('explosion_large')).toBeLessThan(c('explosion_small'));
  });

  it('renders at 22,050 Hz and loops are sustained to their end', () => {
    expect(SFX_SAMPLE_RATE).toBe(22050);
    for (const def of SFX_DEFS.filter((d) => d.loop)) {
      const s = renders.get(def.id)!;
      const mid = analyze(s.subarray(Math.floor(s.length * 0.4), Math.floor(s.length * 0.6)));
      expect(mid.rms, def.id).toBeGreaterThan(0.02);
    }
  });
});

describe('event to sound mapping (card 701)', () => {
  const known = (id: string | null): void => {
    if (id !== null) expect(SFX_BY_ID[id], id).toBeDefined();
  };

  it('maps every weapon to firing sounds that exist', () => {
    for (const w of rules.weapons) {
      expect(WEAPON_FIRE_SFX[w.id], w.id).toBeDefined();
      for (const id of fireSounds(w.id)) known(id);
    }
  });

  it('maps every warhead and surface to an impact that exists (bites and healing stay silent)', () => {
    const surfaces: Surface[] = ['dirt', 'water', 'armor'];
    for (const w of rules.weapons) {
      for (const s of surfaces) {
        const id = impactSound(w.warhead, w.projectile, w.damage, s);
        known(id);
        if (w.warhead !== 'organic' && w.damage !== 0) expect(id, `${w.id} on ${s}`).not.toBeNull();
      }
    }
    expect(impactSound('small_arms', 'invisible', 15, 'armor')).toBe('ricochet');
    expect(impactSound('high_explosive', 'ballistic_shell', 600, 'dirt')).toBe('explosion_large');
  });

  it('maps every death kind to a sound that exists, soldiers varied', () => {
    for (const name of DEATH_NAMES) known(deathSound(DEATH[name], 7));
    expect(deathSound(DEATH.crushed, 1)).toBe('death_crushed');
    expect(new Set([1, 2, 3].map((id) => deathSound(DEATH.shot, id))).size).toBe(3);
    expect(deathSound(DEATH.collapse, 1)).toBe('building_collapse');
  });

  it('gives own vehicles an engine on move orders, a squeak on tracks', () => {
    expect(moveSounds('heavy_tank', 'vehicle', 'track')).toEqual(['engine_heavy', 'track_squeak']);
    expect(moveSounds('ranger', 'vehicle', 'wheel')).toEqual(['engine_light']);
    expect(moveSounds('rifle_infantry', 'infantry', 'foot')).toEqual([]);
  });

  const state = { tick: 50, actors: [], map: { w: 4, h: 4, land: new Array(16).fill(5), resType: new Array(16).fill(0) } } as unknown as WorldState;
  const ctx: SfxContext = { player: 0, state, rules, surface: () => 'dirt' };
  const ev = (e: object): SimEvent => ({ tick: 50, ...e }) as SimEvent;

  it('turns sidebar, base and power events of the local player into sounds, and ignores the enemy', () => {
    const one = (e: object): string[] => sfxCuesFor(ev(e), ctx).map((c) => c.id);
    expect(one({ kind: 'buildStarted', player: 0, category: 'infantry', defId: 'rifle_infantry', ticks: 10, resumed: false })).toEqual(['build_start']);
    expect(one({ kind: 'buildStarted', player: 1, category: 'infantry', defId: 'rifle_infantry', ticks: 10, resumed: false })).toEqual([]);
    expect(one({ kind: 'structureReady', owner: 0, defId: 'power_plant' })).toEqual(['ready_chime']);
    expect(one({ kind: 'buildRefused', player: 0, defId: 'x', reason: 'busy' })).toEqual(['cannot_buzz']);
    expect(one({ kind: 'structureSold', id: 3, owner: 0, defId: 'x', refund: 1, ore: 0 })).toEqual(['sell_cash']);
    expect(one({ kind: 'lowPower', player: 0 })).toEqual(['power_down']);
    expect(one({ kind: 'powerRestored', player: 0 })).toEqual(['power_up']);
    expect(one({ kind: 'radarOnline', player: 0 })).toEqual(['radar_static']);
    expect(one({ kind: 'structurePlaced', id: 3, owner: 0, defId: 'x', cell: 5 })).toEqual(['place_thunk', 'construction_loop']);
    for (const id of one({ kind: 'structurePlaced', id: 3, owner: 0, defId: 'x', cell: 5 })) known(id);
  });

  it('positions shots in world pixels from leptons', () => {
    const cues = sfxCuesFor(ev({ kind: 'fired', id: 1, weapon: 'heavy_cannon', x: 256, y: 512, barrel: 0, target: 2, projectile: 0 }), ctx);
    expect(cues).toEqual([{ id: 'cannon_heavy', x: 24, y: 48 }]);
    const hit = sfxCuesFor(ev({ kind: 'impact', weapon: 'heavy_cannon', source: 1, x: 128, y: 128 }), ctx);
    expect(hit).toEqual([{ id: 'impact_shell', x: 12, y: 12 }]);
  });

  it('picks water or ore ambience from the view', () => {
    expect(ambientCue(state, { x: 0, y: 0, w: 96, h: 96 }, 0.1)?.id).toBe('water_lap');
    const dry = { map: { w: 4, h: 4, land: new Array(16).fill(0), resType: new Array(16).fill(0) } } as unknown as WorldState;
    expect(ambientCue(dry, { x: 0, y: 0, w: 96, h: 96 }, 0.1)).toBeNull();
    dry.map.resType[0] = 1;
    expect(ambientCue(dry, { x: 0, y: 0, w: 96, h: 96 }, 0.1)?.id).toBe('ore_sparkle');
  });

  it('names only sounds that exist in the engine hookup', () => {
    for (const id of ['credit_up', 'credit_down', 'ui_click', 'ui_tab', 'chirp_advisor', 'chirp_unit', 'arc_charge', 'harvester_unload']) known(id);
  });
});

describe('sound pool (card 701)', () => {
  it('caps concurrent sounds per category and drops lower priority sounds', () => {
    const pool = new SoundPool();
    let started = 0;
    for (let i = 0; i < 20; i++) if (pool.admit({ id: `boom${i % 5}`, category: 'explosion', priority: 50 }, 0, 1000)) started++;
    expect(started).toBe(SFX_CAPS.explosion);
    expect(pool.playing(10, 'explosion')).toHaveLength(SFX_CAPS.explosion);
    // A closer, louder sound takes the oldest quieter slot.
    let stopped = 0;
    const p2 = new SoundPool();
    for (let i = 0; i < SFX_CAPS.weapon; i++) p2.admit({ id: `w${i}`, category: 'weapon', priority: 15, stop: () => stopped++ }, 0, 1000);
    expect(p2.admit({ id: 'near', category: 'weapon', priority: 30 }, 1, 1000)).not.toBeNull();
    expect(stopped).toBe(1);
    expect(p2.admit({ id: 'far', category: 'weapon', priority: 10 }, 2, 1000)).toBeNull();
  });

  it('always plays interface sounds, and frees slots when sounds end', () => {
    const pool = new SoundPool();
    for (let i = 0; i < 10; i++) expect(pool.admit({ id: 'ui_click', category: 'ui', priority: 100 }, i, 500)).not.toBeNull();
    expect(pool.playing(20, 'ui').length).toBeLessThanOrEqual(SFX_CAPS.ui);
    expect(pool.playing(10_000)).toHaveLength(0);
  });

  it('limits copies of one sound', () => {
    const pool = new SoundPool();
    let started = 0;
    for (let i = 0; i < 6; i++) if (pool.admit({ id: 'cannon_heavy', category: 'weapon', priority: 30 }, 0, 800)) started++;
    expect(started).toBe(SAME_SOUND_CAP);
  });
});

describe('attenuation and volume (card 701)', () => {
  it('falls with distance from the camera center and pans by side', () => {
    expect(spatialize(0, 0)).toEqual({ gain: 1, pan: 0 });
    expect(spatialize(HEAR_FULL_PX, 0).gain).toBe(1);
    const a = spatialize(300, 0).gain;
    const b = spatialize(500, 0).gain;
    expect(a).toBeLessThan(1);
    expect(b).toBeLessThan(a);
    expect(spatialize(0, HEAR_MAX_PX + 1).gain).toBe(0);
    expect(spatialize(-200, 0).pan).toBeLessThan(0);
    expect(spatialize(200, 0).pan).toBeGreaterThan(0);
    expect(spatialize(0, 300).pan).toBe(0);
    expect(Math.abs(spatialize(5000, 0).pan)).toBeLessThanOrEqual(1);
  });

  function memoryStore(): Pick<Storage, 'getItem' | 'setItem'> & { data: Map<string, string> } {
    const data = new Map<string, string>();
    return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
  }

  it('persists the effects and master volume, defaults when the store is empty or broken', () => {
    const store = memoryStore();
    expect(loadVolumes(store)).toEqual(DEFAULT_VOLUMES);
    const a = new SfxEngine(SFX_DEFS, undefined, undefined, store, () => 0);
    a.setSfxVolume(0.3);
    a.setMasterVolume(2);
    const b = new SfxEngine(SFX_DEFS, undefined, undefined, store, () => 0);
    expect(b.volumes.sfx).toBe(0.3);
    expect(b.volumes.master).toBe(1);
    store.data.set(VOLUME_KEY, '{not json');
    expect(loadVolumes(store)).toEqual(DEFAULT_VOLUMES);
  });

  it('stays muted without Web Audio or before a gesture', () => {
    const e = new SfxEngine(SFX_DEFS, undefined, undefined, null, () => 0);
    expect(e.play('ui_click')).toBe(false);
    expect(e.stats.muted).toBe(1);
    expect(e.ready).toBe(false);
  });
});
