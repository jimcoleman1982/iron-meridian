import { describe, expect, it } from 'vitest';
import { AdvisorQueue, advisorLineFor, listenAdvisor, type AdvisorContext } from '../../src/audio/eva';
import { ADVISOR_LINE_IDS, ADVISOR_LINES, type AdvisorLineId } from '../../src/audio/lines';
import { defaultRules } from '../../src/sim/rules/load';
import { SimEventBus, type SimEvent } from '../../src/sim/events';

const COOLDOWN = defaultRules().constants.advisorCooldownTicks;
const LINE_MS = 1000;

/** A queue on a fake clock that records every line it starts. */
function rig(): { q: AdvisorQueue; played: AdvisorLineId[]; clock: { t: number } } {
  const clock = { t: 0 };
  const played: AdvisorLineId[] = [];
  const q = new AdvisorQueue({ start: (id) => (played.push(id), LINE_MS) }, COOLDOWN, () => clock.t);
  return { q, played, clock };
}

/** Player 0 owns structure 10 and unit 11; player 1 owns structure 20. */
const ctx: AdvisorContext = {
  player: 0,
  actor: (id) => (id === 10 ? { owner: 0, structure: true } : id === 11 ? { owner: 0, structure: false } : id === 20 ? { owner: 1, structure: true } : null),
};

describe('advisor lines', () => {
  it('has about 30 VESPER lines, none with an em dash, and the cooldown is 2 game minutes', () => {
    expect(ADVISOR_LINE_IDS.length).toBeGreaterThanOrEqual(30);
    for (const id of ADVISOR_LINE_IDS) expect(ADVISOR_LINES[id].text).not.toMatch(/—/);
    expect(COOLDOWN).toBe(1800);
  });
});

describe('advisor queue (card 503)', () => {
  it('plays one line with at most one waiting and drops the rest', () => {
    const { q, played, clock } = rig();
    expect(q.request('structureReady', 0)).toBe('played');
    expect(q.request('unitDeployed', 0)).toBe('queued');
    expect(q.request('training', 0)).toBe('full');
    expect(q.current).toBe('structureReady');
    expect(q.next).toBe('unitDeployed');
    clock.t = LINE_MS;
    q.update();
    expect(q.current).toBe('unitDeployed');
    expect(q.next).toBeNull();
    clock.t = 2 * LINE_MS;
    q.update();
    expect(q.current).toBeNull();
    expect(played).toEqual(['structureReady', 'unitDeployed']);
  });

  it('drops a line that is already playing or already waiting', () => {
    const { q } = rig();
    q.request('unitLost', 0);
    expect(q.request('unitLost', 0)).toBe('duplicate');
    q.request('structureLost', 0);
    expect(q.request('structureLost', 0)).toBe('duplicate');
    expect(q.next).toBe('structureLost');
  });

  it('lets a critical line take the waiting slot from a routine one, but not from another critical one', () => {
    const { q } = rig();
    q.request('structureReady', 0);
    q.request('unitDeployed', 0);
    expect(q.request('baseUnderFire', 0)).toBe('replaced');
    expect(q.next).toBe('baseUnderFire');
    expect(q.request('harvesterUnderFire', 0)).toBe('full');
    expect(q.request('operationFailed', 0)).toBe('replaced');
    expect(q.next).toBe('operationFailed');
  });

  it('holds each warning for 2 game minutes after it was accepted, and forgets cooldowns when time goes back (a load)', () => {
    const { q, clock } = rig();
    expect(q.request('powerCritical', 100)).toBe('played');
    clock.t = 10 * LINE_MS;
    expect(q.request('powerCritical', 100 + COOLDOWN - 1)).toBe('cooldown');
    expect(q.request('powerCritical', 100 + COOLDOWN)).toBe('played');
    clock.t = 20 * LINE_MS;
    expect(q.request('powerCritical', 50)).toBe('played');
  });

  it('a flood of damage, power, funds and silo events plays each warning at most once per 2 game minutes', () => {
    const { q, played, clock } = rig();
    const bus = new SimEventBus();
    listenAdvisor(bus, q, ctx);
    const ticks = 3 * COOLDOWN + 100;
    for (let tick = 0; tick < ticks; tick++) {
      clock.t = tick * 67;
      q.update();
      const events: SimEvent[] = [
        { tick, kind: 'damaged', victim: 10, attacker: 20, amount: 5 },
        { tick, kind: 'damaged', victim: 10, attacker: 20, amount: 5 },
        { tick, kind: 'damaged', victim: 11, attacker: 20, amount: 5 },
        { tick, kind: 'damaged', victim: 20, attacker: 10, amount: 5 },
        { tick, kind: 'lowPower', player: 0 },
        { tick, kind: 'insufficientFunds', player: 0 },
        { tick, kind: 'silosNeeded', player: 0 },
        { tick, kind: 'lowPower', player: 1 },
      ];
      bus.publish(events);
    }
    const count = (id: AdvisorLineId): number => played.filter((p) => p === id).length;
    const windows = Math.ceil(ticks / COOLDOWN);
    expect(count('baseUnderFire')).toBeGreaterThanOrEqual(1);
    expect(count('baseUnderFire')).toBeLessThanOrEqual(windows);
    expect(count('powerCritical')).toBeLessThanOrEqual(windows);
    expect(count('fundsDepleted')).toBeLessThanOrEqual(windows);
    expect(count('storageFull')).toBeLessThanOrEqual(windows);
    // 4 warnings x 4 windows at most, out of 3 * 3700 local requests.
    expect(played.length).toBeLessThanOrEqual(4 * windows);
    expect(new Set(played)).toEqual(new Set(['baseUnderFire', 'powerCritical', 'fundsDepleted', 'storageFull']));
  });
});

