/**
 * The radar minimap's rules (card 501, research/06 section 2.3), with no
 * drawing: which cells the window shows at what scale, where a click on it
 * sends the camera, the flat color of each cell, and the blips for units
 * and structures. src/render/radar.ts draws from these.
 *
 * - Fit: pixels per cell is floor(min(146 / bounds width, 130 / bounds
 *   height)), at least 1, and the whole playable area is centered in the
 *   window.
 * - Zoom (the Map button): RADAR_ZOOM_PX pixels per cell, and the window
 *   pans with the tactical view, clamped to the playable area. Zoom is
 *   offered only when the fit scale is below that (the original disables
 *   it when the fit is already 3).
 * - Only revealed cells show terrain; shroud is black. Own and allied
 *   units and structures show in their owner's color, enemies only where
 *   the local player can see them. A unit is one cell; a structure fills
 *   its solid footprint cells, so it reads as a larger dot.
 */
import { CELL_PX } from '../core/fixed';
import type { PlayerId } from '../core/ids';
import { OVERLAY } from '../sim/map/cells';
import { RES, type MapBounds } from '../sim/map/types';
import { actorVisibleTo, isRevealed } from '../sim/map/visibility';
import type { WorldState } from '../sim/types';
import { SIDEBAR_LAYOUT } from './layout';

/** The radar window's inner map area in logical pixels (research/06 section 2.1). */
export const RADAR_WINDOW = SIDEBAR_LAYOUT.radar.window;
/** Pixels per cell in the zoomed view. */
export const RADAR_ZOOM_PX = 3;
/** Display frames between redraws of the unit blips: movement shows at a capped rate, not every frame. */
export const RADAR_BLIP_FRAMES = 4;

/**
 * Flat radar colors per land code (clear, rough, road, ore land, beach,
 * water, rock, wall, river, ford, bridge), ours.
 */
export const RADAR_LAND_COLORS: readonly number[] = [0x3c6428, 0x5a5a34, 0x84745a, 0x4e6428, 0xb8a46c, 0x1c3c70, 0x504a44, 0x8c8c84, 0x28508c, 0x5c80a4, 0x74583c];
/** Ore and gems on the radar. */
export const RADAR_ORE_COLOR = 0xd0a030;
export const RADAR_GEM_COLOR = 0x70d0f0;
/** A tree, mine or other map object, and a wall. */
export const RADAR_OBJECT_COLOR = 0x24401c;
export const RADAR_WALL_COLOR = 0xb0b0a8;
/** Shroud. */
export const RADAR_SHROUD_COLOR = 0x000000;

/** Fit scale of a playable area: whole pixels per cell, at least 1. */
export function radarFitPx(boundsW: number, boundsH: number): number {
  return Math.max(1, Math.floor(Math.min(RADAR_WINDOW.w / boundsW, RADAR_WINDOW.h / boundsH)));
}

/** True when the Map button's zoom shows more than the fit does. */
export function radarZoomAvailable(bounds: MapBounds): boolean {
  return radarFitPx(bounds.w, bounds.h) < RADAR_ZOOM_PX;
}

/**
 * What the window shows: `ppc` pixels per cell, map cells from (x0, y0),
 * `cols` by `rows` of them, the first drawn at screen (ox, oy).
 */
export interface RadarGeometry {
  ppc: number;
  x0: number;
  y0: number;
  cols: number;
  rows: number;
  ox: number;
  oy: number;
}

/**
 * The window's geometry. `view` is the tactical view's center in world
 * pixels, used by the zoomed view to pan; ignored when fitting.
 */
export function radarGeometry(bounds: MapBounds, zoom: boolean, view: { x: number; y: number }): RadarGeometry {
  const win = RADAR_WINDOW;
  if (!zoom || !radarZoomAvailable(bounds)) {
    const ppc = radarFitPx(bounds.w, bounds.h);
    return {
      ppc,
      x0: bounds.x,
      y0: bounds.y,
      cols: bounds.w,
      rows: bounds.h,
      ox: win.x + Math.floor((win.w - bounds.w * ppc) / 2),
      oy: win.y + Math.floor((win.h - bounds.h * ppc) / 2),
    };
  }
  const ppc = RADAR_ZOOM_PX;
  const cols = Math.min(bounds.w, Math.floor(win.w / ppc));
  const rows = Math.min(bounds.h, Math.floor(win.h / ppc));
  const cx = Math.floor(view.x / CELL_PX);
  const cy = Math.floor(view.y / CELL_PX);
  const x0 = Math.max(bounds.x, Math.min(bounds.x + bounds.w - cols, cx - (cols >> 1)));
  const y0 = Math.max(bounds.y, Math.min(bounds.y + bounds.h - rows, cy - (rows >> 1)));
  return { ppc, x0, y0, cols, rows, ox: win.x + Math.floor((win.w - cols * ppc) / 2), oy: win.y + Math.floor((win.h - rows * ppc) / 2) };
}

