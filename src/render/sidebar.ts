/**
 * The sidebar (card 406, research/06 sections 2 and 3), drawn in Pixi from
 * the card 606 chrome sprites at the positions in SIDEBAR_LAYOUT, skinned
 * by the local player's faction (`ui.chrome.<concord|directorate>.*`).
 *
 * Top to bottom: the credits tab with LED digits rolling toward the real
 * amount; the radar panel (the faction emblem until the player owns a
 * radar dome, static while the dome is down, the map once radar is online,
 * with the doors opening and closing over it); the repair, sell and map
 * buttons; the two build strips of 64 x 48 cameos (structures left, units
 * right) with the clock wipe, on hold, ready and darkened overlays; the
 * scroll arrows; and the power bar down the left edge with its drain
 * marker. A tooltip with the name and cost shows after a second's hover.
 *
 * What to draw comes from the sidebar model (src/ui/sidebarModel.ts) and
 * the world state; nothing here changes either. Card 501: the map inside
 * the radar window is the minimap (src/render/radar.ts): revealed terrain
 * in flat colors, unit and structure blips, the white view box, fit or
 * zoomed by the Map button.
 *
 * The sidebar has its own small atlas (chrome, cameos, emblems and the
 * glyph sheet), loaded next to the game's. If it fails to load, flat
 * rectangles stand in so the game stays playable.
 */
import { Container, Graphics, Sprite, Texture } from 'pixi.js';
import type { PlayerId } from '../core/ids';
import type { GameMap } from '../sim/map/types';
import type { Rules } from '../sim/rules/load';
import type { WorldState } from '../sim/types';
import { ledGlyphs } from '../ui/credits';
import type { IconView } from '../ui/icons';
import { CAMEO_H, CAMEO_W, CREDITS_LED, POWER_BAR, SIDEBAR_LAYOUT as L, type Column } from '../ui/layout';
import { isPowerId, powerName, powerOf, powerTooltip, powerView } from '../ui/powers';
import type { RadarView, SidebarModel } from '../ui/sidebarModel';
import { heldPower, supportPowerRecord } from '../sim/systems/supportPowers';
import { SpriteAtlas } from './atlas';
import type { SheetDef } from './atlasData';
import { BitmapText } from './bitmapText';
import { FACTION_RAMPS } from './houseColors';
import { RadarMap } from './radar';
import { TACTICAL_HEIGHT, TACTICAL_WIDTH } from './view';

/** Sheet groups the sidebar draws from. */
export const SIDEBAR_SHEET_GROUPS: readonly string[] = ['chrome', 'cameos', 'emblems', 'font'];

const sidebarLoads = new Map<string, Promise<SpriteAtlas | null>>();

/** The sidebar's sprites, loaded once per base URL. Null (with a warning) when loading fails. */
export function loadSidebarAtlas(baseUrl: string): Promise<SpriteAtlas | null> {
  let pending = sidebarLoads.get(baseUrl);
  if (!pending) {
    const wanted = (s: SheetDef): boolean => SIDEBAR_SHEET_GROUPS.includes(s.id.replace(/(_[a-z])?\d+$/, ''));
    pending = SpriteAtlas.load(baseUrl, { sheets: wanted }).catch((e: unknown) => {
      console.warn('Sidebar sprites did not load; drawing flat stand-ins.', e);
      return null;
    });
    sidebarLoads.set(baseUrl, pending);
  }
  return pending;
}

/** Skin for a faction id (the chrome comes in the two faction skins). */
export function skinOf(faction: string): 'concord' | 'directorate' {
  return faction === 'directorate' ? 'directorate' : 'concord';
}

/** Blink helper: true in the first half of every `periodMs`. */
const blinkOn = (timeMs: number, periodMs: number): boolean => Math.floor(timeMs / (periodMs / 2)) % 2 === 0;

