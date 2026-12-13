/**
 * Card 802: support power icons in the right strip, their click rules, the
 * targeting mode and the cursor resolver's targeting step.
 */
import { describe, expect, it } from 'vitest';
import { CELL_PX } from '../../src/core/fixed';
import { resolveWorld, rightClickAction, type ResolveContext } from '../../src/input/orderResolver';
import { SidebarInput } from '../../src/input/sidebarInput';
import type { Command } from '../../src/sim/commands';
import { defaultRules } from '../../src/sim/rules/load';
import { spawnStructure } from '../../src/sim/systems/structures';
import { heldPower, supportPowerRecord } from '../../src/sim/systems/supportPowers';
import { stepWorld } from '../../src/sim/tick';
import { createWorld, type World } from '../../src/sim/world';
import { POWER_STEPS, powerLeftClick, powerStripIds, powerTooltip, powerView } from '../../src/ui/powers';
import { SidebarModel } from '../../src/ui/sidebarModel';
import { cellAt, mapFromAscii } from '../helpers/mapFromAscii';

const rules = defaultRules();
const PICTURE = Array.from({ length: 24 }, () => Array.from({ length: 32 }, () => '.').join(' ')).join('\n');

function airfieldWorld(): World {
  const world = createWorld({
    rules,
    map: mapFromAscii(PICTURE),
    seed: 0x1996,
    players: [
      { faction: 'directorate', credits: 0 },
      { faction: 'concord', credits: 0 },
    ],
  });
  spawnStructure(world, 'power_plant', 0, cellAt(world.state.map, 2, 2));
  spawnStructure(world, 'airfield', 0, cellAt(world.state.map, 2, 6));
  // Reveal everything for player 0, so the resolver sees bare ground everywhere.
  world.state.revealed.fill(1);
  return world;
}

function chargeAll(world: World): void {
  const ticks = supportPowerRecord(rules, 'paratroopers')!.chargeTicks;
  for (let i = 0; i <= ticks; i++) stepWorld(world);
}

describe('power icons (card 802)', () => {
  it('head the right strip, in power order, once the airfield stands', () => {
    const world = airfieldWorld();
    stepWorld(world);
    const model = new SidebarModel(0);
    model.update(world.state, rules, 16);
    expect(powerStripIds(world.state.players[0])).toEqual(['power:spy_plane', 'power:paratroopers']);
    expect(model.strips[1].ids.slice(0, 2)).toEqual(['power:spy_plane', 'power:paratroopers']);
    expect(model.strips[1].ids.slice(2).every((id) => !id.startsWith('power:'))).toBe(true);
    // Player 1 holds no airfield: no powers.
    expect(powerStripIds(world.state.players[1])).toEqual([]);
  });

  it('show the charge as the clock wipe, then ready; the tooltip counts down', () => {
    const world = airfieldWorld();
    for (let i = 0; i < 1350; i++) stepWorld(world);
    const spy = heldPower(world.state.players[0], 'spy_plane')!;
    expect(powerView(rules, spy)).toEqual({ step: POWER_STEPS / 2, ready: false, spent: false });
    expect(powerTooltip(rules, spy)).toBe('Recon Flight  1:30');
    expect(powerLeftClick(rules, spy)).toEqual({ kind: 'refused' });
    for (let i = 0; i < 1350; i++) stepWorld(world);
    expect(powerView(rules, spy)).toEqual({ step: -1, ready: true, spent: false });
    expect(powerTooltip(rules, spy)).toBe('Recon Flight  ready');
    expect(powerLeftClick(rules, spy)).toEqual({ kind: 'target', target: { power: 'spy_plane', picked: null } });
  });

  it('a click on a ready power enters targeting; the resolver shows its cursor and fires at the cell; firing ends the mode', () => {
    const world = airfieldWorld();
    chargeAll(world);
    const issued: Command[] = [];
    const model = new SidebarModel(0);
    const game = { world, localPlayer: 0, issue: (cmd: Command) => issued.push(cmd) };
    const input = new SidebarInput(model, game);
    model.update(world.state, rules, 16);
    model.modes.sell = true;
    // The paratroopers sit in the right column's second slot.
    input.down(570, 180 + 48 + 10, 0);
    expect(model.modes.target).toEqual({ power: 'paratroopers', picked: null });
    expect(model.modes.sell).toBe(false);
    const ctx: ResolveContext = { world, player: 0, selection: [], placement: null, modes: model.modes, radarOnline: false, canScroll: () => true };
    const r = resolveWorld(ctx, 20 * CELL_PX + 5, 12 * CELL_PX + 5, { ctrl: false, alt: false, shift: false });
    const cell = cellAt(world.state.map, 20, 12);
    expect(r).toMatchObject({ action: 'superweapon', cursor: 'target_para', exec: { kind: 'commands', cmds: [{ t: 'firePower', power: 'paratroopers', cell }] } });
    model.modes.target = { power: 'spy_plane', picked: null };
    expect(resolveWorld(ctx, 20 * CELL_PX, 12 * CELL_PX, { ctrl: false, alt: false, shift: false }).cursor).toBe('target_airstrike');
    // Right click leaves targeting before it clears the selection.
    expect(rightClickAction({ placing: false, overSidebar: false, repair: false, sell: false, targeting: true, dragging: false })).toBe('cancelTargeting');
    // Fire it: once the power is no longer ready the sidebar drops the mode.
    world.enqueue({ tick: world.state.tick, player: 0, cmd: { t: 'firePower', power: 'spy_plane', cell } });
    stepWorld(world);
    model.update(world.state, rules, 16);
    expect(model.modes.target).toBeNull();
    // A charging power's icon is refused (it flashes).
    input.down(570, 190, 0);
    expect(model.modes.target).toBeNull();
    expect(model.refusedFlash('power:spy_plane')).toBeGreaterThan(0);
    expect(issued).toEqual([]);
  });

  it('a loaner aircraft cannot be picked by the cursor', () => {
    const world = airfieldWorld();
    chargeAll(world);
    const cell = cellAt(world.state.map, 30, 7);
    world.enqueue({ tick: world.state.tick, player: 0, cmd: { t: 'firePower', power: 'spy_plane', cell } });
    stepWorld(world);
    const plane = world.state.actors.find((a) => a.loaner)!;
    const ctx: ResolveContext = { world, player: 0, selection: [], placement: null, modes: { repair: false, sell: false, target: null }, radarOnline: false, canScroll: () => true };
    const px = (plane.pos!.x * CELL_PX) / 256;
    const py = (plane.pos!.y * CELL_PX) / 256;
    expect(resolveWorld(ctx, px, py, { ctrl: false, alt: false, shift: false }).action).not.toBe('select');
  });
});