describe('advisorLineFor', () => {
  it('speaks only for the local player', () => {
    expect(advisorLineFor({ tick: 0, kind: 'damaged', victim: 10, attacker: 20, amount: 1 }, ctx)).toBe('baseUnderFire');
    expect(advisorLineFor({ tick: 0, kind: 'damaged', victim: 11, attacker: 20, amount: 1 }, ctx)).toBeNull();
    expect(advisorLineFor({ tick: 0, kind: 'damaged', victim: 20, attacker: 10, amount: 1 }, ctx)).toBeNull();
    expect(advisorLineFor({ tick: 0, kind: 'structureReady', owner: 1, defId: 'power_plant' }, ctx)).toBeNull();
    expect(advisorLineFor({ tick: 0, kind: 'structureReady', owner: 0, defId: 'power_plant' }, ctx)).toBe('structureReady');
  });

  it('maps production, refusals, losses, radar and the end of the game', () => {
    const at = { tick: 0 };
    expect(advisorLineFor({ ...at, kind: 'buildStarted', player: 0, category: 'infantry', defId: 'rifle_infantry', ticks: 9, resumed: false }, ctx)).toBe('training');
    expect(advisorLineFor({ ...at, kind: 'buildStarted', player: 0, category: 'structure', defId: 'power_plant', ticks: 9, resumed: false }, ctx)).toBe('building');
    expect(advisorLineFor({ ...at, kind: 'buildStarted', player: 0, category: 'structure', defId: 'power_plant', ticks: 9, resumed: true }, ctx)).toBeNull();
    expect(advisorLineFor({ ...at, kind: 'buildRefused', player: 0, defId: 'x', reason: 'busy' }, ctx)).toBe('lineBusy');
    expect(advisorLineFor({ ...at, kind: 'placementRefused', player: 0, defId: 'x', cell: 0, reason: 'blocked' }, ctx)).toBe('cannotPlace');
    expect(advisorLineFor({ ...at, kind: 'unitLost', owner: 0, id: 3, defId: 'light_tank' }, ctx)).toBe('unitLost');
    expect(advisorLineFor({ ...at, kind: 'structureCaptured', id: 4, defId: 'radar', from: 0, to: 1, engineer: 5 }, ctx)).toBe('structureSeized');
    expect(advisorLineFor({ ...at, kind: 'structureCaptured', id: 4, defId: 'radar', from: 1, to: 0, engineer: 5 }, ctx)).toBe('structureCaptured');
    expect(advisorLineFor({ ...at, kind: 'gameOver', winner: 0, winners: [0] }, ctx)).toBe('operationSuccessful');
    expect(advisorLineFor({ ...at, kind: 'gameOver', winner: 1, winners: [1] }, ctx)).toBe('operationFailed');
    const radar = { ...at, kind: 'radarOnline', player: 0 } as unknown as SimEvent;
    expect(advisorLineFor(radar, ctx)).toBe('signalOnline');
  });
});