/** Overlays an icon shows for its state: the clock step (or -1), the label overlay, the dark shade. */
export function iconOverlays(view: IconView, timeMs: number, refusedMs: number): { clock: number; label: 'hold' | 'ready' | null; dark: boolean } {
  const steps = 54;
  const clock = (view.kind === 'building' || view.kind === 'held') && view.step < steps ? view.step : -1;
  const label = view.kind === 'held' ? 'hold' : view.kind === 'ready' && blinkOn(timeMs, 500) ? 'ready' : null;
  const flashing = refusedMs > 0 && blinkOn(refusedMs, 200);
  return { clock, label, dark: view.kind === 'dark' || flashing };
}

const PANEL = 0x2a2e33;
const WELL = 0x101214;
const RADAR_BG = 0x000000;
/** Doors anim: 4 frames at 8 per second. */
const DOOR_FRAME_MS = 125;
const DOOR_FRAMES = 4;
/** Radar static: 8 frames at 15 per second. */
const STATIC_FRAME_MS = 1000 / 15;

interface IconSprites {
  root: Container;
  cameo: Sprite;
  clock: Sprite;
  label: Sprite;
  dark: Sprite;
  /** Flat stand-in when there is no cameo sprite. */
  stand: Graphics;
  /** Card 802: the dark band behind a support power's name. */
  band: Graphics;
  name: BitmapText;
  shownId: string;
}

export class Sidebar {
  readonly container = new Container();
  private readonly art: SpriteAtlas | null;
  private skin: 'concord' | 'directorate' = 'concord';
  private faction = 'concord';
  private ramp: string | undefined;
  private readonly chrome = new Container();
  private readonly tab = new Sprite();
  private readonly led: Sprite[] = [];
  private readonly ledLayer = new Container();
  private readonly radarLayer = new Container();
  private readonly emblem = new Sprite();
  private readonly staticNoise = new Sprite();
  private readonly doors = new Sprite();
  private readonly radarFrame = new Sprite();
  /** Card 501: the minimap. */
  readonly radarMap = new RadarMap();
  /** Camera top-left in world pixels, for the minimap's view box and zoom. */
  private camera = { x: 0, y: 0 };
  private readonly buttons: Record<'repair' | 'sell' | 'map', Sprite> = { repair: new Sprite(), sell: new Sprite(), map: new Sprite() };
  private readonly arrows: { up: Sprite; down: Sprite }[] = [
    { up: new Sprite(), down: new Sprite() },
    { up: new Sprite(), down: new Sprite() },
  ];
  private readonly columns: Container[] = [new Container(), new Container()];
  private readonly pools: IconSprites[][] = [[], []];
  private readonly fill = new Sprite();
  private readonly marker = new Sprite();
  private readonly tooltip = new Container();
  private readonly tooltipBox = new Graphics();
  private readonly tooltipText: BitmapText;
  private readonly fallback = new Graphics();
  private lastRadar: RadarView = 'emblem';
  private doorsMs = -1;
  private doorsAnim: 'on' | 'off' = 'on';

  constructor(art: SpriteAtlas | null) {
    this.art = art;
    this.tooltipText = new BitmapText(art, 'm5x7', 0xf0e6c8);
    const radarBg = new Graphics().rect(L.radar.window.x, L.radar.window.y, L.radar.window.w, L.radar.window.h).fill(RADAR_BG);
    this.radarLayer.addChild(radarBg, this.radarMap.container, this.emblem, this.staticNoise, this.doors);
    for (let c = 0; c < 2; c++) {
      const col = L.columns[c]!;
      // Icons sliding past the ends of the column are clipped to its four slots.
      const mask = new Graphics().rect(col.x, col.y, col.w, col.slotH * col.slots).fill(0xffffff);
      this.columns[c]!.addChild(mask);
      this.columns[c]!.mask = mask;
    }
    this.tooltip.addChild(this.tooltipBox, this.tooltipText.container);
    this.tooltip.visible = false;
    this.container.addChild(
      this.fallback,
      this.chrome,
      this.columns[0]!,
      this.columns[1]!,
      this.radarLayer,
      this.radarFrame,
      this.tab,
      this.ledLayer,
      this.buttons.repair,
      this.buttons.sell,
      this.buttons.map,
      this.arrows[0]!.up,
      this.arrows[0]!.down,
      this.arrows[1]!.up,
      this.arrows[1]!.down,
      this.fill,
      this.marker,
      this.tooltip,
    );
    this.buildChrome();
  }

