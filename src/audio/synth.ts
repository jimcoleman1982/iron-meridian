/**
 * Our own sound synthesizer (card 701, research/11 section 4.1). Every
 * effect in the game is a parameter set (assets/src/sfx) rendered at load
 * time, so the game downloads no audio for its effects and every render is
 * the same from the same seed. No samples from anywhere.
 *
 * A def is a few voices mixed into one mono buffer at 22,050 Hz. A voice is
 * an oscillator (sine, square, saw, triangle) or sample-and-hold noise,
 * with an attack, decay, sustain, hold and release envelope, an exponential
 * pitch slide, vibrato, and low-pass and high-pass filters that sweep over
 * the voice. A voice can repeat (a burst of rounds). The mix then goes
 * through a waveshaper (distortion), a short generated reverb impulse, a
 * peak normalize, and an optional bit crush. The 1996 weight recipe is a
 * noise burst, a low sine thump (40 to 80 Hz), the reverb and a little
 * distortion, layered in one def.
 *
 * Two renderers share the parameters: `renderSfxWebAudio` builds the graph
 * in an OfflineAudioContext for the browser, and `renderSfx` is a pure
 * TypeScript mirror of the same graph for Node (tests and the WAV preview
 * tool). They agree in length and closely in level and spectrum; the
 * browser's oscillators are band-limited where the mirror's are not.
 */

export const SFX_SAMPLE_RATE = 22050;

export type Wave = 'sine' | 'square' | 'saw' | 'triangle' | 'noise';
export type SfxCategory = 'weapon' | 'impact' | 'explosion' | 'death' | 'vehicle' | 'building' | 'ui' | 'ambient' | 'voice';

/** Seconds, except `sustain`, a level from 0 to 1 of the voice's gain. */
export interface Envelope {
  attack: number;
  decay: number;
  sustain: number;
  hold: number;
  release: number;
}

/** A filter cutoff in Hz that slides exponentially from `from` to `to` over the voice; `q` in dB as Web Audio reads it (default 1). */
export interface Sweep {
  from: number;
  to?: number;
  q?: number;
}

export interface SynthVoice {
  wave: Wave;
  /** Pitch in Hz; for noise, the sample-and-hold rate (half the sample rate or more is plain white noise). */
  freq: number;
  /** Pitch at the end of the voice, slid exponentially. */
  freqEnd?: number;
  /** Rate in Hz and depth in Hz. */
  vibrato?: { rate: number; depth: number };
  gain: number;
  env: Envelope;
  /** Start in seconds. */
  delay?: number;
  lowpass?: Sweep;
  highpass?: Sweep;
  /** `count` copies `every` seconds apart, each pitched up or down by up to `detune` (a fraction), seeded. */
  repeat?: { count: number; every: number; detune?: number };
}

export interface SfxDef {
  id: string;
  category: SfxCategory;
  seed: number;
  voices: SynthVoice[];
  /** Waveshaper distortion, 0 (none) to 1. */
  drive?: number;
  /** A generated impulse: length in seconds, decay exponent, wet level. */
  reverb?: { seconds: number; decay: number; mix: number };
  /** Bits kept and samples held per step. */
  crush?: { bits: number; hold: number };
  /** Peak level after normalizing (default 0.7). */
  peak?: number;
  /** Made to loop (engines, construction). */
  loop?: boolean;
}

