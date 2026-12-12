/**
 * Builds `assets/palette/palette.json`, the game's one 256-entry palette
 * (research/11 sections 1.1 and 3.6), from the anchor colors below.
 *
 * Layout:
 *   0        transparent
 *   1        shadow (drawn as opaque black into the shadow layer)
 *   2..15    UI and pure colors
 *   16..31   house remap key band: exact magenta-family colors used nowhere
 *            else, swapped at load for a player's 16-shade ramp
 *   32..255  material ramps, dark to light, 8 to 16 steps each
 *
 * Every channel is snapped to a multiple of 4 (the 6-bit VGA grid, max 252)
 * for the period look. Player ramps (`remapRamps`) are not palette entries;
 * they replace the key band per player at runtime. Concord steel blue and
 * Directorate oxblood come from research/11 section 2.2; the six neutral
 * skirmish ramps are ours.
 *
 * Run: npm run atlas (regenerates this file first), or
 *      npx tsx assets/palette/generate.ts
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const PALETTE_PATH = fileURLToPath(new URL('./palette.json', import.meta.url));

/** Snaps a channel to the 6-bit grid: a multiple of 4, at most 252. */
export function snap(c: number): number {
  return Math.min(252, Math.max(0, Math.round(c / 4) * 4));
}

function parse(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

function toHex(r: number, g: number, b: number): string {
  return `#${[r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('').toUpperCase()}`;
}

/** `steps` colors, the anchors spread evenly from first to last step, linear between, snapped. */
export function ramp(steps: number, anchors: readonly string[]): string[] {
  const pts = anchors.map(parse);
  const out: string[] = [];
  for (let i = 0; i < steps; i++) {
    const t = (i * (pts.length - 1)) / (steps - 1);
    const k = Math.min(pts.length - 2, Math.floor(t));
    const f = t - k;
    const a = pts[k]!;
    const b = pts[k + 1]!;
    out.push(toHex(snap(a[0] + (b[0] - a[0]) * f), snap(a[1] + (b[1] - a[1]) * f), snap(a[2] + (b[2] - a[2]) * f)));
  }
  return out;
}

/** Indices 2..15. */
const UI_COLORS: readonly (readonly [string, string])[] = [
  ['white', '#FCFCFC'],
  ['nearBlack', '#080808'],
  ['uiDark', '#383C40'],
  ['uiMid', '#6C7074'],
  ['uiLight', '#A4A8AC'],
  ['uiHighlight', '#D8DCE0'],
  ['healthGreen', '#00D000'],
  ['healthYellow', '#FCD800'],
  ['healthRed', '#E00000'],
  ['radarGreen', '#00FC00'],
  ['radarDark', '#003000'],
  ['brass', '#C09840'],
  ['pureRed', '#FC0000'],
  ['pureBlue', '#0000FC'],
];

/** The 16 key colors of the remap band, dark to light: R = B = 64 + 12i, G = 4i. */
export function keyColors(): string[] {
  const out: string[] = [];
  for (let i = 0; i < 16; i++) out.push(toHex(64 + 12 * i, 4 * i, 64 + 12 * i));
  return out;
}

/** Material ramps from index 32 on, in this order. Steps sum to 224. */
const MATERIALS: readonly (readonly [string, number, readonly string[]])[] = [
  ['oliveDrab', 16, ['#1C2010', '#4C5428', '#7C8444', '#B8BC88']],
  ['concrete', 16, ['#2C2A28', '#5E5C58', '#928E86', '#D2CEC2']],
  ['rust', 16, ['#200C04', '#6C2C10', '#A8582C', '#E0A070']],
  ['steel', 16, ['#101418', '#3C4450', '#707C88', '#C8D0D8']],
  ['dirt', 16, ['#201408', '#5C4024', '#94744C', '#D4BC90']],
  ['grass', 16, ['#0C1C08', '#2C4818', '#507830', '#A0C070']],
  ['water', 16, ['#040C20', '#183464', '#3C6498', '#94BCDC']],
  ['fire', 16, ['#300800', '#A02800', '#F07800', '#FCF0A0']],
  ['smoke', 16, ['#121214', '#424244', '#7E7E80', '#DEDEE0']],
  ['oreGold', 16, ['#281800', '#806000', '#D0A020', '#FCF084']],
  ['gemBlue', 16, ['#000C30', '#1838A0', '#40A0E0', '#D0F8FC']],
  ['clothKhaki', 16, ['#24200C', '#5C5430', '#9C9060', '#DCD4A4']],
  ['clothGrey', 16, ['#201E24', '#4A4E56', '#7E828A', '#C4CAD2']],
  ['skin', 8, ['#382014', '#8C5C3C', '#D8A880']],
  ['glass', 8, ['#102028', '#306078', '#70B0C8', '#D8F4FC']],
];

/** Player ramps, 16 shades dark to light. Anchors at steps 0, 5, 10 and 15. */
const REMAP_RAMPS: readonly (readonly [string, readonly string[]])[] = [
  ['steelBlue', ['#101828', '#2C4A78', '#4A78B0', '#B8D0F0']],
  ['oxblood', ['#200808', '#6A1410', '#B02818', '#F0A070']],
  ['forestGreen', ['#081808', '#1C4C1C', '#3C8C34', '#B0E0A0']],
  ['ochreGold', ['#201404', '#6C4C0C', '#C09020', '#F8E090']],
  ['slateGrey', ['#101418', '#3C444C', '#747C88', '#D0D8E0']],
  ['teal', ['#041818', '#0C5050', '#209090', '#A0E8E0']],
  ['violet', ['#140820', '#44206C', '#7C48B8', '#D8B8F4']],
  ['orange', ['#200C00', '#803000', '#E07010', '#FCC888']],
];

export interface PaletteFile {
  version: 1;
  note: string;
  grid: 4;
  colors: string[];
  transparent: 0;
  shadow: 1;
  ui: Record<string, number>;
  remapKey: { start: 16; length: 16 };
  ramps: Record<string, { start: number; length: number }>;
  remapRamps: Record<string, string[]>;
  factionRamps: Record<string, string>;
}

export function buildPalette(): PaletteFile {
  const colors: string[] = ['#000000', '#000000'];
  const ui: Record<string, number> = {};
  for (const [name, hex] of UI_COLORS) {
    ui[name] = colors.length;
    colors.push(hex);
  }
  colors.push(...keyColors());
  const ramps: Record<string, { start: number; length: number }> = {};
  for (const [name, steps, anchors] of MATERIALS) {
    ramps[name] = { start: colors.length, length: steps };
    colors.push(...ramp(steps, anchors));
  }
  if (colors.length !== 256) throw new Error(`palette has ${colors.length} entries, expected 256`);
  const remapRamps: Record<string, string[]> = {};
  for (const [name, anchors] of REMAP_RAMPS) remapRamps[name] = ramp(16, anchors);
  return {
    version: 1,
    note: 'Generated by assets/palette/generate.ts. Edit the anchors there, not this file.',
    grid: 4,
    colors,
    transparent: 0,
    shadow: 1,
    ui,
    remapKey: { start: 16, length: 16 },
    ramps,
    remapRamps,
    factionRamps: { concord: 'steelBlue', directorate: 'oxblood' },
  };
}

export function writePalette(path: string = PALETTE_PATH): PaletteFile {
  const p = buildPalette();
  writeFileSync(path, `${JSON.stringify(p, null, 2)}\n`);
  return p;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const p = writePalette();
  console.log(`Palette written: ${p.colors.length} colors, ${Object.keys(p.ramps).length} material ramps, ${Object.keys(p.remapRamps).length} player ramps.`);
}
