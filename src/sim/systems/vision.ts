/**
 * Vision (card 501, research/07 section 4): sight reveals the shroud and
 * the radar comes and goes. The layers and their helpers live in
 * src/sim/map/visibility.ts.
 *
 * Once per tick, after deaths and removals, `updateVision` walks the
 * actors and the list of looks (state.looks: the cell, radius and owner
 * each seeing actor last looked from) side by side in id order. An actor
 * whose cell, radius and owner are unchanged costs one comparison. One
 * that stepped to a neighboring cell adds only the cells coming into its
 * disc and takes away those leaving it (the original's incremental look of
 * the outer rings); any other change takes the whole old disc away and
 * adds the whole new one. A look whose actor died or left the world is
 * taken away. Structures look from their center cell as soon as they are
 * placed. Flying aircraft do not look unless the aircraftRevealShroud flag
 * is on (the original). Sight above `maxSightCells` is cut to it.
 *
 * Every cell a look adds is revealed for its owner and the owner's allies
 * (allies share reveal), then the auto-reveal settles the edges, and one
 * `cellRevealed` event per player lists the new cells. Revealed cells are
 * never covered again except by the hooks at the end of this file: the
 * Shroud Regrows map rule (here, on its timer), the blackout crate and
 * lost GPS (hooks for later cards).
 *
 * Radar: the power system sets `radarOnline` (a finished radar structure
 * and enough power); `radarEvents` turns its changes into `radarOnline`
 * and `radarOffline` events for the sidebar and the advisor (card 503).
 *
 * Nothing here changes targeting: the AI and auto-targeting ignore the
 * shroud, as the original's did (the per-difficulty knowledge view is
 * card 1101). Only the local player's picking, drawing, minimap and
 * structure placement respect it.
 */
import type { PlayerId } from '../../core/ids';
import type { Command } from '../commands';
import { allRevealed, discOf, discStep, MAX_SHROUD_PLAYERS, RevealBatch, revealMask, seenNowByTeam, stepDirection } from '../map/visibility';
import type { Rules } from '../rules/load';
import type { Actor, VisionLook, WorldState } from '../types';
import type { World } from '../world';
import { canPlace, placeableDef, structureReady } from './structures';

/** Sight radius an actor looks with now, 0 for none. */
export function sightOf(rules: Pick<Rules, 'unitById' | 'structureById' | 'constants' | 'flags'>, a: Actor): number {
  if (a.dead || a.projectile || !a.pos) return 0;
  const def = a.structure ? rules.structureById[a.defId] : rules.unitById[a.defId];
  if (!def) return 0;
  if (a.pos.height > 0 && !rules.flags.aircraftRevealShroud) return 0;
  const max = rules.constants.maxSightCells;
  return def.sight > max ? max : def.sight;
}

/** Adds (sign 1) or takes away (sign -1) one disc of sight around a cell; added cells are revealed for `mask`. */
function applyDisc(state: WorldState, batch: RevealBatch | null, owner: PlayerId, cell: number, r: number, sign: number, mask: number): void {
  const map = state.map;
  const w = map.w;
  const h = map.h;
  const base = owner * w * h;
  const cx = cell % w;
  const cy = (cell - cx) / w;
  const d = discOf(r);
  const vis = state.visibleNow;
  for (let i = 0; i < d.dx.length; i++) {
    const x = cx + d.dx[i]!;
    const y = cy + d.dy[i]!;
    if (x < 0 || y < 0 || x >= w || y >= h) continue;
    const c = y * w + x;
    vis[base + c] = vis[base + c]! + sign;
    if (sign > 0 && batch) batch.reveal(c, mask);
  }
}

/** A one-cell step of a look: the entering cells are added (and revealed), the leaving ones taken away. */
function applyStep(state: WorldState, batch: RevealBatch | null, owner: PlayerId, from: number, to: number, r: number, dir: number, mask: number): void {
  const map = state.map;
  const w = map.w;
  const h = map.h;
  const base = owner * w * h;
  const vis = state.visibleNow;
  const step = discStep(r, dir);
  const fx = from % w;
  const fy = (from - fx) / w;
  const tx = to % w;
  const ty = (to - tx) / w;
  const enter = step.enter;
  for (let i = 0; i < enter.dx.length; i++) {
    const x = tx + enter.dx[i]!;
    const y = ty + enter.dy[i]!;
    if (x < 0 || y < 0 || x >= w || y >= h) continue;
    const c = y * w + x;
    vis[base + c] = vis[base + c]! + 1;
    if (batch) batch.reveal(c, mask);
  }
  const leave = step.leave;
  for (let i = 0; i < leave.dx.length; i++) {
    const x = fx + leave.dx[i]!;
    const y = fy + leave.dy[i]!;
    if (x < 0 || y < 0 || x >= w || y >= h) continue;
    const c = y * w + x;
    vis[base + c] = vis[base + c]! - 1;
  }
}

