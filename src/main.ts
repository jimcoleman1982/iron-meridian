import { Application } from 'pixi.js';

/** Logical screen size in pixels (480 px tactical view plus 160 px sidebar). */
const LOGICAL_WIDTH = 640;
const LOGICAL_HEIGHT = 400;

/** Largest whole-number scale that fits the window, never below 1. */
function integerScale(): number {
  const sx = Math.floor(window.innerWidth / LOGICAL_WIDTH);
  const sy = Math.floor(window.innerHeight / LOGICAL_HEIGHT);
  return Math.max(1, Math.min(sx, sy));
}

async function boot(): Promise<void> {
  const host = document.getElementById('app');
  if (!host) throw new Error('Missing #app element');

  const app = new Application();
  await app.init({
    preference: 'webgl',
    width: LOGICAL_WIDTH,
    height: LOGICAL_HEIGHT,
    background: 0x000000,
    antialias: false,
    roundPixels: true,
    resolution: 1,
  });
  host.appendChild(app.canvas);

  const fit = (): void => {
    const scale = integerScale();
    app.canvas.style.width = `${LOGICAL_WIDTH * scale}px`;
    app.canvas.style.height = `${LOGICAL_HEIGHT * scale}px`;
  };
  fit();
  window.addEventListener('resize', fit);
}

void boot();
