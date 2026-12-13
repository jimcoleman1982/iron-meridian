/**
 * Text panels over the tactical view in the m5x7 bitmap font (card 503):
 * the advisor's one-second caption at the top (behind the rules.json
 * `ui.advisorCaptions` flag) and the pause and F1 help panels. A dark box
 * sits behind the text so it reads over any terrain.
 */
import { Container, Graphics } from 'pixi.js';
import type { SpriteAtlas } from '../render/atlas';
import { BitmapText } from '../render/bitmapText';
import { TACTICAL_HEIGHT, TACTICAL_WIDTH } from '../render/view';

/** How long the advisor caption stays up, real milliseconds. */
export const CAPTION_MS = 1000;
const PAD = 3;

export class CaptionView {
  readonly container = new Container();
  private readonly box = new Graphics();
  private readonly text: BitmapText;
  private leftMs = 0;

  constructor(
    art: SpriteAtlas | null,
    /** 'top' for the caption, 'middle' for the pause and help panels. */
    private readonly anchor: 'top' | 'middle',
    color = 0xe8d890,
  ) {
    this.text = new BitmapText(art, 'm5x7', color);
    this.text.wrapWidth = TACTICAL_WIDTH - 40;
    this.container.addChild(this.box, this.text.container);
    this.container.visible = false;
  }

  /** Shows `text` for `ms` real milliseconds (Infinity until hidden). */
  show(text: string, ms = CAPTION_MS): void {
    this.text.setText(text);
    const w = this.text.width + PAD * 2;
    const h = this.text.height + PAD * 2;
    const x = Math.floor((TACTICAL_WIDTH - w) / 2);
    const y = this.anchor === 'top' ? 4 : Math.max(2, Math.floor((TACTICAL_HEIGHT - h) / 2));
    this.box.clear().rect(0, 0, w, h).fill({ color: 0x000000, alpha: 0.7 });
    this.container.position.set(x, y);
    this.text.container.position.set(PAD, PAD);
    this.leftMs = ms;
    this.container.visible = true;
  }

  hide(): void {
    this.leftMs = 0;
    this.container.visible = false;
  }

  get visible(): boolean {
    return this.container.visible;
  }

  /** Counts down by real milliseconds and hides when the time is up. */
  update(dtMs: number): void {
    if (!this.container.visible || this.leftMs === Infinity) return;
    this.leftMs -= dtMs;
    if (this.leftMs <= 0) this.hide();
  }
}
