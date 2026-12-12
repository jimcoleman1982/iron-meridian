import { describe, expect, it } from 'vitest';
import { deathEffect, fireballRadius, infantryFlashColor } from '../../src/render/effectsLayer';
import { DEATH } from '../../src/sim/systems/death';

describe('placeholder death effects (card 304)', () => {
  it('a vehicle fireball grows, then cools and fades', () => {
    const early = deathEffect(DEATH.explosion, 0.05)[0]!;
    const peak = deathEffect(DEATH.explosion, 0.4)[0]!;
    const late = deathEffect(DEATH.explosion, 0.95)[0]!;
    expect(early.radius).toBeLessThan(peak.radius);
    expect(peak.radius).toBe(fireballRadius(DEATH.explosion));
    expect(late.alpha).toBeLessThan(peak.alpha);
    expect(fireballRadius(DEATH.bigExplosion)).toBeGreaterThan(fireballRadius(DEATH.explosion));
    expect(fireballRadius(DEATH.collapse)).toBeGreaterThan(fireballRadius(DEATH.bigExplosion));
  });

  it('an infantry death flashes in its kind color, then leaves a fading mark', () => {
    expect(deathEffect(DEATH.fire, 0.1)[0]!.color).toBe(infantryFlashColor(DEATH.fire));
    expect(infantryFlashColor(DEATH.fire)).not.toBe(infantryFlashColor(DEATH.electro));
    const mark = deathEffect(DEATH.shot, 0.6)[0]!;
    expect(mark.radius).toBe(2);
    expect(deathEffect(DEATH.shot, 1)[0]!.alpha).toBe(0);
  });
});
