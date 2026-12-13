/**
 * Screen layout in logical pixels (research/06 sections 1 and 2.1).
 *
 * The whole game draws into a 640 x 400 canvas: a 480 px tactical view on
 * the left and a 160 px sidebar on the right. The canvas is then scaled by a
 * whole number to fit the window, with black bars around it.
 */
import { CELL_PX } from '../core/fixed';

export const LOGICAL_WIDTH = 640;
export const LOGICAL_HEIGHT = 400;
export const SIDEBAR_WIDTH = 160;
export const SIDEBAR_X = LOGICAL_WIDTH - SIDEBAR_WIDTH;
/** Tactical view: 20 whole cells across, 16 and a bit down. */
export const TACTICAL_WIDTH = SIDEBAR_X;
export const TACTICAL_HEIGHT = LOGICAL_HEIGHT;
export { CELL_PX };

/**
 * Radar panel inside the sidebar (research/06 sections 2.1 and 2.3): the
 * chrome's radar frame, 160 x 138 at (480, 16), with the 146 x 130 map
 * window centered in it at (487, 20) (card 406, SIDEBAR_LAYOUT).
 */
export const RADAR = { x: 480, y: 16, w: 160, h: 138, innerW: 146, innerH: 130 } as const;

export interface ScreenFit {
  /** Device pixels per logical pixel, a whole number of at least 1. */
  scale: number;
  /** Canvas size in CSS pixels. */
  cssWidth: number;
  cssHeight: number;
}

/**
 * Largest whole-number scale that fits the window, counted in device pixels
 * so every logical pixel covers the same number of screen pixels even on
 * fractional pixel ratios.
 */
export function fitScreen(windowWidth: number, windowHeight: number, devicePixelRatio = 1): ScreenFit {
  const dpr = devicePixelRatio > 0 ? devicePixelRatio : 1;
  const sx = Math.floor((windowWidth * dpr) / LOGICAL_WIDTH);
  const sy = Math.floor((windowHeight * dpr) / LOGICAL_HEIGHT);
  const scale = Math.max(1, Math.min(sx, sy));
  return { scale, cssWidth: (LOGICAL_WIDTH * scale) / dpr, cssHeight: (LOGICAL_HEIGHT * scale) / dpr };
}

/** Radar pixels per map cell: fit the playable area in the inner radar box, at least 1. */
export function radarCellPx(boundsW: number, boundsH: number): number {
  return Math.max(1, Math.floor(Math.min(RADAR.innerW / boundsW, RADAR.innerH / boundsH)));
}
