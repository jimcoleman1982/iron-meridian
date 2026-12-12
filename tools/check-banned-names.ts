/**
 * Fails the build if any file under dist/ carries a banned name from the
 * original game (case-insensitive, whole words). NOTICE and CREDITS.md
 * copies are skipped: they hold the factual credit line on purpose.
 *
 * Run: npm run check:names (also the last step of npm run build)
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

export const BANNED_NAMES: readonly string[] = [
  'Red Alert',
  'Command & Conquer',
  'Command and Conquer',
  'Westwood',
  'Tiberium',
  'Tesla',
  'Tanya',
  'Chronosphere',
  'Iron Curtain',
  'Mammoth',
  'EVA',
  'Kirov',
  'Allies',
  'Soviet',
  'Soviets',
];

/** Files that carry the factual credit text and may name the original. */
const EXCLUDED_FILES = new Set(['NOTICE', 'CREDITS.md']);

export interface BannedHit {
  file: string;
  line: number;
  name: string;
  excerpt: string;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** One regex per name, whole words only, any whitespace between words. */
function buildPatterns(names: readonly string[]): { name: string; re: RegExp }[] {
  return names.map((name) => {
    const body = name.split(/\s+/).map(escapeRegExp).join('\\s+');
    return { name, re: new RegExp(`(?<![A-Za-z0-9_])${body}(?![A-Za-z0-9_])`, 'i') };
  });
}

function listFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir).sort()) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...listFiles(full));
    else out.push(full);
  }
  return out;
}

/** Scans every text file under dir and returns each banned-name hit. */
export function findBannedNames(dir: string, names: readonly string[] = BANNED_NAMES): BannedHit[] {
  const patterns = buildPatterns(names);
  const hits: BannedHit[] = [];
  for (const file of listFiles(dir)) {
    if (EXCLUDED_FILES.has(basename(file))) continue;
    const buf = readFileSync(file);
    // Binary files (images, audio) are skipped: a NUL byte marks them.
    if (buf.subarray(0, 8000).includes(0)) continue;
    const lines = buf.toString('utf8').split('\n');
    lines.forEach((text, i) => {
      for (const { name, re } of patterns) {
        const m = re.exec(text);
        if (!m) continue;
        const start = Math.max(0, m.index - 30);
        const excerpt = text.slice(start, m.index + m[0].length + 30).trim();
        hits.push({ file: relative(dir, file), line: i + 1, name, excerpt });
      }
    });
  }
  return hits;
}

/** Returns a process exit code: 0 clean, 1 on any hit or a missing folder. */
export function runCheck(dir: string, log: (msg: string) => void = console.log, err: (msg: string) => void = console.error): number {
  let exists: boolean;
  try {
    exists = statSync(dir).isDirectory();
  } catch {
    exists = false;
  }
  if (!exists) {
    err(`Banned-name check: folder not found: ${dir}`);
    return 1;
  }
  const hits = findBannedNames(dir);
  if (hits.length > 0) {
    err(`Banned-name check FAILED: ${hits.length} hit(s) in ${dir}`);
    for (const h of hits) err(`  ${h.file}:${h.line}  "${h.name}"  ...${h.excerpt}...`);
    return 1;
  }
  log(`Banned-name check passed: ${listFiles(dir).length} files in ${relative(process.cwd(), dir) || dir} are clean.`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const dir = process.argv[2] ?? fileURLToPath(new URL('../dist/', import.meta.url));
  process.exit(runCheck(dir));
}
