import { GameLoop } from './game/loop';
import { replayFileName } from './game/replay';
import { IndexedDbSaveStore, quickLoad, quickSave, type CameraState } from './game/saveLoad';
import { loadSession, mapUrlFromQuery } from './game/session';
import { MouseOrders } from './input/mouse';
import { Placement } from './input/placement';
import { SidebarInput, type SidebarAdvisorLine } from './input/sidebarInput';
import { ControlGroups, dropRemovedUnits, GroupKeys, movers, Selection } from './input/selection';
import type { ActorLayer } from './render/actorLayer';
import { GameRenderer } from './render/renderer';
import { TACTICAL_HEIGHT, TACTICAL_WIDTH } from './render/view';
import { structureReadyInSlot } from './sim/systems/production';
import type { WorldState } from './sim/types';
import { getActor } from './sim/world';
import { SidebarModel } from './ui/sidebarModel';

/** Advisor lines the sidebar asks for, shown as a notice until the advisor queue (card 503) plays them. */
const ADVISOR_TEXT: Record<SidebarAdvisorLine, string> = {
  buildingInProgress: 'Unable to comply. Building in progress.',
  unavailable: 'Unable to comply.',
};

/** Radius in cells of the `?shroud=test` stand-in sight (card 607 check, until card 501's real sight). */
const TEST_SIGHT_CELLS = 5;

/**
 * A stand-in revealed layer for checking the shroud drawing before card 501:
 * every cell within TEST_SIGHT_CELLS of one of the local player's actors
 * becomes revealed and stays revealed. Browser side only; the sim never
 * sees it.
 */
function testRevealSource(state: () => WorldState, player: number): () => Uint8Array {
  let revealed: Uint8Array | null = null;
  return () => {
    const s = state();
    const { w, h } = s.map;
    if (!revealed || revealed.length !== w * h) revealed = new Uint8Array(w * h);
    const r = TEST_SIGHT_CELLS;
    for (const a of s.actors) {
      if (a.owner !== player || a.dead || a.projectile || !a.pos) continue;
      const cx = a.pos.cell % w;
      const cy = Math.floor(a.pos.cell / w);
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          const x = cx + dx;
          const y = cy + dy;
          if (x >= 0 && y >= 0 && x < w && y < h && dx * dx + dy * dy <= r * r) revealed[y * w + x] = 1;
        }
      }
    }
    return revealed;
  };
}

/** How long a one-line notice (saved, loaded, exported) stays up. */
const NOTICE_MS = 2000;