/** True when the owner has a visibleNow row (a real player within the shroud's bit range). */
function tracked(state: WorldState, owner: PlayerId): boolean {
  return owner >= 0 && owner < MAX_SHROUD_PLAYERS && owner < state.players.length;
}

/**
 * Brings every look up to date with the actors (see the file header).
 * With a batch, added cells are revealed; without one (rebuilding after a
 * load) only the visibleNow counts change. Returns nothing; the caller
 * settles and emits.
 */
function syncLooks(state: WorldState, rules: Rules, batch: RevealBatch | null): void {
  const old = state.looks;
  const next: VisionLook[] = [];
  let i = 0;
  const drop = (l: VisionLook): void => {
    if (tracked(state, l.owner)) applyDisc(state, null, l.owner, l.cell, l.r, -1, 0);
  };
  for (const a of state.actors) {
    while (i < old.length && old[i]!.id < a.id) drop(old[i++]!);
    const prev = i < old.length && old[i]!.id === a.id ? old[i++]! : null;
    const r = tracked(state, a.owner) ? sightOf(rules, a) : 0;
    if (r <= 0) {
      if (prev) drop(prev);
      continue;
    }
    const cell = a.pos!.cell;
    const mask = revealMask(state, a.owner);
    if (prev && prev.owner === a.owner && prev.r === r) {
      if (prev.cell !== cell) {
        const w = state.map.w;
        const px = prev.cell % w;
        const x = cell % w;
        const dir = stepDirection(px, (prev.cell - px) / w, x, (cell - x) / w);
        if (dir >= 0) applyStep(state, batch, a.owner, prev.cell, cell, r, dir, mask);
        else {
          applyDisc(state, null, a.owner, prev.cell, r, -1, 0);
          applyDisc(state, batch, a.owner, cell, r, 1, mask);
        }
        prev.cell = cell;
      }
      next.push(prev);
      continue;
    }
    if (prev) drop(prev);
    applyDisc(state, batch, a.owner, cell, r, 1, mask);
    next.push({ id: a.id, cell, r, owner: a.owner });
  }
  while (i < old.length) drop(old[i++]!);
  state.looks = next;
}

/** Settles the auto-reveal and pushes one cellShrouded and one cellRevealed event per player with changes. */
function finish(world: World, batch: RevealBatch): void {
  batch.settle();
  const tick = world.state.tick;
  for (let p = 0; p < MAX_SHROUD_PLAYERS; p++) {
    const shrouded = batch.shrouded[p]!;
    if (shrouded.length > 0) world.events.push({ kind: 'cellShrouded', tick, player: p, cells: shrouded });
    const revealed = batch.revealed[p]!;
    if (revealed.length > 0) world.events.push({ kind: 'cellRevealed', tick, player: p, cells: revealed });
  }
}

/**
 * Brings the looks up to date and reveals what they add. Safe to call
 * within a tick (the placement check does, so a structure placed this tick
 * already shows what it sees); with nothing moved it does nothing.
 */
export function syncVision(world: World): void {
  const batch = new RevealBatch(world.state);
  syncLooks(world.state, world.rules, batch);
  finish(world, batch);
}

/** The per-tick vision pass, at the end of the tick after removals: the looks, then the Shroud Regrows timer. */
export function updateVision(world: World): void {
  const state = world.state;
  const batch = new RevealBatch(state);
  syncLooks(state, world.rules, batch);
  const every = world.rules.constants.shroudRegrowTicks;
  if (state.map.rules.shroudRegrows && every > 0 && state.tick > 0 && state.tick % every === 0) regrowEdges(state, batch);
  finish(world, batch);
}

/**
 * Rebuilds the looks and the visibleNow counts from the actors, without
 * revealing anything (a loaded save already holds its revealed layer).
 */
export function rebuildVision(state: WorldState, rules: Rules): void {
  state.looks = [];
  state.visibleNow.fill(0);
  syncLooks(state, rules, null);
}

// ---------------------------------------------------------------- radar

/** Each player's radarOnline before the power pass, for `radarEvents`. */
export function radarSnapshot(state: WorldState): boolean[] {
  return state.players.map((p) => p.radarOnline);
}

