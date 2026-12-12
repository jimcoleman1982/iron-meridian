import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findFloatLiterals, listTsFiles } from '../helpers/sourceScan';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const FENCED = ['src/sim', 'src/core'];

describe('float literal fence', () => {
  it('detects float literals and ignores integers, hex, comments and strings', () => {
    const sample = [
      'const a = 1.5;',
      'const b = .25;',
      'const c = 1e3;',
      'const ok = 0x1e5 + 256 + arr[0].x + 1_000;',
      '// 3.14 in a comment',
      "const s = '2.5 in a string';",
      '/* 6.02e23 */ const t = `9.81`;',
    ].join('\n');
    expect(findFloatLiterals(sample).map((h) => h.text)).toEqual(['1.5', '.25', '1e3']);
  });

  it('finds no float literals in src/sim or src/core', () => {
    const offenders: string[] = [];
    for (const dir of FENCED) {
      for (const file of listTsFiles(ROOT + dir)) {
        for (const hit of findFloatLiterals(readFileSync(file, 'utf8'))) {
          offenders.push(`${relative(ROOT, file)}:${hit.line} ${hit.text}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
