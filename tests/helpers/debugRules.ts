/**
 * Rules with `debugCommands` on (card 301), for tests that send the debug
 * damage command. Everything else is the bundled content. The content hash
 * differs from the shipped rules, as it should: a replay that uses debug
 * commands cannot play on a shipped build.
 */
import { BUNDLED_CONTENT, loadRules, type Rules } from '../../src/sim/rules/load';
import type { RawContent } from '../../src/sim/rules/schema';

let cached: Rules | null = null;

export function debugRules(): Rules {
  if (cached) return cached;
  const raw = JSON.parse(JSON.stringify(BUNDLED_CONTENT)) as RawContent & {
    rules: { flags: { debugCommands: { value: boolean } } };
  };
  raw.rules.flags.debugCommands.value = true;
  cached = loadRules(raw);
  return cached;
}
