/**
 * The game renderer: one PixiJS v8 application on WebGL drawing a 640 x 400
 * logical canvas, scaled by a whole number to the window with CSS
 * `image-rendering: pixelated` (set in index.html) and nearest sampling on
 * every texture. Layers: world (terrain, smudges: bibs, craters, scorch
 * marks (card 401), the F4 path overlay, actors with structures under the
 * units, death effects, the structure placement ghost (card 401), then
 * selection marks and health bars), sidebar, debug readout.
 *
 * Card 607: everything in the world is drawn from the sprite atlas, loaded
 * before the renderer starts (`loadGameAtlas`): one shadow pass per frame
 * (shadowLayer.ts) under the actors, effects from sim events
 * (`simEvent`), the shroud drawing routine over the actors, HUD marks
 * from the HUD sprites, and HUD text in the m5x7 bitmap font. The F3
 * readout counts the sprites drawn each frame.
 *
 * Card 406: the sidebar is drawn from the chrome sprites (sidebar.ts) out
 * of its own small atlas, from the sidebar model main.ts keeps
 * (`setSidebarSource`). Edge scrolling ignores the sidebar except for the
 * screen's right edge band.
 *
 * Card 501: `attachWorld` points the shroud at the local player's bit of
 * the sim's revealed layer (unless `setRevealSource` gave another), and
 * cellRevealed and cellShrouded events redraw just those cells of the
 * shroud and the minimap. Enemy actors in cells the local player cannot
 * see are not drawn.
 *
 * Card 502: the game cursor (cursorLayer.ts) is drawn on top of everything
 * from its own small atlas, and `canScroll` tells the cursor resolver when
 * the camera is at a map limit. `addOverlay` puts a layer over the
 * tactical view (the advisor caption and the pause and help panels) under
 * the F3 readout. Stage order: world, sidebar, status line, overlays, F3
 * readout, cursor.
 */
import { Application, Container, Text, TextureSource, type Ticker } from 'pixi.js';
import { CELL_PX } from '../core/fixed';
import type { SimEvent } from '../sim/events';
import type { GameMap } from '../sim/map/types';
import type { WorldState } from '../sim/types';
import { actorVisibleTo } from '../sim/map/visibility';
import type { Rules } from '../sim/rules/load';
import type { PlayerId } from '../core/ids';
import { sidebarEdge } from '../ui/layout';
import { unitPips } from '../ui/pips';
import type { SidebarModel } from '../ui/sidebarModel';
import { ScrollInputTracker } from '../input/scrollInput';
import { ActorLayer, type SelectionView } from './actorLayer';
import { createPlaceholderAtlas, loadGameAtlas, type SpriteAtlas, type TileAtlas } from './atlas';
import { BitmapText } from './bitmapText';
import { PlacementLayer } from './placementLayer';
import { ShadowLayer } from './shadowLayer';
import { ShroudLayer, type RevealSource } from './shroudLayer';
import { SmudgeLayer } from './smudgeLayer';
import { Camera, cameraBounds, type Dir } from './camera';
import { CursorLayer, loadCursorAtlas } from './cursorLayer';
import { DebugOverlay } from './debugOverlay';
import { EffectsLayer } from './effectsLayer';
import { PathOverlay } from './pathOverlay';
import { SelectionLayer, type GroupSource } from './selectionLayer';
import type { RadarMap } from './radar';
import { loadSidebarAtlas, Sidebar } from './sidebar';
import { TerrainLayer } from './terrainLayer';
import { LOGICAL_HEIGHT, LOGICAL_WIDTH, TACTICAL_HEIGHT, TACTICAL_WIDTH, fitScreen } from './view';

