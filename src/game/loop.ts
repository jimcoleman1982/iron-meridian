/**
 * Fixed-step game loop (research/04 section 3). The sim always advances in
 * whole ticks; this loop decides how many ticks a display frame owes from
 * real elapsed time, and how far the renderer should blend between the last
 * two tick states (alpha 0..1).
 *
 * The game speed setting changes only the number of ticks per real second.
 * A tick is still one fifteenth of a game second, so every rule measured in
 * ticks scales with it. The clock is read here, never in the sim.
 */

/** Nominal tick rate: 15 ticks per game second (research/02 section 0). */
export const TICKS_PER_GAME_SECOND = 15;

/**
 * Game speed settings as ticks per real second, slowest first. The original
 * waited a whole number of 60 Hz timer ticks per logic frame (research/12
 * section 2.4); these are 60 divided by 7 down to 1. Index 3 is the normal
 * speed of 15.
 */
export const GAME_SPEEDS = [60 / 7, 10, 12, 15, 20, 30, 60] as const;
export const DEFAULT_GAME_SPEED = 3;

/** Longest real time one frame may account for, so a stall does not fast-forward the game. */
export const MAX_FRAME_MS = 250;
/** Most ticks run in one display frame; the rest of the debt is dropped. */
export const MAX_STEPS_PER_FRAME = 5;

export interface FrameResult {
  /** Ticks run this frame. */
  steps: number;
  /** Blend from the previous tick (0) to the latest tick (1). */
  alpha: number;
}

export class GameLoop {
  private acc = 0;
  private speedIndex = DEFAULT_GAME_SPEED;
  private tickMs = 1000 / TICKS_PER_GAME_SECOND;
  paused = false;

  /** `step` runs exactly one sim tick. */
  constructor(private readonly step: () => void) {}

  get ticksPerSecond(): number {
    return GAME_SPEEDS[this.speedIndex] ?? TICKS_PER_GAME_SECOND;
  }

  get gameSpeed(): number {
    return this.speedIndex;
  }

  /** Picks a GAME_SPEEDS index (clamped). The blend position is kept. */
  setGameSpeed(index: number): void {
    const alpha = this.acc / this.tickMs;
    this.speedIndex = Math.max(0, Math.min(GAME_SPEEDS.length - 1, Math.trunc(index)));
    this.tickMs = 1000 / this.ticksPerSecond;
    this.acc = alpha * this.tickMs;
  }

  /** Accounts for `elapsedMs` of real time, runs the ticks it owes, and returns the blend factor. */
  advance(elapsedMs: number): FrameResult {
    if (this.paused) return { steps: 0, alpha: this.acc / this.tickMs };
    this.acc += Math.max(0, Math.min(MAX_FRAME_MS, elapsedMs));
    let steps = 0;
    while (this.acc >= this.tickMs && steps < MAX_STEPS_PER_FRAME) {
      this.step();
      this.acc -= this.tickMs;
      steps++;
    }
    if (this.acc >= this.tickMs) this.acc = this.tickMs - 1e-6;
    return { steps, alpha: this.acc / this.tickMs };
  }
}