/** mulberry32: the synth's seeded noise. Cosmetic, never the sim. */
export function seededRandom(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const envLength = (e: Envelope): number => e.attack + e.decay + e.hold + e.release;

/** One voice copy as it is rendered: start time, pitch multiplier and noise seed. */
export interface VoiceInstance {
  voice: SynthVoice;
  start: number;
  mul: number;
  seed: number;
}

export function expandVoices(def: SfxDef): VoiceInstance[] {
  const out: VoiceInstance[] = [];
  def.voices.forEach((voice, vi) => {
    const rnd = seededRandom(def.seed * 31 + vi * 101);
    const count = voice.repeat?.count ?? 1;
    for (let c = 0; c < count; c++) {
      const detune = voice.repeat?.detune ?? 0;
      const mul = 1 + (rnd() * 2 - 1) * detune;
      out.push({ voice, start: (voice.delay ?? 0) + c * (voice.repeat?.every ?? 0), mul, seed: (def.seed * 977 + vi * 53 + c * 7) | 0 });
    }
  });
  return out;
}

/** Length of a def's render in seconds: the last voice's end plus the reverb tail. */
export function sfxSeconds(def: SfxDef): number {
  let end = 0;
  for (const v of expandVoices(def)) end = Math.max(end, v.start + envLength(v.voice.env));
  return end + (def.reverb?.seconds ?? 0) + 0.01;
}

export const sfxFrames = (def: SfxDef): number => Math.ceil(sfxSeconds(def) * SFX_SAMPLE_RATE);

/** Pitch of a voice copy `t` seconds into it. */
function pitchAt(inst: VoiceInstance, t: number): number {
  const v = inst.voice;
  const len = envLength(v.env);
  const f0 = v.freq * inst.mul;
  let f = v.freqEnd !== undefined && len > 0 ? f0 * (v.freqEnd / v.freq) ** Math.min(1, t / len) : f0;
  if (v.vibrato) f += v.vibrato.depth * Math.sin(2 * Math.PI * v.vibrato.rate * t);
  return Math.max(1, f);
}

/** Envelope level (0..gain) `t` seconds into a voice: piecewise linear, as the Web Audio ramps. */
function envAt(v: SynthVoice, t: number): number {
  const e = v.env;
  const g = v.gain;
  if (t < 0) return 0;
  if (t < e.attack) return (g * t) / e.attack;
  t -= e.attack;
  if (t < e.decay) return g + (g * e.sustain - g) * (t / e.decay);
  t -= e.decay;
  if (t < e.hold) return g * e.sustain;
  t -= e.hold;
  if (t < e.release) return g * e.sustain * (1 - t / e.release);
  return 0;
}

/** Sample-and-hold noise for a voice copy, the same buffer both renderers play. */
export function noiseSamples(inst: VoiceInstance, sr = SFX_SAMPLE_RATE): Float32Array {
  const n = Math.max(1, Math.ceil(envLength(inst.voice.env) * sr));
  const out = new Float32Array(n);
  const rnd = seededRandom(inst.seed);
  let hold = 1;
  let value = 0;
  for (let i = 0; i < n; i++) {
    hold += pitchAt(inst, i / sr) / sr;
    if (hold >= 1) {
      hold %= 1;
      value = rnd() * 2 - 1;
    }
    out[i] = value;
  }
  return out;
}

/** The waveshaper curve for a drive amount (Web Audio's WaveShaperNode reads it the same way). */
export function shaperCurve(drive: number, n = 1024): Float32Array {
  const k = 1 + drive * 24;
  const c = new Float32Array(n);
  for (let i = 0; i < n; i++) c[i] = Math.tanh(k * ((i / (n - 1)) * 2 - 1)) / Math.tanh(k);
  return c;
}

/** The reverb impulse: seeded noise under a power-curve decay. */
export function reverbImpulse(def: SfxDef, sr = SFX_SAMPLE_RATE): Float32Array {
  const r = def.reverb!;
  const n = Math.max(1, Math.ceil(r.seconds * sr));
  const rnd = seededRandom(def.seed ^ 0x5eed);
  const ir = new Float32Array(n);
  for (let i = 0; i < n; i++) ir[i] = (rnd() * 2 - 1) * (1 - i / n) ** r.decay * 0.25;
  return ir;
}

/** A biquad in the Web Audio form (RBJ cookbook, Q in dB). */
class Biquad {
  private x1 = 0;
  private x2 = 0;
  private y1 = 0;
  private y2 = 0;
  private b = [0, 0, 0];
  private a = [0, 0];
  constructor(private readonly high: boolean) {}
  set(freq: number, qDb: number, sr: number): void {
    const w0 = (2 * Math.PI * Math.min(freq, sr * 0.495)) / sr;
    const cos = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * 10 ** (qDb / 20));
    const a0 = 1 + alpha;
    const b0 = this.high ? (1 + cos) / 2 : (1 - cos) / 2;
    this.b = [b0 / a0, ((this.high ? -2 : 2) * b0) / a0, b0 / a0];
    this.a = [(-2 * cos) / a0, (1 - alpha) / a0];
  }
  run(x: number): number {
    const y = this.b[0]! * x + this.b[1]! * this.x1 + this.b[2]! * this.x2 - this.a[0]! * this.y1 - this.a[1]! * this.y2;
    this.x2 = this.x1;
    this.x1 = x;
    this.y2 = this.y1;
    this.y1 = y;
    return y;
  }
}