export class GameRenderer {
  private readonly world = new Container();
  private readonly sidebar: Sidebar;
  private sidebarSource: { model: SidebarModel; state: () => WorldState; rules: () => Rules; player: PlayerId } | null = null;
  /** Pointer in logical pixels (unclamped), for the sidebar's edge scroll rule. */
  private pointer = { x: -1, y: -1 };
  private readonly debug: DebugOverlay;
  private readonly shadows = new ShadowLayer(TACTICAL_WIDTH, TACTICAL_HEIGHT);
  /** Status line in the bitmap font; a plain Text only if the glyph sheet failed to load (so load errors still show). */
  private readonly status: BitmapText | Text;
  private readonly atlas: TileAtlas;
  private readonly input: ScrollInputTracker;
  private terrain: TerrainLayer | null = null;
  private actors: ActorLayer | null = null;
  private marks: SelectionLayer | null = null;
  private effects: EffectsLayer | null = null;
  private smudges: SmudgeLayer | null = null;
  private ghost: PlacementLayer | null = null;
  private shroud: ShroudLayer | null = null;
  private revealSource: RevealSource | null = null;
  private paths: PathOverlay | null = null;
  private camera: Camera | null = null;
  /** Width in cells of the map set last, to turn event cells into x, y. */
  private mapW = 0;
  /** The player whose shroud and minimap are drawn (set by attachWorld). */
  private localPlayer = 0;
  private readonly frameHooks: ((dtMs: number) => void)[] = [];
  /** Layers over the tactical view (addOverlay); the last child is a marker the others go under. */
  private readonly overlays = new Container();
  /** The game cursor, drawn last (card 502). */
  readonly cursor: CursorLayer;
  private readonly keyHooks: ((e: KeyboardEvent) => void)[] = [];

