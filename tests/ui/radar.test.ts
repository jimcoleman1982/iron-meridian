import { describe, expect, it } from 'vitest';
import { CELL_PX } from '../../src/core/fixed';
import { resolveLeftClick } from '../../src/input/selection';
import { Camera, cameraBounds } from '../../src/render/camera';
import { blipColor } from '../../src/render/radar';
import { TACTICAL_HEIGHT, TACTICAL_WIDTH } from '../../src/render/view';
import { defaultRules } from '../../src/sim/rules/load';
import { spawnStructure } from '../../src/sim/systems/structures';
import { revealMap } from '../../src/sim/systems/vision';
import { stepWorld } from '../../src/sim/tick';
import { createWorld, type World } from '../../src/sim/world';
import {
  RADAR_LAND_COLORS,
  RADAR_ORE_COLOR,
  RADAR_SHROUD_COLOR,
  RADAR_WINDOW,
  RADAR_ZOOM_PX,
  radarBlips,
  radarCellColor,
  radarFitPx,
  radarGeometry,
  radarToWorld,
  radarViewBox,
  radarZoomAvailable,
} from '../../src/ui/radar';
import { SidebarModel } from '../../src/ui/sidebarModel';
import { cellAt, mapFromAscii } from '../helpers/mapFromAscii';

const rules = defaultRules();

function newWorld(w = 30, h = 30): World {
  const rows = Array.from({ length: h }, (_, y) => (y === 3 ? 'oo' + '.'.repeat(w - 2) : '.'.repeat(w)));
  const res = Array.from({ length: h }, (_, y) => (y === 3 ? 'oo' + '.'.repeat(w - 2) : '.'.repeat(w)));
  return createWorld({
    rules,
    map: mapFromAscii(rows.map((r) => r.replace(/o/g, '.')).join('\n'), { resources: res.join('\n') }),
    seed: 0x1996,
    players: [
      { faction: 'concord', credits: 5000 },
      { faction: 'directorate', credits: 5000, ai: true },
    ],
  });
}

function spawn(world: World, def: string, owner: number, x: number, y: number): number {
  world.enqueue({ tick: world.state.tick, player: owner, cmd: { t: 'spawn', def, owner, cell: cellAt(world.state.map, x, y), mission: 'sleep' } });
  stepWorld(world);
  return world.state.actors[world.state.actors.length - 1]!.id;
}

describe('radar panel states (card 501)', () => {
  it('emblem with no dome, map once a dome is powered, static when power drops', () => {
    const world = newWorld();
    const model = new SidebarModel(0);
    model.update(world.state, rules, 16);
    expect(model.radar).toBe('emblem');
    spawnStructure(world, 'power_plant', 0, cellAt(world.state.map, 2, 10));
    spawnStructure(world, 'radar', 0, cellAt(world.state.map, 6, 10));
    stepWorld(world);
    model.update(world.state, rules, 16);
    expect(model.radar).toBe('online');
    // More drain than one plant makes: the radar goes to static.
    spawnStructure(world, 'war_factory', 0, cellAt(world.state.map, 10, 10));
    spawnStructure(world, 'radar', 0, cellAt(world.state.map, 15, 10));
    stepWorld(world);
    model.update(world.state, rules, 16);
    expect(model.radar).toBe('static');
  });
});

