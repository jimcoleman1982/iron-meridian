/**
 * F7 AI overlay (card 1101, research/05 "What this means" item 10). Shows
 * what the AI foundations see, for tuning by eye:
 * - a panel per player: AI or human, view mode at its difficulty, funds,
 *   power margin, structure, harvester and unit counts, what the view
 *   knows of the enemy and the threat at its base; then the squads, rally
 *   points, next wave timer and chosen targets that cards 1102 and 1103
 *   fill in through `setAiDebugSource` (shown as "none" until then),
 * - on the map: ore (yellow) and gem (cyan) clusters with their value,
 *   chokepoints (magenta map hints, orange computed), expansion sites
 *   (squares in the owning start's color) and each player's base circle
 *   (cost-weighted centroid and radius).
 * Render-side only: it reads the world through src/sim/ai and never
 * changes it. The base estimate is memoized per tick in the sim, so
 * reading it every frame cannot change what the AI sees.
 */
import { Container, Graphics } from 'pixi.js';
import { CELL_PX } from '../core/fixed';
import type { PlayerId } from '../core/ids';
import { basesOf, clusterValue, createSimView, getMapAnalysis, type Difficulty } from '../sim/ai';
import type { World } from '../sim/world';
import type { SpriteAtlas } from './atlas';
import { BitmapText } from './bitmapText';
import type { GameRenderer } from './renderer';
import { TACTICAL_HEIGHT, TACTICAL_WIDTH } from './view';

/** A cell for the overlay. */
export interface AiDebugPoint {
  x: number;
  y: number;
}

/** What an AI player reports for the overlay (cards 1102 and 1103 fill it). */
export interface AiDebugInfo {
  player: PlayerId;
  difficulty?: Difficulty;
  /** Current manager or urgency, free text. */
  state?: string;
  squads?: (AiDebugPoint & { size: number; label?: string })[];
  rally?: AiDebugPoint[];
  /** Ticks to the next attack wave, null when none is planned. */
  nextWaveTicks?: number | null;
  targets?: (AiDebugPoint & { label?: string })[];
}

let debugSource: (() => readonly AiDebugInfo[]) | null = null;

/** Registers where the overlay reads the AI managers' state (cards 1102 and 1103). */
export function setAiDebugSource(source: (() => readonly AiDebugInfo[]) | null): void {
  debugSource = source;
}

/** Difficulty assumed for a player with no AI report yet. */
export const DEFAULT_OVERLAY_DIFFICULTY: Difficulty = 'normal';

const PLAYER_COLORS: readonly number[] = [0x4a90ff, 0xff5040, 0x50d050, 0xffd040, 0xd070ff, 0x40e0e0, 0xff9030, 0xe0e0e0];
const ORE_COLOR = 0xe8c040;
const GEM_COLOR = 0x40e8ff;
const HINT_COLOR = 0xff40ff;
const COMPUTED_COLOR = 0xff9020;
const SQUAD_COLOR = 0xffffff;
const TARGET_COLOR = 0xff2020;
/** Panel text redraws per second. */
const TEXT_HZ = 4;
/** Base threat is counted within the base radius plus this many cells. */
const THREAT_MARGIN = 6;

export class AiOverlay {
  readonly container = new Container();
  private readonly map = new Container();
  private readonly g = new Graphics();
  private readonly mask = new Graphics();
  private readonly panelBg = new Graphics();
  private readonly panel: BitmapText;
  private readonly labels: BitmapText[] = [];
  private refresh = 0;

  constructor(
    private readonly art: SpriteAtlas | null,
    private readonly world: () => World,
  ) {
    this.panel = new BitmapText(art, 'm5x7', 0xf0f0a0);
    this.panel.container.position.set(4, 20);
    this.mask.rect(0, 0, TACTICAL_WIDTH, TACTICAL_HEIGHT).fill(0xffffff);
    this.map.addChild(this.g);
    this.map.mask = this.mask;
    this.container.addChild(this.mask, this.map, this.panelBg, this.panel.container);
    this.container.visible = false;
  }

