/**
 * The power bar (card 406, research/06 section 2.4). The filled column is
 * power produced; the marker is power drained. Both use the same
 * non-linear scale: each 100 units fills a fifth of the height still empty
 * (the last partial 100 fills its share of that fifth in proportion), so
 * the bar creeps toward the top and never fills.
 *
 * Colors: green while output meets drain, yellow when drain is above
 * output, red when drain is more than twice the output. The bar flashes
 * red for a second when the low power alert fires. Fill and marker spring
 * toward a new value with a small bounce rather than snapping.
 */
import { POWER_FILL_HEIGHT } from './layout';

/** Power units per step of the scale. */
export const POWER_STEP_UNITS = 100;
/** Each step fills 1 / this of the height still empty. */
export const POWER_STEP_DIVISOR = 5;
/** How long the bar shows red after a low power alert. */
export const LOW_POWER_FLASH_MS = 1000;

export type PowerColor = 'green' | 'yellow' | 'red';

/** Pixels of bar for a power value (whole pixels, never the full height). */
export function powerBarHeight(value: number, maxH = POWER_FILL_HEIGHT): number {
  if (!(value > 0)) return 0;
  let empty = maxH;
  let filled = 0;
  let left = Math.trunc(value);
  while (left >= POWER_STEP_UNITS) {
    const part = Math.floor(empty / POWER_STEP_DIVISOR);
    if (part === 0) return filled;
    filled += part;
    empty -= part;
    left -= POWER_STEP_UNITS;
  }
  return filled + Math.floor((Math.floor(empty / POWER_STEP_DIVISOR) * left) / POWER_STEP_UNITS);
}

/** Bar color for an output and a drain. */
export function powerColor(output: number, drain: number): PowerColor {
  if (output >= drain) return 'green';
  if (drain > output * 2) return 'red';
  return 'yellow';
}

/** Spring constants for the bounce, per 1/60 s substep. */
const PULL = 0.3;
const DAMP = 0.55;
const SUBSTEP_MS = 1000 / 60;

/** One animated level (the fill or the marker), in pixels. */
export class SpringLevel {
  private pos: number;
  private vel = 0;
  private acc = 0;

  constructor(
    private target = 0,
    start = target,
  ) {
    this.pos = start;
  }

  set(target: number): void {
    this.target = target;
  }

  /** Jumps to the target (a new game or a load). */
  snap(): void {
    this.pos = this.target;
    this.vel = 0;
  }

  /** The level to draw, in whole pixels. */
  get value(): number {
    return Math.round(this.pos);
  }

  get settled(): boolean {
    return this.pos === this.target && this.vel === 0;
  }

  /** Advances by real milliseconds in fixed substeps. */
  update(dtMs: number): void {
    this.acc += Math.max(0, Math.min(250, dtMs));
    while (this.acc >= SUBSTEP_MS) {
      this.acc -= SUBSTEP_MS;
      this.vel = (this.vel + (this.target - this.pos) * PULL) * DAMP;
      this.pos += this.vel;
      if (Math.abs(this.target - this.pos) < 0.5 && Math.abs(this.vel) < 0.5) {
        this.pos = this.target;
        this.vel = 0;
      }
    }
  }
}
