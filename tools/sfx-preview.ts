/**
 * Writes every synthesized sound effect (card 701) to a WAV file in
 * build/preview/sfx/ for listening, with the pure renderer, and prints each
 * one's length, peak, RMS and spectral centroid.
 *
 * Run: npx tsx tools/sfx-preview.ts
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SFX_DEFS } from '../assets/src/sfx';
import { analyze, encodeWav, renderSfx } from '../src/audio/synth';

const root = fileURLToPath(new URL('..', import.meta.url));
const out = join(root, 'build', 'preview', 'sfx');
mkdirSync(out, { recursive: true });
console.log('id                    category   seconds  peak   rms    centroid Hz');
for (const def of SFX_DEFS) {
  const s = renderSfx(def);
  writeFileSync(join(out, `${def.id}.wav`), encodeWav(s));
  const a = analyze(s);
  console.log(
    `${def.id.padEnd(22)}${def.category.padEnd(11)}${a.seconds.toFixed(2).padStart(7)}  ${a.peak.toFixed(2)}   ${a.rms.toFixed(3)}  ${a.centroidHz.toFixed(0).padStart(6)}`,
  );
}
console.log(`${SFX_DEFS.length} sounds written to ${out}`);
