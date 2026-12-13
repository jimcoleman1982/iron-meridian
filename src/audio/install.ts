/**
 * Card 503 hookup for the browser session, called once from main.ts: the
 * advisor queue on the game's events with captions, the unit
 * acknowledgement hooks, and the hotkey handler with the pause, options and
 * help panels. Card 701 adds the synthesized sound effects: every game
 * event's sound (src/audio/sfxMap.ts), the sidebar clicks, the credits
 * roll ticks, engines on move orders, ambient water and ore, and a radio
 * chirp for each advisor and unit line until card 702 records the voices.
 * The effects volume steps with - and = while paused, and
 * `setSfxVolume` is returned for the options screen (card 1302).
 *
 * Card 703 adds the music jukebox (src/audio/music.ts) on the same audio
 * context: the in-game rotation starts with the first gesture, N skips a
 * track, the sting plays on game over, the music dips while the advisor
 * speaks, and [ and ] step the music volume while paused. The title screen
 * of card 1302 calls `music.playMenu()` from the returned handles.
 *
 * Selection and order voices hang on the session's own objects: the
 * selection's `set` and the game's `issue` are wrapped here, so every way
 * of selecting (click, box, group key, Tab) and every order (mouse or key)
 * speaks once without the mouse code knowing about audio.
 */
import type { Container } from 'pixi.js';
import type { GameLoop } from '../game/loop';
import type { Game } from '../game/session';
import { attachKeyboard, KeyboardInput } from '../input/keyboard';
import type { MouseOrders } from '../input/mouse';
import type { ControlGroups, Selection } from '../input/selection';
import type { SidebarInput } from '../input/sidebarInput';
import type { GameRenderer } from '../render/renderer';
import { TACTICAL_HEIGHT, TACTICAL_WIDTH } from '../render/view';
import type { Command } from '../sim/commands';
import { getActor } from '../sim/world';
import { codesFor, DEFAULT_HOTKEYS, helpLines } from '../ui/hotkeys';
import type { SidebarModel } from '../ui/sidebarModel';
import { SFX_DEFS } from '../../assets/src/sfx';
import { surfaceAt } from '../render/effectsLayer';
import { sidebarHit } from '../ui/layout';
import { CAPTION_MS, CaptionView } from './caption';
import { Jukebox } from './music';
import { AdvisorQueue, listenAdvisor } from './eva';
import { ADVISOR_LINES, type AdvisorLineId } from './lines';
import { SfxEngine } from './sfx';
import { ambientCue, moveSounds, sfxCuesFor } from './sfxMap';
import { seededRandom } from './synth';
import { orderedUnits, UnitVoices, VoicePicker } from './voices';

