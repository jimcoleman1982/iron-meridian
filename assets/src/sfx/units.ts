/**
 * Infantry deaths and vehicle sounds (card 701). The deaths are vocal-free
 * thuds with a short grunt-like tone (research/11 section 4.1).
 */
import type { SfxDef } from '../../../src/audio/synth';
import { burst, env, sfx, thump, tone } from './kit';

export const UNIT_SFX: SfxDef[] = [
  sfx('death_infantry_1', 'death', 301, [
    thump(120, 60, 0.15, 0.8),
    tone('square', 180, 0.4, env(0.01, 0.18), { freqEnd: 110, lowpass: { from: 900 }, vibrato: { rate: 11, depth: 8 } }),
    burst(0.05, 0.4, { from: 2000 }),
  ], { reverb: { seconds: 0.2, decay: 2, mix: 0.2 }, peak: 0.55 }),
  sfx('death_infantry_2', 'death', 302, [
    tone('triangle', 260, 0.6, env(0.01, 0.1, 0.5, 0.1, 0.1), { freqEnd: 140, vibrato: { rate: 8, depth: 15 }, lowpass: { from: 1200 } }),
    thump(100, 50, 0.12, 0.7, 0.18),
  ], { reverb: { seconds: 0.2, decay: 2, mix: 0.2 }, peak: 0.55 }),
  sfx('death_infantry_3', 'death', 303, [
    tone('saw', 150, 0.5, env(0.01, 0.25), { freqEnd: 80, lowpass: { from: 700 } }),
    burst(0.1, 0.5, { from: 1200 }, 3000),
    thump(100, 50, 0.15, 0.8, 0.05),
  ], { reverb: { seconds: 0.2, decay: 2, mix: 0.2 }, peak: 0.55 }),
  sfx('death_crushed', 'death', 304, [
    burst(0.2, 0.8, { from: 900, to: 300 }, 2500),
    tone('sine', 300, 0.5, env(0.003, 0.12), { freqEnd: 60 }),
    burst(0.03, 0.6, { from: 3000 }, 6000, { repeat: { count: 3, every: 0.04, detune: 0.2 } }),
  ], { drive: 0.3, peak: 0.55 }),

  sfx('engine_light', 'vehicle', 311, [
    tone('saw', 70, 0.6, env(0.05, 0.05, 1, 0.9, 0.05), { vibrato: { rate: 9, depth: 4 }, lowpass: { from: 500 } }),
    tone('noise', 600, 0.2, env(0.05, 0.05, 1, 0.9, 0.05), { lowpass: { from: 300 } }),
  ], { loop: true, peak: 0.45 }),
  sfx('engine_heavy', 'vehicle', 312, [
    tone('square', 45, 0.5, env(0.05, 0.05, 1, 0.9, 0.05), { vibrato: { rate: 6, depth: 3 }, lowpass: { from: 350 } }),
    tone('saw', 90, 0.4, env(0.05, 0.05, 1, 0.9, 0.05), { lowpass: { from: 400 } }),
  ], { loop: true, drive: 0.2, peak: 0.45 }),
  sfx('harvester_unload', 'vehicle', 313, [
    tone('noise', 11025, 0.4, env(0.1, 0.1, 0.8, 0.3, 0.1), { highpass: { from: 1500 }, lowpass: { from: 5000 } }),
    tone('noise', 300, 0.7, env(0.1, 0.2, 0.7, 0.6, 0.3), { lowpass: { from: 600 }, delay: 0.3 }),
    thump(60, 45, 0.6, 0.5, 0.3),
  ], { reverb: { seconds: 0.3, decay: 2, mix: 0.2 }, peak: 0.5 }),
  sfx('track_squeak', 'vehicle', 314, [
    tone('sine', 1400, 0.4, env(0.01, 0.08), { freqEnd: 1700, vibrato: { rate: 25, depth: 120 }, lowpass: { from: 3000 }, repeat: { count: 2, every: 0.18, detune: 0.05 } }),
  ], { peak: 0.35 }),
];
