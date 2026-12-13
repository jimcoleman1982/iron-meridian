/**
 * Pointer input over the sidebar (card 406, research/06 sections 2.2, 3.1
 * and 3.3). The mouse router (mouse.ts) hands every press over the sidebar
 * here, so a sidebar click never reaches the tactical view.
 *
 * Left click: an icon follows the click rules in src/ui/icons.ts (start,
 * resume, place a ready structure, or a refusal flash); an arrow scrolls
 * its column by one icon; repair and sell toggle their sticky modes; map
 * toggles the radar zoom (card 501 draws it). Right click on an icon holds
 * it, then cancels it with a refund. Right click while placing a
 * structure leaves placement before anything else (mouse.ts checks that
 * first). Arrows and buttons show pressed while the button is held.
 */
import type { PlayerId } from '../core/ids';
import type { Command } from '../sim/commands';
import type { Rules } from '../sim/rules/load';
import { categoryOf } from '../sim/systems/techTree';
import type { WorldState } from '../sim/types';
import { iconLeftClick, iconRightClick, type IconAction } from '../ui/icons';
import { inSidebar, sidebarHit } from '../ui/layout';
import { isPowerId, powerLeftClick, powerOf } from '../ui/powers';
import { heldPower } from '../sim/systems/supportPowers';
import type { SidebarModel } from '../ui/sidebarModel';

/** The game as the sidebar sees it: the world to read and the local player's order channel. */
export interface SidebarGame {
  readonly world: { readonly state: WorldState; readonly rules: Rules };
  readonly localPlayer: PlayerId;
  issue(cmd: Command): void;
}

/** Placement mode as the sidebar drives it (src/input/placement.ts fits). */
export interface PlacementStarter {
  readonly active: boolean;
  start(defId: string): void;
  /** Card 802: leaves placement (a support power's targeting replaces it). */
  cancel?(): void;
}

/** What the mouse router needs from the sidebar. */
export interface SidebarPointer {
  contains(lx: number, ly: number): boolean;
  down(lx: number, ly: number, button: number): void;
  move(lx: number, ly: number): void;
  up(button: number): void;
  /** The pointer left the sidebar (or the window). */
  leave(): void;
}

/** Advisor lines the sidebar asks for (card 503 plays them; until then main.ts shows a notice). */
export type SidebarAdvisorLine = 'buildingInProgress' | 'unavailable';

export class SidebarInput implements SidebarPointer {
  /** Called when a click is refused, with the advisor line it would play. */
  onRefused: ((defId: string, line: SidebarAdvisorLine) => void) | null = null;
  /** Called after every icon action (tests and the debug readout). */
  onAction: ((action: IconAction, defId: string) => void) | null = null;

  constructor(
    private readonly model: SidebarModel,
    private readonly game: SidebarGame,
    private readonly placement: PlacementStarter | null = null,
  ) {}

  contains(lx: number, ly: number): boolean {
    return inSidebar(lx, ly);
  }

  move(lx: number, ly: number): void {
    const hit = sidebarHit(lx, ly);
    this.model.setHover(hit);
    // A held arrow or button stays pressed only while the pointer is still on it.
    const p = this.model.pressed;
    if (p && JSON.stringify(p) !== JSON.stringify(hit)) this.model.pressed = null;
  }

  leave(): void {
    this.model.setHover(null);
    this.model.pressed = null;
  }

  up(button: number): void {
    if (button === 0) this.model.pressed = null;
  }

  down(lx: number, ly: number, button: number): void {
    // A press counts as the pointer being here, even with no move before it.
    this.move(lx, ly);
    const hit = sidebarHit(lx, ly);
    if (!hit) return;
    if (button === 2) {
      if (hit.kind === 'icon') this.iconClick(hit.column, hit.slot, 'right');
      return;
    }
    if (button !== 0) return;
    switch (hit.kind) {
      case 'icon':
        this.iconClick(hit.column, hit.slot, 'left');
        break;
      case 'arrow':
        this.model.pressed = hit;
        this.model.strips[hit.column].scrollBy(hit.dir);
        break;
      case 'button':
        this.model.pressed = hit;
        this.model.toggle(hit.button);
        break;
      default:
        break;
    }
  }

  /** A click on the icon in a visible slot of a column. */
  private iconClick(column: 0 | 1, slot: number, which: 'left' | 'right'): void {
    const id = this.model.strips[column].idAtSlot(slot);
    if (!id) return;
    const { state, rules } = this.game.world;
    if (isPowerId(id)) {
      if (which === 'left') this.powerClick(id);
      return;
    }
    const category = categoryOf(rules, id);
    if (!category) return;
    const view = this.model.iconView(state, rules, id);
    const action = which === 'left' ? iconLeftClick(view, id, category) : iconRightClick(view, category);
    switch (action.kind) {
      case 'command':
        this.game.issue(action.cmd);
        break;
      case 'place':
        this.model.modes.repair = false;
        this.model.modes.sell = false;
        this.model.modes.target = null;
        this.placement?.start(action.defId);
        break;
      case 'refused':
        this.model.flashRefused(id);
        this.onRefused?.(id, action.reason === 'busy' ? 'buildingInProgress' : 'unavailable');
        break;
      case 'none':
        break;
    }
    this.onAction?.(action, id);
  }

  /**
   * Card 802: a left click on a support power icon. A ready power that
   * needs a target starts targeting (repair, sell and placement end); one
   * that needs none fires at once; a charging one is refused.
   */
  private powerClick(id: string): void {
    const { state, rules } = this.game.world;
    const action = powerLeftClick(rules, heldPower(state.players[this.game.localPlayer], powerOf(id)));
    switch (action.kind) {
      case 'target':
        this.model.modes.repair = false;
        this.model.modes.sell = false;
        this.model.modes.target = action.target;
        if (this.placement?.active) this.placement.cancel?.();
        break;
      case 'command':
        this.game.issue(action.cmd);
        break;
      case 'refused':
        this.model.flashRefused(id);
        this.onRefused?.(id, 'unavailable');
        break;
    }
  }
}
