import { GameLoop } from './game/loop';
import { loadSession, mapUrlFromQuery } from './game/session';
import { MouseOrders, Selection } from './input/mouse';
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
    // Card 201: the local player's first unit starts selected.
    game.bus.on('spawned', (e) => {
      if (e.owner === game.localPlayer && selection.ids.length === 0) selection.set([e.id]);
    });
    const actors = renderer.attachWorld(game.world.state, selection);
    const loop = new GameLoop(() => {
      actors.capture();
      game.step();
    });
    renderer.onFrame((dtMs) => actors.setAlpha(loop.advance(dtMs).alpha));
    // Single player: hold the game while the tab is hidden.
    document.addEventListener('visibilitychange', () => {
      loop.paused = document.hidden;
    });
    new MouseOrders(renderer.canvas, renderer, game, selection);
    renderer.setStatus('');
  } catch (e) {
    console.error(e);
    renderer.setStatus(`Map failed to load.\n${e instanceof Error ? e.message : String(e)}`);
  }
}

void boot();