const sweepAt = (s: Sweep, t: number, len: number): number => (s.to !== undefined && len > 0 ? s.from * (s.to / s.from) ** Math.min(1, t / len) : s.from);

function oscillator(wave: Wave, p: number): number {
  switch (wave) {
    case 'sine':
      return Math.sin(2 * Math.PI * p);
    case 'square':
      return p < 0.5 ? 1 : -1;
    case 'saw':
      return 2 * p - 1;
    default:
      return 1 - 4 * Math.abs(p - 0.5);
  }
}

/** Radix-2 in-place FFT (sign -1 forward, +1 inverse, unscaled). */
function fft(re: Float64Array, im: Float64Array, sign: number): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j]!, re[i]!];
      [im[i], im[j]] = [im[j]!, im[i]!];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (sign * 2 * Math.PI) / len;
    for (let i = 0; i < n; i += len) {
      for (let k = 0; k < len / 2; k++) {
        const wr = Math.cos(ang * k);
        const wi = Math.sin(ang * k);
        const a = i + k;
        const b = a + len / 2;
        const tr = re[b]! * wr - im[b]! * wi;
        const ti = re[b]! * wi + im[b]! * wr;
        re[b] = re[a]! - tr;
        im[b] = im[a]! - ti;
        re[a] = re[a]! + tr;
        im[a] = im[a]! + ti;
      }
    }
  }
}

/** Linear convolution, truncated to the signal's length. */
function convolve(x: Float32Array, h: Float32Array): Float32Array {
  let n = 1;
  while (n < x.length + h.length) n <<= 1;
  const ar = new Float64Array(n);
  const ai = new Float64Array(n);
  const br = new Float64Array(n);
  const bi = new Float64Array(n);
  ar.set(x);
  br.set(h);
  fft(ar, ai, -1);
  fft(br, bi, -1);
  for (let i = 0; i < n; i++) {
    const r = ar[i]! * br[i]! - ai[i]! * bi[i]!;
    ai[i] = ar[i]! * bi[i]! + ai[i]! * br[i]!;
    ar[i] = r;
  }
  fft(ar, ai, 1);
  const out = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) out[i] = ar[i]! / n;
  return out;
}

/** Normalize to the def's peak, then crush. Both renderers finish with this. */
export function finish(def: SfxDef, s: Float32Array): Float32Array {
  let peak = 0;
  for (const v of s) peak = Math.max(peak, Math.abs(v));
  const scale = peak > 1e-6 ? (def.peak ?? 0.7) / peak : 0;
  const c = def.crush;
  const levels = c ? 2 ** (c.bits - 1) : 0;
  let held = 0;
  for (let i = 0; i < s.length; i++) {
    let v = s[i]! * scale;
    if (c) {
      if (i % Math.max(1, c.hold) === 0) held = Math.round(v * levels) / levels;
      v = held;
    }
    s[i] = v;
  }
  return s;
}

