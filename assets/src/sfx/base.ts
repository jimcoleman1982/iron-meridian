/**
 * Base, interface, ambient and radio sounds (card 701). The radio chirps
 * stand in for the advisor and unit voices until card 702 records them.
 */
import type { SfxDef } from '../../../src/audio/synth';
import { burst, env, sfx, thump, tone } from './kit';

/** A short struck metal clank: two inharmonic sines. */
const clank = (freq: number, delay: number, repeat?: { count: number; every: number; detune: number }) => [
  tone('sine', freq, 0.4, env(0.001, 0.12), { delay, ...(repeat ? { repeat } : {}) }),
  tone('sine', freq * 1.51, 0.25, env(0.001, 0.08), { delay, ...(repeat ? { repeat } : {}) }),
];

export const BASE_SFX: SfxDef[] = [
  // Building
  sfx('place_thunk', 'building', 401, [
    thump(72, 40, 0.25, 1),
    burst(0.15, 0.6, { from: 1000, to: 200 }, 2000),
    tone('square', 110, 0.2, env(0.002, 0.05), { lowpass: { from: 800 } }),
  ], { drive: 0.4, reverb: { seconds: 0.4, decay: 2.5, mix: 0.3 } }),
  sfx('construction_loop', 'building', 402, [
    ...clank(900, 0.02, { count: 4, every: 0.3, detune: 0.15 }),
    tone('noise', 400, 0.25, env(0.05, 0.05, 1, 1.1, 0.05), { lowpass: { from: 350 } }),
  ], { loop: true, peak: 0.45 }),
  sfx('sell_cash', 'building', 403, [
    tone('square', 1568, 0.25, env(0.002, 0.06), { lowpass: { from: 5000 } }),
    tone('square', 2093, 0.25, env(0.002, 0.08), { lowpass: { from: 5000 }, delay: 0.08 }),
    burst(0.02, 0.4, { from: 9000 }, 11025, { highpass: { from: 3000 }, delay: 0.15, repeat: { count: 5, every: 0.03, detune: 0.2 } }),
    tone('sine', 2637, 0.35, env(0.002, 0.5), { delay: 0.16 }),
  ], { reverb: { seconds: 0.3, decay: 2, mix: 0.2 }, peak: 0.5 }),
  sfx('power_down', 'building', 404, [
    tone('saw', 120, 0.5, env(0.02, 1.2), { freqEnd: 40, lowpass: { from: 800, to: 150 }, vibrato: { rate: 5, depth: 3 } }),
    tone('sine', 60, 0.5, env(0.02, 1.2), { freqEnd: 30 }),
  ], { peak: 0.55 }),
  sfx('power_up', 'building', 405, [
    tone('saw', 40, 0.5, env(0.6, 0.3, 0.6, 0, 0.1), { freqEnd: 120, lowpass: { from: 150, to: 1200 } }),
    tone('sine', 30, 0.5, env(0.6, 0.3, 0.6, 0, 0.1), { freqEnd: 60 }),
  ], { peak: 0.55 }),

  // Interface
  sfx('ui_click', 'ui', 501, [tone('square', 1200, 0.5, env(0.001, 0.015), { lowpass: { from: 4000 } }), burst(0.008, 0.4, { from: 6000 })], { peak: 0.4 }),
  sfx('ui_tab', 'ui', 502, [
    tone('square', 900, 0.4, env(0.001, 0.02), { lowpass: { from: 4000 } }),
    tone('square', 1300, 0.4, env(0.001, 0.02), { lowpass: { from: 4000 }, delay: 0.04 }),
  ], { peak: 0.4 }),
  sfx('build_start', 'ui', 503, [
    tone('triangle', 520, 0.5, env(0.003, 0.08), { freqEnd: 780 }),
    tone('triangle', 780, 0.5, env(0.003, 0.1), { delay: 0.07 }),
  ], { peak: 0.45 }),
  sfx('ready_chime', 'ui', 504, [
    tone('sine', 880, 0.5, env(0.003, 0.35), { delay: 0 }),
    tone('sine', 1320, 0.5, env(0.003, 0.35), { delay: 0.09 }),
    tone('sine', 1760, 0.5, env(0.003, 0.45), { delay: 0.18 }),
    tone('triangle', 440, 0.2, env(0.003, 0.6)),
  ], { reverb: { seconds: 0.4, decay: 2, mix: 0.2 }, peak: 0.45 }),
  sfx('cannot_buzz', 'ui', 505, [
    tone('square', 110, 0.4, env(0.005, 0.02, 1, 0.22, 0.04), { lowpass: { from: 1200 } }),
    tone('square', 116, 0.4, env(0.005, 0.02, 1, 0.22, 0.04), { lowpass: { from: 1200 } }),
  ], { peak: 0.45 }),
  sfx('credit_up', 'ui', 506, [tone('triangle', 2200, 0.5, env(0.001, 0.02)), tone('sine', 3300, 0.3, env(0.001, 0.015))], { peak: 0.3 }),
  sfx('credit_down', 'ui', 507, [tone('triangle', 1650, 0.5, env(0.001, 0.022)), tone('sine', 1100, 0.3, env(0.001, 0.015))], { peak: 0.3 }),
  sfx('radar_static', 'ui', 508, [
    tone('noise', 11025, 0.7, env(0.02, 0.1, 0.8, 0.45, 0.15), { lowpass: { from: 6000 }, highpass: { from: 800 } }),
    tone('sine', 300, 0.3, env(0.05, 0.6), { freqEnd: 1200 }),
  ], { crush: { bits: 4, hold: 3 }, peak: 0.4 }),

  // Ambient
  sfx('ore_sparkle', 'ambient', 601, [
    tone('sine', 2637, 0.4, env(0.002, 0.25)),
    tone('sine', 3136, 0.3, env(0.002, 0.25), { delay: 0.11 }),
    tone('sine', 3951, 0.25, env(0.002, 0.3), { delay: 0.2 }),
  ], { reverb: { seconds: 0.5, decay: 2, mix: 0.3 }, peak: 0.25 }),
  sfx('water_lap', 'ambient', 602, [
    tone('noise', 1200, 0.6, env(0.3, 0.2, 0.6, 0.1, 0.5), { lowpass: { from: 500, to: 900 } }),
    tone('noise', 900, 0.4, env(0.25, 0.2, 0.5, 0.1, 0.5), { lowpass: { from: 400, to: 800 }, delay: 0.6 }),
  ], { peak: 0.25 }),

  // Radio chirps for the voices (card 702 replaces them with recordings)
  sfx('chirp_advisor', 'voice', 701, [
    burst(0.04, 0.5, { from: 7000 }, 11025, { highpass: { from: 1500 } }),
    tone('sine', 1250, 0.5, env(0.005, 0.03, 0.8, 0.07, 0.02), { freqEnd: 1900, delay: 0.035, highpass: { from: 400 } }),
    burst(0.05, 0.35, { from: 6000 }, 11025, { highpass: { from: 1500 }, delay: 0.16 }),
  ], { crush: { bits: 6, hold: 2 }, peak: 0.4 }),
  sfx('chirp_unit', 'voice', 702, [
    burst(0.03, 0.5, { from: 7000 }, 11025, { highpass: { from: 2000 } }),
    tone('square', 1600, 0.3, env(0.002, 0.03), { lowpass: { from: 3000 }, delay: 0.02 }),
  ], { crush: { bits: 6, hold: 2 }, peak: 0.35 }),
];
