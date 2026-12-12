/**
 * The game renderer: one PixiJS v8 application on WebGL drawing a 640 x 400
 * logical canvas, scaled by a whole number to the window with CSS
 * `image-rendering: pixelated` (set in index.html) and nearest sampling on
 * every texture. Layers: world (terrain, smudges: bibs, craters, scorch
 * marks (card 401), the F4 path overlay, actors with structures under the
 * units, death effects, the structure placement ghost (card 401), then
 * selection marks and health bars), sidebar, debug readout.
 */
import { Application, Container, Text, TextureSource, type Ticker } from 'pixi.js';
import { CELL_PX } from '../core/fixed';
import type { GameMap } from '../sim/map/types';
import type { WorldState } from '../sim/types';
import type { Rules } from '../sim/rules/load';
import { ScrollInputTracker } from '../input/scrollInput';
import { ActorLayer, type SelectionView } from './actorLayer';
import { createPlaceholderAtlas, loadStructureAtlas, type TileAtlas } from './atlas';
import { FACTION_RAMPS } from './houseColors';
import { PlacementLayer } from './placementLayer';
import { SmudgeLayer } from './smudgeLayer';
import { Camera, cameraBounds } from './camera';
import { DebugOverlay } from './debugOverlay';
import { EffectsLayer } from './effectsLayer';
import { PathOverlay } from './pathOverlay';
import { SelectionLayer, type GroupSource } from './selectionLayer';
import { SidebarPlaceholder } from './sidebar';
import { TerrainLayer } from './terrainLayer';
import { LOGICAL_HEIGHT, LOGICAL_WIDTH, TACTICAL_HEIGHT, TACTICAL_WIDTH, fitScreen } from './view';

export class GameRenderer {
  private readonly world = new Container();
  private readonly sidebar = new SidebarPlaceholder();
  private readonly debug = new DebugOverlay();
  private readonly status: Text;
  private readonly atlas: TileAtlas;
  private readonly input: ScrollInputTracker;
  private terrain: TerrainLayer | null = null;
  private actors: ActorLayer | null = null;
  private marks: SelectionLayer | null = null;
  private effects: EffectsLayer | null = null;
  private smudges: SmudgeLayer | null = null;
  private ghost: PlacementLayer | null = null;
  private paths: PathOverlay | null = null;
  private camera: Camera | null = null;
  private readonly frameHooks: ((dtMs: number) => void)[] = [];
  private readonly keyHooks: ((e: KeyboardEvent) => void)[] = [];

  private constructor(private readonly app: Application) {
    this.atlas = createPlaceholderAtlas();
    this.status = new Text({ text: '', style: { fontFamily: 'monospace', fontSize: 10, fill: 0xd0d0d0, wordWrap: true, wordWrapWidth: TACTICAL_WIDTH - 16 } });
    this.status.position.set(8, 8);
    app.stage.addChild(this.world, this.sidebar.container, this.status, this.debug.container);
    this.input = new ScrollInputTracker(app.canvas, (e) => {
      if (e.code === 'F3') {
        e.preventDefault();
        if (!e.repeat) this.debug.toggle();
      } else if (e.code === 'F4') {
        e.preventDefault();
        if (!e.repeat) this.paths?.toggle();
      } else {
        for (const hook of this.keyHooks) hook(e);
      }
    });
    app.ticker.add(this.frame, this);
  }

  static async create(host: HTMLElement): Promise<GameRenderer> {
    TextureSource.defaultOptions.scaleMode = 'nearest';
    const app = new Application();
    await app.init({
      preference: 'webgl',
      width: LOGICAL_WIDTH,
      height: LOGICAL_HEIGHT,
      background: 0x000000,
      antialias: false,
      roundPixels: true,
      resolution: 1,
      autoDensity: false,
    });
    host.appendChild(app.canvas);
    const r = new GameRenderer(app);
    const fit = (): void => {
      const f = fitScreen(window.innerWidth, window.innerHeight, window.devicePixelRatio);
      app.canvas.style.width = `${f.cssWidth}px`;
      app.canvas.style.height = `${f.cssHeight}px`;
    };
    fit();
    window.addEventListener('resize', fit);
    // A move between screens with different pixel ratios fires no resize.
    window.matchMedia?.(`(resolution: ${window.devicePixelRatio}dppx)`).addEventListener?.('change', fit);
    return r;
  }

  /** Shows a line of text over the tactical view (loading and errors). Empty hides it. */
  /** Extra lines for the F3 readout, read when it redraws. */
  setDebugLines(source: () => string[]): void {
    this.debug.setLines(source);
  }

  setStatus(text: string): void {
    this.status.text = text;
    this.status.visible = text !== '';
  }