  /** A sprite frame's texture and offsets, or null when the sprite is missing. */
  private frame(id: string, anim: string, step = 0, ramp?: string): { texture: Texture; dx: number; dy: number } | null {
    const f = this.art?.getFrame(id, anim, 0, step, ramp);
    return f ? { texture: f.texture, dx: f.dx, dy: f.dy } : null;
  }

  /** Points a sprite at a frame drawn with its pivot at (x, y); hides it when the frame is missing. */
  private show(s: Sprite, id: string, anim: string, x: number, y: number, step = 0, ramp?: string): boolean {
    const f = this.frame(id, anim, step, ramp);
    if (!f) {
      s.visible = false;
      return false;
    }
    s.texture = f.texture;
    s.position.set(x + f.dx, y + f.dy);
    s.visible = true;
    return true;
  }

  /** Sets the faction skin and house colors for the local player. */
  setPlayer(faction: string): void {
    const skin = skinOf(faction);
    this.faction = faction;
    this.ramp = FACTION_RAMPS[faction];
    if (this.ramp) this.art?.prepareRamp(this.ramp);
    if (skin !== this.skin) {
      this.skin = skin;
      this.buildChrome();
    }
    for (const pool of this.pools) for (const icon of pool) icon.shownId = '';
  }

  /** The fixed chrome pieces: panels, the power bar frame, the radar frame and the emblem. */
  private buildChrome(): void {
    for (const child of this.chrome.removeChildren()) child.destroy();
    const c = `ui.chrome.${this.skin}`;
    const add = (id: string, anim: string, x: number, y: number, h?: number): void => {
      const s = new Sprite();
      if (!this.show(s, id, anim, x, y)) return;
      if (h !== undefined) s.height = h;
      this.chrome.addChild(s);
    };
    add(`${c}.panel_top`, 'idle', L.panelTop.x, L.panelTop.y);
    add(`${c}.panel_strip`, 'idle', L.panelStrip.x, L.panelStrip.y);
    add(`${c}.panel_bottom`, 'idle', L.panelBottom.x, L.panelBottom.y);
    add(`${c}.power_frame`, 'top', POWER_BAR.x, POWER_BAR.top);
    add(`${c}.power_frame`, 'mid', POWER_BAR.x, POWER_BAR.top + POWER_BAR.cap, POWER_BAR.bottom - POWER_BAR.top - 2 * POWER_BAR.cap);
    add(`${c}.power_frame`, 'bottom', POWER_BAR.x, POWER_BAR.bottom - POWER_BAR.cap);
    this.show(this.radarFrame, `${c}.radar_frame`, 'idle', L.radar.x, L.radar.y);
    const emblem = `ui.emblem.${this.faction}.128`;
    const sp = this.art?.sprite(emblem);
    const w = L.radar.window;
    if (sp) this.show(this.emblem, emblem, 'idle', w.x + Math.floor((w.w - sp.canvas[0]) / 2), w.y + Math.floor((w.h - sp.canvas[1]) / 2));
    else this.emblem.visible = false;
    // Flat stand-ins under everything, seen only where a sprite is missing.
    this.fallback.clear();
    this.fallback.rect(L.x, 0, L.width, 400).fill(PANEL);
    for (const col of L.columns) this.fallback.rect(col.x, col.y, col.w, col.slotH * col.slots).fill(WELL);
    this.fallback.rect(POWER_BAR.fillX, POWER_BAR.fillTop, POWER_BAR.fillW, POWER_BAR.fillBottom - POWER_BAR.fillTop).fill(WELL);
  }

  // ---------------------------------------------------------------- radar map (card 501)

  /** A new map for the minimap. */
  setMap(map: GameMap): void {
    this.radarMap.setMap(map);
  }

  /** The world and local player the minimap shows. */
  attachWorld(state: WorldState, player: PlayerId, fog = false): void {
    this.radarMap.attach(state, player, fog);
  }

