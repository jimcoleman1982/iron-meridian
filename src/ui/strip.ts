/**
 * A build strip (card 406, research/06 section 2.2): one column of cameos,
 * four visible, scrolled by whole icons with its up and down arrows. The
 * scroll is animated: the strip slides 12 px per game frame (15 per
 * second), so one 48 px slot takes four frames; it never jumps. UI state
 * only.
 *
 * Which ids each column lists comes from `stripIds`: the left column the
 * structures, the right column every other category (infantry, vehicles,
 * aircraft, vessels), each in content order. A column lists what the
 * player can build now (`PlayerState.options`, kept by the production
 * system) plus whatever is in production, so an item being built never
 * leaves its column before it is done.
 */
import type { Rules } from '../sim/rules/load';
import type { PlayerState } from '../sim/types';
import { CAMEO_H, STRIP_SLOTS } from './layout';

/** Pixels the strip slides per game frame while scrolling. */
export const SCROLL_PX_PER_FRAME = 12;
/** Game frames per second the slide is counted in. */
export const SCROLL_FRAMES_PER_SECOND = 15;

/** Highest scroll (first visible icon index) for a column of `count` icons. */
export function maxScroll(count: number, slots = STRIP_SLOTS): number {
  return Math.max(0, count - slots);
}

/** A scroll position clamped to the column. */
export function clampScroll(scroll: number, count: number, slots = STRIP_SLOTS): number {
  return Math.max(0, Math.min(maxScroll(count, slots), Math.trunc(scroll)));
}

/**
 * Icons drawn for a strip scrolled to `offsetPx` (pixels from the top of
 * the column): every index whose 48 px slot overlaps the visible window,
 * with its y relative to the column's top. While the strip slides, five
 * icons can show at once; settled on a whole icon, exactly four (or fewer
 * at the end of a short column).
 */
export function visibleIcons(count: number, offsetPx: number, slots = STRIP_SLOTS, slotH = CAMEO_H): { index: number; y: number }[] {
  const out: { index: number; y: number }[] = [];
  const first = Math.max(0, Math.floor(offsetPx / slotH));
  const windowH = slots * slotH;
  for (let i = first; i < count; i++) {
    const y = i * slotH - offsetPx;
    if (y >= windowH) break;
    if (y + slotH > 0) out.push({ index: i, y });
  }
  return out;
}

export class Strip {
  /** Ids listed, top to bottom. */
  private list: string[] = [];
  /** Index of the first visible icon once the slide settles (a whole icon). */
  private target = 0;
  /** Drawn offset in pixels; slides toward target x 48. */
  private px = 0;

  constructor(
    readonly slots = STRIP_SLOTS,
    readonly slotH = CAMEO_H,
  ) {}

  get ids(): readonly string[] {
    return this.list;
  }

  /** The settled scroll in whole icons. */
  get scroll(): number {
    return this.target;
  }

  /** The drawn offset in pixels (between two whole icons while sliding). */
  get offsetPx(): number {
    return this.px;
  }

  /** Replaces the listed ids, keeping the scroll inside the new length. */
  setIds(ids: readonly string[]): void {
    if (ids.length === this.list.length && ids.every((id, i) => id === this.list[i])) return;
    this.list = [...ids];
    this.target = clampScroll(this.target, this.list.length, this.slots);
    const max = this.target * this.slotH;
    if (this.px > max) this.px = max;
  }

  canScroll(dir: 'up' | 'down'): boolean {
    return dir === 'up' ? this.target > 0 : this.target < maxScroll(this.list.length, this.slots);
  }

  /** Scrolls one whole icon up or down. False (and nothing changes) at the end of the column. */
  scrollBy(dir: 'up' | 'down'): boolean {
    if (!this.canScroll(dir)) return false;
    this.target += dir === 'up' ? -1 : 1;
    return true;
  }

  /** Advances the slide by real milliseconds. */
  animate(dtMs: number): void {
    const goal = this.target * this.slotH;
    if (this.px === goal) return;
    const step = Math.max(1, Math.round((SCROLL_PX_PER_FRAME * SCROLL_FRAMES_PER_SECOND * Math.max(0, dtMs)) / 1000));
    this.px = this.px < goal ? Math.min(goal, this.px + step) : Math.max(goal, this.px - step);
  }

  /** The id in a visible slot (0..3), counted from the settled scroll, or undefined for an empty slot. */
  idAtSlot(slot: number): string | undefined {
    if (slot < 0 || slot >= this.slots) return undefined;
    return this.list[this.target + slot];
  }

  /** Icons to draw now (see visibleIcons). */
  visible(): { index: number; id: string; y: number }[] {
    return visibleIcons(this.list.length, this.px, this.slots, this.slotH).map((v) => ({ ...v, id: this.list[v.index]! }));
  }
}

/**
 * The two columns' ids for a player: structures on the left, every unit
 * category on the right, each in content order; what the player can build
 * now plus anything in its production queues.
 */
export function stripIds(rules: Pick<Rules, 'structures' | 'units'>, p: Pick<PlayerState, 'options' | 'production'>): [string[], string[]] {
  const listed = new Set(p.options);
  for (const q of p.production) for (const item of q.items) listed.add(item.defId);
  const left = rules.structures.filter((d) => listed.has(d.id)).map((d) => d.id);
  const right = rules.units.filter((d) => listed.has(d.id)).map((d) => d.id);
  return [left, right];
}