/** Pushes radarOnline or radarOffline for every player whose radar changed since the snapshot. */
export function radarEvents(world: World, before: readonly boolean[]): void {
  const tick = world.state.tick;
  for (const p of world.state.players) {
    const was = before[p.id] === true;
    if (p.radarOnline === was) continue;
    world.events.push(p.radarOnline ? { kind: 'radarOnline', tick, player: p.id } : { kind: 'radarOffline', tick, player: p.id });
  }
}

// ---------------------------------------------------------------- placement

/**
 * Card 501: a structure from the production slot goes only where the
 * placing player has revealed every placement cell (footprint and bib).
 * Returns true when such a placeStructure command would otherwise succeed
 * but some cell is still shrouded; the command is then refused with reason
 * `shroud`. Brings the vision up to date first, so structures placed
 * earlier this tick count.
 */
export function placementInShroud(world: World, player: PlayerId, cmd: Extract<Command, { t: 'placeStructure' }>): boolean {
  const state = world.state;
  if (!state.players[player] || typeof cmd.def !== 'string') return false;
  const def = placeableDef(world.rules, cmd.def);
  if (!def) return false;
  // Debug free placement (not from the production slot, rules flag debugCommands) skips the shroud as it skips the slot.
  if (!structureReady(state, player, def.id)) return false;
  syncVision(world);
  const result = canPlace(state, world.rules, def.id, cmd.cell, player);
  if (!result.ok) return false;
  return !allRevealed(
    state,
    player,
    result.cells.map((c) => c.cell),
  );
}

// ---------------------------------------------------------------- re-shroud hooks

/** Revealed cells of a player with a shrouded neighbor on the map: the soft edge. */
function edgeCells(state: WorldState, player: PlayerId): number[] {
  const { w, h } = state.map;
  const bit = 1 << player;
  const rev = state.revealed;
  const out: number[] = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if ((rev[y * w + x]! & bit) === 0) continue;
      let edge = false;
      for (let dy = -1; dy <= 1 && !edge; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          if ((rev[ny * w + nx]! & bit) === 0) {
            edge = true;
            break;
          }
        }
      }
      if (edge) out.push(y * w + x);
    }
  }
  return out;
}

/**
 * Shroud Regrows (map rule `shroudRegrows`, research/07 section 4): every
 * `shroudRegrowTicks` the soft edge of each player's shroud creeps back one
 * cell, except where the player's side sees right now.
 */
function regrowEdges(state: WorldState, batch: RevealBatch): void {
  for (let p = 0; p < state.players.length && p < MAX_SHROUD_PLAYERS; p++) {
    for (const c of edgeCells(state, p)) {
      if (seenNowByTeam(state, p, c)) continue;
      batch.shroud(c, p);
      batch.recheck(c, p);
    }
  }
}

/**
 * Hook for the blackout crate and lost GPS (later cards): shrouds the
 * whole map for a player, then what the player's side sees right now is
 * revealed again.
 */
export function reshroudMap(world: World, player: PlayerId): void {
  const state = world.state;
  if (player < 0 || player >= MAX_SHROUD_PLAYERS) return;
  const batch = new RevealBatch(state);
  const n = state.revealed.length;
  for (let c = 0; c < n; c++) {
    if (seenNowByTeam(state, player, c)) continue;
    batch.shroud(c, player);
    batch.recheck(c, player);
  }
  finish(world, batch);
}

/** Hook for a GPS launch and a defeated player's spectator view (later cards): reveals the whole map for a player. */
export function revealMap(world: World, player: PlayerId): void {
  const state = world.state;
  if (player < 0 || player >= MAX_SHROUD_PLAYERS) return;
  const batch = new RevealBatch(state);
  for (let c = 0; c < state.revealed.length; c++) batch.reveal(c, 1 << player);
  finish(world, batch);
}

/**
 * Card 802: the spy plane's photo. Reveals a disc of `r` cells around a
 * cell for a player and its allies, once (reveal is permanent, as in the
 * original), with the auto-reveal and the cellRevealed event.
 */
export function revealDisc(world: World, player: PlayerId, cell: number, r: number): void {
  const state = world.state;
  if (player < 0 || player >= MAX_SHROUD_PLAYERS || cell < 0 || cell >= state.revealed.length || r <= 0) return;
  const w = state.map.w;
  const h = state.map.h;
  const cx = cell % w;
  const cy = (cell - cx) / w;
  const mask = revealMask(state, player);
  const d = discOf(r);
  const batch = new RevealBatch(state);
  for (let i = 0; i < d.dx.length; i++) {
    const x = cx + d.dx[i]!;
    const y = cy + d.dy[i]!;
    if (x < 0 || y < 0 || x >= w || y >= h) continue;
    batch.reveal(y * w + x, mask);
  }
  finish(world, batch);
}