describe('minimap geometry and clicks (card 501, research/06 section 2.3)', () => {
  it('fits the playable area at whole pixels per cell, centered in the window', () => {
    // The dev map's 30 x 30 playable area: 4 px per cell.
    const g = radarGeometry({ x: 1, y: 1, w: 30, h: 30 }, false, { x: 0, y: 0 });
    expect(g.ppc).toBe(4);
    expect(g.ox).toBe(RADAR_WINDOW.x + (RADAR_WINDOW.w - 120) / 2);
    expect(g.oy).toBe(RADAR_WINDOW.y + (RADAR_WINDOW.h - 120) / 2);
    expect(radarFitPx(96, 96)).toBe(1);
    expect(radarFitPx(64, 64)).toBe(2);
  });

  it('a click on the minimap centers the camera on that cell', () => {
    const bounds = { x: 1, y: 1, w: 30, h: 30 };
    const g = radarGeometry(bounds, false, { x: 0, y: 0 });
    const cam = new Camera(cameraBounds(bounds, TACTICAL_WIDTH, TACTICAL_HEIGHT), TACTICAL_WIDTH, TACTICAL_HEIGHT);
    // Cell (20, 18) on the radar: its pixels start at ox + (20 - 1) * 4.
    const lx = g.ox + (20 - bounds.x) * g.ppc + 1;
    const ly = g.oy + (18 - bounds.y) * g.ppc + 1;
    const at = radarToWorld(g, lx, ly)!;
    expect(Math.floor(at.x / CELL_PX)).toBe(20);
    expect(Math.floor(at.y / CELL_PX)).toBe(18);
    cam.centerOn(at.x, at.y);
    const cx = cam.x + TACTICAL_WIDTH / 2;
    const cy = cam.y + TACTICAL_HEIGHT / 2;
    expect(Math.abs(cx - at.x)).toBeLessThanOrEqual(1);
    // The view is clamped to the playable area vertically (400 px of 720), so it centers as far as it can.
    expect(cy).toBeLessThanOrEqual(at.y + 1);
    // Off the drawn map a click does nothing; a drag clamps to the edge.
    expect(radarToWorld(g, g.ox - 2, ly)).toBeNull();
    expect(radarToWorld(g, g.ox - 2, ly, true)!.x).toBeLessThan(2 * CELL_PX);
  });

  it('the view box matches the camera', () => {
    const g = radarGeometry({ x: 1, y: 1, w: 30, h: 30 }, false, { x: 0, y: 0 });
    const box = radarViewBox(g, 24, 24, TACTICAL_WIDTH, TACTICAL_HEIGHT);
    expect(box).toEqual({ x: g.ox, y: g.oy, w: (TACTICAL_WIDTH * 4) / CELL_PX, h: Math.round((TACTICAL_HEIGHT * 4) / CELL_PX) });
  });

  it('zoom is offered only below 3 px per cell, and then pans with the view inside the bounds', () => {
    expect(radarZoomAvailable({ x: 1, y: 1, w: 30, h: 30 })).toBe(false);
    const big = { x: 2, y: 2, w: 92, h: 92 };
    expect(radarZoomAvailable(big)).toBe(true);
    const fit = radarGeometry(big, false, { x: 0, y: 0 });
    expect(fit.ppc).toBe(1);
    const mid = radarGeometry(big, true, { x: 48 * CELL_PX, y: 48 * CELL_PX });
    expect(mid.ppc).toBe(RADAR_ZOOM_PX);
    expect(mid.cols).toBe(Math.floor(RADAR_WINDOW.w / RADAR_ZOOM_PX));
    expect(mid.x0).toBe(48 - (mid.cols >> 1));
    const corner = radarGeometry(big, true, { x: 0, y: 0 });
    expect([corner.x0, corner.y0]).toEqual([2, 2]);
    const far = radarGeometry(big, true, { x: 200 * CELL_PX, y: 200 * CELL_PX });
    expect(far.x0 + far.cols).toBe(big.x + big.w);
    // A click in the zoomed view still lands on the cell under it.
    const at = radarToWorld(mid, mid.ox + 5 * RADAR_ZOOM_PX + 1, mid.oy + 7 * RADAR_ZOOM_PX + 1)!;
    expect([Math.floor(at.x / CELL_PX), Math.floor(at.y / CELL_PX)]).toEqual([mid.x0 + 5, mid.y0 + 7]);
  });
});

describe('minimap content (card 501)', () => {
  it('shows black under shroud and flat terrain colors once revealed', () => {
    const world = newWorld();
    const ore = cellAt(world.state.map, 0, 3);
    const clear = cellAt(world.state.map, 4, 4);
    expect(radarCellColor(world.state, 0, clear)).toBe(RADAR_SHROUD_COLOR);
    spawn(world, 'rifle_infantry', 0, 3, 4);
    expect(radarCellColor(world.state, 0, clear)).toBe(RADAR_LAND_COLORS[0]);
    expect(radarCellColor(world.state, 0, ore)).toBe(RADAR_ORE_COLOR);
    // Player 1 has seen nothing.
    expect(radarCellColor(world.state, 1, clear)).toBe(RADAR_SHROUD_COLOR);
  });

  it('blips own units and structures, and enemies only where visible', () => {
    const world = newWorld();
    spawn(world, 'light_tank', 0, 5, 5);
    spawn(world, 'light_tank', 1, 25, 25);
    spawnStructure(world, 'power_plant', 0, cellAt(world.state.map, 2, 10));
    stepWorld(world);
    let blips = radarBlips(world.state, 0);
    // A 2 x 2 plant fills four cells, the tank one; the enemy tank is in the shroud.
    expect(blips.filter((b) => b.owner === 0)).toHaveLength(5);
    expect(blips.filter((b) => b.owner === 1)).toHaveLength(0);
    revealMap(world, 0);
    blips = radarBlips(world.state, 0);
    expect(blips.filter((b) => b.owner === 1)).toEqual([{ cell: cellAt(world.state.map, 25, 25), owner: 1 }]);
    // Structures come first, so units draw over them.
    expect(blips[0]!.cell).toBe(cellAt(world.state.map, 2, 10));
  });

  it('uses each faction house color', () => {
    expect(blipColor('concord')).not.toBe(blipColor('directorate'));
    expect(blipColor('nobody')).toBeGreaterThan(0);
  });
});

describe('picking under the shroud (card 501)', () => {
  it('a click on an enemy in the shroud moves the selection instead of attacking it', () => {
    const world = newWorld();
    const tank = spawn(world, 'light_tank', 0, 3, 3);
    const enemy = spawn(world, 'light_tank', 1, 20, 20);
    const wx = 20 * CELL_PX + CELL_PX / 2;
    const wy = 20 * CELL_PX + CELL_PX / 2;
    const hidden = resolveLeftClick(world.state, 0, [tank], wx, wy);
    expect(hidden).toEqual({ kind: 'order', cmd: { t: 'moveGroup', ids: [tank], cell: cellAt(world.state.map, 20, 20) } });
    revealMap(world, 0);
    expect(resolveLeftClick(world.state, 0, [tank], wx, wy)).toEqual({ kind: 'order', cmd: { t: 'attack', ids: [tank], target: enemy } });
    // Never selectable: a click with nothing selected on the enemy selects nothing.
    expect(resolveLeftClick(world.state, 0, [], wx, wy)).toEqual({ kind: 'none' });
  });
});
