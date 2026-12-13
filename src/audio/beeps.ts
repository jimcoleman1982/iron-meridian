/**
 * Placeholder sounds (card 503) until card 701 synthesizes the effects and
 * card 702 records the voices: a short beep per line, rendered once per
 * tone with an OfflineAudioContext and played from the cached buffer.
 *
 * Browsers start audio only after a user gesture, so the playback context
 * is created on the first key or pointer press; a beep asked for before
 * that is skipped silently. Without Web Audio (tests, old browsers) the
 * player does nothing.
 */

export interface Tone {
  /** Start and end pitch in Hz (a glide when they differ). */
  from: number;
  to: number;
  ms: number;
  wave: OscillatorType;
  gain: number;
}

/** Placeholder sample rate, the 1996 voice rate research/11 section 4.2 targets. */
export const BEEP_SAMPLE_RATE = 22050;

/** A small stable hash of a string (FNV-1a), for picking a pitch per line. */
export function hashString(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/** The advisor's beep for a line: a two-note glide whose pitch differs per line. */
export function advisorTone(id: string): Tone {
  const step = hashString(id) % 12;
  const from = 440 * 2 ** (step / 12);
  return { from, to: from * 1.5, ms: 160, wave: 'sine', gain: 0.18 };
}

/** A unit voice line's beep: a short square blip, higher for infantry. */
export function voiceTone(id: string): Tone {
  const step = hashString(id) % 5;
  const base = id.includes('infantry') ? 880 : 520;
  const from = base * 2 ** (step / 12);
  return { from, to: from, ms: 60, wave: 'square', gain: 0.06 };
}

/** The credits roll tick: a very short click, a little higher when rising. */
export function creditTickTone(dir: 1 | -1): Tone {
  return { from: dir > 0 ? 1800 : 1400, to: dir > 0 ? 1800 : 1400, ms: 12, wave: 'triangle', gain: 0.05 };
}

function toneKey(t: Tone): string {
  return `${t.wave}:${t.from.toFixed(1)}:${t.to.toFixed(1)}:${t.ms}:${t.gain}`;
}

type AudioCtor = typeof AudioContext;
type OfflineCtor = typeof OfflineAudioContext;

export class BeepPlayer {
  private ctx: AudioContext | null = null;
  private readonly buffers = new Map<string, Promise<AudioBuffer | null>>();
  /** 0..1, multiplies every beep (the advisor and voice volume sliders arrive with card 1302). */
  volume = 1;

  constructor(
    private readonly audioCtor: AudioCtor | undefined = globalThis.AudioContext,
    private readonly offlineCtor: OfflineCtor | undefined = globalThis.OfflineAudioContext,
  ) {}

  /** True once playback has been allowed by a user gesture. */
  get ready(): boolean {
    return this.ctx !== null && this.ctx.state === 'running';
  }

  /** Creates or resumes the playback context; call from a key or pointer handler. */
  unlock(): void {
    if (!this.audioCtor) return;
    try {
      this.ctx ??= new this.audioCtor();
      if (this.ctx.state === 'suspended') void this.ctx.resume();
    } catch {
      this.ctx = null;
    }
  }

  /** Unlocks on the first pointer or key press on `target`. */
  unlockOnGesture(target: Pick<Window, 'addEventListener' | 'removeEventListener'> = window): void {
    const fn = (): void => {
      this.unlock();
      if (this.ready) {
        target.removeEventListener('pointerdown', fn);
        target.removeEventListener('keydown', fn);
      }
    };
    target.addEventListener('pointerdown', fn);
    target.addEventListener('keydown', fn);
  }

  /** Plays a tone if playback is allowed. */
  play(tone: Tone): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running' || this.volume <= 0) return;
    void this.buffer(tone).then((buf) => {
      if (!buf || ctx.state !== 'running') return;
      const src = ctx.createBufferSource();
      const gain = ctx.createGain();
      gain.gain.value = this.volume;
      src.buffer = buf;
      src.connect(gain).connect(ctx.destination);
      src.start();
    });
  }

  /** Renders a tone once into a buffer. */
  private buffer(tone: Tone): Promise<AudioBuffer | null> {
    const key = toneKey(tone);
    let p = this.buffers.get(key);
    if (!p) {
      p = this.render(tone);
      this.buffers.set(key, p);
    }
    return p;
  }

  private async render(t: Tone): Promise<AudioBuffer | null> {
    if (!this.offlineCtor) return null;
    try {
      const frames = Math.max(1, Math.ceil((t.ms / 1000) * BEEP_SAMPLE_RATE));
      const off = new this.offlineCtor(1, frames, BEEP_SAMPLE_RATE);
      const osc = off.createOscillator();
      const env = off.createGain();
      const end = t.ms / 1000;
      osc.type = t.wave;
      osc.frequency.setValueAtTime(t.from, 0);
      if (t.to !== t.from) osc.frequency.linearRampToValueAtTime(t.to, end);
      // A quick attack and a linear release, so the beep does not click.
      env.gain.setValueAtTime(0, 0);
      env.gain.linearRampToValueAtTime(t.gain, Math.min(0.005, end / 4));
      env.gain.linearRampToValueAtTime(0, end);
      osc.connect(env).connect(off.destination);
      osc.start(0);
      osc.stop(end);
      return await off.startRendering();
    } catch {
      return null;
    }
  }
}
