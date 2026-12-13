/**
 * The sidebar's UI state (card 406): the two build strips and their
 * scroll, the repair, sell and map modes, the rolling credits, the power
 * bar's animated levels, hover and tooltip timing, pressed arrows and
 * buttons, and the short flashes (a refused icon, low power, money short).
 * The renderer (src/render/sidebar.ts) draws it; the sidebar input
 * (src/input/sidebarInput.ts) changes it and sends commands. Nothing here
 * touches the sim: it only reads the world state.
 */
import type { PlayerId } from '../core/ids';
import type { SimEvent } from '../sim/events';
import type { Rules } from '../sim/rules/load';
import { availableFunds } from '../sim/systems/production';
import { STRUCTURE_STATE } from '../sim/systems/structures';
import { CATEGORY, categoryOf } from '../sim/systems/techTree';
import type { PlayerState, WorldState } from '../sim/types';
import { CreditsRoll } from './credits';
import { iconState, type IconView } from './icons';
import { powerStripIds } from './powers';
import { heldPower, powerImplemented, powerReady } from '../sim/systems/supportPowers';
import type { Column, SidebarButton, SidebarHit } from './layout';
import { LOW_POWER_FLASH_MS, powerBarHeight, powerColor, SpringLevel, type PowerColor } from './powerBar';
import { Strip, stripIds } from './strip';

/**
 * A support power waiting for its target (card 502 stubs; card 802 starts
 * it from a ready power icon in the right strip, src/ui/powers.ts). `power`
 * is a support power id (SUPPORT_POWERS). The chrono shift first picks a
 * unit (`picked` null shows the chrono select cursor), then a destination.
 */
export interface SuperweaponTarget {
  power: string;
  picked: number | null;
}

/**
 * Sticky modes the sidebar buttons switch. Card 405 acts on repair and
 * sell; the map toggle is card 501's radar zoom; `target` is superweapon
 * targeting (card 502). Repair, sell and targeting exclude each other.
 */
export interface SidebarModes {
  repair: boolean;
  sell: boolean;
  mapZoom: boolean;
  target: SuperweaponTarget | null;
}

/** Hover time before an icon's name and cost show (research/06 section 3). */
export const TOOLTIP_DELAY_MS = 1000;
/** How long a refused icon flashes. */
export const REFUSED_FLASH_MS = 600;
/** How long the credits tab flashes when money runs short. */
export const MONEY_FLASH_MS = 1500;
/** Most game ticks the credits roll catches up in one frame (a stall does not fast-forward it). */
const MAX_ROLL_TICKS = 60;

/** What the radar panel shows: the faction emblem with no radar, static with a dome that is down, the map when online. */
export type RadarView = 'emblem' | 'static' | 'online';

/** True when the player owns a finished radar structure (it may be unpowered). */
export function hasRadarDome(state: WorldState, rules: Pick<Rules, 'structureById'>, player: PlayerId): boolean {
  for (const a of state.actors) {
    if (a.owner !== player || a.dead || !a.structure) continue;
    if (a.structure.state === STRUCTURE_STATE.building || a.structure.state === STRUCTURE_STATE.placing) continue;
    if (rules.structureById[a.defId]?.providesRadar) return true;
  }
  return false;
}

export function radarView(p: Pick<PlayerState, 'radarOnline'>, hasDome: boolean): RadarView {
  if (p.radarOnline) return 'online';
  return hasDome ? 'static' : 'emblem';
}

export class SidebarModel {
  readonly strips: readonly [Strip, Strip] = [new Strip(), new Strip()];
  readonly modes: SidebarModes = { repair: false, sell: false, mapZoom: false, target: null };
  readonly credits = new CreditsRoll();
  readonly powerFill = new SpringLevel();
  readonly powerMarker = new SpringLevel();
  powerColor: PowerColor = 'green';
  radar: RadarView = 'emblem';
  /** Real milliseconds since the model was made, for blinking. */
  timeMs = 0;
  /** The element under the pointer, or null off the sidebar. */
  hover: SidebarHit | null = null;
  /** The icon under the pointer and how long it has been there. */
  private hoverIcon: { column: Column; id: string } | null = null;
  private hoverMs = 0;
  /** The arrow or button held down. */
  pressed: SidebarHit | null = null;
  /** Refused icons and their remaining flash time. */
  private readonly refused = new Map<string, number>();
  lowPowerFlashMs = 0;
  moneyFlashMs = 0;
  private lastTick = -1;

  constructor(readonly player: PlayerId = 0) {}

  /** The local player's state, if the world has that player. */
  playerState(state: WorldState): PlayerState | undefined {
    return state.players[this.player];
  }

