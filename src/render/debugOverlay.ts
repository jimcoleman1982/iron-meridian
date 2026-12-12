/**
 * F3 readout: frame rate from the Pixi ticker's frame deltas, plus terrain
 * chunk counts, the sprites drawn this frame (card 607), the camera
 * position, and any game lines the session sets (card 303: units and shots
 * per player). Drawn in the m5x7 bitmap font (card 607). Render-side only.
 */
import { Container, Graphics } from 'pixi.js';
import type { SpriteAtlas } from './atlas';
import { BitmapText } from './bitmapText';
import type { TerrainStats } from './terrainLayer';

/** Frames averaged for the readout. */
const WINDOW = 60;

export class DebugOverlay {
  readonly container = new Container();
  private readonly text: BitmapText;
  private readonly bg = new Graphics();
  private readonly deltas = new Float64Array(WINDOW);
  private filled = 0;
  private cursor = 0;
  private sum = 0;
  private refresh = 0;
  /** Extra lines shown under the frame rate, set by the game (`setLines`). */
  private extra: () => string[] = () => [];

  constructor(art: SpriteAtlas | null) {
    this.text = new BitmapText(art, 'm5x7', 0xf0f060);
    this.text.container.position.set(4, 3);
    this.container.addChild(this.bg, this.text.container);
    this.container.visible = false;
  }

  toggle(): void {
    this.container.visible = !this.container.visible;
  }

  /** A source of extra lines, read each time the readout redraws. */
  setLines(source: () => string[]): void {
    this.extra = source;
  }

  get visible(): boolean {
    return this.container.visible;
  }

  /** Average frames per second over the last frames seen. */
  get fps(): number {
    return this.sum > 0 ? (1000 * this.filled) / this.sum : 0;
  }

  /** Feed every frame's delta in milliseconds. */
  sample(deltaMs: number): void {
    this.sum -= this.deltas[this.cursor] ?? 0;
    this.deltas[this.cursor] = deltaMs;
    this.sum += deltaMs;
    this.cursor = (this.cursor + 1) % WINDOW;
    if (this.filled < WINDOW) this.filled++;
  }

  /** Redraws the text about four times a second while shown. */
  update(deltaMs: number, terrain: TerrainStats | null, camX: number, camY: number, inertia: number, sprites = 0): void {
    if (!this.container.visible) return;
    this.refresh -= deltaMs;
    if (this.refresh > 0) return;
    this.refresh = 250;
    const ms = this.filled > 0 ? this.sum / this.filled : 0;
    const lines = [
      `FPS ${this.fps.toFixed(1)}  ${ms.toFixed(2)} ms`,
      terrain ? `chunks ${terrain.visible}/${terrain.total} shown  ${terrain.redraws} drawn` : 'chunks -',
      `sprites ${sprites}`,
      `cam ${camX},${camY}  inertia ${inertia}`,
      ...this.extra(),
    ];
    this.text.setText(lines.join('\n'));
    this.bg.clear().rect(0, 0, Math.ceil(this.text.width) + 8, Math.ceil(this.text.height) + 6).fill({ color: 0x000000, alpha: 0.6 });
  }
}
