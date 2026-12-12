import { loadSession, mapUrlFromQuery } from './game/session';
import { GameRenderer } from './render/renderer';

async function boot(): Promise<void> {
  const host = document.getElementById('app');
  if (!host) throw new Error('Missing #app element');
  const renderer = await GameRenderer.create(host);
  const url = mapUrlFromQuery(window.location.search, import.meta.env.BASE_URL);
  renderer.setStatus('Loading map...');
  try {
    const session = await loadSession(url);
    renderer.setMap(session.map);
    renderer.setStatus('');
  } catch (e) {
    console.error(e);
    renderer.setStatus(`Map failed to load.\n${e instanceof Error ? e.message : String(e)}`);
  }
}

void boot();