  /** Per display frame: strips from the production state, the credits roll per game tick, the animations. */
  update(state: WorldState, rules: Rules, dtMs: number): void {
    const p = this.playerState(state);
    this.timeMs += dtMs;
    for (const s of this.strips) s.animate(dtMs);
    for (const [id, ms] of this.refused) {
      if (ms <= dtMs) this.refused.delete(id);
      else this.refused.set(id, ms - dtMs);
    }
    this.lowPowerFlashMs = Math.max(0, this.lowPowerFlashMs - dtMs);
    this.moneyFlashMs = Math.max(0, this.moneyFlashMs - dtMs);
    if (!p) return;
    const [left, right] = stripIds(rules, p);
    this.strips[0].setIds(left);
    // Card 802: the support powers head the right column, as in the original.
    this.strips[1].setIds([...powerStripIds(p), ...right]);
    // Targeting ends once the power is no longer ready (it fired, or its source was lost).
    const target = this.modes.target;
    if (target && powerImplemented(target.power)) {
      const sp = heldPower(p, target.power);
      if (!sp || !powerReady(rules, sp)) this.modes.target = null;
    }
    // Credits: one roll step per game tick; a new game or a load (tick going back) snaps.
    const funds = availableFunds(p);
    if (this.lastTick < 0 || state.tick < this.lastTick) this.credits.snap(funds);
    else for (let t = Math.min(MAX_ROLL_TICKS, state.tick - this.lastTick); t > 0; t--) this.credits.tick(funds);
    const first = this.lastTick < 0;
    this.lastTick = state.tick;
    this.powerFill.set(powerBarHeight(p.powerOutput));
    this.powerMarker.set(powerBarHeight(p.powerDrain));
    if (first) {
      this.powerFill.snap();
      this.powerMarker.snap();
    }
    this.powerFill.update(dtMs);
    this.powerMarker.update(dtMs);
    this.powerColor = this.lowPowerFlashMs > 0 ? 'red' : powerColor(p.powerOutput, p.powerDrain);
    this.radar = radarView(p, hasRadarDome(state, rules, this.player));
    if (!p.radarOnline) this.modes.mapZoom = false;
    if (this.hoverIcon) {
      const id = this.hover?.kind === 'icon' ? this.strips[this.hover.column].idAtSlot(this.hover.slot) : undefined;
      if (id === this.hoverIcon.id) this.hoverMs += dtMs;
      else this.hoverIcon = null;
    }
  }

  /** Forgets per-game state after a load or a new world (the roll snaps on the next update). */
  reset(): void {
    this.lastTick = -1;
    this.refused.clear();
    this.modes.repair = false;
    this.modes.sell = false;
    this.modes.mapZoom = false;
    this.modes.target = null;
  }

  /** The state one icon shows for the local player. */
  iconView(state: WorldState, rules: Pick<Rules, 'unitById' | 'structureById'>, defId: string): IconView {
    const p = this.playerState(state);
    const category = categoryOf(rules, defId);
    if (!p || !category) return { kind: 'dark', step: 0, waiting: false, busy: false };
    const head = p.production[CATEGORY[category]]?.items[0];
    return iconState(head, defId, p.options.includes(defId));
  }

  /** The pointer moved over the sidebar (null: it left). Hover over the same icon keeps its tooltip timer. */
  setHover(hit: SidebarHit | null): void {
    this.hover = hit;
    const id = hit?.kind === 'icon' ? this.strips[hit.column].idAtSlot(hit.slot) : undefined;
    if (!hit || hit.kind !== 'icon' || !id) {
      this.hoverIcon = null;
      this.hoverMs = 0;
    } else if (!this.hoverIcon || this.hoverIcon.id !== id || this.hoverIcon.column !== hit.column) {
      this.hoverIcon = { column: hit.column, id };
      this.hoverMs = 0;
    }
  }

  /** The icon whose tooltip shows now (hovered for TOOLTIP_DELAY_MS), with its slot. */
  tooltip(): { column: Column; slot: number; id: string } | null {
    const h = this.hover;
    if (!this.hoverIcon || h?.kind !== 'icon' || this.hoverMs < TOOLTIP_DELAY_MS) return null;
    return { column: h.column, slot: h.slot, id: this.hoverIcon.id };
  }

  /** Switches a sidebar button. Repair and sell are sticky and exclude each other; map needs the radar online. */
  toggle(button: SidebarButton): void {
    if (button === 'map') {
      if (this.radar === 'online') this.modes.mapZoom = !this.modes.mapZoom;
      return;
    }
    const on = !this.modes[button];
    this.modes.repair = false;
    this.modes.sell = false;
    this.modes.target = null;
    this.modes[button] = on;
  }

  /** Starts a refused icon's flash. */
  flashRefused(defId: string): void {
    this.refused.set(defId, REFUSED_FLASH_MS);
  }

  /** Milliseconds of refusal flash left on an icon (0 when none). */
  refusedFlash(defId: string): number {
    return this.refused.get(defId) ?? 0;
  }

  /** Sim events the sidebar shows: the low power flash and the money-short tab flash. */
  noteEvent(e: SimEvent): void {
    if (e.kind === 'lowPower' && e.player === this.player) this.lowPowerFlashMs = LOW_POWER_FLASH_MS;
    else if (e.kind === 'insufficientFunds' && e.player === this.player) this.moneyFlashMs = MONEY_FLASH_MS;
  }
}