  /** Hands a loaded map to the renderer and centers the view on the first start. */
  setMap(map: GameMap): void {
    this.terrain?.destroy();
    this.terrain = new TerrainLayer(this.app.renderer, map, this.atlas);
    this.world.addChildAt(this.terrain.container, 0);
    this.sidebar.setMap(map, this.atlas);
    this.camera = new Camera(cameraBounds(map.bounds, TACTICAL_WIDTH, TACTICAL_HEIGHT), TACTICAL_WIDTH, TACTICAL_HEIGHT);
    const start = map.starts[0];
    if (start) this.camera.centerOn(start.x * CELL_PX + CELL_PX / 2, start.y * CELL_PX + CELL_PX / 2);
  }

  /**
   * Draws a world's actors above the terrain, with selection marks on top.
   * Returns the actor layer so the loop can feed it tick snapshots and the
   * blend factor, and the selection layer so input can hand it the drag box.
   */
  attachWorld(
    state: WorldState,
    selection: SelectionView,
    groups: GroupSource,
    rules: Rules | null = null,
    localPlayer = 0,
  ): { actors: ActorLayer; marks: SelectionLayer; ghost: PlacementLayer } {
    this.actors?.destroy();
    this.effects?.destroy();
    this.marks?.destroy();
    this.smudges?.destroy();
    this.ghost?.destroy();
    const wasShown = this.paths?.visible ?? false;
    this.paths?.destroy();
    this.paths = new PathOverlay(state, selection);
    if (wasShown) this.paths.toggle();
    const actors = new ActorLayer(state, rules);
    this.actors = actors;
    // Card 401: structure art in each player's house colors, shared across worlds once loaded.
    const ramps = state.players.map((p) => FACTION_RAMPS[p.faction]).filter((r): r is string => r !== undefined);
    void loadStructureAtlas(import.meta.env.BASE_URL, ramps).then((art) => {
      if (this.actors === actors) actors.useStructureArt(art);
    });
    this.effects = new EffectsLayer(state, actors);
    this.smudges = new SmudgeLayer(state);
    this.ghost = new PlacementLayer(state, rules, localPlayer);
    this.marks = new SelectionLayer(state, selection, groups, (id, x, y) => actors.drawPosition(id, x, y), rules);
    // Smudges (card 401) lie on the terrain; the path and zone overlay (F4) sits between the terrain and the units;
    // death effects (card 304) above the units, then the placement ghost (card 401) and the selection marks.
    this.world.addChild(this.smudges.container, this.paths.container, this.actors.container, this.effects.container, this.ghost.container, this.marks.container);
    return { actors, marks: this.marks, ghost: this.ghost };
  }

  /** Centers the tactical view on a world pixel (control group recall). */
  centerView(x: number, y: number): void {
    this.camera?.centerOn(x, y);
  }

  /** True while the F4 path overlay is shown. */
  get pathOverlayVisible(): boolean {
    return this.paths?.visible ?? false;
  }

  /** Runs `fn` at the start of every display frame with the real milliseconds since the last frame. */
  onFrame(fn: (dtMs: number) => void): void {
    this.frameHooks.push(fn);
  }

  /** Runs `fn` for every key press the renderer does not use itself (F3, F4). */
  onKey(fn: (e: KeyboardEvent) => void): void {
    this.keyHooks.push(fn);
  }

  /** The canvas, for input listeners. */
  get canvas(): HTMLCanvasElement {
    return this.app.canvas;
  }

  /** World pixel under a logical screen point, or null outside the tactical view. */
  screenToWorld(lx: number, ly: number): { x: number; y: number } | null {
    const cam = this.camera;
    if (!cam || lx < 0 || ly < 0 || lx >= TACTICAL_WIDTH || ly >= TACTICAL_HEIGHT) return null;
    return { x: cam.x + lx, y: cam.y + ly };
  }

  /** Marks a changed cell for redraw on the terrain and the radar. */
  invalidateCell(x: number, y: number): void {
    this.terrain?.invalidateCell(x, y);
    this.sidebar.invalidateCell(x, y);
  }

  private frame(ticker: Ticker): void {
    const dt = ticker.deltaMS;
    for (const hook of this.frameHooks) hook(ticker.elapsedMS);
    this.debug.sample(dt);
    const cam = this.camera;
    if (cam && this.terrain) {
      cam.update(dt, this.input.read());
      this.world.position.set(-cam.x, -cam.y);
      this.terrain.update(cam.x, cam.y, TACTICAL_WIDTH, TACTICAL_HEIGHT);
      this.smudges?.update(cam.x, cam.y, TACTICAL_WIDTH, TACTICAL_HEIGHT);
      this.paths?.update(cam.x, cam.y, TACTICAL_WIDTH, TACTICAL_HEIGHT);
      this.actors?.update(cam.x, cam.y, TACTICAL_WIDTH, TACTICAL_HEIGHT);
      this.effects?.update(cam.x, cam.y, TACTICAL_WIDTH, TACTICAL_HEIGHT);
      this.ghost?.update();
      this.marks?.update();
      this.sidebar.setView(cam.x, cam.y);
    }
    this.debug.update(dt, this.terrain?.stats() ?? null, cam?.x ?? 0, cam?.y ?? 0, cam?.currentInertia ?? 0);
  }
}
