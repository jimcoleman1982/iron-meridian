/**
 * Legal-cell search for AI structure placement (card 1101, research/05
 * section 1.4 and "What this means" item 4). The original scanned the
 * whole map for the legal cell nearest a random point in a zone; we walk a
 * spiral out from a seed cell instead, checking each candidate with card
 * 401's canPlace (terrain, units, ore, bibs, the base adjacency) plus card
 * 501's rule that every placement cell is revealed, exactly as the human
 * placement does. At most PLACEMENT_MAX_CHECKS canPlace calls per search.
 *
 * Candidates are footprint centers (the footprint's top-left is the
 * center less half its size, as src/sim/query.ts findPlacement does). The
 * bias picks the best legal candidate by a cost, lowest wins, ties to the
 * earlier cell in spiral order:
 * - compact: distance from the seed, so the nearest legal cell (the
 *   original's cramped bases). The walk stops once no farther ring can do
 *   better.
 * - toward (defenses, toward the enemy): distance from the seed less twice
 *   the distance travelled toward the point, so the defense goes to the
 *   edge of the legal area on the enemy's side.
 * - ore (refineries): three times the distance to the nearest ore or gem
 *   cell within reach, plus the distance from the seed.
 * Distances are in sixteenths of a cell. Integers only; deterministic.
 */
import { idiv, isqrt } from '../../core/fixed';
import type { PlayerId } from '../../core/ids';
import { OVERLAY } from '../map/cells';
import { allRevealed } from '../map/visibility';
import { spiral } from '../query';
import { canPlace, placeableDef } from '../systems/structures';
import type { World } from '../world';

/** Most canPlace calls one search may make. */
export const PLACEMENT_MAX_CHECKS = 400;
/** Ore cells this many cells beyond the search radius still pull an ore-biased search. */
export const ORE_REACH_MARGIN = 8;
/** Cost weight of the distance toward the bias point (toward). */
export const TOWARD_WEIGHT = 2;
/** Cost weight of the distance to ore (ore). */
export const ORE_WEIGHT = 3;
/** Fixed point: sixteenths of a cell. */
const FP = 16;

export type PlacementBias = { kind: 'compact' } | { kind: 'toward'; x: number; y: number } | { kind: 'ore' };

export interface PlacementResult {
  defId: string;
  /** Footprint top-left cell (what the placeStructure command takes). */
  origin: number;
  x: number;
  y: number;
  /** canPlace calls made. */
  checks: number;
}

export interface PlacementOptions {
  /** Require every placement cell revealed for the player (default true, as for a human). */
  requireRevealed?: boolean;
  /** Override PLACEMENT_MAX_CHECKS. */
  maxChecks?: number;
}

/** Distance in sixteenths of a cell for an offset in cells. */
function dist16(dx: number, dy: number): number {
  return isqrt((dx * dx + dy * dy) * FP * FP);
}

/**
 * The best legal top-left cell for `defId` within `maxRadius` cells
 * (Chebyshev) of `seedCell`, by the bias (see the file header), or null
 * when none was found within the radius and the check cap.
 */
export function findPlacement(
  world: World,
  player: PlayerId,
  defId: string,
  seedCell: number,
  maxRadius: number,
  bias: PlacementBias = { kind: 'compact' },
  opts: PlacementOptions = {},
): PlacementResult | null {
  const { state, rules } = world;
  const def = placeableDef(rules, defId);
  const map = state.map;
  if (!def || !Number.isInteger(seedCell) || seedCell < 0 || seedCell >= map.w * map.h) return null;
  const sx = seedCell % map.w;
  const sy = (seedCell - sx) / map.w;
  const hx = def.footprint.w >> 1;
  const hy = def.footprint.h >> 1;
  const maxChecks = opts.maxChecks ?? PLACEMENT_MAX_CHECKS;
  const revealed = opts.requireRevealed !== false;

  // Bias setup.
  let mode = bias.kind;
  let tx = 0;
  let ty = 0;
  let tlen = 0;
  if (bias.kind === 'toward') {
    tx = bias.x - sx;
    ty = bias.y - sy;
    tlen = isqrt(tx * tx + ty * ty);
    if (tlen === 0) mode = 'compact';
  }
  const ore: { x: number; y: number }[] = [];
  if (bias.kind === 'ore') {
    const reach = maxRadius + ORE_REACH_MARGIN;
    for (let y = Math.max(0, sy - reach); y <= Math.min(map.h - 1, sy + reach); y++) {
      for (let x = Math.max(0, sx - reach); x <= Math.min(map.w - 1, sx + reach); x++) {
        const o = state.overlay[y * map.w + x];
        if (o === OVERLAY.ore || o === OVERLAY.gems) ore.push({ x, y });
      }
    }
    if (ore.length === 0) mode = 'compact';
  }

  const cost = (x: number, y: number): number => {
    const dx = x - sx;
    const dy = y - sy;
    const d = dist16(dx, dy);
    if (mode === 'toward') return d - TOWARD_WEIGHT * idiv((dx * tx + dy * ty) * FP, tlen);
    if (mode === 'ore') {
      let best = -1;
      for (const o of ore) {
        const od = (o.x - x) * (o.x - x) + (o.y - y) * (o.y - y);
        if (best < 0 || od < best) best = od;
      }
      return ORE_WEIGHT * isqrt(best * FP * FP) + d;
    }
    return d;
  };

  let found: { x: number; y: number } | null = null;
  let bestCost = 0;
  let checks = 0;
  for (const c of spiral(sx, sy, maxRadius)) {
    const ring = Math.max(c.x > sx ? c.x - sx : sx - c.x, c.y > sy ? c.y - sy : sy - c.y);
    // Compact: every cell of this ring is at least ring cells away, so none can beat a nearer find.
    if (mode === 'compact' && found && ring * FP > bestCost) break;
    if (checks >= maxChecks) break;
    const ox = c.x - hx;
    const oy = c.y - hy;
    if (ox < 0 || oy < 0 || ox >= map.w || oy >= map.h) continue;
    const k = cost(c.x, c.y);
    if (found && k >= bestCost) continue;
    checks++;
    const result = canPlace(state, rules, def.id, oy * map.w + ox, player);
    if (!result.ok) continue;
    if (revealed && !allRevealed(state, player, result.cells.map((p) => p.cell))) continue;
    found = { x: ox, y: oy };
    bestCost = k;
  }
  return found ? { defId: def.id, origin: found.y * map.w + found.x, x: found.x, y: found.y, checks } : null;
}
