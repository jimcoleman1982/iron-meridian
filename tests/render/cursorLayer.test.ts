/**
 * Card 502: the game cursor's hotspot and frame selection
 * (src/render/cursorLayer.ts) against the committed atlas and the cursor
 * table (assets/src/ui/cursors.ts CURSOR_SPECS, research/06 section 6).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CURSOR_SPECS, cursorFps } from '../../assets/src/ui/cursors';
import type { CursorName } from '../../src/input/orderResolver';
import type { AtlasDoc } from '../../src/render/atlasData';
import { CURSOR_ANIM, CURSOR_SHEET_GROUP, cursorOrigin, cursorSpriteId, cursorStep } from '../../src/render/cursorLayer';

const atlas = JSON.parse(readFileSync(new URL('../../public/assets/atlas.json', import.meta.url), 'utf8')) as AtlasDoc;

describe('cursor sprites (card 502)', () => {
  it('every cursor is in the atlas on the cursor sheet, with the table hotspot as its pivot and the table rate as its fps', () => {
    // The resolver's cursor names and the cursor table are the same set (46 cursors).
    const dirs = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'] as const;
    const names: CursorName[] = [
      'default',
      ...dirs.map((d) => `scroll_${d}` as const),
      ...dirs.map((d) => `no_scroll_${d}` as const),
      ...(['select', 'move', 'no_move', 'attack', 'force_attack', 'enter', 'no_enter', 'deploy', 'no_deploy', 'sell', 'sell_unit', 'no_sell'] as const),
      ...(['repair', 'no_repair', 'capture', 'engineer_repair', 'heal', 'c4', 'guard', 'target_airstrike', 'target_para', 'target_nuke'] as const),
      ...(['target_curtain', 'target_chrono', 'radar', 'harvest', 'placement', 'chrono_select', 'wait'] as const),
    ];
    expect([...names].sort()).toEqual(CURSOR_SPECS.map((s) => s.name).sort());
    for (const spec of CURSOR_SPECS) {
      const sprite = atlas.sprites[cursorSpriteId(spec.name as CursorName)];
      expect(sprite, spec.name).toBeDefined();
      expect(sprite!.sheet.replace(/(_[a-z])?\d+$/, '')).toBe(CURSOR_SHEET_GROUP);
      expect(sprite!.pivot).toEqual(spec.hotspot);
      const anim = sprite!.anims[CURSOR_ANIM] as { length: number; fps: number };
      expect(anim.length).toBe(spec.frames);
      expect(anim.fps).toBe(cursorFps(spec.rate));
    }
  });

  it('draws with the hotspot on the pointer', () => {
    for (const spec of CURSOR_SPECS) {
      const sprite = atlas.sprites[cursorSpriteId(spec.name as CursorName)]!;
      expect(cursorOrigin(sprite, 100, 50)).toEqual({ x: 100 - spec.hotspot[0], y: 50 - spec.hotspot[1] });
    }
    // The arrow's tip is its hotspot, one pixel in from its top-left corner.
    expect(cursorOrigin(atlas.sprites['cursor.default']!, 10, 10)).toEqual({ x: 9, y: 9 });
  });

  it('steps at the research rate and loops; still cursors stay on frame 0', () => {
    // Attack: 8 frames at 4 ticks each, 15 ticks a second, so about 4 frames a second.
    const attack = atlas.sprites['cursor.attack']!;
    const fps = cursorFps(4);
    const frameMs = 1000 / fps;
    expect([0, frameMs - 1, frameMs, 2 * frameMs, 7 * frameMs, 8 * frameMs, 9 * frameMs].map((ms) => cursorStep(attack, ms))).toEqual([0, 0, 1, 2, 7, 0, 1]);
    // Sell: 12 frames at 2 ticks each, about 8 frames a second.
    const sell = atlas.sprites['cursor.sell']!;
    expect(cursorStep(sell, 12 * (1000 / cursorFps(2)))).toBe(0);
    expect(cursorStep(sell, 11 * (1000 / cursorFps(2)))).toBe(11);
    // Repair: 24 frames, the longest loop.
    expect(cursorStep(atlas.sprites['cursor.repair']!, 23 * (1000 / cursorFps(2)))).toBe(23);
    for (const still of ['default', 'no_move', 'guard', 'radar', 'scroll_n', 'no_scroll_sw']) expect(cursorStep(atlas.sprites[`cursor.${still}`]!, 12345)).toBe(0);
  });
});
