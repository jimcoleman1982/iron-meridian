/**
 * Impacts and explosions (card 701, research/11 section 4.1). Bigger blasts
 * get a lower thump, a longer low-passed noise tail and more reverb.
 */
import type { SfxDef } from '../../../src/audio/synth';
import { burst, env, sfx, thump, tone } from './kit';

export const IMPACT_SFX: SfxDef[] = [
  sfx('impact_dirt', 'impact', 201, [burst(0.08, 0.9, { from: 2500, to: 600 }, 5000), thump(150, 80, 0.05, 0.5)], { peak: 0.5 }),
  sfx('impact_shell', 'impact', 202, [burst(0.25, 1, { from: 1800, to: 300 }, 3500), thump(90, 40, 0.25, 0.9)], {
    drive: 0.4,
    reverb: { seconds: 0.3, decay: 2.5, mix: 0.3 },
  }),
  sfx('impact_armor', 'impact', 203, [
    tone('sine', 1150, 0.5, env(0.001, 0.35)),
    tone('sine', 1730, 0.35, env(0.001, 0.25)),
    tone('sine', 2410, 0.25, env(0.001, 0.18)),
    burst(0.02, 0.8, { from: 8000 }),
  ], { drive: 0.2, reverb: { seconds: 0.3, decay: 2, mix: 0.3 }, peak: 0.55 }),
  sfx('impact_water', 'impact', 204, [
    burst(0.3, 0.8, { from: 1500, to: 400 }, 2500, { highpass: { from: 200 } }),
    tone('sine', 400, 0.4, env(0.005, 0.12), { freqEnd: 900, delay: 0.02 }),
  ], { reverb: { seconds: 0.2, decay: 2, mix: 0.2 }, peak: 0.5 }),

  sfx('explosion_small', 'explosion', 211, [burst(0.45, 1, { from: 2400, to: 250 }, 4000), thump(80, 40, 0.35, 1)], {
    drive: 0.4,
    reverb: { seconds: 0.6, decay: 2.5, mix: 0.35 },
  }),
  sfx('explosion_medium', 'explosion', 212, [
    burst(0.8, 1, { from: 1600, to: 150 }, 3000),
    thump(66, 32, 0.6, 1),
    burst(0.5, 0.4, { from: 1200, to: 200 }, 900, { delay: 0.05 }),
  ], { drive: 0.45, reverb: { seconds: 0.9, decay: 2, mix: 0.4 } }),
  sfx('explosion_large', 'explosion', 213, [
    burst(1.3, 1, { from: 1200, to: 100 }, 2500),
    thump(52, 28, 1.0, 1),
    burst(0.9, 0.6, { from: 1000, to: 150 }, 700, { delay: 0.15 }),
  ], { drive: 0.4, reverb: { seconds: 1.3, decay: 2, mix: 0.45 } }),
  sfx('building_collapse', 'explosion', 214, [
    tone('noise', 400, 0.9, env(0.05, 0.3, 0.7, 1.0, 0.7), { lowpass: { from: 900, to: 100 } }),
    thump(46, 30, 0.8, 1),
    burst(0.15, 0.6, { from: 2500, to: 500 }, 3000, { delay: 0.1, repeat: { count: 7, every: 0.22, detune: 0.3 } }),
  ], { drive: 0.35, reverb: { seconds: 1.2, decay: 2, mix: 0.4 } }),
];
