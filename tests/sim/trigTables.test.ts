import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { COS256, SIN256, TRIG_SCALE } from '../../src/core/trigTables';
import { renderTrigTables } from '../../tools/gen-trig-tables';

describe('trig tables', () => {
  it('committed file matches the generator output', () => {
    const committed = readFileSync(new URL('../../src/core/trigTables.ts', import.meta.url), 'utf8');
    expect(committed).toBe(renderTrigTables());
  });

  it('has 256 integer entries with the expected shape', () => {
    expect(SIN256.length).toBe(256);
    expect(COS256.length).toBe(256);
    expect([SIN256[0], SIN256[64], SIN256[128], SIN256[192]]).toEqual([0, TRIG_SCALE, 0, -TRIG_SCALE]);
    expect([COS256[0], COS256[64], COS256[128], COS256[192]]).toEqual([TRIG_SCALE, 0, -TRIG_SCALE, 0]);
    for (let f = 0; f < 256; f++) {
      expect((SIN256[f] ?? 0) + (SIN256[(256 - f) & 255] ?? 0)).toBe(0);
      expect(COS256[f]).toBe(SIN256[(f + 64) & 255]);
    }
  });
});