/** The pure renderer: the same graph as `renderSfxWebAudio`, in plain TypeScript. */
export function renderSfx(def: SfxDef, sr = SFX_SAMPLE_RATE): Float32Array {
  const frames = Math.ceil(sfxSeconds(def) * sr);
  let mix = new Float32Array(frames);
  for (const inst of expandVoices(def)) {
    const v = inst.voice;
    const len = envLength(v.env);
    const n = Math.ceil(len * sr);
    const start = Math.round(inst.start * sr);
    const noise = v.wave === 'noise' ? noiseSamples(inst, sr) : null;
    const lp = v.lowpass ? new Biquad(false) : null;
    const hp = v.highpass ? new Biquad(true) : null;
    let phase = 0;
    for (let i = 0; i < n && start + i < frames; i++) {
      const t = i / sr;
      let x: number;
      if (noise) x = noise[i] ?? 0;
      else {
        x = oscillator(v.wave, phase);
        phase = (phase + pitchAt(inst, t) / sr) % 1;
      }
      if (i % 16 === 0) {
        if (hp) hp.set(sweepAt(v.highpass!, t, len), v.highpass!.q ?? 1, sr);
        if (lp) lp.set(sweepAt(v.lowpass!, t, len), v.lowpass!.q ?? 1, sr);
      }
      if (hp) x = hp.run(x);
      if (lp) x = lp.run(x);
      mix[start + i] = mix[start + i]! + x * envAt(v, t);
    }
  }
  if (def.drive) {
    const curve = shaperCurve(def.drive);
    const last = curve.length - 1;
    mix = mix.map((x) => {
      const p = ((x + 1) / 2) * last;
      if (p <= 0) return curve[0]!;
      if (p >= last) return curve[last]!;
      const i = Math.floor(p);
      return curve[i]! + (curve[i + 1]! - curve[i]!) * (p - i);
    });
  }
  if (def.reverb) {
    const wet = convolve(mix, reverbImpulse(def, sr));
    for (let i = 0; i < frames; i++) mix[i] = mix[i]! + wet[i]! * def.reverb.mix;
  }
  return finish(def, mix);
}

