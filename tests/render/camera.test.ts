import { describe, expect, it } from 'vitest';
import {
  Camera,
  DEFAULT_SCROLL_RATE,
  EDGE_RATE_LEPTONS,
  INERTIA_STEP_MS,
  cameraBounds,
  clampCamera,
  edgeDirection,
  rateIndex,
  ratePxPerMs,
} from '../../src/render/camera';
import { fitScreen, radarCellPx } from '../../src/render/view';

const NONE = { dx: 0, dy: 0 } as const;

describe('camera clamp', () => {
  it('keeps the view inside the playable bounds', () => {
    // dev-flat: bounds 1,1 30x30 cells, view 480x400.
    const b = cameraBounds({ x: 1, y: 1, w: 30, h: 30 }, 480, 400);
    expect(b).toEqual({ minX: 24, minY: 24, maxX: 24 + 720 - 480, maxY: 24 + 720 - 400 });
    expect(clampCamera(-50, 9999, b)).toEqual({ x: 24, y: 344 });
    expect(clampCamera(100, 100, b)).toEqual({ x: 100, y: 100 });
  });

  it('centers an axis when the area is smaller than the view', () => {
    const b = cameraBounds({ x: 0, y: 0, w: 10, h: 40 }, 480, 400);
    expect(b.minX).toBe(b.maxX);
    expect(b.minX).toBe(-120);
    expect([b.minY, b.maxY]).toEqual([0, 960 - 400]);
  });

  it('never leaves the bounds however long it scrolls, and snaps to whole pixels', () => {
    const b = cameraBounds({ x: 1, y: 1, w: 126, h: 126 }, 480, 400);
    const cam = new Camera(b, 480, 400);
    for (let i = 0; i < 2000; i++) cam.update(16.7, { edge: { dx: 1, dy: 1 }, keys: NONE, rightHeld: false });
    expect([cam.x, cam.y]).toEqual([b.maxX, b.maxY]);
    for (let i = 0; i < 2000; i++) cam.update(16.7, { edge: NONE, keys: { dx: -1, dy: -1 }, rightHeld: false });
    expect([cam.x, cam.y]).toEqual([b.minX, b.minY]);
    cam.update(7.3, { edge: NONE, keys: { dx: 1, dy: 0 }, rightHeld: false });
    expect(Number.isInteger(cam.x)).toBe(true);
  });
});

describe('edge scroll speed bands', () => {
  it('ramps inertia from the slowest rate to the option floor', () => {
    expect(rateIndex(0, DEFAULT_SCROLL_RATE, false)).toBe(8);
    expect(rateIndex(2, DEFAULT_SCROLL_RATE, false)).toBe(6);
    expect(rateIndex(8, DEFAULT_SCROLL_RATE, false)).toBe(4);
    expect(rateIndex(8, 0, false)).toBe(1);
    // A held right button slows by one step and never goes faster than index 4.
    expect(rateIndex(8, 0, true)).toBe(4);
    expect(rateIndex(0, 3, true)).toBe(8);
  });

  it('converts the table to logical pixels at 15 game frames per second', () => {
    expect(EDGE_RATE_LEPTONS[4]).toBe(192);
    // 192 leptons = 18 px per game frame = 270 px per second.
    expect(ratePxPerMs(4) * 1000).toBeCloseTo(270, 6);
    // At 60 fps that is 4.5 px per display frame.
    expect(ratePxPerMs(4) * (1000 / 60)).toBeCloseTo(4.5, 6);
  });

  it('starts slow and reaches full speed after a few 60 Hz steps', () => {
    const b = cameraBounds({ x: 0, y: 0, w: 128, h: 128 }, 480, 400);
    const cam = new Camera(b, 480, 400);
    const edge = { edge: { dx: 1, dy: 0 } as const, keys: NONE, rightHeld: false };
    for (let i = 0; i < 10; i++) cam.update(INERTIA_STEP_MS, edge);
    expect(cam.currentInertia).toBe(8);
    const before = cam.x;
    for (let i = 0; i < 60; i++) cam.update(1000 / 60, edge);
    expect(cam.x - before).toBe(270);
    for (let i = 0; i < 20; i++) cam.update(INERTIA_STEP_MS, { edge: NONE, keys: NONE, rightHeld: false });
    expect(cam.currentInertia).toBe(0);
  });

  it('reads edges as cardinal mid-edge and diagonal near corners', () => {
    expect(edgeDirection(300, 0, 640, 400)).toEqual({ dx: 0, dy: -1 });
    expect(edgeDirection(639, 200, 640, 400)).toEqual({ dx: 1, dy: 0 });
    expect(edgeDirection(0, 399, 640, 400)).toEqual({ dx: -1, dy: 1 });
    expect(edgeDirection(10, 0, 640, 400)).toEqual({ dx: -1, dy: -1 });
    expect(edgeDirection(639, 390, 640, 400)).toEqual({ dx: 1, dy: 1 });
    expect(edgeDirection(300, 200, 640, 400)).toEqual({ dx: 0, dy: 0 });
  });
});

describe('screen fit', () => {
  it('picks the largest whole scale that fits, letterboxed', () => {
    expect(fitScreen(1920, 1080).scale).toBe(2);
    expect(fitScreen(1920, 1200).scale).toBe(3);
    expect(fitScreen(500, 300).scale).toBe(1);
    const retina = fitScreen(1440, 900, 2);
    expect(retina.scale).toBe(4);
    expect([retina.cssWidth, retina.cssHeight]).toEqual([1280, 800]);
  });

  it('sizes the radar like the original fit rule', () => {
    expect(radarCellPx(30, 30)).toBe(4);
    expect(radarCellPx(126, 126)).toBe(1);
    expect(radarCellPx(64, 64)).toBe(2);
  });
});
