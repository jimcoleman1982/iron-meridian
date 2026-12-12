import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { findBannedNames, runCheck } from '../../tools/check-banned-names';

const dirs: string[] = [];
function tempDist(): string {
  const dir = mkdtempSync(join(tmpdir(), 'im-banned-'));
  dirs.push(dir);
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'index.html'), '<title>Iron Meridian</title>\n');
  writeFileSync(join(dir, 'assets', 'index.js'), 'const evaluate = () => "evasive allied units";\n');
  return dir;
}
const quiet = (): void => {};

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('check-banned-names', () => {
  it('passes a clean folder, ignoring words that only contain a banned name', () => {
    const dir = tempDist();
    expect(findBannedNames(dir)).toEqual([]);
    expect(runCheck(dir, quiet, quiet)).toBe(0);
  });

  it('fails with a listing when a banned name is planted', () => {
    const dir = tempDist();
    writeFileSync(join(dir, 'assets', 'chunk.js'), 'ok\nconst label = "Build the TESLA coil";\n');
    const errors: string[] = [];
    expect(runCheck(dir, quiet, (m) => errors.push(m))).toBe(1);
    const hits = findBannedNames(dir);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ file: join('assets', 'chunk.js'), line: 2, name: 'Tesla' });
    expect(errors.join('\n')).toContain('chunk.js:2');
  });

  it('matches multi-word names and skips NOTICE and CREDITS.md', () => {
    const dir = tempDist();
    writeFileSync(join(dir, 'NOTICE'), 'Inspired by Command & Conquer: Red Alert.\n');
    writeFileSync(join(dir, 'CREDITS.md'), 'Red Alert credit.\n');
    expect(findBannedNames(dir)).toEqual([]);
    writeFileSync(join(dir, 'about.txt'), 'a red   alert game\n');
    expect(findBannedNames(dir).map((h) => h.name)).toEqual(['Red Alert']);
  });

  it('fails when the folder is missing', () => {
    expect(runCheck(join(tmpdir(), 'im-no-such-dir-xyz'), quiet, quiet)).toBe(1);
  });
});
