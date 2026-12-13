/**
 * runUtterance end to end on the card 1201 test base (tests/sim/query.fixture.ts):
 * parse, resolve with src/sim/resolve.ts, dispatch, readback.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { clearMissLog, getMissLog, runUtterance } from '../../src/nl/index';
import type { Command as SimCommand } from '../../src/sim/commands';
import type { ResolveContext } from '../../src/sim/resolve';
import { buildFixture } from '../sim/query.fixture';

function run(text: string, ctx: Partial<ResolveContext> = {}, confirmed = false) {
  const f = buildFixture();
  const sent: SimCommand[] = [];
  const r = runUtterance(f.world, { player: 0, ...ctx }, text, { issue: (c) => sent.push(c), confirmed });
  return { f, r, sent };
}

describe('runUtterance', () => {
  beforeEach(() => clearMissLog());

  it('"build a power plant" queues it, reads back and acknowledges', () => {
    const { r, sent } = run('Build a power plant.');
    expect(r.ok).toBe(true);
    expect(sent).toEqual([{ t: 'queueBuild', def: 'power_plant' }]);
    expect(r.readback).toBe('Build a power plant');
    expect(r.ack).toEqual({ kind: 'advisor', line: 'building' });
  });

  it('"select all tanks near the refinery" selects the four tanks by the refinery', () => {
    const { f, r, sent } = run('select all tanks near the refinery');
    expect(r.ok).toBe(true);
    expect(sent).toEqual([]);
    expect(r.steps[0]!.dispatch!.ui).toEqual([{ kind: 'select', ids: f.nearTanks, additive: false }]);
  });

  it('"all tanks move to the ore field to the north" sends a group move', () => {
    const { f, r, sent } = run('all tanks move to my base');
    expect(r.ok).toBe(true);
    expect(sent.length).toBe(1);
    expect(sent[0]).toMatchObject({ t: 'moveGroup', ids: [...f.nearTanks, f.farTank].sort((a, b) => a - b) });
    expect(r.subjectIds).toEqual([...f.nearTanks, f.farTank].sort((a, b) => a - b));
    expect(r.ack).toEqual({ kind: 'unit', category: 'order' });
  });

  it('"select group one and move north": the select becomes the selection for the move', () => {
    const f0 = buildFixture();
    const sent: SimCommand[] = [];
    const groups = [[], [f0.nearTanks[0]!, f0.nearTanks[1]!]];
    const r = runUtterance(f0.world, { player: 0, ui: { groups } }, 'Select group one and move north.', { issue: (c) => sent.push(c) });
    expect(r.ok).toBe(true);
    expect(r.steps.map((s) => s.command.op)).toEqual(['select', 'move']);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ t: 'moveGroup', ids: [f0.nearTanks[0], f0.nearTanks[1]] });
  });

  it('"build a tech center" without a radar: notAvailable from the resolver', () => {
    const { r, sent } = run('build a tech center');
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe('notAvailable');
    expect(sent).toEqual([]);
    expect(r.ack).toEqual({ kind: 'advisor', line: 'unavailable' });
  });

  it('"sell the power plants" waits for a yes, then sells', () => {
    const first = run('sell the power plants');
    expect(first.r.pendingConfirm).toBe(true);
    expect(first.r.ok).toBe(false);
    expect(first.sent).toEqual([]);
    const yes = run('sell the power plants', {}, true);
    expect(yes.r.ok).toBe(true);
    expect(yes.sent).toEqual([{ t: 'sellStructure', id: yes.f.power }]);
  });

  it('rally returns notAvailable cleanly', () => {
    const { r, sent } = run('set the war factory rally point to the front');
    expect(r.parse.commands).toEqual([{ op: 'rally', factory: 'warFactory', to: { kind: 'landmark', name: 'front' } }]);
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe('notAvailable');
    expect(sent).toEqual([]);
  });

  it('an order with nothing selected fails with noSubject and a suggestion', () => {
    const { r } = run('attack');
    expect(r.error?.code).toBe('noSubject');
    expect(r.error?.suggestions?.length).toBeGreaterThan(0);
  });

  it('logs unknown words and failed parses to the miss log', () => {
    run('build a florp');
    run('train 3 tanks wibble');
    const log = getMissLog();
    expect(log.map((e) => e.utterance)).toEqual(['build a florp', 'train 3 tanks wibble']);
    expect(log[1]!.words).toEqual(['wibble']);
  });
});
