/**
 * Tactical camera in logical pixels (render side, so floats are fine here;
 * the drawn position is always snapped to whole pixels).
 *
 * Edge scroll follows the 1996 behavior described in research/06 section 10,
 * with the speed bands read from the GPL ScrollClass for understanding:
 * a nine-step rate table, an inertia counter that ramps one step per 60 Hz
 * system tick while the cursor sits on an edge (and decays the same way when
 * it leaves), a floor set by the Scroll Rate option (default 3), and a held
 * right button that slows the scroll. The table values below are the hi-res
 * figures in leptons per game frame; a game frame is one sim tick at 15 per
 * second. We convert them to logical pixels per millisecond so the speed is
 * the same at any display rate.
 */
import { CELL_PX, LEPTONS_PER_CELL } from '../core/fixed';

/** Edge scroll distance in leptons per game frame, fastest first (index 0..8). */
export const EDGE_RATE_LEPTONS = [448, 384, 320, 256, 192, 128, 64, 32, 16] as const;
/** Slowest rate index, where inertia 0 starts. */
export const RATE_SLOWEST = EDGE_RATE_LEPTONS.length - 1;
/** Scroll Rate option default in the original options. */
export const DEFAULT_SCROLL_RATE = 3;
/** Inertia steps once per 60 Hz system tick. */
export const INERTIA_STEP_MS = 1000 / 60;
/** Game frames per second the rate table assumes (normal game speed). */
export const GAME_FRAMES_PER_SECOND = 15;
/** Fastest index a held right button allows. */
export const RIGHT_BUTTON_FASTEST = 4;
/** Logical pixels from the screen edge that count as the edge (ours: a 2 px band, research/06 section 11). */
export const EDGE_BAND_PX = 2;
/** Inside this many pixels of a corner an edge scroll goes diagonal; elsewhere it stays cardinal. */
export const EDGE_CORNER_PX = 32;
/** Longest frame step the camera will integrate, so a background tab does not jump the view. */
const MAX_STEP_MS = 100;

/** Rate table index for the current inertia, option and right button state. */
export function rateIndex(inertia: number, scrollRate: number, rightHeld: boolean): number {
  const fastest = Math.max(0, Math.min(RATE_SLOWEST, scrollRate + 1));
  let index = Math.max(fastest, RATE_SLOWEST - inertia);
  if (rightHeld) index = Math.max(RIGHT_BUTTON_FASTEST, Math.min(RATE_SLOWEST, index + 1));
  return Math.min(RATE_SLOWEST, index);
}

/** Logical pixels per millisecond for a rate table index. */
export function ratePxPerMs(index: number): number {
  const leptons = EDGE_RATE_LEPTONS[Math.max(0, Math.min(RATE_SLOWEST, index))] ?? 0;
  return ((leptons * CELL_PX) / LEPTONS_PER_CELL) * (GAME_FRAMES_PER_SECOND / 1000);
}

export interface Dir {
  dx: -1 | 0 | 1;
  dy: -1 | 0 | 1;
}

/**
 * Edge scroll direction for a cursor at logical (mx, my). Corners give
 * diagonals; the rest of each edge stays cardinal.
 */
export function edgeDirection(mx: number, my: number, screenW: number, screenH: number): Dir {
  const left = mx < EDGE_BAND_PX;
  const right = mx >= screenW - EDGE_BAND_PX;
  const top = my < EDGE_BAND_PX;
  const bottom = my >= screenH - EDGE_BAND_PX;
  const nearLeft = mx < EDGE_CORNER_PX;
  const nearRight = mx >= screenW - EDGE_CORNER_PX;
  const nearTop = my < EDGE_CORNER_PX;
  const nearBottom = my >= screenH - EDGE_CORNER_PX;
  let dx: -1 | 0 | 1 = 0;
  let dy: -1 | 0 | 1 = 0;
  if (top || bottom) {
    dy = top ? -1 : 1;
    if (nearLeft) dx = -1;
    else if (nearRight) dx = 1;
  }
  if (left || right) {
    dx = left ? -1 : 1;
    if (nearTop) dy = -1;
    else if (nearBottom) dy = 1;
  }
  return { dx, dy };
}