  /** Cells whose terrain, resources or shroud changed: the minimap repaints them. */
  invalidateCells(cells: readonly number[]): void {
    this.radarMap.invalidateCells(cells);
  }

  /** Follows the camera (world pixels) for the view box and the zoomed view. */
  setView(camX: number, camY: number): void {
    this.camera = { x: camX, y: camY };
  }

  // ---------------------------------------------------------------- per frame

  /** Draws the model for the local player. Call after the model's own update this frame. */
  update(model: SidebarModel, state: WorldState, rules: Rules, player: PlayerId, dtMs: number): void {
    const p = state.players[player];
    if (p && p.faction !== this.faction) this.setPlayer(p.faction);
    const c = `ui.chrome.${this.skin}`;
    // Credits tab and LED digits.
    this.show(this.tab, `${c}.tab`, model.moneyFlashMs > 0 && blinkOn(model.moneyFlashMs, 300) ? 'flash' : 'normal', L.x, 0);
    this.drawLed(ledGlyphs(model.credits.shown, CREDITS_LED.places));
    // Radar panel.
    this.zoom = model.modes.mapZoom;
    this.drawRadar(model.radar, model.timeMs, dtMs);
    // Buttons.
    const held = (kind: string, key: string): boolean => {
      const h = model.pressed;
      return h !== null && ((h.kind === 'button' && kind === 'button' && h.button === key) || (h.kind === 'arrow' && kind === 'arrow' && `${h.column}${h.dir}` === key));
    };
    const b = L.buttons;
    this.show(this.buttons.repair, `${c}.repair`, model.modes.repair || held('button', 'repair') ? 'pressed' : 'normal', b.repair.x, b.repair.y);
    this.show(this.buttons.sell, `${c}.sell`, model.modes.sell || held('button', 'sell') ? 'pressed' : 'normal', b.sell.x, b.sell.y);
    // Card 501: the zoom is offered only where it shows more than the fit (research/06 section 2.3).
    const zoomable = model.radar === 'online' && this.radarMap.zoomAvailable;
    const mapState = !zoomable ? 'disabled' : model.modes.mapZoom || held('button', 'map') ? 'pressed' : 'normal';
    this.show(this.buttons.map, `${c}.map`, mapState, b.map.x, b.map.y);
    // Strips and arrows.
    for (let col = 0; col < 2; col++) {
      const strip = model.strips[col as Column];
      const a = L.arrows[col]!;
      for (const dir of ['up', 'down'] as const) {
        const st = !strip.canScroll(dir) ? 'disabled' : held('arrow', `${col}${dir}`) ? 'pressed' : 'normal';
        this.show(this.arrows[col]![dir], `${c}.arrow_${dir}`, st, a[dir].x, a[dir].y);
      }
      this.drawColumn(col as Column, model, state, rules);
    }
    // Power bar: fill from the bottom of the well, drain marker at its level.
    const fillH = Math.max(0, Math.min(POWER_BAR.fillBottom - POWER_BAR.fillTop, model.powerFill.value));
    if (fillH > 0 && this.show(this.fill, 'ui.chrome.shared.power_fill', model.powerColor, POWER_BAR.fillX, POWER_BAR.fillBottom - fillH)) {
      this.fill.height = fillH;
    } else this.fill.visible = false;
    this.show(this.marker, 'ui.chrome.shared.power_marker', 'idle', POWER_BAR.x, POWER_BAR.fillBottom - model.powerMarker.value);
    // Tooltip.
    this.drawTooltip(model, rules, state);
  }

  private drawLed(glyphs: string[]): void {
    const right = CREDITS_LED.x + (CREDITS_LED.places + 1) * CREDITS_LED.advance;
    let x = right - glyphs.length * CREDITS_LED.advance;
    let used = 0;
    for (const g of glyphs) {
      let s = this.led[used];
      if (!s) {
        s = new Sprite();
        this.led.push(s);
        this.ledLayer.addChild(s);
      }
      this.show(s, `font.led.${g}`, 'idle', x, CREDITS_LED.y + CREDITS_LED.height);
      x += CREDITS_LED.advance;
      used++;
    }
    for (let i = used; i < this.led.length; i++) this.led[i]!.visible = false;
  }

