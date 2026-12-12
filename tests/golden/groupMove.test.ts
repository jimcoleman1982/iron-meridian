import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { GROUP_MOVE_FILE, playReplay, rulesHash, type Replay } from '../helpers/golden';

const golden = JSON.parse(readFileSync(GROUP_MOVE_FILE, 'utf8')) as Replay;
const UPDATE = 'If the change is meant to alter the outcome, run npm run golden:update and commit the new file.';

describe('golden replay: 30-unit group move', () => {
  it('was recorded with the current rules', () => {
    expect(golden.rulesHash, `content changed since the golden was recorded. ${UPDATE}`).toBe(rulesHash());
  });

  it('records 30 units, two group orders and a hash every 30 ticks', () => {
    expect(golden.commands.filter((c) => c.cmd.t === 'spawn')).toHaveLength(30);
    expect(golden.commands.filter((c) => c.cmd.t === 'moveGroup')).toHaveLength(2);
    expect(golden.hashEvery).toBe(30);
    expect(golden.hashes).toHaveLength(golden.ticks / 30);
  });

  it('plays back to the recorded hashes, twice from the same seed', () => {
    const first = playReplay(golden);
    expect(first.hashes, `the sim no longer reproduces the golden. ${UPDATE}`).toEqual(golden.hashes);
    const second = playReplay(golden);
    expect(second.hashes).toEqual(golden.hashes);
    // Everyone made it back home and stopped.
    expect(first.world.state.actors).toHaveLength(30);
    for (const a of first.world.state.actors) expect(a.mobile!.dest).toBe(-1);
  });
});