  toggle(): void {
    this.container.visible = !this.container.visible;
    this.refresh = 0;
  }

  get visible(): boolean {
    return this.container.visible;
  }

  private label(i: number): BitmapText {
    let t = this.labels[i];
    if (!t) {
      t = new BitmapText(this.art, 'm5x7', 0xffffff);
      this.labels.push(t);
      this.map.addChild(t.container);
    }
    t.container.visible = true;
    return t;
  }

  /** Redraws for the camera's top-left world pixel. */
  update(dtMs: number, camX: number, camY: number): void {
    if (!this.container.visible) return;
    const world = this.world();
    const state = world.state;
    const analysis = getMapAnalysis(world);
    const reports = debugSource?.() ?? [];
    const g = this.g;
    g.clear();
    const px = (cell: number): number => cell * CELL_PX - camX;
    const py = (cell: number): number => cell * CELL_PX - camY;
    const mid = (cell: number): number => cell * CELL_PX + (CELL_PX >> 1);
    let used = 0;
    const text = (s: string, x: number, y: number, tint: number): void => {
      const t = this.label(used++);
      t.setTint(tint);
      t.setText(s);
      t.container.position.set(Math.round(x), Math.round(y));
    };

    // Ore and gem clusters: tinted cells and the live value at the center.
    const w = state.map.w;
    for (const c of analysis.clusters) {
      const color = c.type === 'ore' ? ORE_COLOR : GEM_COLOR;
      for (const cell of c.cells) {
        const x = cell % w;
        const y = (cell - x) / w;
        g.rect(px(x), py(y), CELL_PX, CELL_PX).fill({ color, alpha: 0.25 });
      }
      g.rect(px(c.x) + 6, py(c.y) + 6, CELL_PX - 12, CELL_PX - 12).stroke({ width: 1, color });
      text(`${c.type === 'ore' ? 'ore' : 'gems'} ${clusterValue(state, world.rules, c)}`, px(c.x) - 8, py(c.y) - 9, color);
    }

    // Chokepoints.
    for (const k of analysis.chokepoints) {
      const color = k.source === 'map' ? HINT_COLOR : COMPUTED_COLOR;
      g.circle(mid(k.x) - camX, mid(k.y) - camY, k.r * CELL_PX + (CELL_PX >> 1)).stroke({ width: 1, color });
      text(k.source === 'map' ? 'choke' : `choke w${k.width}`, px(k.x) - 6, py(k.y) + 4, color);
    }

    // Expansion sites per start.
    analysis.expansions.forEach((list, start) => {
      const color = PLAYER_COLORS[start % PLAYER_COLORS.length]!;
      for (const e of list) g.rect(px(e.x) + 3, py(e.y) + 3, CELL_PX - 6, CELL_PX - 6).stroke({ width: 2, color });
    });

    // Base circles: cost-weighted centroid and radius.
    for (const b of basesOf(world)) {
      if (b.source === 'none' || state.players[b.player]?.defeated) continue;
      const color = PLAYER_COLORS[b.player % PLAYER_COLORS.length]!;
      const cx = mid(b.x) - camX;
      const cy = mid(b.y) - camY;
      g.circle(cx, cy, b.radius * CELL_PX + (CELL_PX >> 1)).stroke({ width: 2, color });
      g.moveTo(cx - 6, cy).lineTo(cx + 6, cy).moveTo(cx, cy - 6).lineTo(cx, cy + 6).stroke({ width: 2, color });
      text(`P${b.player} base r${b.radius}`, cx + 8, cy + 4, color);
    }

    // What the AI managers report (cards 1102 and 1103).
    for (const r of reports) {
      for (const s of r.squads ?? []) {
        g.circle(mid(s.x) - camX, mid(s.y) - camY, 8).stroke({ width: 1, color: SQUAD_COLOR });
        text(s.label ?? `squad ${s.size}`, px(s.x) + 12, py(s.y), SQUAD_COLOR);
      }
      const color = PLAYER_COLORS[r.player % PLAYER_COLORS.length]!;
      for (const p of r.rally ?? []) g.poly([mid(p.x) - camX, py(p.y) + 2, px(p.x) + CELL_PX - 2, mid(p.y) - camY, mid(p.x) - camX, py(p.y) + CELL_PX - 2, px(p.x) + 2, mid(p.y) - camY]).stroke({ width: 2, color });
      for (const t of r.targets ?? []) {
        const tx = mid(t.x) - camX;
        const ty = mid(t.y) - camY;
        g.moveTo(tx - 8, ty - 8).lineTo(tx + 8, ty + 8).moveTo(tx + 8, ty - 8).lineTo(tx - 8, ty + 8).stroke({ width: 2, color: TARGET_COLOR });
        if (t.label) text(t.label, tx + 10, ty - 4, TARGET_COLOR);
      }
    }
    for (let i = used; i < this.labels.length; i++) this.labels[i]!.container.visible = false;

    this.refresh -= dtMs;
    if (this.refresh > 0) return;
    this.refresh = 1000 / TEXT_HZ;
    this.panel.setText(this.panelLines(world, reports).join('\n'));
    this.panelBg
      .clear()
      .rect(0, 16, Math.ceil(this.panel.width) + 8, Math.ceil(this.panel.height) + 6)
      .fill({ color: 0x000000, alpha: 0.6 });
  }