  /** The Map button's zoom, from the model each frame. */
  private zoom = false;

  private drawRadar(view: RadarView, timeMs: number, dtMs: number): void {
    if (view !== this.lastRadar) {
      // Doors close over the map going down and open over it coming up.
      if (view === 'online' || this.lastRadar === 'online') {
        this.doorsAnim = view === 'online' ? 'on' : 'off';
        this.doorsMs = 0;
      }
      this.lastRadar = view;
    }
    const w = L.radar.window;
    const online = view === 'online';
    // The map shows while online, and stays under the doors while they close on it.
    const mapShown = online || (this.doorsMs >= 0 && this.doorsAnim === 'off');
    this.radarMap.update({ x: this.camera.x, y: this.camera.y, w: TACTICAL_WIDTH, h: TACTICAL_HEIGHT }, this.zoom && this.radarMap.zoomAvailable, mapShown);
    this.emblem.visible = view === 'emblem' && this.art?.has(`ui.emblem.${this.faction}.128`) === true;
    if (view === 'static' && !mapShown) this.show(this.staticNoise, 'ui.chrome.shared.radar_static', 'idle', w.x, w.y, Math.floor(timeMs / STATIC_FRAME_MS));
    else this.staticNoise.visible = false;
    if (this.doorsMs >= 0) {
      const step = Math.floor(this.doorsMs / DOOR_FRAME_MS);
      if (step >= DOOR_FRAMES) {
        this.doorsMs = -1;
        this.doors.visible = false;
      } else {
        this.show(this.doors, `ui.chrome.${this.skin}.radar_doors`, this.doorsAnim, w.x, w.y, step);
        this.doorsMs += dtMs;
      }
    } else this.doors.visible = false;
  }

  private iconSprites(col: Column, i: number): IconSprites {
    const pool = this.pools[col]!;
    let icon = pool[i];
    if (!icon) {
      const root = new Container();
      icon = {
        root,
        cameo: new Sprite(),
        clock: new Sprite(),
        label: new Sprite(),
        dark: new Sprite(),
        stand: new Graphics(),
        band: new Graphics(),
        name: new BitmapText(this.art, 'm5x7', 0xffffff),
        shownId: '',
      };
      icon.name.wrapWidth = CAMEO_W - 4;
      icon.name.container.position.set(2, 2);
      root.addChild(icon.stand, icon.cameo, icon.band, icon.name.container, icon.clock, icon.label, icon.dark);
      pool.push(icon);
      this.columns[col]!.addChild(root);
    }
    return icon;
  }

  private drawColumn(col: Column, model: SidebarModel, state: WorldState, rules: Rules): void {
    const strip = model.strips[col];
    const x0 = L.columns[col]!.x;
    const y0 = L.columns[col]!.y;
    const visible = strip.visible();
    visible.forEach((v, i) => {
      const icon = this.iconSprites(col, i);
      icon.root.visible = true;
      icon.root.position.set(x0, y0 + v.y);
      if (isPowerId(v.id)) {
        this.drawPowerIcon(icon, v.id, model, state, rules);
        return;
      }
      if (icon.shownId !== v.id) {
        icon.shownId = v.id;
        icon.band.clear();
        const hasCameo = this.show(icon.cameo, `cameo.${this.faction}.${v.id}`, 'idle', 0, 0, 0, this.ramp);
        // Stand-in: a colored plate with the display name, for a def without a cameo.
        icon.stand.clear();
        icon.name.setText(hasCameo ? '' : displayName(rules, v.id, this.faction));
        if (!hasCameo) icon.stand.rect(0, 0, CAMEO_W, CAMEO_H).fill(col === 0 ? 0x3a4a5a : 0x4a3a2a);
      }
      const view = model.iconView(state, rules, v.id);
      const o = iconOverlays(view, model.timeMs, model.refusedFlash(v.id));
      if (o.clock >= 0) this.show(icon.clock, 'ui.chrome.shared.clock', 'wipe', 0, 0, o.clock);
      else icon.clock.visible = false;
      if (o.label) this.show(icon.label, `ui.chrome.shared.${o.label}`, 'idle', 0, 0);
      else icon.label.visible = false;
      if (o.dark) this.show(icon.dark, 'ui.chrome.shared.dark', 'idle', 0, 0);
      else icon.dark.visible = false;
    });
    const pool = this.pools[col]!;
    for (let i = visible.length; i < pool.length; i++) pool[i]!.root.visible = false;
  }

