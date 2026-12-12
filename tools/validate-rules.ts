/**
 * Validates src/content/*.json: schemas, extends, cross references, unique
 * ids, tags. Runs before every build (npm run build) and as a Vitest test.
 *
 * Run: npm run validate
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DEF_CATEGORIES, type RawContent } from '../src/sim/rules/schema';
import { validateContent, type ValidationResult } from '../src/sim/rules/validate';

export const CONTENT_DIR = fileURLToPath(new URL('../src/content/', import.meta.url));

export function readContent(dir: string = CONTENT_DIR): RawContent {
  const read = (name: string): unknown => JSON.parse(readFileSync(`${dir}${name}.json`, 'utf8'));
  const raw: Partial<RawContent> = { rules: read('rules') };
  for (const category of DEF_CATEGORIES) raw[category] = read(category);
  return raw as RawContent;
}

export function validateContentDir(dir: string = CONTENT_DIR): ValidationResult {
  return validateContent(readContent(dir));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const result = validateContentDir();
  if (!result.ok) {
    console.error(`Content validation failed with ${result.errors.length} error(s):`);
    for (const e of result.errors) console.error(`  - ${e}`);
    process.exit(1);
  }
  const c = result.content!;
  console.log(
    `Content OK: ${c.units.length} units, ${c.structures.length} structures, ${c.weapons.length} weapons, ` +
      `${c.projectiles.length} projectiles, ${c.warheads.length} warheads, ${c.terrain.length} land types, ` +
      `${c.factions.length} factions.`,
  );
}