  private panelLines(world: World, reports: readonly AiDebugInfo[]): string[] {
    const state = world.state;
    const analysis = getMapAnalysis(world);
    const ore = analysis.clusters.filter((c) => c.type === 'ore').length;
    const lines = [
      `F7 AI  tick ${state.tick}  clusters ${analysis.clusters.length} (${ore} ore)  chokes ${analysis.chokepoints.length}`,
    ];
    for (const p of state.players) {
      const report = reports.find((r) => r.player === p.id);
      const difficulty = report?.difficulty ?? DEFAULT_OVERLAY_DIFFICULTY;
      const view = createSimView(world, p.id, difficulty);
      const base = view.ownBase();
      const margin = base.powerMargin >= 0 ? `+${base.powerMargin}` : String(base.powerMargin);
      const threat = view.threatNear(base.center.x, base.center.y, base.center.radius + THREAT_MARGIN);
      lines.push(
        `P${p.id} ${p.ai ? 'AI' : 'human'} ${difficulty} ${view.mode}${p.defeated ? ' defeated' : ''}  $${base.funds}  power ${margin}`,
        `  bldg ${base.structureCount}  harv ${base.harvesters.length}  units ${view.units().length}  knows ${view.enemyUnits().length} units ${view.enemyStructures().length} bldg  base threat ${threat.value}`,
      );
      if (p.ai) {
        const wave = report?.nextWaveTicks;
        lines.push(
          `  state ${report?.state ?? 'none'}  squads ${report?.squads?.length ?? 'none'}  rally ${report?.rally?.length ?? 'none'}  next wave ${wave === undefined || wave === null ? 'none' : `${Math.ceil(wave / 15)}s`}  targets ${report?.targets?.length ?? 'none'}`,
        );
      }
    }
    return lines;
  }

  destroy(): void {
    this.container.destroy({ children: true });
  }
}

/**
 * Creates the F7 overlay, puts it over the tactical view and redraws it
 * every frame while shown. `world` is read each frame, so a quick load
 * that swaps the world is followed.
 */
export function installAiOverlay(renderer: GameRenderer, world: () => World): AiOverlay {
  const overlay = new AiOverlay(renderer.art, world);
  renderer.addOverlay(overlay.container);
  renderer.onKey((e) => {
    if (e.code !== 'F7') return;
    e.preventDefault();
    if (!e.repeat) overlay.toggle();
  });
  renderer.onFrame((dtMs) => {
    const cam = renderer.screenToWorld(0, 0);
    overlay.update(dtMs, cam?.x ?? 0, cam?.y ?? 0);
  });
  return overlay;
}