export interface CameraBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/**
 * Where the camera's top-left may go so the view stays inside the playable
 * area (cells). If the area is smaller than the view on an axis, the camera
 * centers it on that axis.
 */
export function cameraBounds(
  area: { x: number; y: number; w: number; h: number },
  viewW: number,
  viewH: number,
): CameraBounds {
  const axis = (start: number, cells: number, view: number): [number, number] => {
    const lo = start * CELL_PX;
    const span = cells * CELL_PX;
    if (span <= view) {
      const c = Math.round(lo - (view - span) / 2);
      return [c, c];
    }
    return [lo, lo + span - view];
  };
  const [minX, maxX] = axis(area.x, area.w, viewW);
  const [minY, maxY] = axis(area.y, area.h, viewH);
  return { minX, minY, maxX, maxY };
}

export function clampCamera(x: number, y: number, b: CameraBounds): { x: number; y: number } {
  return { x: Math.min(b.maxX, Math.max(b.minX, x)), y: Math.min(b.maxY, Math.max(b.minY, y)) };
}

export interface ScrollInput {
  /** Edge the cursor is on, or 0,0. */
  edge: Dir;
  /** Arrow keys held, or 0,0. */
  keys: Dir;
  rightHeld: boolean;
}

/** About 1 / sqrt(2): a diagonal scroll covers the same distance as a straight one. */
const DIAGONAL = 0.7071;

export class Camera {
  /** Top-left of the view in world logical pixels, unsnapped. */
  private fx = 0;
  private fy = 0;
  private inertia = 0;
  private inertiaClock = 0;
  scrollRate = DEFAULT_SCROLL_RATE;

  constructor(
    private bounds: CameraBounds,
    readonly viewW: number,
    readonly viewH: number,
  ) {
    this.moveTo(bounds.minX, bounds.minY);
  }

  /** Drawn position, whole pixels. */
  get x(): number {
    return Math.round(this.fx);
  }

  get y(): number {
    return Math.round(this.fy);
  }

  get currentInertia(): number {
    return this.inertia;
  }

  setBounds(bounds: CameraBounds): void {
    this.bounds = bounds;
    this.moveTo(this.fx, this.fy);
  }

  moveTo(x: number, y: number): void {
    const c = clampCamera(x, y, this.bounds);
    this.fx = c.x;
    this.fy = c.y;
  }

  /** Centers the view on a world pixel. */
  centerOn(px: number, py: number): void {
    this.moveTo(px - this.viewW / 2, py - this.viewH / 2);
  }

  /** True when the camera can still move in a direction (false gives the no-scroll cursor later). */
  canScroll(dir: Dir): boolean {
    const b = this.bounds;
    return (
      (dir.dx < 0 && this.fx > b.minX) ||
      (dir.dx > 0 && this.fx < b.maxX) ||
      (dir.dy < 0 && this.fy > b.minY) ||
      (dir.dy > 0 && this.fy < b.maxY)
    );
  }

  /** Advances the scroll by one display frame of `dtMs` milliseconds. */
  update(dtMs: number, input: ScrollInput): void {
    const dt = Math.max(0, Math.min(MAX_STEP_MS, dtMs));
    const edgeActive = input.edge.dx !== 0 || input.edge.dy !== 0;
    this.inertiaClock += dt;
    while (this.inertiaClock >= INERTIA_STEP_MS) {
      this.inertiaClock -= INERTIA_STEP_MS;
      this.inertia = edgeActive ? Math.min(RATE_SLOWEST, this.inertia + 1) : Math.max(0, this.inertia - 1);
    }
    let dir: Dir = { dx: 0, dy: 0 };
    let speed = 0;
    if (edgeActive) {
      dir = input.edge;
      speed = ratePxPerMs(rateIndex(this.inertia, this.scrollRate, input.rightHeld));
    } else if (input.keys.dx !== 0 || input.keys.dy !== 0) {
      // Arrow keys (our addition) scroll at the top speed the option allows.
      dir = input.keys;
      speed = ratePxPerMs(rateIndex(RATE_SLOWEST, this.scrollRate, false));
    }
    if (speed === 0) return;
    const step = speed * dt * (dir.dx !== 0 && dir.dy !== 0 ? DIAGONAL : 1);
    this.moveTo(this.fx + dir.dx * step, this.fy + dir.dy * step);
  }
}
