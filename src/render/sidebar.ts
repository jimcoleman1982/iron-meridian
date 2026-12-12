/**
 * Sidebar placeholder: a flat dark panel with the title, and a radar
 * placeholder that paints one flat color per cell and a white box for the
 * tactical view. Card 406 builds the real sidebar; card 501 adds shroud.
 * Its text is bitmap text from the glyph sheet (card 607).
 */
import { BufferImageSource, Container, Graphics, Sprite, Texture } from 'pixi.js';
import type { SpriteAtlas } from './atlas';
import { BitmapText } from './bitmapText';
import { CELL_PX } from '../core/fixed';
import { RES, type GameMap } from '../sim/map/types';
import type { TileAtlas } from './atlas';
import { displayLand, GEM_COLOR, ORE_COLOR } from './placeholderTiles';
import { LOGICAL_HEIGHT, RADAR, SIDEBAR_WIDTH, SIDEBAR_X, TACTICAL_HEIGHT, TACTICAL_WIDTH, radarCellPx } from './view';

const PANEL = 0x1c1f22;
const PANEL_EDGE = 0x3a3f44;
const RADAR_BG = 0x0b0c0d;

export class SidebarPlaceholder {
  readonly container = new Container();
  private readonly viewBox = new Graphics();
  private radar: {
    map: GameMap;
    atlas: TileAtlas;
    pixels: Uint8Array;
    source: BufferImageSource;
    sprite: Sprite;
    ppc: number;
    ox: number;
    oy: number;
  } | null = null;

  constructor(art: SpriteAtlas | null) {
    const panel = new Graphics()
      .rect(SIDEBAR_X, 0, SIDEBAR_WIDTH, LOGICAL_HEIGHT)
      .fill(PANEL)
      .rect(SIDEBAR_X, 0, 1, LOGICAL_HEIGHT)
      .fill(PANEL_EDGE)
      .rect(RADAR.x + (RADAR.w - RADAR.innerW) / 2, RADAR.y + (RADAR.h - RADAR.innerH) / 2, RADAR.innerW, RADAR.innerH)
      .fill(RADAR_BG);
    const title = new BitmapText(art, 'heading', 0xc8ccd0);
    title.setText('IRON MERIDIAN');
    title.container.position.set(SIDEBAR_X + Math.round((SIDEBAR_WIDTH - title.width) / 2), 3);
    const note = new BitmapText(art, 'm5x7', 0x6c7278);
    note.setText('sidebar placeholder');
    note.container.position.set(SIDEBAR_X + Math.round((SIDEBAR_WIDTH - note.width) / 2), RADAR.y + RADAR.h + 8);
    this.container.addChild(panel, title.container, note.container, this.viewBox);
  }

  setMap(map: GameMap, atlas: TileAtlas): void {
    if (this.radar) {
      this.radar.sprite.destroy();
      this.radar.source.destroy();
    }
    const { w, h } = map.bounds;
    const ppc = radarCellPx(w, h);
    const pixels = new Uint8Array(w * h * 4);
    const source = new BufferImageSource({ resource: pixels, width: w, height: h, format: 'rgba8unorm', scaleMode: 'nearest' });
    const sprite = new Sprite(new Texture({ source }));
    const ox = RADAR.x + Math.floor((RADAR.w - w * ppc) / 2);
    const oy = RADAR.y + Math.floor((RADAR.h - h * ppc) / 2);
    sprite.position.set(ox, oy);
    sprite.scale.set(ppc);
    this.container.addChildAt(sprite, 1);
    this.radar = { map, atlas, pixels, source, sprite, ppc, ox, oy };
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) this.paint(map.bounds.x + x, map.bounds.y + y);
    source.update();
  }

  /** Repaints one radar cell. */
  invalidateCell(x: number, y: number): void {
    if (!this.radar) return;
    this.paint(x, y);
    this.radar.source.update();
  }

  /** Moves the white view box to match the camera (world pixels). */
  setView(camX: number, camY: number): void {
    const r = this.radar;
    this.viewBox.clear();
    if (!r) return;
    const b = r.map.bounds;
    const x = r.ox + Math.round(((camX - b.x * CELL_PX) * r.ppc) / CELL_PX);
    const y = r.oy + Math.round(((camY - b.y * CELL_PX) * r.ppc) / CELL_PX);
    const w = Math.round((TACTICAL_WIDTH * r.ppc) / CELL_PX);
    const h = Math.round((TACTICAL_HEIGHT * r.ppc) / CELL_PX);
    this.viewBox.rect(x + 0.5, y + 0.5, w - 1, h - 1).stroke({ width: 1, color: 0xffffff });
  }

  private paint(x: number, y: number): void {
    const r = this.radar;
    if (!r) return;
    const b = r.map.bounds;
    const lx = x - b.x;
    const ly = y - b.y;
    if (lx < 0 || ly < 0 || lx >= b.w || ly >= b.h) return;
    const cell = y * r.map.w + x;
    const res = r.map.resType[cell] ?? 0;
    const rgb =
      res === RES.ore
        ? ORE_COLOR
        : res === RES.gems
          ? GEM_COLOR
          : (r.atlas.landColor[displayLand(r.map.land[cell] ?? 0, r.map.baseLand[cell] ?? 0)] ?? 0);
    const i = (ly * b.w + lx) * 4;
    r.pixels[i] = (rgb >> 16) & 0xff;
    r.pixels[i + 1] = (rgb >> 8) & 0xff;
    r.pixels[i + 2] = rgb & 0xff;
    r.pixels[i + 3] = 255;
  }
}
