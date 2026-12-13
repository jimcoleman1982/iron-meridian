/**
 * The game cursor (card 502, research/06 section 6). Over the canvas the
 * OS cursor is hidden and the resolved cursor sprite (`cursor.<name>` from
 * the `cursors` sheet, card 605) is drawn at the mouse position in logical
 * pixels, so it scales with the game. The atlas pivot is the hotspot: the
 * sprite's top-left sits at the mouse minus the pivot. Animated cursors
 * step at their atlas `fps` (15 game ticks a second over the research rate
 * in ticks per frame) from the moment the cursor changed, and loop.
 *
 * Off the canvas (the letterbox bars, other windows) nothing is drawn and
 * the OS cursor shows as usual. If the cursor sheet fails to load the OS
 * cursor is kept everywhere.
 */
import { Container, Sprite } from 'pixi.js';
import type { CursorName } from '../input/orderResolver';
import type { SheetDef, SpriteDef } from './atlasData';
import { SpriteAtlas } from './atlas';
import { animFps, animSteps } from './spriteLookup';
import { LOGICAL_HEIGHT, LOGICAL_WIDTH } from './view';

/** Sheet group of the cursor sprites (assets/src/ui/cursors.ts CURSOR_SHEET). */
export const CURSOR_SHEET_GROUP = 'cursors';
/** The one anim every cursor sprite has. */
export const CURSOR_ANIM = 'idle';

/** Atlas sprite id for a cursor name. */
export function cursorSpriteId(name: CursorName): string {
  return `cursor.${name}`;
}

/** The animation step a cursor shows `elapsedMs` after it appeared: its fps, wrapping over its frames. */
export function cursorStep(sprite: SpriteDef, elapsedMs: number): number {
  const fps = animFps(sprite, CURSOR_ANIM);
  const steps = animSteps(sprite, CURSOR_ANIM);
  if (fps <= 0 || steps <= 1 || elapsedMs <= 0) return 0;
  return Math.floor((elapsedMs * fps) / 1000) % steps;
}

/** Top-left of the cursor's canvas for a pointer at (lx, ly): the pointer minus the hotspot (the pivot). */
export function cursorOrigin(sprite: Pick<SpriteDef, 'pivot'>, lx: number, ly: number): { x: number; y: number } {
  return { x: lx - sprite.pivot[0], y: ly - sprite.pivot[1] };
}

const loads = new Map<string, Promise<SpriteAtlas | null>>();

/** The cursor sprites, loaded once per base URL. Null (and a warning) when they fail: the OS cursor stays. */
export function loadCursorAtlas(baseUrl: string): Promise<SpriteAtlas | null> {
  let pending = loads.get(baseUrl);
  if (!pending) {
    const wanted = (s: SheetDef): boolean => s.id.replace(/(_[a-z])?\d+$/, '') === CURSOR_SHEET_GROUP;
    pending = SpriteAtlas.load(baseUrl, { sheets: wanted }).catch((e: unknown) => {
      console.warn('Cursor sprites did not load; keeping the system cursor.', e);
      return null;
    });
    loads.set(baseUrl, pending);
  }
  return pending;
}

export class CursorLayer {
  readonly container = new Container();
  private readonly sprite = new Sprite();
  private current: CursorName = 'wait';
  private elapsedMs = 0;
  /** Pointer in logical pixels while it is over the canvas, else null. */
  private pointer: { x: number; y: number } | null = null;
  private readonly cleanup: (() => void)[] = [];

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly art: SpriteAtlas | null,
  ) {
    this.container.addChild(this.sprite);
    this.container.eventMode = 'none';
    this.sprite.visible = false;
    if (!art) return;
    canvas.style.cursor = 'none';
    const track = (e: PointerEvent): void => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      const x = Math.floor(((e.clientX - rect.left) * LOGICAL_WIDTH) / rect.width);
      const y = Math.floor(((e.clientY - rect.top) * LOGICAL_HEIGHT) / rect.height);
      this.pointer = x >= 0 && y >= 0 && x < LOGICAL_WIDTH && y < LOGICAL_HEIGHT ? { x, y } : null;
    };
    const leave = (): void => {
      this.pointer = null;
    };
    window.addEventListener('pointermove', track);
    window.addEventListener('pointerdown', track);
    canvas.addEventListener('pointerleave', leave);
    window.addEventListener('blur', leave);
    this.cleanup.push(
      () => window.removeEventListener('pointermove', track),
      () => window.removeEventListener('pointerdown', track),
      () => canvas.removeEventListener('pointerleave', leave),
      () => window.removeEventListener('blur', leave),
    );
  }

  /** True when the game draws the cursor (the sprites loaded). */
  get active(): boolean {
    return this.art !== null;
  }

  /** The cursor showing now. */
  get name(): CursorName {
    return this.current;
  }

  /** Switches the cursor; a new one starts its animation from the first frame. */
  set(name: CursorName): void {
    if (name === this.current) return;
    this.current = name;
    this.elapsedMs = 0;
  }

  /** Per display frame: advance the animation and place the sprite at the pointer. */
  update(dtMs: number): void {
    this.elapsedMs += dtMs;
    const art = this.art;
    const p = this.pointer;
    const id = cursorSpriteId(this.current);
    const def = art?.sprite(id);
    if (!art || !p || !def) {
      this.sprite.visible = false;
      return;
    }
    const f = art.getFrame(id, CURSOR_ANIM, 0, cursorStep(def, this.elapsedMs));
    if (!f) {
      this.sprite.visible = false;
      return;
    }
    // getFrame's dx, dy are the trimmed frame's offset from the pivot.
    this.sprite.texture = f.texture;
    this.sprite.position.set(p.x + f.dx, p.y + f.dy);
    this.sprite.visible = true;
  }

  destroy(): void {
    for (const fn of this.cleanup) fn();
    this.canvas.style.cursor = '';
    this.container.destroy({ children: true });
  }
}