/** Starts a browser download of a text file. */
function downloadText(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function boot(): Promise<void> {
  const host = document.getElementById('app');
  if (!host) throw new Error('Missing #app element');
  const renderer = await GameRenderer.create(host);
  renderer.setStatus('Loading map...');
  try {
    const url = await mapUrlFromQuery(window.location.search, import.meta.env.BASE_URL);
    const session = await loadSession(url);
    renderer.setMap(session.map);
    const game = session.game;
    const selection = new Selection();
    const groups = new ControlGroups();
    const placement = new Placement();
    // Card 406: the sidebar's state, its pointer input, and what it draws from.
    const sidebar = new SidebarModel(game.localPlayer);
    const sidebarInput = new SidebarInput(sidebar, game, placement);
    const mouse = new MouseOrders(renderer.canvas, renderer, game, selection, placement, sidebarInput, sidebar.modes);
    renderer.setSidebarSource({ model: sidebar, state: () => game.world.state, rules: () => game.world.rules, player: game.localPlayer });
    game.bus.onAny((e) => sidebar.noteEvent(e));
    let actors: ActorLayer;
    // Card 607: ?shroud=test draws the shroud over a stand-in reveal around the local player's units.
    const shroudTest = new URLSearchParams(window.location.search).get('shroud') === 'test';
    if (shroudTest) renderer.setRevealSource(testRevealSource(() => game.world.state, game.localPlayer));
    // New layers for a world: a fresh actor layer also means fresh interpolation state.
    const attach = (state: WorldState): void => {
      const layers = renderer.attachWorld(state, selection, groups, game.world.rules, game.localPlayer);
      actors = layers.actors;
      layers.marks.drag = mouse;
      layers.ghost.source = placement;
    };
    attach(game.world.state);
    // Card 607: muzzle flashes, impacts, explosions and the infantry fire anim come from the sim's events.
    game.bus.onAny((e) => renderer.simEvent(e));
    // Card 304: a unit whose death has played out leaves the selection and its control group.
    dropRemovedUnits(game.bus, selection, groups);
    // Card 303: the F3 readout counts each player's units and shots, so a fight can be checked by eye.
    const shots: number[] = [];
    game.bus.on('fired', (e) => {
      const owner = game.world.state.actors.find((a) => a.id === e.id)?.owner;
      if (owner !== undefined) shots[owner] = (shots[owner] ?? 0) + 1;
    });
    // Card 304: losses per player, from the unitLost events.
    const lost: number[] = [];
    game.bus.on('unitLost', (e) => {
      lost[e.owner] = (lost[e.owner] ?? 0) + 1;
    });
    renderer.setDebugLines(() =>
      game.world.state.players.map((p) => {
        const units = game.world.state.actors.filter((a) => a.owner === p.id && !a.projectile && !a.dead).length;
        return `P${p.id}${p.ai ? ' (AI)' : ''}  units ${units}  shots ${shots[p.id] ?? 0}  lost ${lost[p.id] ?? 0}`;
      }),
    );
    const loop = new GameLoop(() => {
      actors.capture();
      game.step();
      if (shroudTest && game.world.state.tick % 5 === 0) renderer.invalidateShroud();
    });
    renderer.onFrame((dtMs) => {
      actors.setAlpha(loop.advance(dtMs).alpha);
      sidebar.update(game.world.state, game.world.rules, dtMs);
      // A structure being placed whose slot was cancelled (right click on its icon) leaves placement mode.
      if (placement.defId && !structureReadyInSlot(game.world.state.players[game.localPlayer], placement.defId)) placement.cancel();
      // The view may scroll under a drag: keep the band anchored in the world.
      mouse.refreshDrag();
    });

    let noticeTimer = 0;
    const notice = (text: string): void => {
      renderer.setStatus(text);
      clearTimeout(noticeTimer);
      noticeTimer = window.setTimeout(() => renderer.setStatus(''), NOTICE_MS);
    };
    // Card 401: the advisor line for a refused placement or deploy, as a notice until the advisor (card 503).
    mouse.onPlacementRefused = () => notice('Cannot deploy here.');
    game.bus.on('deployRefused', (e) => {
      if (e.owner === game.localPlayer) notice('Cannot deploy here.');
    });
    game.bus.on('placementRefused', (e) => {
      if (e.player === game.localPlayer) notice('Cannot deploy here.');
    });
    // Card 406: refused sidebar clicks and money running short, as notices until the advisor (card 503).
    sidebarInput.onRefused = (_id, line) => notice(ADVISOR_TEXT[line]);
    game.bus.on('insufficientFunds', (e) => {
      if (e.player === game.localPlayer) notice('Insufficient funds.');
    });
    const camera = (): CameraState => renderer.screenToWorld(0, 0) ?? { x: 0, y: 0 };
    const store = new IndexedDbSaveStore();
    let busy = false;
    const quick = async (what: 'save' | 'load'): Promise<void> => {
      if (busy) return;
      busy = true;
      try {
        if (what === 'save') {
          const slot = await quickSave(store, game, camera(), Date.now());
          notice(`Quick save at tick ${slot.tick}.`);
          return;
        }
        const loaded = await quickLoad(store, game.world.rules);
        if (!loaded) {
          notice('No quick save yet. Press F5 to make one.');
          return;
        }
        game.replace(loaded.world, loaded.recorder);
        selection.clear();
        placement.cancel();
        sidebar.reset();
        renderer.setMap(loaded.world.state.map);
        attach(loaded.world.state);
        renderer.centerView(loaded.camera.x + TACTICAL_WIDTH / 2, loaded.camera.y + TACTICAL_HEIGHT / 2);
        notice(`Quick load, back to tick ${loaded.world.state.tick}.`);
      } catch (e) {
        console.error(e);
        notice(`Quick ${what} failed. ${e instanceof Error ? e.message : String(e)}`);
      } finally {
        busy = false;
      }
    };
    const exportReplay = (): void => {
      const replay = game.exportReplay();
      const text = JSON.stringify(replay);
      downloadText(replayFileName(replay), text);
      notice(`Replay saved: ${replay.ticks} ticks, ${replay.commands.length} commands.`);
    };

    const keys = new GroupKeys(groups, selection, () => game.world.state, (x, y) => renderer.centerView(x, y), () => performance.now());
    renderer.onKey((e) => {
      if (e.code === 'F5' || e.code === 'F6' || e.code === 'F9') {
        // F5 would reload the page.
        e.preventDefault();
        if (e.repeat) return;
        if (e.code === 'F5') void quick('save');
        else if (e.code === 'F9') void quick('load');
        else exportReplay();
        return;
      }
      const plain = !e.repeat && !e.ctrlKey && !e.altKey && !e.metaKey;
      if (keys.handle(e)) e.preventDefault();
      else if (e.code === 'KeyD' && plain) {
        // Card 401: D deploys every selected unit that can (the MCV).
        const state = game.world.state;
        for (const id of selection.ids) {
          const a = getActor(state, id);
          if (a && !a.dead && a.owner === game.localPlayer && game.world.rules.unitById[a.defId]?.deploysTo) game.issue({ t: 'deploy', id });
        }
      } else if ((e.code === 'KeyS' || e.code === 'KeyX') && !e.repeat && !e.ctrlKey && !e.altKey && !e.metaKey) {
        // Card 303: S stops the selected units, X scatters them.
        selection.prune(game.world.state);
        const ids = movers(game.world.state, game.localPlayer, selection.ids);
        if (ids.length > 0) game.issue({ t: e.code === 'KeyS' ? 'stop' : 'scatter', ids });
      }
    });
    // Single player: hold the game while the tab is hidden.
    document.addEventListener('visibilitychange', () => {
      loop.paused = document.hidden;
    });
    renderer.setStatus('');
  } catch (e) {
    console.error(e);
    renderer.setStatus(`Map failed to load.\n${e instanceof Error ? e.message : String(e)}`);
  }
}

void boot();