  private constructor(
    private readonly app: Application,
    /** The game view's sprites, or null if they failed to load. */
    readonly art: SpriteAtlas | null,
    /** The sidebar's sprites (chrome, cameos, emblems, glyphs), or null if they failed to load. */
    uiArt: SpriteAtlas | null,
    /** The cursor sprites, or null if they failed to load (the system cursor stays). */
    cursorArt: SpriteAtlas | null = null,
  ) {
    this.atlas = createPlaceholderAtlas();
    this.sidebar = new Sidebar(uiArt);
    this.debug = new DebugOverlay(art);
    if (art) {
      const status = new BitmapText(art, 'm5x7', 0xd0d0d0);
      status.wrapWidth = TACTICAL_WIDTH - 16;
      status.container.position.set(8, 8);
      this.status = status;
    } else {
      this.status = new Text({ text: '', style: { fontFamily: 'monospace', fontSize: 10, fill: 0xd0d0d0, wordWrap: true, wordWrapWidth: TACTICAL_WIDTH - 16 } });
      this.status.position.set(8, 8);
    }
    const statusView = this.status instanceof BitmapText ? this.status.container : this.status;
    this.overlays.addChild(new Container());
    this.cursor = new CursorLayer(app.canvas, cursorArt);
    // Pixi sets the canvas cursor on pointer moves; keep it hidden while the game draws its own.
    if (this.cursor.active) app.renderer.events.cursorStyles.default = 'none';
    app.stage.addChild(this.world, this.sidebar.container, statusView, this.overlays, this.debug.container, this.cursor.container);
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
    const track = (e: PointerEvent): void => {
      const rect = app.canvas.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      this.pointer = {
        x: Math.floor(((e.clientX - rect.left) * LOGICAL_WIDTH) / rect.width),
        y: Math.floor(((e.clientY - rect.top) * LOGICAL_HEIGHT) / rect.height),
      };
    };
    window.addEventListener('pointermove', track);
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
    const base = import.meta.env.BASE_URL;
    const [art, uiArt, cursorArt] = await Promise.all([loadGameAtlas(base), loadSidebarAtlas(base), loadCursorAtlas(base)]);
    const r = new GameRenderer(app, art, uiArt, cursorArt);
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

  /**
   * Puts a layer over the tactical view, above the world, the sidebar and
   * the status line and under the F3 readout and the cursor. Later layers
   * draw over earlier ones.
   */
  addOverlay(layer: Container): void {
    this.overlays.addChildAt(layer, Math.max(0, this.overlays.children.length - 1));
  }

  /**
   * The overlay layer itself. Its last child is a marker: insert at
   * `children.length - 1` (as addOverlay does) to stay under later layers.
   */
  get overlayLayer(): Container {
    return this.overlays;
  }

  /** True when the camera can still move in a direction (false gives the no-scroll cursor, card 502). */
  canScroll(dir: Dir): boolean {
    return this.camera?.canScroll(dir) ?? false;
  }

  /** Extra lines for the F3 readout, read when it redraws. */
  setDebugLines(source: () => string[]): void {
    this.debug.setLines(source);
  }

  /**
   * What the sidebar draws (card 406): the model main.ts updates each frame
   * and the world it reads. Until this is set the sidebar shows its chrome only.
   */
  setSidebarSource(source: { model: SidebarModel; state: () => WorldState; rules: () => Rules; player: PlayerId }): void {
    this.sidebarSource = source;
  }

  /** Shows a line of text over the tactical view (loading and errors). Empty hides it. */
  setStatus(text: string): void {
    if (this.status instanceof BitmapText) {
      this.status.setText(text);
      this.status.container.visible = text !== '';
    } else {
      this.status.text = text;
      this.status.visible = text !== '';
    }
  }

  /**
   * Overrides where the shroud layer reads the revealed cells. Null, the
   * default, means the attached world's own layer for the local player
   * (card 501). Takes effect on the next `attachWorld`; call
   * `invalidateShroud` when the layer changes outside the sim's events.
   */
  setRevealSource(source: RevealSource | null): void {
    this.revealSource = source;
  }

  /** Recomputes all the shroud edges. */
  invalidateShroud(): void {
    this.shroud?.invalidate();
  }

  /** The minimap's current geometry, for turning a click on it into a world point (card 501). */
  get radar(): RadarMap {
    return this.sidebar.radarMap;
  }

  /** Feeds a sim event to the effects (fired, impact, destroyed) and the infantry fire anims. */
  simEvent(e: SimEvent): void {
    if (e.kind === 'fired') this.actors?.noteFired(e);
    // Card 404: ore growth, spread and scooping redraw that cell's terrain chunk and radar pixel.
    if (e.kind === 'resourceChanged' && this.mapW > 0) this.invalidateCell(e.cell % this.mapW, Math.floor(e.cell / this.mapW));
    // Card 501: the local player's reveal changes redraw only those shroud cells and radar pixels.
    if ((e.kind === 'cellRevealed' || e.kind === 'cellShrouded') && e.player === this.localPlayer) {
      this.shroud?.invalidateCells(e.cells);
      this.sidebar.invalidateCells(e.cells);
    }
    this.effects?.handle(e);
  }

  /** Hands a loaded map to the renderer and centers the view on the first start. */
  setMap(map: GameMap): void {
    this.terrain?.destroy();
    this.terrain = new TerrainLayer(this.app.renderer, map, this.atlas);
    this.mapW = map.w;
    this.world.addChildAt(this.terrain.container, 0);
    this.sidebar.setMap(map);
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
  ): { actors: ActorLayer; marks: SelectionLayer; ghost: PlacementLayer; effects: EffectsLayer } {
    this.actors?.destroy();
    this.effects?.destroy();
    this.marks?.destroy();
    this.smudges?.destroy();
    this.ghost?.destroy();
    this.shroud?.destroy();
    const wasShown = this.paths?.visible ?? false;
    this.paths?.destroy();
    this.paths = new PathOverlay(state, selection);
    if (wasShown) this.paths.toggle();
    const art = this.art;
    this.sidebar.setPlayer(state.players[localPlayer]?.faction ?? 'concord');
    this.localPlayer = localPlayer;
    const fog = rules?.flags.fogRehides === true;
    this.sidebar.attachWorld(state, localPlayer, fog);
    const actors = new ActorLayer(state, rules, art, this.shadows);
    // Card 501: enemies where the local player cannot see are not drawn.
    actors.hidden = (a) => !actorVisibleTo(state, localPlayer, a, fog);
    this.actors = actors;
    this.effects = new EffectsLayer(state, actors, rules, art);
    this.smudges = new SmudgeLayer(state);
    this.ghost = new PlacementLayer(state, rules, localPlayer, art);
    const bit = 1 << localPlayer;
    this.shroud = new ShroudLayer(state.map.w, state.map.h, art, this.revealSource ?? (() => ({ cells: state.revealed, bit })));
    this.marks = new SelectionLayer(state, selection, groups, (id, x, y) => actors.drawPosition(id, x, y), rules, art);
    // Card 406: harvester load pips (card 404's cargo and gems out of capacity), aircraft ammo otherwise.
    this.marks.pipSource = { pips: (a) => unitPips(rules, a) };
    // Smudges (card 401) lie on the terrain; the path and zone overlay (F4) sits between the terrain and the units;
    // then the shadows of everything (card 607), the actors, effects, the placement ghost (card 401), the shroud
    // over all of the world, and the selection marks on top.
    this.world.addChild(
      this.smudges.container,
      this.paths.container,
      this.shadows.container,
      this.actors.container,
      this.effects.container,
      this.ghost.container,
      this.shroud.container,
      this.marks.container,
    );
    return { actors, marks: this.marks, ghost: this.ghost, effects: this.effects };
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
    this.sidebar.invalidateCells([y * this.mapW + x]);
  }

  private frame(ticker: Ticker): void {
    const dt = ticker.deltaMS;
    for (const hook of this.frameHooks) hook(ticker.elapsedMS);
    this.debug.sample(dt);
    const cam = this.camera;
    const sb = this.sidebarSource;
    if (cam && this.terrain) {
      const input = this.input.read();
      input.edge = sidebarEdge(input.edge, this.pointer.x, this.pointer.y);
      cam.update(dt, input);
      this.world.position.set(-cam.x, -cam.y);
      this.terrain.update(cam.x, cam.y, TACTICAL_WIDTH, TACTICAL_HEIGHT);
      this.smudges?.update(cam.x, cam.y, TACTICAL_WIDTH, TACTICAL_HEIGHT);
      this.paths?.update(cam.x, cam.y, TACTICAL_WIDTH, TACTICAL_HEIGHT);
      this.shadows.begin();
      this.actors?.update(cam.x, cam.y, TACTICAL_WIDTH, TACTICAL_HEIGHT);
      this.shadows.end(this.app.renderer, cam.x, cam.y);
      this.effects?.update(cam.x, cam.y, TACTICAL_WIDTH, TACTICAL_HEIGHT);
      this.ghost?.update();
      this.shroud?.update(cam.x, cam.y, TACTICAL_WIDTH, TACTICAL_HEIGHT);
      this.marks?.update();
      this.sidebar.setView(cam.x, cam.y);
    }
    // After the camera moved, so the minimap's view box is this frame's.
    if (sb) this.sidebar.update(sb.model, sb.state(), sb.rules(), sb.player, dt);
    this.debug.update(dt, this.terrain?.stats() ?? null, cam?.x ?? 0, cam?.y ?? 0, cam?.currentInertia ?? 0, this.spriteCount());
    this.cursor.update(dt);
  }

  /**
   * Sprites drawn in the world this frame: terrain chunks, smudge marks,
   * shadows, actors, effects, the ghost, the shroud and the HUD marks.
   */
  spriteCount(): number {
    return (
      (this.terrain?.stats().visible ?? 0) +
      (this.smudges?.spriteCount ?? 0) +
      this.shadows.count +
      (this.actors?.stats().sprites ?? 0) +
      (this.effects?.spriteCount ?? 0) +
      (this.ghost?.spriteCount ?? 0) +
      (this.shroud?.spriteCount ?? 0) +
      (this.marks?.spriteCount ?? 0)
    );
  }
}