/** A small stable hash of a string (FNV-1a), for a chirp pitch per line. */
function hashString(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/** Real ms between ambient sounds (ours). */
const AMBIENT_MIN_MS = 7000;
const AMBIENT_MAX_MS = 15000;
/** Effects volume step for the - and = keys while paused. */
const VOLUME_STEP = 0.1;

export interface AudioAndKeysDeps {
  renderer: GameRenderer;
  game: Game;
  selection: Selection;
  groups: ControlGroups;
  sidebar: SidebarModel;
  sidebarInput: SidebarInput;
  mouse: MouseOrders;
  loop: GameLoop;
}

/**
 * The renderer's stage, to put the panels over the tactical view under the
 * F3 readout. The renderer has no public overlay hook yet (its owner can
 * add one and replace this lookup).
 */
function overlayParent(renderer: GameRenderer): Container | null {
  return renderer.overlayLayer;
}

export interface AudioHandles {
  advisor: AdvisorQueue;
  keyboard: KeyboardInput;
  sfx: SfxEngine;
  /** The music: `playMenu` for the title screen, `playGame`, `sting`, `next`, `setVolume`. */
  music: Jukebox;
  /** Effects volume 0..1, saved in localStorage (the options screen of card 1302 calls it). */
  setSfxVolume(v: number): void;
}

export function installAudioAndKeys(d: AudioAndKeysDeps): AudioHandles {
  const { renderer, game, selection, groups, sidebar, sidebarInput, mouse, loop } = d;
  const sfx = new SfxEngine(SFX_DEFS);
  void sfx.load();
  sfx.unlockOnGesture();
  const viewCenter = (): { x: number; y: number } | null => renderer.screenToWorld(TACTICAL_WIDTH / 2, TACTICAL_HEIGHT / 2);
  sfx.listener = viewCenter;
  // The shuffle seed only orders the music; it never touches the sim.
  const music = new Jukebox(sfx, { seed: Date.now() | 0 });
  music.playGame();
  (globalThis as { ironMeridianAudio?: unknown }).ironMeridianAudio = {
    sfx,
    music,
    setMusicVolume: (v: number) => music.setVolume(v),
    setSfxVolume: (v: number) => sfx.setSfxVolume(v),
    setMasterVolume: (v: number) => sfx.setMasterVolume(v),
  };

  const caption = new CaptionView(renderer.art, 'top');
  const panel = new CaptionView(renderer.art, 'middle', 0xd0d0d0);
  const stage = overlayParent(renderer);
  if (stage) {
    stage.addChildAt(panel.container, Math.max(0, stage.children.length - 1));
    stage.addChildAt(caption.container, Math.max(0, stage.children.length - 1));
  }

  // The advisor: one line at a time, a placeholder beep and a caption each.
  const captionsOn = (): boolean => game.world.rules.raw.ui?.advisorCaptions.value ?? true;
  const advisor = new AdvisorQueue(
    {
      start(id) {
        const text = ADVISOR_LINES[id].text;
        sfx.play('chirp_advisor', { rate: 0.9 + (hashString(id) % 5) * 0.05 });
        if (captionsOn()) caption.show(text, CAPTION_MS);
        console.info(`[advisor] ${text}`);
        music.duck(CAPTION_MS);
        return CAPTION_MS;
      },
    },
    game.world.rules.constants.advisorCooldownTicks,
    () => performance.now(),
  );
  listenAdvisor(game.bus, advisor, {
    player: game.localPlayer,
    actor: (id) => {
      const a = getActor(game.world.state, id);
      return a ? { owner: a.owner, structure: a.structure !== undefined } : null;
    },
  });
  const say = (id: AdvisorLineId): void => {
    advisor.request(id, game.world.state.tick);
  };
  sidebarInput.onRefused = (_id, line) => say(line === 'buildingInProgress' ? 'lineBusy' : 'unavailable');
  sidebarInput.onAction = (action) => {
    if (action.kind === 'place') say('selectPlacement');
  };
  mouse.onPlacementRefused = () => say('cannotPlace');

  // Unit acknowledgements: one voice per selection and per order.
  const voices = new UnitVoices(
    new VoicePicker(),
    (id) => {
      const state = game.world.state;
      const a = getActor(state, id);
      if (!a || a.dead || a.owner !== game.localPlayer || !a.mobile) return null;
      const def = game.world.rules.unitById[a.defId];
      return def ? { faction: state.players[a.owner]?.faction ?? 'concord', kind: def.kind } : null;
    },
    (lineId) => sfx.play('chirp_unit', { rate: (lineId.includes('infantry') ? 1.1 : 0.85) + (hashString(lineId) % 4) * 0.04 }),
    () => performance.now(),
  );
  const setSelection = selection.set.bind(selection);
  selection.set = (ids) => {
    setSelection(ids);
    if (ids.length > 0) voices.select(ids);
  };
  const issue = game.issue.bind(game);
  game.issue = (cmd: Command) => {
    issue(cmd);
    if (voices.order(cmd) && (cmd.t === 'move' || cmd.t === 'moveGroup')) engineFor(orderedUnits(cmd));
  };
  // The ordered vehicle starts its engine (one per order, as the voice).
  const engineFor = (ids: readonly number[]): void => {
    const a = ids.length > 0 ? getActor(game.world.state, ids[0]!) : undefined;
    const def = a ? game.world.rules.unitById[a.defId] : undefined;
    if (!a?.pos || !def) return;
    const x = (a.pos.x * 24) / 256;
    const y = (a.pos.y * 24) / 256;
    for (const id of moveSounds(def.id, def.kind, def.locomotor)) sfx.play(id, { x, y, ...(id.startsWith('engine') ? { loopMs: 1400 } : {}) });
  };

  // Every game event's sound, positioned by the camera.
  const sfxContext = {
    player: game.localPlayer,
    get state() {
      return game.world.state;
    },
    get rules() {
      return game.world.rules;
    },
    surface: (cell: number) => surfaceAt(game.world.state, cell),
  };
  game.bus.onAny((e) => {
    for (const cue of sfxCuesFor(e, sfxContext)) sfx.play(cue.id, cue);
  });
  game.bus.on('gameOver', () => music.sting());

  // The credits roll ticks as it counts, rising and falling apart.
  sidebar.credits.onStep = (dir) => sfx.play(dir > 0 ? 'credit_up' : 'credit_down');

  // Sidebar presses click: icons and arrows a click, the repair, sell and map buttons a tab switch.
  const sidebarDown = sidebarInput.down.bind(sidebarInput);
  sidebarInput.down = (lx, ly, button) => {
    const hit = sidebarHit(lx, ly);
    sidebarDown(lx, ly, button);
    if (!hit || (button !== 0 && !(button === 2 && hit.kind === 'icon'))) return;
    sfx.play(hit.kind === 'button' ? 'ui_tab' : 'ui_click');
  };

  // Ambient water and ore under the view, now and then.
  const ambientRnd = seededRandom(0xa3b);
  let ambientIn = AMBIENT_MIN_MS;

  // Pause, the options placeholder and the help panel.
  let userPaused = false;
  let shown: 'none' | 'pause' | 'help' = 'none';
  const showPanel = (): void => {
    if (userPaused)
      panel.show(
        `PAUSED\nPress P or Esc to resume.\nEffects volume ${Math.round(sfx.volumes.sfx * 100)}% (- and = to change)\nMusic volume ${Math.round(sfx.volumes.music * 100)}% ([ and ] to change)\nN plays the next track`,
        Infinity,
      );
    else if (shown === 'help') panel.show(['KEYS (F1 closes)', ...helpLines(DEFAULT_HOTKEYS)].join('\n'), Infinity);
    else panel.hide();
  };
  const applyPause = (): void => {
    loop.paused = userPaused || document.hidden;
    showPanel();
  };
  // Runs after main.ts's own visibility listener, so hiding and showing the tab keeps a player's pause.
  document.addEventListener('visibilitychange', applyPause);

  const keyboard = new KeyboardInput({
    state: () => game.world.state,
    rules: () => game.world.rules,
    player: game.localPlayer,
    selection,
    groups,
    issue: (cmd) => game.issue(cmd),
    center: (x, y) => renderer.centerView(x, y),
    view: () => {
      const tl = renderer.screenToWorld(0, 0);
      return tl ? { x: tl.x, y: tl.y, w: TACTICAL_WIDTH, h: TACTICAL_HEIGHT } : null;
    },
    sidebar,
    options: () => {
      userPaused = !userPaused;
      applyPause();
    },
    pause: () => {
      userPaused = !userPaused;
      applyPause();
    },
    help: () => {
      shown = shown === 'help' ? 'none' : 'help';
      showPanel();
    },
    now: () => performance.now(),
  });
  attachKeyboard(keyboard);
  const nextTrackKeys = codesFor(DEFAULT_HOTKEYS, 'nextTrack');
  window.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
    const t = e.target as { tagName?: string } | null;
    if (t?.tagName === 'INPUT' || t?.tagName === 'TEXTAREA') return;
    if (nextTrackKeys.includes(e.code) && !e.shiftKey) {
      music.next();
      return;
    }
    const quieter = e.code === 'BracketLeft' || e.key === '[';
    const louder = e.code === 'BracketRight' || e.key === ']';
    if (!userPaused || (!quieter && !louder)) return;
    music.setVolume(Math.round((sfx.volumes.music + (quieter ? -VOLUME_STEP : VOLUME_STEP)) * 10) / 10);
    sfx.play('ui_click');
    showPanel();
  });
  window.addEventListener('keydown', (e) => {
    const down = e.code === 'Minus' || e.key === '-' || e.key === '_';
    const up = e.code === 'Equal' || e.key === '=' || e.key === '+';
    if (!userPaused || (!down && !up)) return;
    const step = down ? -VOLUME_STEP : VOLUME_STEP;
    sfx.setSfxVolume(Math.round((sfx.volumes.sfx + step) * 10) / 10);
    sfx.play('ui_click');
    showPanel();
  });

  renderer.onFrame((dtMs) => {
    advisor.update();
    caption.update(dtMs);
    if (loop.paused) return;
    ambientIn -= dtMs;
    if (ambientIn > 0) return;
    ambientIn = AMBIENT_MIN_MS + ambientRnd() * (AMBIENT_MAX_MS - AMBIENT_MIN_MS);
    const tl = renderer.screenToWorld(0, 0);
    const cue = tl ? ambientCue(game.world.state, { x: tl.x, y: tl.y, w: TACTICAL_WIDTH, h: TACTICAL_HEIGHT }, ambientRnd()) : null;
    if (cue) sfx.play(cue.id, cue);
  });
  return { advisor, keyboard, sfx, music, setSfxVolume: (v) => sfx.setSfxVolume(v) };
}
