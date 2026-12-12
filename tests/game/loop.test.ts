import { describe, expect, it } from 'vitest';
import { DEFAULT_GAME_SPEED, GAME_SPEEDS, GameLoop, MAX_STEPS_PER_FRAME } from '../../src/game/loop';

describe('fixed-step loop', () => {
  it('runs 15 ticks per real second at normal speed whatever the display rate', () => {
    for (const hz of [30, 60, 144]) {
      let ticks = 0;
      const loop = new GameLoop(() => ticks++);
      for (let i = 0; i < hz * 4; i++) loop.advance(1000 / hz);
      expect(Math.abs(ticks - 60)).toBeLessThanOrEqual(1);
    }
  });

  it('returns a blend factor between the last two ticks', () => {
    const loop = new GameLoop(() => {});
    const r = loop.advance(1000 / 30); // half a tick at 15 per second
    expect(r.steps).toBe(0);
    expect(r.alpha).toBeCloseTo(0.5, 5);
    const r2 = loop.advance(1000 / 30);
    expect(r2.steps).toBe(1);
    expect(r2.alpha).toBeCloseTo(0, 5);
  });

  it('game speed changes ticks per real second only', () => {
    expect(GAME_SPEEDS[DEFAULT_GAME_SPEED]).toBe(15);
    let ticks = 0;
    const loop = new GameLoop(() => ticks++);
    loop.setGameSpeed(5); // 30 per second
    for (let i = 0; i < 120; i++) loop.advance(1000 / 60);
    expect(Math.abs(ticks - 60)).toBeLessThanOrEqual(1);
  });

  it('caps catch-up after a stall and does nothing while paused', () => {
    let ticks = 0;
    const loop = new GameLoop(() => ticks++);
    expect(loop.advance(10_000).steps).toBeLessThanOrEqual(MAX_STEPS_PER_FRAME);
    loop.paused = true;
    const before = ticks;
    loop.advance(1000);
    expect(ticks).toBe(before);
  });
});
