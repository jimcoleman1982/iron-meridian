/**
 * Placeholder death effects (card 304) until card 607 plays the atlas
 * animations: drawn in code from each dying actor's death kind and
 * progress, which the sim keeps in its `dying` component, so a loaded save
 * shows a death in progress exactly where it was. Render side only.
 *
 * - Vehicles and structures: an expanding, fading fireball (a filled
 *   circle in yellow, orange, then dark red), bigger for the big explosion
 *   class and for a collapsing building.
 * - Infantry: a short flash in the color of the death (white for shot,
 *   yellow for a blast, orange for fire, cyan for electro), then a small
 *   dark mark that fades out.
 * The actor layer stops drawing an actor's body the moment it dies (no
 * husks), so these are all that shows of it.
 */
import { Container, Graphics } from 'pixi.js';
import { CELL_PX } from '../core/fixed';
import type { ActorId } from '../core/ids';
import type { WorldState } from '../sim/types';
import { DEATH, isInfantryDeath } from '../sim/systems/death';

/** One placeholder shape: a filled circle. */
export interface EffectShape {
  readonly color: number;
  readonly radius: number;
  readonly alpha: number;
}

/** Infantry flash color by death kind. */
export function infantryFlashColor(kind: number): number {
  switch (kind) {
    case DEATH.fire:
      return 0xff7020;
    case DEATH.electro:
      return 0x60e0ff;
    case DEATH.blast:
    case DEATH.flung:
      return 0xffe060;
    case DEATH.crushed:
      return 0xa02020;
    default:
      return 0xffffff;
  }
}

/** Share of an infantry death spent flashing; the rest is the fading mark. */
const INFANTRY_FLASH_SHARE = 0.35;
const FIREBALL_COLORS: readonly number[] = [0xfff080, 0xffa030, 0xd04010, 0x602010];

/** Largest fireball radius in pixels per death kind. */
export function fireballRadius(kind: number): number {
  if (kind === DEATH.collapse) return CELL_PX;
  if (kind === DEATH.bigExplosion) return 16;
  return 11;
}

/**
 * The shapes for a death of `kind` at `progress` 0..1 (0 the moment of
 * death, 1 its end), drawn in order. Empty when nothing shows.
 */
export function deathEffect(kind: number, progress: number): EffectShape[] {
  const p = progress < 0 ? 0 : progress > 1 ? 1 : progress;
  if (isInfantryDeath(kind)) {
    if (p < INFANTRY_FLASH_SHARE) {
      const f = p / INFANTRY_FLASH_SHARE;
      return [{ color: infantryFlashColor(kind), radius: 2 + Math.round(3 * (1 - f)), alpha: 1 - f * 0.5 }];
    }
    const f = (p - INFANTRY_FLASH_SHARE) / (1 - INFANTRY_FLASH_SHARE);
    return [{ color: 0x302018, radius: 2, alpha: 0.8 * (1 - f) }];
  }
  const max = fireballRadius(kind);
  // Grows over the first 40%, then shrinks and fades as it cools.
  const grow = p < 0.4 ? p / 0.4 : 1;
  const cool = p < 0.4 ? 0 : (p - 0.4) / 0.6;
  const radius = Math.max(1, Math.round(max * (0.3 + 0.7 * grow) * (1 - 0.4 * cool)));
  const color = FIREBALL_COLORS[Math.min(FIREBALL_COLORS.length - 1, Math.floor(p * FIREBALL_COLORS.length))]!;
  const shapes: EffectShape[] = [{ color, radius, alpha: 1 - 0.7 * cool }];
  if (p < 0.5) shapes.push({ color: 0xfff8d0, radius: Math.max(1, Math.round(radius * 0.45)), alpha: 1 - p * 2 });
  return shapes;
}

/** Where and how far through its tick an actor is drawn: the actor layer's interpolation. */
export interface EffectsView {
  drawPosition(id: ActorId, x: number, y: number): { x: number; y: number };
  readonly blend: number;
}

export class EffectsLayer {
  readonly container = new Container();
  private readonly g = new Graphics();

  constructor(
    private readonly state: WorldState,
    private readonly view: EffectsView,
  ) {
    this.container.addChild(this.g);
  }

  /** Redraws every death in progress inside the view rectangle (world pixels). */
  update(viewX: number, viewY: number, viewW: number, viewH: number): void {
    const g = this.g;
    g.clear();
    const margin = CELL_PX * 2;
    for (const a of this.state.actors) {
      const d = a.dying;
      if (!d || !a.pos) continue;
      const at = this.view.drawPosition(a.id, a.pos.x, a.pos.y);
      if (at.x < viewX - margin || at.y < viewY - margin || at.x > viewX + viewW + margin || at.y > viewY + viewH + margin) continue;
      const progress = d.ticks > 0 ? (d.age + this.view.blend) / d.ticks : 1;
      for (const s of deathEffect(d.kind, progress)) {
        if (s.alpha <= 0) continue;
        g.circle(Math.round(at.x), Math.round(at.y), s.radius).fill({ color: s.color, alpha: s.alpha });
      }
    }
  }

  destroy(): void {
    this.container.destroy({ children: true });
  }
}