  /**
   * Card 802: a support power icon: the cameo of the structure that gives
   * it with the power's name on a dark band, the charge as the clock wipe,
   * "ready" blinking once charged, darkened when spent or refused.
   */
  private drawPowerIcon(icon: IconSprites, id: string, model: SidebarModel, state: WorldState, rules: Rules): void {
    const power = powerOf(id);
    if (icon.shownId !== id) {
      icon.shownId = id;
      const source = supportPowerRecord(rules, power)?.source ?? '';
      const factions = [this.faction, 'directorate', 'concord'];
      const art = this.art;
      const cameoFaction = factions.find((f) => art?.has(`cameo.${f}.${source}`)) ?? this.faction;
      const hasCameo = this.show(icon.cameo, `cameo.${cameoFaction}.${source}`, 'idle', 0, 0, 0, this.ramp);
      icon.stand.clear();
      if (!hasCameo) icon.stand.rect(0, 0, CAMEO_W, CAMEO_H).fill(0x4a3a2a);
      icon.name.setText(powerName(power).toUpperCase());
      icon.band.clear().rect(0, 0, CAMEO_W, icon.name.height + 3).fill({ color: 0x000000, alpha: 0.6 });
    }
    const sp = heldPower(state.players[model.player], power);
    const view = powerView(rules, sp);
    const refused = model.refusedFlash(id);
    if (view.step >= 0) this.show(icon.clock, 'ui.chrome.shared.clock', 'wipe', 0, 0, view.step);
    else icon.clock.visible = false;
    if (view.ready && blinkOn(model.timeMs, 500)) this.show(icon.label, 'ui.chrome.shared.ready', 'idle', 0, 0);
    else icon.label.visible = false;
    if (view.spent || (refused > 0 && blinkOn(refused, 200))) this.show(icon.dark, 'ui.chrome.shared.dark', 'idle', 0, 0);
    else icon.dark.visible = false;
  }

  private drawTooltip(model: SidebarModel, rules: Rules, state: WorldState): void {
    const tip = model.tooltip();
    if (!tip) {
      this.tooltip.visible = false;
      return;
    }
    const sp = isPowerId(tip.id) ? heldPower(state.players[model.player], powerOf(tip.id)) : undefined;
    const def = rules.unitById[tip.id] ?? rules.structureById[tip.id];
    if (!def && !sp) {
      this.tooltip.visible = false;
      return;
    }
    this.tooltipText.setText(sp ? powerTooltip(rules, sp) : `${displayName(rules, tip.id, this.faction)}  $${def!.cost}`);
    const w = this.tooltipText.width + 6;
    const h = this.tooltipText.height + 2;
    const col = L.columns[tip.column]!;
    // Left of the sidebar, level with the icon, kept on screen.
    const x = L.x - 2 - w;
    const y = Math.max(0, Math.min(400 - h, col.y + tip.slot * col.slotH + 4));
    this.tooltipBox.clear().rect(0, 0, w, h).fill(0x101418).rect(0, 0, w, h).stroke({ width: 1, color: 0xc8a050, alignment: 1 });
    this.tooltipText.container.position.set(3, 1);
    this.tooltip.position.set(x, y);
    this.tooltip.visible = true;
  }

  destroy(): void {
    this.container.destroy({ children: true });
  }
}

/** The name a faction's player sees for a def. */
export function displayName(rules: Pick<Rules, 'unitById' | 'structureById'>, defId: string, faction: string): string {
  const def = rules.unitById[defId] ?? rules.structureById[defId];
  if (!def) return defId;
  const names = def.displayName as Readonly<Record<string, string>>;
  return names[faction] ?? Object.values(names)[0] ?? defId;
}

