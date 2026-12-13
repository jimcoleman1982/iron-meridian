/**
 * Every synthesized sound effect (card 701), in one list. The game renders
 * them at load (src/audio/sfx.ts); `tools/sfx-preview.ts` writes them to WAV.
 */
import type { SfxDef } from '../../../src/audio/synth';
import { BASE_SFX } from './base';
import { IMPACT_SFX } from './impacts';
import { UNIT_SFX } from './units';
import { WEAPON_SFX } from './weapons';

export const SFX_DEFS: readonly SfxDef[] = [...WEAPON_SFX, ...IMPACT_SFX, ...UNIT_SFX, ...BASE_SFX];

export const SFX_BY_ID: Readonly<Record<string, SfxDef>> = Object.fromEntries(SFX_DEFS.map((d) => [d.id, d]));
