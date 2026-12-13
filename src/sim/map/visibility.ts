/**
 * The shroud as per-cell layers (card 501, research/07 section 4 and "What
 * this means" items 5 to 7). Pure helpers over WorldState; the vision
 * system (src/sim/systems/vision.ts) drives them each tick.
 *
 * - `revealed`: one byte per cell, bit p set once player p has seen the
 *   cell (the original's mapped flag). Map players are capped at 8, so one
 *   byte holds everybody. Bits are only ever set, except by the re-shroud
 *   hooks: the Shroud Regrows map rule, the blackout crate and lost GPS.
 *   It is sim state: placement needs every footprint cell revealed, so it
 *   is saved and hashed.
 * - `visibleNow`: per player and cell, how many of the player's units and
 *   structures see the cell right now (`p * cells + cell`). It follows
 *   from the actors' positions, so it is rebuilt on load and not hashed.
 *   Nothing reads it while the `fogRehides` flag is off (the original);
 *   it is there so a modern fog is a flag later, not a rewrite.
 *
 * Sight is a disc of whole cells, at most `maxSightCells` (10). The disc
 * is the original's: a cell is in when its approximate distance
 * (the larger axis plus half the smaller, rounded down) is at most the
 * radius. That gives exactly the ring counts the research lists
 * (1, 9, 21, 37, 61, 89, 121, 161, 205, 253, 309 cells for radius 0 to 10).
 *
 * Auto-reveal (research/07, "How the shroud edge is drawn"): some
 * neighbor patterns have no edge art, so after every reveal the
 * neighborhood is fixed up until none is left. A shrouded cell with
 * revealed cells on two opposite sides (north and south, or east and west)
 * is opened, and a revealed cell pinched between shroud on two opposite
 * sides opens both of them. Off the map counts like the cell itself, so the
 * map edge never triggers it. This lives here, in the sim's own layer, so
 * the renderer's 8-neighbor mask only ever meets legal shapes.
 */
import type { PlayerId } from '../../core/ids';
import type { Actor, WorldState } from '../types';

/** Bits in a `revealed` byte: one per player, so at most this many players. */
export const MAX_SHROUD_PLAYERS = 8;

/** The original's approximate distance in cells: larger axis plus half the smaller. */
export function sightDistance(dx: number, dy: number): number {
  const ax = dx < 0 ? -dx : dx;
  const ay = dy < 0 ? -dy : dy;
  return ax > ay ? ax + (ay >> 1) : ay + (ax >> 1);
}

/** Offsets of one sight disc, as parallel lists, ring by ring outward and row-major inside a ring. */
export interface Disc {
  readonly dx: readonly number[];
  readonly dy: readonly number[];
}

/** For a radius and a one-cell step direction: the offsets that come into sight and those that leave it. */
export interface DiscStep {
  /** Offsets from the new center that the old disc did not cover. */
  readonly enter: Disc;
  /** Offsets from the old center that the new disc does not cover. */
  readonly leave: Disc;
}

/** The eight one-cell steps, clockwise from north. Index is the direction. */
export const STEP_DX: readonly number[] = [0, 1, 1, 1, 0, -1, -1, -1];
export const STEP_DY: readonly number[] = [-1, -1, 0, 1, 1, 1, 0, -1];

const discs: Disc[] = [];
const steps: DiscStep[][] = [];

function buildDisc(r: number): Disc {
  const dx: number[] = [];
  const dy: number[] = [];
  for (let ring = 0; ring <= r; ring++) {
    for (let y = -r; y <= r; y++) {
      for (let x = -r; x <= r; x++) {
        if (sightDistance(x, y) === ring) {
          dx.push(x);
          dy.push(y);
        }
      }
    }
  }
  return { dx, dy };
}

/** The disc of a sight radius (0 is the one cell). Precomputed once per radius. */
export function discOf(r: number): Disc {
  let d = discs[r];
  if (!d) {
    d = buildDisc(r);
    discs[r] = d;
  }
  return d;
}

function inDisc(x: number, y: number, r: number): boolean {
  return sightDistance(x, y) <= r;
}

/** What changes when a unit with sight `r` steps one cell in direction `dir` (index into STEP_DX). Precomputed. */
export function discStep(r: number, dir: number): DiscStep {
  let list = steps[r];
  if (!list) {
    list = [];
    const disc = discOf(r);
    for (let d = 0; d < 8; d++) {
      const sx = STEP_DX[d]!;
      const sy = STEP_DY[d]!;
      const enter = { dx: [] as number[], dy: [] as number[] };
      const leave = { dx: [] as number[], dy: [] as number[] };
      for (let i = 0; i < disc.dx.length; i++) {
        const x = disc.dx[i]!;
        const y = disc.dy[i]!;
        // A new-disc cell (offset from the new center) the old center did not see.
        if (!inDisc(x + sx, y + sy, r)) {
          enter.dx.push(x);
          enter.dy.push(y);
        }
        // An old-disc cell (offset from the old center) the new center does not see.
        if (!inDisc(x - sx, y - sy, r)) {
          leave.dx.push(x);
          leave.dy.push(y);
        }
      }
      list.push({ enter, leave });
    }
    steps[r] = list;
  }
  return list[dir]!;
}

