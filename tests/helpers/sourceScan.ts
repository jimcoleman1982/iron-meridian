import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** All .ts files under a folder, recursively, sorted for stable output. */
export function listTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...listTsFiles(full));
    else if (name.endsWith('.ts')) out.push(full);
  }
  return out;
}

/**
 * Replaces comments and string or template literal contents with spaces,
 * keeping line breaks so reported line numbers stay right.
 */
export function stripCommentsAndStrings(src: string): string {
  let out = '';
  let i = 0;
  const blank = (s: string): string => s.replace(/[^\n]/g, ' ');
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (c === '/' && n === '/') {
      const end = src.indexOf('\n', i);
      const stop = end === -1 ? src.length : end;
      out += blank(src.slice(i, stop));
      i = stop;
    } else if (c === '/' && n === '*') {
      const end = src.indexOf('*/', i + 2);
      const stop = end === -1 ? src.length : end + 2;
      out += blank(src.slice(i, stop));
      i = stop;
    } else if (c === '"' || c === "'" || c === '`') {
      let j = i + 1;
      while (j < src.length && src[j] !== c) j += src[j] === '\\' ? 2 : 1;
      out += blank(src.slice(i, j + 1));
      i = j + 1;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

const FLOAT_LITERAL = /(?<![\w$.])(?:\d[\d_]*\.\d*|\.\d[\d_]*|\d[\d_]*[eE][+-]?\d+)(?![\w$])/g;

export interface FloatHit {
  line: number;
  text: string;
}

/** Float-looking numeric literals (1.5, .5, 2., 1e3) in code, outside comments and strings. */
export function findFloatLiterals(src: string): FloatHit[] {
  const code = stripCommentsAndStrings(src);
  const hits: FloatHit[] = [];
  const lines = code.split('\n');
  lines.forEach((line, idx) => {
    for (const m of line.matchAll(FLOAT_LITERAL)) hits.push({ line: idx + 1, text: m[0] });
  });
  return hits;
}