/** The browser renderer: the def as a Web Audio graph in an OfflineAudioContext. */
export async function renderSfxWebAudio(def: SfxDef, Offline: typeof OfflineAudioContext): Promise<AudioBuffer> {
  const sr = SFX_SAMPLE_RATE;
  const ctx = new Offline(1, sfxFrames(def), sr);
  const bus = ctx.createGain();
  let out: AudioNode = bus;
  if (def.drive) {
    const shaper = ctx.createWaveShaper();
    shaper.curve = shaperCurve(def.drive) as Float32Array<ArrayBuffer>;
    out = out.connect(shaper);
  }
  out.connect(ctx.destination);
  if (def.reverb) {
    const conv = ctx.createConvolver();
    conv.normalize = false;
    const ir = reverbImpulse(def, sr);
    const buf = ctx.createBuffer(1, ir.length, sr);
    buf.copyToChannel(ir as Float32Array<ArrayBuffer>, 0);
    conv.buffer = buf;
    const wet = ctx.createGain();
    wet.gain.value = def.reverb.mix;
    out.connect(conv).connect(wet).connect(ctx.destination);
  }
  for (const inst of expandVoices(def)) {
    const v = inst.voice;
    const len = envLength(v.env);
    const t0 = inst.start;
    let src: AudioScheduledSourceNode;
    if (v.wave === 'noise') {
      const data = noiseSamples(inst, sr);
      const buf = ctx.createBuffer(1, data.length, sr);
      buf.copyToChannel(data as Float32Array<ArrayBuffer>, 0);
      const b = ctx.createBufferSource();
      b.buffer = buf;
      src = b;
    } else {
      const o = ctx.createOscillator();
      o.type = v.wave === 'saw' ? 'sawtooth' : v.wave;
      o.frequency.setValueAtTime(v.freq * inst.mul, t0);
      if (v.freqEnd !== undefined) o.frequency.exponentialRampToValueAtTime(v.freqEnd * inst.mul, t0 + len);
      if (v.vibrato) {
        const lfo = ctx.createOscillator();
        const depth = ctx.createGain();
        lfo.frequency.value = v.vibrato.rate;
        depth.gain.value = v.vibrato.depth;
        lfo.connect(depth).connect(o.frequency);
        lfo.start(t0);
        lfo.stop(t0 + len);
      }
      src = o;
    }
    let node: AudioNode = src;
    for (const [type, s] of [['highpass', v.highpass], ['lowpass', v.lowpass]] as const) {
      if (!s) continue;
      const f = ctx.createBiquadFilter();
      f.type = type;
      f.Q.value = s.q ?? 1;
      f.frequency.setValueAtTime(s.from, t0);
      if (s.to !== undefined) f.frequency.exponentialRampToValueAtTime(s.to, t0 + len);
      node = node.connect(f);
    }
    const env = ctx.createGain();
    const e = v.env;
    const g = env.gain;
    g.setValueAtTime(0, t0);
    g.linearRampToValueAtTime(v.gain, t0 + e.attack);
    g.linearRampToValueAtTime(v.gain * e.sustain, t0 + e.attack + e.decay);
    g.linearRampToValueAtTime(v.gain * e.sustain, t0 + e.attack + e.decay + e.hold);
    g.linearRampToValueAtTime(0, t0 + len);
    node.connect(env).connect(bus);
    src.start(t0);
    src.stop(t0 + len);
  }
  const buffer = await ctx.startRendering();
  finish(def, buffer.getChannelData(0));
  return buffer;
}

/** Rough numbers for a render: length, peak, RMS and the spectral centroid (where the energy sits). */
export function analyze(s: Float32Array, sr = SFX_SAMPLE_RATE): { seconds: number; peak: number; rms: number; centroidHz: number } {
  let peak = 0;
  let sum = 0;
  for (const v of s) {
    peak = Math.max(peak, Math.abs(v));
    sum += v * v;
  }
  let n = 1;
  while (n < Math.min(s.length, 1 << 15)) n <<= 1;
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  re.set(s.subarray(0, n));
  fft(re, im, -1);
  let num = 0;
  let den = 0;
  for (let k = 1; k < n / 2; k++) {
    const m = Math.hypot(re[k]!, im[k]!);
    num += m * ((k * sr) / n);
    den += m;
  }
  return { seconds: s.length / sr, peak, rms: Math.sqrt(sum / Math.max(1, s.length)), centroidHz: den > 0 ? num / den : 0 };
}

/** 16-bit mono PCM WAV bytes, for the preview tool. */
export function encodeWav(s: Float32Array, sr = SFX_SAMPLE_RATE): Uint8Array {
  const bytes = new Uint8Array(44 + s.length * 2);
  const dv = new DataView(bytes.buffer);
  const text = (o: number, t: string): void => {
    for (let i = 0; i < t.length; i++) bytes[o + i] = t.charCodeAt(i);
  };
  text(0, 'RIFF');
  dv.setUint32(4, 36 + s.length * 2, true);
  text(8, 'WAVEfmt ');
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true);
  dv.setUint16(22, 1, true);
  dv.setUint32(24, sr, true);
  dv.setUint32(28, sr * 2, true);
  dv.setUint16(32, 2, true);
  dv.setUint16(34, 16, true);
  text(36, 'data');
  dv.setUint32(40, s.length * 2, true);
  for (let i = 0; i < s.length; i++) dv.setInt16(44 + i * 2, Math.max(-1, Math.min(1, s[i]!)) * 32767, true);
  return bytes;
}