/** Direction index of a one-cell step from (x0, y0) to (x1, y1), or -1 when it is not one. */
export function stepDirection(x0: number, y0: number, x1: number, y1: number): number {
  const sx = x1 - x0;
  const sy = y1 - y0;
  if (sx < -1 || sx > 1 || sy < -1 || sy > 1 || (sx === 0 && sy === 0)) return -1;
  for (let d = 0; d < 8; d++) if (STEP_DX[d] === sx && STEP_DY[d] === sy) return d;
  return -1;
}

// ---------------------------------------------------------------- layers

/** The shroud layers a new world starts with: nothing revealed, nothing seen. */
export function createVisibilityLayers(cells: number, players: number): Pick<WorldState, 'revealed' | 'visibleNow' | 'looks'> {
  return { revealed: new Uint8Array(cells), visibleNow: new Uint16Array(cells * players), looks: [] };
}

/** True when the player has revealed the cell. Off the map is never revealed. */
export function isRevealed(state: Pick<WorldState, 'revealed'>, player: PlayerId, cell: number): boolean {
  if (cell < 0 || cell >= state.revealed.length || player < 0 || player >= MAX_SHROUD_PLAYERS) return false;
  return ((state.revealed[cell]! >> player) & 1) === 1;
}

/** How many of the player's own units and structures see the cell right now. */
export function seenNow(state: Pick<WorldState, 'visibleNow' | 'revealed'>, player: PlayerId, cell: number): number {
  const n = state.revealed.length;
  if (cell < 0 || cell >= n) return 0;
  return state.visibleNow[player * n + cell] ?? 0;
}

/** The bits for a player and everyone allied with it: allies share what they reveal (research/07 section 4). */
export function revealMask(state: Pick<WorldState, 'players'>, player: PlayerId): number {
  if (player < 0 || player >= MAX_SHROUD_PLAYERS) return 0;
  let m = 1 << player;
  for (const q of state.players[player]?.alliedWith ?? []) if (q >= 0 && q < MAX_SHROUD_PLAYERS) m |= 1 << q;
  return m;
}

/** True when the player or an ally sees the cell right now (the fog test, flag fogRehides). */
export function seenNowByTeam(state: Pick<WorldState, 'visibleNow' | 'revealed' | 'players'>, player: PlayerId, cell: number): boolean {
  if (seenNow(state, player, cell) > 0) return true;
  for (const q of state.players[player]?.alliedWith ?? []) if (seenNow(state, q, cell) > 0) return true;
  return false;
}

/**
 * Can the player see what stands in a cell? With fog off (the original)
 * a revealed cell shows everything in it forever; with `fogRehides` on,
 * only cells the player's side sees right now do.
 */
export function cellVisibleTo(state: Pick<WorldState, 'revealed' | 'visibleNow' | 'players'>, player: PlayerId, cell: number, fog = false): boolean {
  return fog ? seenNowByTeam(state, player, cell) : isRevealed(state, player, cell);
}

/**
 * Card 902: a submarine's dive states (`StealthState.state`, driven by
 * src/sim/systems/naval.ts). Kept here, with the visibility rule that reads
 * them, so this module needs nothing from the systems.
 */
export const STEALTH_STATE = { surfaced: 0, diving: 1, submerged: 2, surfacing: 3 } as const;

/** Card 902: a fully submerged submarine (during either transition it still shows). */
export function isSubmerged(a: Actor): boolean {
  return a.stealth?.state === STEALTH_STATE.submerged;
}

/**
 * Can the player see an actor? Its own and allied actors always; anyone
 * else's only in a cell the player can see (a structure counts as seen
 * when any of its solid cells is). For drawing, picking and the minimap;
 * the sim's own targeting never asks (the original AI ignored shroud).
 * Card 902: a fully submerged submarine is hidden from everyone but its
 * own side, wherever it is (research/08 section 4.3 and edge case 9).
 */
export function actorVisibleTo(state: WorldState, player: PlayerId, a: Actor, fog = false): boolean {
  if (a.owner === player || state.players[player]?.alliedWith.includes(a.owner)) return true;
  if (!a.pos || isSubmerged(a)) return false;
  if (cellVisibleTo(state, player, a.pos.cell, fog)) return true;
  if (!a.structure) return false;
  const map = state.map;
  const n = map.w * map.h;
  // A structure's center cell may still be shrouded while a corner shows. No footprint is wider or taller than 3.
  const ox = a.structure.origin % map.w;
  const oy = (a.structure.origin - ox) / map.w;
  for (let y = oy; y < oy + 3 && y < map.h; y++) {
    for (let x = ox; x < ox + 3 && x < map.w; x++) {
      const c = y * map.w + x;
      if (c < n && state.buildingAt[c] === a.id && cellVisibleTo(state, player, c, fog)) return true;
    }
  }
  return false;
}

