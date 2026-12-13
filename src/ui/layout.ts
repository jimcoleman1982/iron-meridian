/**
 * Sidebar layout and hit testing (card 406, research/06 sections 2.1 and
 * 3). Every position is a logical pixel of the 640 x 400 screen.
 *
 * `SIDEBAR_LAYOUT` repeats the layout the chrome art was drawn for
 * (assets/src/ui/chrome.ts, card 606). It is repeated rather than imported
 * so the game bundle never pulls in the art tools; a test checks the two
 * stay equal.
 */
import { EDGE_BAND_PX, type Dir } from '../render/camera';

export const SIDEBAR_LAYOUT = {
  x: 480,
  width: 160,
  tabHeight: 16,
  radar: { x: 480, y: 16, w: 160, h: 138, window: { x: 487, y: 20, w: 146, h: 130 } },
  panelTop: { x: 480, y: 154, w: 160, h: 26 },
  buttons: {
    repair: { x: 497, y: 156, w: 46, h: 22 },
    sell: { x: 545, y: 156, w: 46, h: 22 },
    map: { x: 593, y: 156, w: 46, h: 22 },
  },
  panelStrip: { x: 480, y: 180, w: 160, h: 192 },
  /** Build columns: left structures, right everything else; 4 slots of 64 x 48. */
  columns: [
    { x: 496, y: 180, w: 64, slotH: 48, slots: 4 },
    { x: 566, y: 180, w: 64, slotH: 48, slots: 4 },
  ],
  panelBottom: { x: 480, y: 372, w: 160, h: 28 },
  /** Up arrow then down arrow under each column. */
  arrows: [
    { up: { x: 496, y: 374 }, down: { x: 528, y: 374 } },
    { up: { x: 566, y: 374 }, down: { x: 598, y: 374 } },
  ],
  powerBar: { x: 480, y: 180, w: 16, h: 220, fill: { x: 484, w: 8 } },
} as const;

export const CAMEO_W = 64;
export const CAMEO_H = 48;
export const ARROW_W = 32;
export const ARROW_H = 24;
/** Visible slots per build column. */
export const STRIP_SLOTS = 4;
/** Logical screen size (the same numbers as render/view.ts). */
const SCREEN_W = 640;
const SCREEN_H = 400;

/** The credits tab over the sidebar and where its LED digits sit (dollar sign, then six digit places). */
export const CREDITS_TAB = { x: 480, y: 0, w: 160, h: 16 } as const;
export const CREDITS_LED = { x: 576, y: 3, places: 6, advance: 7, height: 9 } as const;

/**
 * The power bar's frame pieces and the fill well inside it: the frame's top
 * cap is 4 px and its bottom cap 4 px, so the fill runs from y 184 to 396.
 */
export const POWER_BAR = {
  x: 480,
  top: 180,
  bottom: 400,
  cap: 4,
  fillX: 484,
  fillW: 8,
  fillTop: 184,
  fillBottom: 396,
} as const;
export const POWER_FILL_HEIGHT = POWER_BAR.fillBottom - POWER_BAR.fillTop;

export type Column = 0 | 1;
export type SidebarButton = 'repair' | 'sell' | 'map';

/** What a point of the sidebar is. */
export type SidebarHit =
  | { kind: 'icon'; column: Column; slot: number }
  | { kind: 'arrow'; column: Column; dir: 'up' | 'down' }
  | { kind: 'button'; button: SidebarButton }
  | { kind: 'radar' }
  | { kind: 'tab' }
  | { kind: 'panel' };

const inside = (lx: number, ly: number, x: number, y: number, w: number, h: number): boolean => lx >= x && ly >= y && lx < x + w && ly < y + h;

/** True for a logical point over the sidebar (x 480 to 639, the whole height). */
export function inSidebar(lx: number, ly: number): boolean {
  return lx >= SIDEBAR_LAYOUT.x && lx < SCREEN_W && ly >= 0 && ly < SCREEN_H;
}

/** Where a pointer press belongs: the sidebar, the tactical view, or nowhere (off the canvas). */
export function routePointer(lx: number, ly: number): 'sidebar' | 'map' | 'none' {
  if (lx < 0 || ly < 0 || lx >= SCREEN_W || ly >= SCREEN_H) return 'none';
  return inSidebar(lx, ly) ? 'sidebar' : 'map';
}

/** The sidebar element under a logical point, or null when the point is not over the sidebar. */
export function sidebarHit(lx: number, ly: number): SidebarHit | null {
  if (!inSidebar(lx, ly)) return null;
  const L = SIDEBAR_LAYOUT;
  for (let c = 0; c < 2; c++) {
    const col = L.columns[c]!;
    if (inside(lx, ly, col.x, col.y, col.w, col.slotH * col.slots)) {
      return { kind: 'icon', column: c as Column, slot: Math.floor((ly - col.y) / col.slotH) };
    }
    const a = L.arrows[c]!;
    if (inside(lx, ly, a.up.x, a.up.y, ARROW_W, ARROW_H)) return { kind: 'arrow', column: c as Column, dir: 'up' };
    if (inside(lx, ly, a.down.x, a.down.y, ARROW_W, ARROW_H)) return { kind: 'arrow', column: c as Column, dir: 'down' };
  }
  for (const name of ['repair', 'sell', 'map'] as const) {
    const b = L.buttons[name];
    if (inside(lx, ly, b.x, b.y, b.w, b.h)) return { kind: 'button', button: name };
  }
  const w = L.radar.window;
  if (inside(lx, ly, w.x, w.y, w.w, w.h)) return { kind: 'radar' };
  if (ly < L.tabHeight) return { kind: 'tab' };
  return { kind: 'panel' };
}

/**
 * Edge scrolling with the cursor over the sidebar: only the screen's right
 * edge band scrolls there (right, or diagonally in its corners), so the top
 * and bottom rows over the credits and the scroll arrows never move the
 * map. Over the tactical view the edge direction is kept as it is.
 */
export function sidebarEdge(edge: Dir, lx: number, ly: number): Dir {
  if (!inSidebar(lx, ly) || lx >= SCREEN_W - EDGE_BAND_PX) return edge;
  return { dx: 0, dy: 0 };
}
