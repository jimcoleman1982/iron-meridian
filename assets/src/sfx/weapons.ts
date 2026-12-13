/**
 * Weapon sounds (card 701, research/11 section 4.1, research/06 section
 * 8.3): small arms, heavy weapons, the arc, and the odd ones (fire, bombs,
 * torpedoes, the medic, the dog, the camera). Our own designs; every hard
 * hit layers noise, a low thump, the reverb and some drive.
 */
import type { SfxDef, SynthVoice } from '../../../src/audio/synth';
import { burst, env, sfx, thump, tone } from './kit';

/** Rifle rounds: a filtered crack, a bright click and a small thump, `count` of them `every` seconds apart. */
const rounds = (rate: number, crack: number, count = 1, every = 0): SynthVoice[] => {
  const voices = [
    burst(0.06, 0.9, { from: crack, to: 900 }, rate),
    tone('square', 1700, 0.25, env(0.001, 0.02), { freqEnd: 500 }),
    thump(140, 60, 0.05, 0.6),
  ];
  return count > 1 ? voices.map((v) => ({ ...v, repeat: { count, every, detune: 0.06 } })) : voices;
};

export const WEAPON_SFX: SfxDef[] = [
  // Small arms
  sfx('rifle_burst', 'weapon', 101, rounds(9000, 6500, 3, 0.075), { drive: 0.3, reverb: { seconds: 0.25, decay: 3, mix: 0.3 } }),
  sfx('machine_gun', 'weapon', 102, rounds(7000, 5000, 6, 0.055), { drive: 0.35, reverb: { seconds: 0.3, decay: 3, mix: 0.3 } }),
  sfx('pistol', 'weapon', 103, rounds(11025, 7500), { drive: 0.2, reverb: { seconds: 0.2, decay: 3, mix: 0.25 } }),
  sfx('ricochet', 'weapon', 104, [
    tone('sine', 2600, 0.5, env(0.002, 0.05, 0.6, 0.05, 0.15), { freqEnd: 900, vibrato: { rate: 30, depth: 60 } }),
    burst(0.02, 0.6, { from: 7000 }),
  ], { reverb: { seconds: 0.2, decay: 2, mix: 0.2 }, peak: 0.55 }),

  // Heavy weapons
  sfx('cannon_light', 'weapon', 111, [
    burst(0.25, 1, { from: 3200, to: 350 }, 6000),
    thump(95, 45, 0.3, 0.9),
    tone('square', 900, 0.2, env(0.001, 0.03), { freqEnd: 200 }),
  ], { drive: 0.5, reverb: { seconds: 0.5, decay: 2.5, mix: 0.35 } }),
  sfx('cannon_heavy', 'weapon', 112, [
    burst(0.45, 1, { from: 2200, to: 220 }, 4500),
    thump(72, 36, 0.5, 1),
    tone('square', 600, 0.2, env(0.001, 0.04), { freqEnd: 120 }),
  ], { drive: 0.6, reverb: { seconds: 0.8, decay: 2.5, mix: 0.4 } }),
  sfx('howitzer', 'weapon', 113, [
    burst(0.7, 1, { from: 1600, to: 150 }, 3000),
    thump(58, 30, 0.7, 1),
    burst(0.5, 0.4, { from: 600, to: 120 }, 800, { delay: 0.12 }),
  ], { drive: 0.6, reverb: { seconds: 1.0, decay: 2, mix: 0.45 } }),
  sfx('rocket_launch', 'weapon', 114, [
    burst(0.55, 0.9, { from: 700, to: 4500 }, 11025, { highpass: { from: 300 } }),
    thump(110, 50, 0.2, 0.7),
    tone('saw', 90, 0.25, env(0.01, 0.4), { freqEnd: 180, lowpass: { from: 600 } }),
  ], { drive: 0.4, reverb: { seconds: 0.5, decay: 2.5, mix: 0.3 } }),
  sfx('rocket_hiss', 'weapon', 115, [
    tone('noise', 9000, 0.8, env(0.08, 0.1, 0.8, 0.6, 0.25), { lowpass: { from: 6000, to: 2500 }, highpass: { from: 1800 }, vibrato: { rate: 14, depth: 1500 } }),
  ], { peak: 0.5 }),
  sfx('flak', 'weapon', 116, [
    burst(0.12, 1, { from: 5000, to: 800 }, 8000),
    thump(170, 70, 0.1, 0.8),
  ], { drive: 0.5, reverb: { seconds: 0.4, decay: 2.5, mix: 0.35 } }),

  // Arc weapons
  sfx('arc_charge', 'weapon', 121, [
    tone('saw', 80, 0.6, env(1.1, 0.05, 1, 0, 0.08), { freqEnd: 900, vibrato: { rate: 18, depth: 20 }, lowpass: { from: 400, to: 5000 } }),
    tone('noise', 3000, 0.25, env(1.1, 0.05, 1, 0, 0.08), { highpass: { from: 2500 } }),
  ], { drive: 0.3, peak: 0.6 }),
  sfx('arc_discharge', 'weapon', 122, [
    tone('noise', 3200, 1, env(0.002, 0.3, 0.3, 0.05, 0.1), { highpass: { from: 700 } }),
    tone('square', 120, 0.5, env(0.002, 0.35), { vibrato: { rate: 60, depth: 80 } }),
    thump(85, 40, 0.3, 0.8),
  ], { drive: 0.7, reverb: { seconds: 0.5, decay: 2.5, mix: 0.3 } }),
  sfx('arc_hit', 'weapon', 123, [
    tone('noise', 6000, 1, env(0.002, 0.25), { freqEnd: 1500, highpass: { from: 1500 } }),
    tone('square', 300, 0.4, env(0.002, 0.12), { freqEnd: 80 }),
  ], { drive: 0.6, reverb: { seconds: 0.3, decay: 2.5, mix: 0.25 } }),

  // The rest of the arsenal
  sfx('grenade_toss', 'weapon', 131, [
    burst(0.12, 0.5, { from: 2500, to: 900 }, 11025, { highpass: { from: 600 } }),
    tone('sine', 320, 0.6, env(0.002, 0.07), { freqEnd: 200, delay: 0.05 }),
  ], { peak: 0.5 }),
  sfx('flame_whoosh', 'weapon', 132, [
    tone('noise', 2800, 1, env(0.04, 0.15, 0.7, 0.3, 0.2), { lowpass: { from: 900, to: 2400 }, vibrato: { rate: 9, depth: 900 } }),
    tone('noise', 600, 0.4, env(0.02, 0.2, 0.5, 0.3, 0.2), { lowpass: { from: 400 } }),
  ], { drive: 0.3, reverb: { seconds: 0.3, decay: 2, mix: 0.2 } }),
  sfx('bomb_whistle', 'weapon', 133, [
    tone('sine', 1800, 0.6, env(0.05, 0.1, 0.9, 0.6, 0.15), { freqEnd: 500, vibrato: { rate: 6, depth: 10 } }),
  ], { reverb: { seconds: 0.3, decay: 2, mix: 0.2 }, peak: 0.5 }),
  sfx('torpedo_launch', 'weapon', 134, [
    burst(0.4, 0.8, { from: 600, to: 300 }, 1500),
    tone('sine', 200, 0.6, env(0.01, 0.5), { freqEnd: 110, vibrato: { rate: 28, depth: 40 } }),
    thump(90, 45, 0.15, 0.6),
  ], { reverb: { seconds: 0.4, decay: 2, mix: 0.3 } }),
  sfx('depth_charge', 'weapon', 135, [
    burst(0.4, 0.9, { from: 2500, to: 300 }, 4000),
    thump(62, 34, 0.45, 1),
  ], { drive: 0.4, reverb: { seconds: 0.6, decay: 2, mix: 0.4 } }),
  sfx('heal', 'weapon', 136, [
    tone('sine', 660, 0.5, env(0.02, 0.1, 0.6, 0.1, 0.2), { freqEnd: 990 }),
    tone('triangle', 990, 0.3, env(0.02, 0.1, 0.6, 0.1, 0.2), { freqEnd: 1320, vibrato: { rate: 7, depth: 12 }, delay: 0.06 }),
  ], { reverb: { seconds: 0.3, decay: 2, mix: 0.25 }, peak: 0.45 }),
  sfx('dog_bite', 'weapon', 137, [
    tone('square', 220, 0.6, env(0.01, 0.1, 0.6, 0.08, 0.08), { freqEnd: 140, vibrato: { rate: 35, depth: 40 }, lowpass: { from: 900 } }),
    burst(0.03, 0.8, { from: 5000 }, 11025, { delay: 0.2 }),
  ], { drive: 0.3, peak: 0.6 }),
  sfx('camera_shutter', 'weapon', 138, [
    burst(0.015, 0.8, { from: 6000 }),
    burst(0.02, 0.6, { from: 4000 }, 11025, { delay: 0.07 }),
    tone('square', 2000, 0.15, env(0.001, 0.01), { delay: 0.07 }),
  ], { peak: 0.45 }),
];