/**
 * The world pixel a click or drag at a logical point on the radar centers
 * the camera on, or null when the point is outside the drawn map. A drag
 * that runs off the map clamps to its edge when `clamp` is set.
 */
export function radarToWorld(g: RadarGeometry, lx: number, ly: number, clamp = false): { x: number; y: number } | null {
  let px = lx - g.ox;
  let py = ly - g.oy;
  const w = g.cols * g.ppc;
  const h = g.rows * g.ppc;
  if (px < 0 || py < 0 || px >= w || py >= h) {
    if (!clamp) return null;
    px = Math.max(0, Math.min(w - 1, px));
    py = Math.max(0, Math.min(h - 1, py));
  }
  // The center of the radar pixel's cell, to sub-cell precision when a cell spans several pixels.
  return { x: g.x0 * CELL_PX + ((px + 0.5) * CELL_PX) / g.ppc, y: g.y0 * CELL_PX + ((py + 0.5) * CELL_PX) / g.ppc };
}

/** The white view box on the radar for a camera's top-left (world pixels) and view size, in logical pixels. */
export function radarViewBox(g: RadarGeometry, camX: number, camY: number, viewW: number, viewH: number): { x: number; y: number; w: number; h: number } {
  return {
    x: g.ox + Math.round(((camX - g.x0 * CELL_PX) * g.ppc) / CELL_PX),
    y: g.oy + Math.round(((camY - g.y0 * CELL_PX) * g.ppc) / CELL_PX),
    w: Math.round((viewW * g.ppc) / CELL_PX),
    h: Math.round((viewH * g.ppc) / CELL_PX),
  };
}

/** The flat color of one map cell for a player: black under shroud, else its overlay, object or land. */
export function radarCellColor(state: WorldState, player: PlayerId, cell: number): number {
  if (!isRevealed(state, player, cell)) return RADAR_SHROUD_COLOR;
  const map = state.map;
  const overlay = state.overlay[cell] ?? OVERLAY.none;
  if (overlay === OVERLAY.wall) return RADAR_WALL_COLOR;
  const res = map.resType[cell] ?? RES.none;
  if (res === RES.ore) return RADAR_ORE_COLOR;
  if (res === RES.gems) return RADAR_GEM_COLOR;
  if ((map.objectAt[cell] ?? -1) >= 0) return RADAR_OBJECT_COLOR;
  return RADAR_LAND_COLORS[map.land[cell] ?? 0] ?? RADAR_LAND_COLORS[0]!;
}

/** One blip: a map cell drawn in an owner's color. */
export interface RadarBlip {
  cell: number;
  owner: PlayerId;
}

/**
 * Blips for the local player: every live unit and structure it may see
 * (its own, its allies', and enemies in visible cells). Structures first,
 * so a unit standing by one draws over it. Projectiles never show.
 */
export function radarBlips(state: WorldState, player: PlayerId, fog = false): RadarBlip[] {
  const out: RadarBlip[] = [];
  const units: RadarBlip[] = [];
  const map = state.map;
  for (const a of state.actors) {
    if (a.dead || a.projectile || !a.pos || !a.health) continue;
    if (!actorVisibleTo(state, player, a, fog)) continue;
    if (a.structure) {
      const ox = a.structure.origin % map.w;
      const oy = (a.structure.origin - ox) / map.w;
      for (let y = oy; y < oy + 3 && y < map.h; y++) {
        for (let x = ox; x < ox + 3 && x < map.w; x++) {
          const c = y * map.w + x;
          // An enemy structure shows only on the cells the player has revealed.
          if (state.buildingAt[c] === a.id && (a.owner === player || isRevealed(state, player, c) || state.players[player]?.alliedWith.includes(a.owner))) out.push({ cell: c, owner: a.owner });
        }
      }
    } else units.push({ cell: a.pos.cell, owner: a.owner });
  }
  return out.concat(units);
}
