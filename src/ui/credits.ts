/**
 * The credits readout (card 406, research/06 section 2.5). It rolls toward
 * the real amount instead of snapping: each update moves an eighth of the
 * gap, at least 1 and at most 143 credits. Money going up updates every 2
 * game ticks, money going down every 4. Each update is one soft tick sound
 * (rising and falling have their own); `onStep` is the hook card 701 hangs
 * the sounds on.
 *
 * The roll runs on game ticks, so it pauses with the game and speeds up
 * with the game speed, as the original's did.
 */

export const CREDITS_ROLL = {
  /** Each update moves this fraction of the gap (1 / divisor). */
  divisor: 8,
  minStep: 1,
  maxStep: 143,
  /** Ticks between updates while rising and while falling. */
  riseEveryTicks: 2,
  fallEveryTicks: 4,
} as const;

/** The signed amount one update moves from `shown` toward `target`. */
export function rollStep(shown: number, target: number): number {
  const gap = target - shown;
  if (gap === 0) return 0;
  const size = Math.max(CREDITS_ROLL.minStep, Math.min(CREDITS_ROLL.maxStep, Math.floor(Math.abs(gap) / CREDITS_ROLL.divisor)));
  return gap > 0 ? Math.min(size, gap) : -Math.min(size, -gap);
}

export class CreditsRoll {
  /** The amount on the readout. */
  shown: number;
  /** Ticks since the last update. */
  private since = 0;
  /** Called on every update with +1 (rising) or -1 (falling). */
  onStep: ((dir: 1 | -1) => void) | null = null;

  constructor(initial = 0) {
    this.shown = initial;
  }

  /** Jumps to an amount without rolling (a new game or a load). */
  snap(value: number): void {
    this.shown = value;
    this.since = 0;
  }

  /** One game tick toward `target`. Returns the change made this tick (0 when it waited). */
  tick(target: number): number {
    if (target === this.shown) {
      this.since = 0;
      return 0;
    }
    this.since++;
    const every = target > this.shown ? CREDITS_ROLL.riseEveryTicks : CREDITS_ROLL.fallEveryTicks;
    if (this.since < every) return 0;
    this.since = 0;
    const step = rollStep(this.shown, target);
    this.shown += step;
    this.onStep?.(step > 0 ? 1 : -1);
    return step;
  }
}

/**
 * LED glyph names for the readout: a dollar sign, then the amount right
 * aligned in `places` digit places with unlit (blank) places in front. A
 * negative amount (never expected) shows a minus.
 */
export function ledGlyphs(value: number, places: number): string[] {
  const digits = String(Math.abs(Math.trunc(value))).split('');
  if (value < 0) digits.unshift('minus');
  const pad = Math.max(0, places - digits.length);
  return ['dollar', ...Array.from({ length: pad }, () => 'blank'), ...digits];
}
