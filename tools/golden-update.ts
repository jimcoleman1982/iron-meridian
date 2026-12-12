/**
 * Regenerates the golden replays in tests/golden/ (card 203). Run this only
 * when a sim change is meant to change the outcome, then commit the new
 * files with the change that caused them.
 *
 * Run: npm run golden:update
 */
import { writeFileSync } from 'node:fs';
import { buildGroupMoveReplay, GROUP_MOVE_FILE } from '../tests/helpers/golden';

const replay = buildGroupMoveReplay();
writeFileSync(GROUP_MOVE_FILE, `${JSON.stringify(replay, null, 1)}\n`);
console.log(`wrote ${GROUP_MOVE_FILE}: ${replay.ticks} ticks, ${replay.commands.length} commands, ${replay.hashes.length} hashes`);
