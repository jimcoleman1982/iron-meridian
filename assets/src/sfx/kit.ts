/**
 * Small builders for the sound parameter sets (card 701). Times in seconds,
 * pitches in Hz. See src/audio/synth.ts for what each field does.
 */
import type { Envelope, SfxCategory, SfxDef, Sweep, SynthVoice } from '../../../src/audio/synth';

/** An envelope; attack never 0 so the ramps stay ordered. */
export function env(attack: number, decay: number, sustain = 0, hold = 0, release = 0.005): Envelope {
  return { attack: Math.max(0.001, attack), decay: Math.max(0.001, decay), sustain, hold, release: Math.max(0.001, release) };
}

type Extra = Partial<Omit<SynthVoice, 'wave' | 'freq' | 'gain' | 'env'>>;

export function tone(wave: SynthVoice['wave'], freq: number, gain: number, e: Envelope, extra: Extra = {}): SynthVoice {
  return { wave, freq, gain, env: e, ...extra };
}

/** The low sine thump that gives a hit its weight (40 to 80 Hz at the bottom of the slide). */
export function thump(from: number, to: number, seconds: number, gain: number, delay = 0): SynthVoice {
  return tone('sine', from, gain, env(0.002, seconds), { freqEnd: to, delay });
}

/** A noise burst through a sweeping low-pass. `rate` is the sample-and-hold rate (lower is grittier). */
export function burst(seconds: number, gain: number, lowpass: Sweep, rate = 11025, extra: Extra = {}): SynthVoice {
  return tone('noise', rate, gain, env(0.002, seconds), { lowpass, ...extra });
}

export function sfx(id: string, category: SfxCategory, seed: number, voices: SynthVoice[], extra: Partial<Omit<SfxDef, 'id' | 'category' | 'seed' | 'voices'>> = {}): SfxDef {
  return { id, category, seed, voices, ...extra };
}
