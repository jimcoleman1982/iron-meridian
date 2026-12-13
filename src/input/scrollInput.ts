/**
 * Mouse and keyboard state for map scrolling. Tracks the cursor in logical
 * pixels (a cursor out in the letterbox bars counts as on that edge), the
 * arrow keys and the right button. Map scroll keys are our addition; the
 * original had none bound by default (research/06 section 5). Card 503:
 * the scroll keys come from the hotkey table, and no key is passed on
 * while a text field has focus.
 */
import { edgeDirection, type Dir, type ScrollInput } from '../render/camera';
import { LOGICAL_HEIGHT, LOGICAL_WIDTH } from '../render/view';
import { codesFor, DEFAULT_HOTKEYS, type HotkeyAction } from '../ui/hotkeys';
import { isTextEntry } from './keyboard';

const SCROLL_DIRS: [HotkeyAction, Dir][] = [
  ['scrollLeft', { dx: -1, dy: 0 }],
  ['scrollRight', { dx: 1, dy: 0 }],
  ['scrollUp', { dx: 0, dy: -1 }],
  ['scrollDown', { dx: 0, dy: 1 }],
];

/** Scroll key codes to directions, from the hotkey table. */
const ARROWS: Record<string, Dir> = Object.fromEntries(SCROLL_DIRS.flatMap(([action, dir]) => codesFor(DEFAULT_HOTKEYS, action).map((code) => [code, dir])));

export class ScrollInputTracker {
  private mouseX = 0;
  private mouseY = 0;
  private mouseInside = false;
  private rightHeld = false;
  private readonly held = new Set<string>();
  /** Keys pressed since the last read, so a tap shorter than a frame still scrolls one frame. */
  private readonly tapped = new Set<string>();
  private readonly cleanup: (() => void)[] = [];

  constructor(
    private readonly canvas: HTMLCanvasElement,
    onKey: (e: KeyboardEvent) => void,
  ) {
    const on = <K extends keyof WindowEventMap>(type: K, fn: (e: WindowEventMap[K]) => void): void => {
      window.addEventListener(type, fn);
      this.cleanup.push(() => window.removeEventListener(type, fn));
    };
    on('pointermove', (e) => {
      const rect = this.canvas.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      const lx = ((e.clientX - rect.left) * LOGICAL_WIDTH) / rect.width;
      const ly = ((e.clientY - rect.top) * LOGICAL_HEIGHT) / rect.height;
      this.mouseX = Math.min(LOGICAL_WIDTH - 1, Math.max(0, Math.floor(lx)));
      this.mouseY = Math.min(LOGICAL_HEIGHT - 1, Math.max(0, Math.floor(ly)));
      this.mouseInside = true;
    });
    on('pointerdown', (e) => {
      if (e.button === 2) this.rightHeld = true;
    });
    on('pointerup', (e) => {
      if (e.button === 2) this.rightHeld = false;
    });
    on('mouseout', (e) => {
      if (e.relatedTarget === null) this.mouseInside = false;
    });
    on('blur', () => {
      this.mouseInside = false;
      this.rightHeld = false;
      this.held.clear();
      this.tapped.clear();
    });
    on('keydown', (e) => {
      if (isTextEntry(e.target)) return;
      if (e.code in ARROWS) {
        this.held.add(e.code);
        this.tapped.add(e.code);
        e.preventDefault();
      }
      onKey(e);
    });
    on('keyup', (e) => {
      this.held.delete(e.code);
    });
    const noMenu = (e: Event): void => e.preventDefault();
    canvas.addEventListener('contextmenu', noMenu);
    this.cleanup.push(() => canvas.removeEventListener('contextmenu', noMenu));
  }

  read(): ScrollInput {
    let kx = 0;
    let ky = 0;
    for (const code of new Set([...this.held, ...this.tapped])) {
      const d = ARROWS[code];
      if (d) {
        kx += d.dx;
        ky += d.dy;
      }
    }
    this.tapped.clear();
    const sign = (n: number): -1 | 0 | 1 => (n < 0 ? -1 : n > 0 ? 1 : 0);
    return {
      edge: this.mouseInside ? edgeDirection(this.mouseX, this.mouseY, LOGICAL_WIDTH, LOGICAL_HEIGHT) : { dx: 0, dy: 0 },
      keys: { dx: sign(kx), dy: sign(ky) },
      rightHeld: this.rightHeld,
    };
  }

  destroy(): void {
    for (const fn of this.cleanup) fn();
  }
}