/** True when every cell in the list is revealed for the player (placement, card 501). Off-map cells (-1) fail. */
export function allRevealed(state: Pick<WorldState, 'revealed'>, player: PlayerId, cells: readonly number[]): boolean {
  for (const c of cells) if (!isRevealed(state, player, c)) return false;
  return true;
}

// ---------------------------------------------------------------- revealing

/**
 * Collects the cells newly revealed or shrouded for each player during one
 * pass, and the cells whose neighborhood the auto-reveal must check.
 */
export class RevealBatch {
  /** Newly revealed cells per player, in the order they were revealed. */
  readonly revealed: number[][] = [];
  /** Newly shrouded cells per player. */
  readonly shrouded: number[][] = [];
  /** Cells to fix up, per player bit. */
  private readonly pending: number[][] = [];

  constructor(private readonly state: WorldState) {
    for (let p = 0; p < MAX_SHROUD_PLAYERS; p++) {
      this.revealed.push([]);
      this.shrouded.push([]);
      this.pending.push([]);
    }
  }

  /** Sets every bit of `mask` on a cell, noting each player for whom it is new. */
  reveal(cell: number, mask: number): void {
    const rev = this.state.revealed;
    const have = rev[cell]!;
    const add = mask & ~have;
    if (add === 0) return;
    rev[cell] = have | add;
    for (let p = 0; p < MAX_SHROUD_PLAYERS; p++) {
      if (((add >> p) & 1) === 0) continue;
      this.revealed[p]!.push(cell);
      this.pending[p]!.push(cell);
    }
  }

  /** Clears a player's bit on a cell (the re-shroud hooks only). */
  shroud(cell: number, player: PlayerId): void {
    const rev = this.state.revealed;
    const bit = 1 << player;
    if ((rev[cell]! & bit) === 0) return;
    rev[cell] = rev[cell]! & ~bit;
    this.shrouded[player]!.push(cell);
  }

  /** Queues a cell's neighborhood for the auto-reveal (after a re-shroud). */
  recheck(cell: number, player: PlayerId): void {
    this.pending[player]!.push(cell);
  }

  /**
   * Auto-reveal (see the file header) around every cell revealed or queued
   * since the last call, for every player, until nothing is left. Cells
   * only ever open here, so it ends.
   */
  settle(): void {
    const map = this.state.map;
    const w = map.w;
    const h = map.h;
    const rev = this.state.revealed;
    for (let p = 0; p < MAX_SHROUD_PLAYERS; p++) {
      const work = this.pending[p]!;
      const bit = 1 << p;
      const open = (x: number, y: number, self: boolean): boolean => (x < 0 || y < 0 || x >= w || y >= h ? self : (rev[y * w + x]! & bit) !== 0);
      const reveal = (x: number, y: number): void => {
        if (x < 0 || y < 0 || x >= w || y >= h) return;
        this.reveal(y * w + x, bit);
      };
      const check = (x: number, y: number): void => {
        if (x < 0 || y < 0 || x >= w || y >= h) return;
        const self = (rev[y * w + x]! & bit) !== 0;
        const n = open(x, y - 1, self);
        const s = open(x, y + 1, self);
        const e = open(x + 1, y, self);
        const wv = open(x - 1, y, self);
        if (!self) {
          // A one-cell sliver of shroud between revealed cells.
          if ((n && s) || (e && wv)) reveal(x, y);
          return;
        }
        // A revealed cell pinched between shroud on opposite sides.
        if (!n && !s) {
          reveal(x, y - 1);
          reveal(x, y + 1);
        }
        if (!e && !wv) {
          reveal(x + 1, y);
          reveal(x - 1, y);
        }
      };
      while (work.length > 0) {
        const c = work.pop()!;
        const x = c % w;
        const y = (c - x) / w;
        // Only the cell itself and its four sides can have changed shape.
        check(x, y);
        check(x, y - 1);
        check(x + 1, y);
        check(x, y + 1);
        check(x - 1, y);
      }
    }
  }
}

/** True when the player's layer has no pattern the auto-reveal would fix (tests and debug checks). */
export function shroudShapesLegal(state: Pick<WorldState, 'revealed' | 'map'>, player: PlayerId): boolean {
  const { w, h } = state.map;
  const bit = 1 << player;
  const rev = state.revealed;
  const open = (x: number, y: number, self: boolean): boolean => (x < 0 || y < 0 || x >= w || y >= h ? self : (rev[y * w + x]! & bit) !== 0);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const self = (rev[y * w + x]! & bit) !== 0;
      const n = open(x, y - 1, self);
      const s = open(x, y + 1, self);
      const e = open(x + 1, y, self);
      const wv = open(x - 1, y, self);
      if (self ? (!n && !s) || (!e && !wv) : (n && s) || (e && wv)) return false;
    }
  }
  return true;
}
