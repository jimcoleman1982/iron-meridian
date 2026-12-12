/**
 * Bitmap text from the m5x7 glyph sheet (card 606 art, card 607 runtime):
 * HUD text never goes through canvas `fillText`. Glyphs are white and
 * tinted at draw time.
 *
 * Glyph metrics ride in the atlas fields (docs/art-review.md, card 606):
 * advance = `canvas[0]`, line height = `canvas[1]`, baseline = `pivot[1]`,
 * left bearing = the frame's `ox`. Sprite ids are `font.<font>.<code>`
 * with decimal code points; an unknown character falls back to "?" (63).
 *
 * `layoutText` is the pure part (pen positions for each glyph); the
 * `BitmapText` class keeps a pool of glyph sprites and only re-lays out
 * when its text changes. If the glyph sheet failed to load it shows
 * nothing.
 */
import { Container, Sprite } from 'pixi.js';
import type { SpriteAtlas } from './atlas';

export type FontId = 'm5x7' | 'heading';

/** Code point drawn for a character the font lacks. */
export const FALLBACK_CODE = 63;

export interface FontMetrics {
  /** Pen advance of a code point, or undefined when the font has no glyph. */
  advance(code: number): number | undefined;
  lineHeight: number;
}

export interface PlacedGlyph {
  code: number;
  /** Pen position: x of the glyph cell's left edge, y of the line's top. */
  x: number;
  y: number;
}

export interface TextLayout {
  glyphs: PlacedGlyph[];
  width: number;
  height: number;
}

/**
 * Pen positions for `text`: left to right, `\n` starts a new line one line
 * height down, unknown characters become "?". Spaces advance but place no
 * glyph. Width is the longest line's advance.
 */
export function layoutText(text: string, m: FontMetrics, letterSpacing = 0): TextLayout {
  const glyphs: PlacedGlyph[] = [];
  let x = 0;
  let y = 0;
  let width = 0;
  let lines = 1;
  for (const ch of text) {
    if (ch === '\n') {
      width = Math.max(width, x);
      x = 0;
      y += m.lineHeight;
      lines++;
      continue;
    }
    let code = ch.codePointAt(0) ?? FALLBACK_CODE;
    let adv = m.advance(code);
    if (adv === undefined) {
      code = FALLBACK_CODE;
      adv = m.advance(code) ?? 0;
    }
    if (code !== 32) glyphs.push({ code, x, y });
    x += adv + letterSpacing;
  }
  width = Math.max(width, x);
  return { glyphs, width, height: lines * m.lineHeight };
}

/**
 * Breaks `text` into lines no wider than `maxWidth` at spaces (a word longer
 * than the line stays whole). Existing line breaks are kept.
 */
export function wrapText(text: string, m: FontMetrics, maxWidth: number): string {
  const width = (s: string): number => layoutText(s, m).width;
  return text
    .split('\n')
    .map((para) => {
      const lines: string[] = [];
      let line = '';
      for (const word of para.split(' ')) {
        const next = line === '' ? word : `${line} ${word}`;
        if (line !== '' && width(next) > maxWidth) {
          lines.push(line);
          line = word;
        } else line = next;
      }
      lines.push(line);
      return lines.join('\n');
    })
    .join('\n');
}

/** Metrics of a font from the atlas. */
export function atlasFontMetrics(art: SpriteAtlas, font: FontId): FontMetrics {
  const a = art.sprite(`font.${font}.65`);
  return {
    advance: (code) => {
      const id = `font.${font}.${code}`;
      return art.has(id) ? art.sprite(id)!.canvas[0] : undefined;
    },
    lineHeight: a?.canvas[1] ?? 11,
  };
}

export class BitmapText {
  readonly container = new Container();
  private readonly pool: Sprite[] = [];
  private text = '';
  private size = { width: 0, height: 0 };

  constructor(
    private readonly art: SpriteAtlas | null,
    private readonly font: FontId = 'm5x7',
    private tintColor = 0xffffff,
  ) {}

  get width(): number {
    return this.size.width;
  }

  get height(): number {
    return this.size.height;
  }

  /** Glyph sprites shown. */
  get spriteCount(): number {
    return this.pool.filter((s) => s.visible).length;
  }

  setTint(color: number): void {
    if (color === this.tintColor) return;
    this.tintColor = color;
    for (const s of this.pool) s.tint = color;
  }

  /** Lines wider than this many pixels wrap at spaces (0 for no wrapping). */
  wrapWidth = 0;

  setText(text: string): void {
    if (text === this.text) return;
    this.text = text;
    const art = this.art;
    let used = 0;
    if (art) {
      const metrics = atlasFontMetrics(art, this.font);
      const layout = layoutText(this.wrapWidth > 0 ? wrapText(text, metrics, this.wrapWidth) : text, metrics);
      this.size = { width: layout.width, height: layout.height };
      for (const g of layout.glyphs) {
        const f = art.getFrame(`font.${this.font}.${g.code}`, 'idle', 0, 0);
        if (!f) continue;
        let s = this.pool[used];
        if (!s) {
          s = new Sprite();
          s.tint = this.tintColor;
          this.pool.push(s);
          this.container.addChild(s);
        }
        s.texture = f.texture;
        // pivot is (0, baseline), so dx is the bearing and dy the glyph's top below the baseline.
        s.position.set(g.x + f.dx, g.y + f.pivotY + f.dy);
        s.visible = true;
        used++;
      }
    } else this.size = { width: 0, height: 0 };
    for (let i = used; i < this.pool.length; i++) this.pool[i]!.visible = false;
  }

  destroy(): void {
    this.container.destroy({ children: true });
  }
}
