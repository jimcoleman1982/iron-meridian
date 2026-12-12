/**
 * Unit and structure shadows (research/11 section 3.6 step 8). Shadow
 * frames are pure black. Each frame, every visible shadow is drawn opaque
 * into one render texture the size of the tactical view, and that texture
 * is shown once at about 45% alpha, so overlapping shadows never darken
 * twice (the look of the original's shadow lookup table).
 *
 * Use: `begin()`, then `add(texture, x, y)` per shadow in world pixels,
 * then `end(renderer, viewX, viewY)`. Put `container` above terrain and
 * below units. The actor layer feeds it (card 607): unit, structure,
 * wall and aircraft shadow frames, and projectile frames tinted black as
 * the shadow of a shell in the air.
 */
import { Container, RenderTexture, Sprite, type Renderer, type Texture } from 'pixi.js';

export const SHADOW_ALPHA = 0.45;

export class ShadowLayer {
  readonly container = new Container();
  private readonly scene = new Container();
  private readonly pool: Sprite[] = [];
  private readonly target: RenderTexture;
  private readonly display: Sprite;
  private used = 0;

  constructor(width: number, height: number) {
    this.target = RenderTexture.create({ width, height, scaleMode: 'nearest' });
    this.display = new Sprite(this.target);
    this.display.alpha = SHADOW_ALPHA;
    this.container.addChild(this.display);
  }

  begin(): void {
    this.used = 0;
  }

  /** Queues one shadow frame with its top-left at world pixel (x, y); tint 0 turns any frame into a black silhouette. */
  add(texture: Texture, x: number, y: number, tint = 0xffffff): void {
    let s = this.pool[this.used];
    if (!s) {
      s = new Sprite();
      this.pool.push(s);
      this.scene.addChild(s);
    }
    s.texture = texture;
    s.position.set(x, y);
    s.tint = tint;
    s.visible = true;
    this.used++;
  }

  /** Draws the queued shadows into the texture and places it over the view. */
  end(renderer: Renderer, viewX: number, viewY: number): void {
    for (let i = this.used; i < this.pool.length; i++) this.pool[i]!.visible = false;
    this.scene.position.set(-viewX, -viewY);
    renderer.render({ container: this.scene, target: this.target, clear: true, clearColor: [0, 0, 0, 0] });
    this.display.position.set(viewX, viewY);
    this.display.visible = this.used > 0;
  }

  /** Shadows queued in the last frame. */
  get count(): number {
    return this.used;
  }

  destroy(): void {
    this.target.destroy(true);
    this.scene.destroy({ children: true });
    this.container.destroy({ children: true });
  }
}
