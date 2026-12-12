import { GameLoop } from './game/loop';
import { loadSession, mapUrlFromQuery } from './game/session';
import { MouseOrders } from './input/mouse';
import { ControlGroups, GroupKeys, Selection } from './input/selection';
import { GameRenderer } from './render/renderer';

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
    const { actors, marks } = renderer.attachWorld(game.world.state, selection, groups);
    const loop = new GameLoop(() => {
      actors.capture();
      game.step();
    });
    const mouse = new MouseOrders(renderer.canvas, renderer, game, selection);
    marks.drag = mouse;
    renderer.onFrame((dtMs) => {
      actors.setAlpha(loop.advance(dtMs).alpha);
      // The view may scroll under a drag: keep the band anchored in the world.
      mouse.refreshDrag();
    });
    const keys = new GroupKeys(groups, selection, () => game.world.state, (x, y) => renderer.centerView(x, y), () => performance.now());
    renderer.onKey((e) => {
      if (keys.handle(e)) e.preventDefault();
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
