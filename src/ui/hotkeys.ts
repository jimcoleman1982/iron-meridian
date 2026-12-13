/**
 * The hotkey table (card 503, research/06 sections 5, 5.1 and 11). One row
 * per key chord; the keyboard handler (src/input/keyboard.ts) and the
 * scroll tracker read it, the F1 help panel lists it, and a later rebinding
 * screen (card 1302) edits a copy of it.
 *
 * Defaults are the 1996 ones: S stop, G guard, X scatter, Ctrl + digit
 * assign a group, digit select it, Shift + digit add it, Alt + digit select
 * and center, H the construction yard, T, Y and U the repair, sell and map
 * buttons, Esc the options (a pause until card 1302). Our invisible
 * conveniences (research/06 section 11): arrow keys scroll the map (so the
 * sidebar strips scroll on Page Up and Page Down, as the research advises),
 * P pauses, Tab cycles own units on screen, F1 help. D deploys (the
 * original deployed by clicking the unit; card 401 added the key).
 *
 * Left out on purpose (card 4 ruling, research/06 section 11): attack-move,
 * select by type, Q waypoints, E select all on screen, stances.
 *
 * Rows with `handledBy` are listed for help and rebinding but acted on
 * elsewhere: the renderer's F3 and F4 debug overlays, the scroll tracker's
 * arrows, main.ts's quick save, quick load and replay export, and the
 * audio hookup's N for the next music track (card 703).
 */

export type HotkeyAction =
  | 'stop'
  | 'scatter'
  | 'guard'
  | 'deploy'
  | 'assignGroup'
  | 'selectGroup'
  | 'addGroup'
  | 'centerGroup'
  | 'nextUnit'
  | 'prevUnit'
  | 'centerYard'
  | 'repairMode'
  | 'sellMode'
  | 'mapMode'
  | 'stripUp'
  | 'stripDown'
  | 'options'
  | 'pause'
  | 'help'
  | 'debugOverlay'
  | 'pathOverlay'
  | 'scrollLeft'
  | 'scrollRight'
  | 'scrollUp'
  | 'scrollDown'
  | 'quickSave'
  | 'quickLoad'
  | 'exportReplay'
  | 'nextTrack';

/** Every action, for the "every bound key has an action" test and the rebinding screen. */
export const HOTKEY_ACTIONS: readonly HotkeyAction[] = [
  'stop',
  'scatter',
  'guard',
  'deploy',
  'assignGroup',
  'selectGroup',
  'addGroup',
  'centerGroup',
  'nextUnit',
  'prevUnit',
  'centerYard',
  'repairMode',
  'sellMode',
  'mapMode',
  'stripUp',
  'stripDown',
  'options',
  'pause',
  'help',
  'debugOverlay',
  'pathOverlay',
  'scrollLeft',
  'scrollRight',
  'scrollUp',
  'scrollDown',
  'quickSave',
  'quickLoad',
  'exportReplay',
  'nextTrack',
];

/** Who acts on a row other than the keyboard handler. */
export type HotkeyOwner = 'renderer' | 'scroll' | 'main' | 'audio';

export interface Hotkey {
  action: HotkeyAction;
  /** KeyboardEvent.code (layout independent): KeyS, Digit1, Tab, F1, ArrowLeft. */
  code: string;
  ctrl?: boolean;
  alt?: boolean;
  shift?: boolean;
  /** Control group number for the group rows. */
  group?: number;
  /** Words for the help panel. */
  label: string;
  /** Acted on outside the keyboard handler (see the file header). */
  handledBy?: HotkeyOwner;
  /** Held keys repeat the action (strip scrolling); others ignore auto-repeat. */
  repeats?: boolean;
}

const GROUP_ROWS: Hotkey[] = Array.from({ length: 10 }, (_, n) => [
  { action: 'assignGroup' as const, code: `Digit${n}`, ctrl: true, group: n, label: `Assign group ${n}` },
  { action: 'selectGroup' as const, code: `Digit${n}`, group: n, label: `Select group ${n}` },
  { action: 'addGroup' as const, code: `Digit${n}`, shift: true, group: n, label: `Add group ${n} to the selection` },
  { action: 'centerGroup' as const, code: `Digit${n}`, alt: true, group: n, label: `Select group ${n} and center on it` },
]).flat();

