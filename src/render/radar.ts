/**
 * The radar minimap in the sidebar window (card 501, research/06 section
 * 2.3), drawn from the rules in src/ui/radar.ts.
 *
 * One pixel per map cell lives in a small RGBA texture, scaled up by the
 * radar's pixels per cell and clipped to the window; the zoomed view moves
 * the same sprite under the clip. Two buffers: `base` holds the terrain
 * colors (black under shroud), `pixels` is what the texture shows, the
 * base with the unit and structure blips stamped on.
 *
 * Nothing is redrawn wholesale per frame. Cells change in the base only
 * when the renderer is told (`invalidateCells`: cellRevealed,
 * cellShrouded, resourceChanged), and the blips are restamped every
 * RADAR_BLIP_FRAMES display frames: last time's blip cells are put back
 * from the base, the new ones drawn, and the texture uploads once.
 */
import { BufferImageSource, Container, Graphics, Sprite, Texture } from 'pixi.js';
import type { PlayerId } from '../core/ids';
import type { GameMap } from '../sim/map/types';
import type { WorldState } from '../sim/types';
import { RADAR_BLIP_FRAMES, radarBlips, radarCellColor, radarGeometry, radarViewBox, radarZoomAvailable, type RadarGeometry } from '../ui/radar';
import { FACTION_RAMPS, PLAYER_RAMPS } from './houseColors';

/** Which step of a player's 16-color ramp the radar uses for its blips: a bright one. */
const BLIP_RAMP_STEP = 12;
const FALLBACK_BLIP = 0xe0e0e0;

/** A player's blip color from its faction's house ramp. */
export function blipColor(faction: string | undefined): number {
  const ramp = PLAYER_RAMPS[FACTION_RAMPS[faction ?? ''] ?? ''];
  const hex = ramp?.[BLIP_RAMP_STEP];
  return hex ? Number.parseInt(hex.slice(1), 16) : FALLBACK_BLIP;
}

export class RadarMap {
  readonly container = new Container();
  /** The map sprite and the view box, both clipped to the drawn map area. */
  private readonly inner = new Container();
  private readonly clip = new Graphics();
  private readonly viewBox = new Graphics();
  private map: GameMap | null = null;
  private sprite: Sprite | null = null;
  private source: BufferImageSource | null = null;
  private base = new Uint8Array(0);
  private pixels = new Uint8Array(0);
  private state: WorldState | null = null;
  private player: PlayerId = 0;
  private fog = false;
  private readonly dirty: number[] = [];
  private allDirty = true;
  private blipCells: number[] = [];
  private readonly blipColors: number[] = [];
  private frames = 0;
  /** Texture uploads so far (tests and the F3 readout). */
  uploads = 0;
  private geometry: RadarGeometry | null = null;

  constructor() {
    this.inner.mask = this.clip;
    this.inner.addChild(this.viewBox);
    this.container.addChild(this.clip, this.inner);
  }

  /** A new map: fresh buffers and texture, all cells to paint. */
  setMap(map: GameMap): void {
    this.sprite?.destroy();
    this.source?.destroy();
    this.map = map;
    this.base = new Uint8Array(map.w * map.h * 4);
    this.pixels = new Uint8Array(map.w * map.h * 4);
    const source = new BufferImageSource({ resource: this.pixels, width: map.w, height: map.h, format: 'rgba8unorm', scaleMode: 'nearest' });
    const sprite = new Sprite(new Texture({ source }));
    this.inner.addChildAt(sprite, 0);
    this.source = source;
    this.sprite = sprite;
    this.blipCells = [];
    this.allDirty = true;
  }

  /** The world and the local player whose shroud and units it shows. */
  attach(state: WorldState, player: PlayerId, fog = false): void {
    this.state = state;
    this.player = player;
    this.fog = fog;
    this.blipColors.length = 0;
    for (const p of state.players) this.blipColors[p.id] = blipColor(p.faction);
    this.blipCells = [];
    this.allDirty = true;
  }

  /** Cells whose terrain or shroud changed; painted on the next update. */
  invalidateCells(cells: readonly number[]): void {
    if (this.allDirty) return;
    for (const c of cells) this.dirty.push(c);
  }

  /** True when the Map button can zoom this map. */
  get zoomAvailable(): boolean {
    return this.map !== null && radarZoomAvailable(this.map.bounds);
  }

  /** The window's geometry as of the last update (for clicks), or null before the first. */
  get currentGeometry(): RadarGeometry | null {
    return this.geometry;
  }

  private write(buf: Uint8Array, cell: number, rgb: number): void {
    const i = cell * 4;
    buf[i] = (rgb >> 16) & 0xff;
    buf[i + 1] = (rgb >> 8) & 0xff;
    buf[i + 2] = rgb & 0xff;
    buf[i + 3] = 255;
  }

  private copyBase(cell: number): void {
    const i = cell * 4;
    this.pixels[i] = this.base[i]!;
    this.pixels[i + 1] = this.base[i + 1]!;
    this.pixels[i + 2] = this.base[i + 2]!;
    this.pixels[i + 3] = this.base[i + 3]!;
  }

  /**
   * Per display frame: paints changed cells, restamps blips every few
   * frames, places the map for fit or zoom, and draws the view box.
   * `view` is the camera's top-left and the view size in world pixels.
   */
  update(view: { x: number; y: number; w: number; h: number }, zoom: boolean, shown: boolean): void {
    this.container.visible = shown;
    const map = this.map;
    const state = this.state;
    const source = this.source;
    if (!map || !state || !source || !this.sprite) return;
    this.frames++;
    let changed = false;
    if (this.allDirty) {
      const n = map.w * map.h;
      for (let c = 0; c < n; c++) this.write(this.base, c, radarCellColor(state, this.player, c));
      this.pixels.set(this.base);
      this.blipCells = [];
      this.dirty.length = 0;
      this.allDirty = false;
      changed = true;
    } else if (this.dirty.length > 0) {
      for (const c of this.dirty) {
        this.write(this.base, c, radarCellColor(state, this.player, c));
        this.copyBase(c);
      }
      this.dirty.length = 0;
      changed = true;
    }
    if (shown && (changed || this.frames % RADAR_BLIP_FRAMES === 0)) {
      for (const c of this.blipCells) this.copyBase(c);
      const blips = radarBlips(state, this.player, this.fog);
      const cells: number[] = [];
      for (const b of blips) {
        this.write(this.pixels, b.cell, this.blipColors[b.owner] ?? FALLBACK_BLIP);
        cells.push(b.cell);
      }
      this.blipCells = cells;
      changed = true;
    }
    if (changed) {
      source.update();
      this.uploads++;
    }
    const g = radarGeometry(map.bounds, zoom, { x: view.x + view.w / 2, y: view.y + view.h / 2 });
    this.geometry = g;
    this.sprite.scale.set(g.ppc);
    this.sprite.position.set(g.ox - g.x0 * g.ppc, g.oy - g.y0 * g.ppc);
    this.clip.clear().rect(g.ox, g.oy, g.cols * g.ppc, g.rows * g.ppc).fill(0xffffff);
    const box = radarViewBox(g, view.x, view.y, view.w, view.h);
    this.viewBox.clear().rect(box.x + 0.5, box.y + 0.5, box.w - 1, box.h - 1).stroke({ width: 1, color: 0xffffff });
  }

  destroy(): void {
    this.container.destroy({ children: true });
    this.source?.destroy();
  }
}
