import { describe, expect, it } from 'vitest';
import { allVoiceLines, VOICE_POOLS } from '../../src/audio/lines';
import { UnitVoices, VOICE_GAP_MS, VoicePicker, voicePoolFor } from '../../src/audio/voices';

describe('unit voice pools (card 503)', () => {
  it('has 6 select and 6 order lines per pool, two factions by two classes', () => {
    expect(Object.keys(VOICE_POOLS)).toHaveLength(4);
    for (const pool of Object.values(VOICE_POOLS)) {
      expect(pool.select).toHaveLength(6);
      expect(pool.order).toHaveLength(6);
    }
    expect(new Set(allVoiceLines().map((l) => l.id)).size).toBe(48);
  });

  it('picks the pool by faction and class; aircraft and ships use the vehicle voice', () => {
    expect(voicePoolFor('concord', 'infantry')).toBe('concord_infantry');
    expect(voicePoolFor('directorate', 'vehicle')).toBe('directorate_vehicle');
    expect(voicePoolFor('directorate', 'aircraft')).toBe('directorate_vehicle');
  });

  it('rotates deterministically through a pool', () => {
    const a = new VoicePicker();
    const b = new VoicePicker();
    const seqA = Array.from({ length: 7 }, () => a.pick('concord_vehicle', 'order'));
    const seqB = Array.from({ length: 7 }, () => b.pick('concord_vehicle', 'order'));
    expect(seqA).toEqual(seqB);
    expect(seqA.slice(0, 6)).toEqual([0, 1, 2, 3, 4, 5].map((i) => `concord_vehicle.order.${i}`));
    expect(seqA[6]).toBe('concord_vehicle.order.0');
    // Pools and categories keep their own turn.
    expect(a.pick('concord_vehicle', 'select')).toBe('concord_vehicle.select.0');
  });
});

describe('UnitVoices', () => {
  const facts = (id: number): { faction: string; kind: string } | null =>
    id >= 100 ? null : id < 10 ? { faction: 'concord', kind: 'vehicle' } : { faction: 'directorate', kind: 'infantry' };

  function rig(): { v: UnitVoices; played: string[]; clock: { t: number } } {
    const played: string[] = [];
    const clock = { t: 1000 };
    return { v: new UnitVoices(new VoicePicker(), facts, (id) => played.push(id), () => clock.t), played, clock };
  }

  it('plays one line per command even for a group, from the first unit that can speak', () => {
    const { v, played } = rig();
    expect(v.order({ t: 'moveGroup', ids: [100, 12, 1, 2, 3], cell: 5 })).toBe('directorate_infantry.order.0');
    expect(played).toEqual(['directorate_infantry.order.0']);
  });

  it('one line per selection; the next command later gets the next line', () => {
    const { v, played, clock } = rig();
    v.select([1, 2, 3]);
    clock.t += VOICE_GAP_MS;
    v.order({ t: 'attack', ids: [1, 2], target: 50 });
    clock.t += VOICE_GAP_MS;
    v.order({ t: 'moveGroup', ids: [1, 2], cell: 3 });
    expect(played).toEqual(['concord_vehicle.select.0', 'concord_vehicle.order.0', 'concord_vehicle.order.1']);
  });

  it('two commands sent together (a harvest click) speak once; stop, scatter and production do not speak', () => {
    const { v, played } = rig();
    v.order({ t: 'harvest', ids: [1], cell: 2 });
    v.order({ t: 'moveGroup', ids: [2], cell: 2 });
    expect(played).toHaveLength(1);
    const quiet = rig();
    expect(quiet.v.order({ t: 'stop', ids: [1] })).toBeNull();
    expect(quiet.v.order({ t: 'queueBuild', def: 'light_tank' })).toBeNull();
    expect(quiet.v.select([100])).toBeNull();
    expect(quiet.played).toEqual([]);
  });
});
