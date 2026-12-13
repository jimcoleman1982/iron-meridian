/**
 * Card 503 hookup for the browser session, called once from main.ts: the
 * advisor queue on the game's events with placeholder beeps and captions,
 * the unit acknowledgement hooks, the credits roll tick, and the hotkey
 * handler with the pause, options and help panels.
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
import { DEFAULT_HOTKEYS, helpLines } from '../ui/hotkeys';
import type { SidebarModel } from '../ui/sidebarModel';
import { advisorTone, BeepPlayer, creditTickTone, voiceTone } from './beeps';
import { CAPTION_MS, CaptionView } from './caption';
import { AdvisorQueue, listenAdvisor } from './eva';
import { ADVISOR_LINES, type AdvisorLineId } from './lines';
import { UnitVoices, VoicePicker } from './voices';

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
  return (renderer as unknown as { app?: { stage?: Container } }).app?.stage ?? null;
}

export function installAudioAndKeys(d: AudioAndKeysDeps): { advisor: AdvisorQueue; keyboard: KeyboardInput } {
  const { renderer, game, selection, groups, sidebar, sidebarInput, mouse, loop } = d;
  const beeps = new BeepPlayer();
  beeps.unlockOnGesture();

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
        beeps.play(advisorTone(id));
        if (captionsOn()) caption.show(text, CAPTION_MS);
        console.info(`[advisor] ${text}`);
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
    (lineId) => beeps.play(voiceTone(lineId)),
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
    voices.order(cmd);
  };

  // The credits roll ticks as it counts (card 701 replaces the click).
  sidebar.credits.onStep = (dir) => beeps.play(creditTickTone(dir));

  // Pause, the options placeholder and the help panel.
  let userPaused = false;
  let shown: 'none' | 'pause' | 'help' = 'none';
  const showPanel = (): void => {
    if (userPaused) panel.show('PAUSED\nPress P or Esc to resume.', Infinity);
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

  renderer.onFrame((dtMs) => {
    advisor.update();
    caption.update(dtMs);
  });
  return { advisor, keyboard };
}