export const DEFAULT_HOTKEYS: readonly Hotkey[] = [
  { action: 'stop', code: 'KeyS', label: 'Stop' },
  { action: 'scatter', code: 'KeyX', label: 'Scatter' },
  { action: 'guard', code: 'KeyG', label: 'Guard where they stand' },
  { action: 'deploy', code: 'KeyD', label: 'Deploy' },
  ...GROUP_ROWS,
  { action: 'nextUnit', code: 'Tab', label: 'Next own unit on screen' },
  { action: 'prevUnit', code: 'Tab', shift: true, label: 'Previous own unit on screen' },
  { action: 'centerYard', code: 'KeyH', label: 'Center on the construction yard' },
  { action: 'repairMode', code: 'KeyT', label: 'Repair mode' },
  { action: 'sellMode', code: 'KeyY', label: 'Sell mode' },
  { action: 'mapMode', code: 'KeyU', label: 'Map zoom' },
  { action: 'stripUp', code: 'PageUp', label: 'Scroll the build strips up', repeats: true },
  { action: 'stripDown', code: 'PageDown', label: 'Scroll the build strips down', repeats: true },
  { action: 'options', code: 'Escape', label: 'Options (pauses)' },
  { action: 'pause', code: 'KeyP', label: 'Pause' },
  { action: 'help', code: 'F1', label: 'This help' },
  { action: 'debugOverlay', code: 'F3', label: 'Debug readout', handledBy: 'renderer' },
  { action: 'pathOverlay', code: 'F4', label: 'Path overlay', handledBy: 'renderer' },
  { action: 'scrollLeft', code: 'ArrowLeft', label: 'Scroll left', handledBy: 'scroll', repeats: true },
  { action: 'scrollRight', code: 'ArrowRight', label: 'Scroll right', handledBy: 'scroll', repeats: true },
  { action: 'scrollUp', code: 'ArrowUp', label: 'Scroll up', handledBy: 'scroll', repeats: true },
  { action: 'scrollDown', code: 'ArrowDown', label: 'Scroll down', handledBy: 'scroll', repeats: true },
  { action: 'quickSave', code: 'F5', label: 'Quick save', handledBy: 'main' },
  { action: 'quickLoad', code: 'F9', label: 'Quick load', handledBy: 'main' },
  { action: 'exportReplay', code: 'F6', label: 'Export replay', handledBy: 'main' },
  { action: 'nextTrack', code: 'KeyN', label: 'Next music track', handledBy: 'audio' },
];

/** Modifier and key state the table matches on; a KeyboardEvent fits. */
export interface KeyChordEvent {
  code: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}

/** Numpad digits act as the top row digits. */
export function normalizeCode(code: string): string {
  const m = /^Numpad([0-9])$/.exec(code);
  return m ? `Digit${m[1]}` : code;
}

/** Canonical text of a row's chord, such as "Ctrl+Digit1". Two rows with the same chord clash. */
export function chordOf(h: Pick<Hotkey, 'code' | 'ctrl' | 'alt' | 'shift'>): string {
  return `${h.ctrl ? 'Ctrl+' : ''}${h.alt ? 'Alt+' : ''}${h.shift ? 'Shift+' : ''}${normalizeCode(h.code)}`;
}

/** The chord a key event presses, or null with Cmd (Meta) held, which belongs to the browser. */
export function eventChord(e: KeyChordEvent): string | null {
  if (e.metaKey) return null;
  return chordOf({ code: e.code, ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey });
}

/** Lookup by chord for a table. */
export function indexHotkeys(table: readonly Hotkey[]): Map<string, Hotkey> {
  const out = new Map<string, Hotkey>();
  for (const h of table) out.set(chordOf(h), h);
  return out;
}

/** Chords bound twice in a table (empty for a valid table). */
export function duplicateChords(table: readonly Hotkey[]): string[] {
  const seen = new Set<string>();
  const dup: string[] = [];
  for (const h of table) {
    const c = chordOf(h);
    if (seen.has(c)) dup.push(c);
    seen.add(c);
  }
  return dup;
}

/** Codes bound to an action without modifiers (the scroll tracker's arrows). */
export function codesFor(table: readonly Hotkey[], action: HotkeyAction): string[] {
  return table.filter((h) => h.action === action && !h.ctrl && !h.alt && !h.shift).map((h) => h.code);
}

/** A chord as the help panel shows it: "Ctrl+1", "Shift+Tab", "Esc". */
export function chordLabel(h: Hotkey): string {
  const key = normalizeCode(h.code)
    .replace(/^Key/, '')
    .replace(/^Digit/, '')
    .replace(/^Arrow/, '')
    .replace('Escape', 'Esc')
    .replace('PageUp', 'PgUp')
    .replace('PageDown', 'PgDn');
  return `${h.ctrl ? 'Ctrl+' : ''}${h.alt ? 'Alt+' : ''}${h.shift ? 'Shift+' : ''}${key}`;
}

/**
 * Lines for the F1 help panel (card 1203 replaces it with the full
 * overlay): the group rows fold into one line each for the 0 to 9 range.
 */
export function helpLines(table: readonly Hotkey[]): string[] {
  const lines: string[] = [];
  const groupDone = new Set<HotkeyAction>();
  const groupText: Partial<Record<HotkeyAction, string>> = {
    assignGroup: 'Ctrl+0 to 9  Assign group',
    selectGroup: '0 to 9  Select group',
    addGroup: 'Shift+0 to 9  Add group',
    centerGroup: 'Alt+0 to 9  Select group and center',
  };
  for (const h of table) {
    if (h.group !== undefined) {
      if (!groupDone.has(h.action)) lines.push(groupText[h.action] ?? `${chordLabel(h)}  ${h.label}`);
      groupDone.add(h.action);
      continue;
    }
    if (h.handledBy === 'scroll') {
      if (h.action === 'scrollLeft') lines.push('Arrows  Scroll the map');
      continue;
    }
    lines.push(`${chordLabel(h)}  ${h.label}`);
  }
  return lines;
}
