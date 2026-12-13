/**
 * Death (card 304), written from research/02 sections 4.5 and 4.6 and
 * research/03 section 6d. There is no veterancy, no damage over time and no
 * husk or wreck anywhere: a destroyed object plays its death and vanishes.
 *
 * `killActor` runs the moment a hit takes an actor to 0 HP (applyDamage
 * calls it, and card 205's crush will too):
 * 1. The actor is marked dead, so every system ignores it from then on, and
 *    it stops: its path and any claim on the next cell are dropped, so it
 *    holds only the cell (or spot) it stands on.
 * 2. A death kind is picked: infantry by the killing warhead's death
 *    animation (shot, flung, blast, fire, electro, instant; crushed when a
 *    crusher kills it), vehicles by size (the big explosion above
 *    `bigExplosionHp`), structures collapse. It starts a `dying` period of
 *    a few ticks so the renderer can play the animation (card 607 wires the
 *    atlas animations; for now kind and progress are exposed).
 * 3. Events: destroyed, then unitLost or structureLost.
 * 4. A crewed ground vehicle rolls `crewSurvivorPercent` (50) with the sim
 *    RNG for one survivor with 5 to 50 percent HP; a crewed aircraft (card
 *    801) rolls its pilot's chance (90) the same way when the cell below is
 *    walkable, and that pilot parachutes down when it was flying
 *    (survivorSpawned carries `parachute`). A transport's passengers die
 *    with it. A crewed building rolls
 *    1 in 3 per solid footprint cell for a survivor with 5 HP to full, up
 *    to its crew count, and every solid footprint cell gets a crater or a
 *    scorch mark in the smudge layer; a bib smudge is never touched.
 * 5. An `explodes` def (grenadier, flamethrower, barrels) bursts: damage
 *    equal to its max HP with its primary weapon's warhead (high explosive
 *    when it has none), handed to areaDamage at its center with the
 *    warhead's stepped falloff over the usual 1.5 cell explosion.
 *
 * `updateDeaths` runs at the end of every tick: it ages each dying actor,
 * removes those whose period is over (occupancy, infantry spot, buckets,
 * path queue, actor list; for a structure its footprint cells), emits
 * `removed` so the UI drops it from selection and groups, and then lets the
 * survivors out: on the vehicle's own cell or a free neighbor, on the
 * building's freed footprint. A building's survivors go after its killer
 * when that is a live enemy.
 */
import { clamp, idiv } from '../../core/fixed';
import { NO_ACTOR, type ActorId } from '../../core/ids';
import { rngChance, rngRange } from '../../core/rng';
import { INFANTRY_SPOTS, SMUDGE, SMUDGE_VARIANTS } from '../map/cells';
import { LOCO } from '../map/types';
import { isPassable } from '../map/zones';
import type { Rules, StructureRules, UnitRules } from '../rules/load';
import { MISSION, type INFANTRY_DEATHS } from '../rules/schema';
import type { Actor } from '../types';
import type { World } from '../world';
import { getActor } from '../world';
import { areaDamage, removeDeadActors } from './damage';
import { assignAttack } from './missions';
import { canSpawnAt, spawnUnit } from './spawn';
import { isAlly } from './targeting';
import { objectLost } from './victory';

/** Death kinds, by code (the index). Stored in `Dying.kind`. */
export const DEATH_NAMES = [
  'instant',
  'shot',
  'flung',
  'blast',
  'fire',
  'electro',
  'crushed',
  'explosion',
  'bigExplosion',
  'collapse',
] as const;
export type DeathName = (typeof DEATH_NAMES)[number];
export const DEATH = Object.freeze(Object.fromEntries(DEATH_NAMES.map((n, i) => [n, i]))) as { readonly [K in DeathName]: number };

/** Infantry death kind for each warhead death animation (warheads.json `infantryDeath`). */
const INFANTRY_DEATH_KIND: { readonly [K in (typeof INFANTRY_DEATHS)[number]]: DeathName } = {
  instant: 'instant',
  twirl: 'shot',
  flying: 'flung',
  explode: 'blast',
  burn: 'fire',
  electro: 'electro',
};

/** The infantry a crew is made of when the def names none (research/02 section 4.6, research/03 section 6c). */
export const SURVIVOR_DEF = 'rifle_infantry';

/** Name of a death kind code, for the renderer and debug readouts. */
export function deathName(kind: number): DeathName {
  return DEATH_NAMES[kind] ?? 'explosion';
}

/** True for death kinds played by infantry. */
export function isInfantryDeath(kind: number): boolean {
  return kind <= DEATH.crushed;
}

/** The death kind for an actor killed by a hit with `warheadId` (null when no warhead is known). */
export function deathKind(rules: Rules, a: Actor, warheadId: string | null): number {
  const unit = rules.unitById[a.defId];
  if (!unit) return DEATH.collapse;
  if (unit.kind === 'infantry') {
    const anim = warheadId === null ? undefined : rules.warheadById[warheadId]?.infantryDeath;
    return DEATH[anim ? INFANTRY_DEATH_KIND[anim] : 'shot'];
  }
  return unit.hp > rules.constants.bigExplosionHp ? DEATH.bigExplosion : DEATH.explosion;
}

/** Length in ticks of the dying period for a death kind. */
export function dyingTicks(rules: Rules, kind: number): number {
  const k = rules.constants;
  if (isInfantryDeath(kind)) return k.infantryDyingTicks;
  if (kind === DEATH.collapse) return k.structureDyingTicks;
  return kind === DEATH.bigExplosion ? k.bigVehicleDyingTicks : k.vehicleDyingTicks;
}

/** Progress of a death in percent, 0 at the moment of death to 100 at removal. */
export function dyingPercent(a: Actor): number {
  const d = a.dying;
  if (!d) return 0;
  return d.ticks <= 0 ? 100 : clamp(idiv(d.age * 100, d.ticks), 0, 100);
}

/** Cells a structure covers (buildingAt), ascending. */
export function footprintCells(world: World, id: ActorId): number[] {
  const b = world.state.buildingAt;
  const out: number[] = [];
  for (let c = 0; c < b.length; c++) if (b[c] === id) out.push(c);
  return out;
}

/** Drops a dead mover's path and its claim on the cell it was entering; it keeps the cell it stands on. */
function stopDead(world: World, a: Actor): void {
  const m = a.mobile;
  if (!m) return;
  const state = world.state;
  if (m.nextCell >= 0) {
    if (m.nextSpot >= 0) {
      const i = m.nextCell * INFANTRY_SPOTS + m.nextSpot;
      if (state.infantrySpots[i] === a.id) state.infantrySpots[i] = NO_ACTOR;
    } else if (state.vehicleAt[m.nextCell] === a.id && a.pos?.cell !== m.nextCell) state.vehicleAt[m.nextCell] = NO_ACTOR;
  }
  m.nextCell = -1;
  m.nextSpot = -1;
  m.progress = 0;
  m.dest = -1;
  m.path = [];
  m.pathPending = false;
  m.partial = false;
  m.blockedTicks = 0;
  m.repaths = 0;
  m.avoid = -1;
  m.sub = 0;
}

/**
 * The death blast of an `explodes` def: max HP as damage with the primary
 * weapon's warhead (high explosive without one), at the actor's center,
 * stepped falloff over the standard explosion radius. The dead actor is
 * the source, so its owner's firepower applies and nobody retaliates
 * against it.
 */
function deathBlast(world: World, a: Actor, hp: number, weaponId: string | null | undefined): void {
  if (!a.pos) return;
  const rules = world.rules;
  const warhead = (weaponId ? rules.weaponById[weaponId]?.warhead : undefined) ?? 'high_explosive';
  areaDamage(world, a.pos, rules.constants.explosionRadiusLeptons, hp, warhead, a.id, 'stepped');
}

/** The infantry def a unit's crew is made of: an aircraft's `air.crewSurvivor.unit` (card 801), else a rifleman. */
function crewDefOf(rules: Rules, unit: UnitRules | undefined): string {
  const id = unit?.air?.crewSurvivor?.unit;
  return id && rules.unitById[id] ? id : SURVIVOR_DEF;
}

/**
 * A crewed unit's survivor roll, one infantry with 5 to 50% HP: a ground
 * vehicle's 50% (research/02 section 4.6), and (card 801) a crewed
 * aircraft's pilot at its `air.crewSurvivor` chance (90%) when the cell
 * below is ground infantry can stand on (research/08 section 1). The
 * pilot of an aircraft shot down in the air parachutes down (the
 * survivorSpawned event says so).
 */
function rollVehicleCrew(world: World, a: Actor, unit: UnitRules): number[] {
  const rules = world.rules;
  const k = rules.constants;
  const survivor = rules.unitById[crewDefOf(rules, unit)];
  if (!unit.crewed || !survivor) return [];
  let chance: number;
  if (unit.kind === 'vehicle') chance = k.crewSurvivorPercent;
  else if (unit.kind === 'aircraft' && unit.air?.crewSurvivor && a.pos && isPassable(world.state.map, LOCO.foot, a.pos.cell)) chance = unit.air.crewSurvivor.chancePercent;
  else return [];
  const rng = world.state.rng;
  if (!rngChance(rng, chance)) return [];
  const lo = idiv(survivor.hp * k.crewSurvivorHpMinPercent, 100);
  const hi = idiv(survivor.hp * k.crewSurvivorHpMaxPercent, 100);
  return [rngRange(rng, lo < 1 ? 1 : lo, hi < lo ? lo : hi)];
}

/** Most survivors a building lets out: its crew count, else cost x 40% over a rifleman's cost, clamped 1..5. */
export function maxSurvivors(rules: Rules, def: StructureRules): number {
  const k = rules.constants;
  if (def.crewCount !== undefined) return def.crewCount < k.maxSurvivors ? def.crewCount : k.maxSurvivors;
  const unitCost = rules.unitById[def.crewType ?? SURVIVOR_DEF]?.cost ?? 100;
  return clamp(idiv(def.cost * k.survivorRatePercent, 100 * (unitCost > 0 ? unitCost : 100)), 1, k.maxSurvivors);
}

/**
 * Solid ('X') footprint cells of a structure, from the cells it covers. The
 * footprint's top-left comes from the structure component (card 401); a
 * structure without one (older tests) uses the top-left of its cells.
 */
function solidCells(world: World, def: StructureRules, cells: number[], origin: number | undefined): number[] {
  if (cells.length === 0) return cells;
  const w = world.state.map.w;
  let ox = Number.MAX_SAFE_INTEGER;
  let oy = Number.MAX_SAFE_INTEGER;
  if (origin !== undefined) {
    ox = origin % w;
    oy = (origin - ox) / w;
  } else {
    for (const c of cells) {
      const x = c % w;
      const y = (c - x) / w;
      if (x < ox) ox = x;
      if (y < oy) oy = y;
    }
  }
  return cells.filter((c) => {
    const x = c % w;
    const row = def.footprint.cells[(c - x) / w - oy];
    return row === undefined || row[x - ox] === 'X';
  });
}

/**
 * The building death path (research/03 section 6d), for card 401's
 * structures: a crater or scorch smudge on every solid footprint cell (the
 * bib smudge stays), the survivor rolls, and the barrel blast. The cells
 * are freed when the dying period ends.
 */
function structureDeath(world: World, a: Actor, def: StructureRules): number[] {
  const state = world.state;
  const rules = world.rules;
  const k = rules.constants;
  const rng = state.rng;
  const covered = footprintCells(world, a.id);
  const solid = solidCells(world, def, covered.length > 0 ? covered : a.pos ? [a.pos.cell] : [], a.structure?.origin);
  for (const c of solid) {
    if (state.smudge[c] === SMUDGE.bib) continue;
    state.smudge[c] = rngRange(rng, 0, 1) === 0 ? SMUDGE.crater : SMUDGE.scorch;
    state.smudgeLevel[c] = rngRange(rng, 0, SMUDGE_VARIANTS - 1);
  }
  const crew: number[] = [];
  const survivor = rules.unitById[def.crewType ?? SURVIVOR_DEF] ?? rules.unitById[SURVIVOR_DEF];
  if (def.crewed && survivor) {
    const most = maxSurvivors(rules, def);
    const minHp = k.survivorMinHp < survivor.hp ? k.survivorMinHp : survivor.hp;
    for (const _c of solid) {
      if (crew.length >= most) break;
      if (rngRange(rng, 0, k.structureSurvivorOneIn - 1) === 0) crew.push(rngRange(rng, minHp, survivor.hp));
    }
  }
  if (def.explodes) deathBlast(world, a, def.hp, def.weapons[0]);
  return crew;
}

/**
 * Kills an actor: the one way a unit or structure dies (see the file
 * header). `attackerId` is the actor credited with the kill (0 for none),
 * `warheadId` the killing warhead (null when unknown), `kind` forces a
 * death kind (DEATH.crushed for a crusher). Does nothing to an actor that
 * is already dead.
 */
export function killActor(world: World, a: Actor, attackerId: ActorId, warheadId: string | null, kind?: number): void {
  if (a.dead) return;
  const state = world.state;
  const rules = world.rules;
  // Card 405: the owner's live object count drops at the moment of death.
  objectLost(world, a);
  a.dead = true;
  if (a.health) a.health.hp = 0;
  stopDead(world, a);
  const k = kind ?? deathKind(rules, a, warheadId);
  const dying = { kind: k, age: 0, ticks: dyingTicks(rules, k), killer: attackerId, crew: [] as number[] };
  a.dying = dying;
  const tick = state.tick;
  world.events.push({ kind: 'destroyed', tick, victim: a.id, attacker: attackerId });
  const unit = rules.unitById[a.defId];
  if (unit) {
    world.events.push({ kind: 'unitLost', tick, owner: a.owner, id: a.id, defId: a.defId });
    dying.crew = rollVehicleCrew(world, a, unit);
    if (unit.explodes) deathBlast(world, a, unit.hp, unit.primary);
    // Card 801: passengers die with their transport, no survivors (research/08 section 2.7).
    if (a.cargo && a.cargo.length > 0) {
      const aboard = a.cargo;
      a.cargo = [];
      for (const id of aboard) {
        const p = getActor(state, id);
        if (p) killActor(world, p, attackerId, warheadId);
      }
    }
    return;
  }
  const structure = rules.structureById[a.defId];
  world.events.push({ kind: 'structureLost', tick, owner: a.owner, id: a.id, defId: a.defId });
  if (structure) dying.crew = structureDeath(world, a, structure);
}

/**
 * Takes an actor out of play without a death (card 405): a sold structure
 * or an engineer that went into a building. It is marked dead at once (so
 * every system ignores it and its owner's count drops) with a dying period
 * of 0 ticks, so updateDeaths removes it at the end of this tick, emits
 * `removed` and lets `crew` (survivor hit points) out on its cells, as for
 * a death. No destroyed or loss event, no explosion, no crater.
 */
export function retireActor(world: World, a: Actor, crew: number[] = []): void {
  if (a.dead) return;
  objectLost(world, a);
  a.dead = true;
  stopDead(world, a);
  a.dying = { kind: DEATH.instant, age: 0, ticks: 0, killer: NO_ACTOR, crew };
}

/** Neighbor offsets tried after a vehicle's own cell, clockwise from north. */
const AROUND: readonly (readonly [number, number])[] = [
  [0, -1],
  [1, -1],
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [-1, -1],
];

/** Cells survivors may take, in order: the given cells, then the neighbors of the first. */
function crewCells(world: World, first: number[]): number[] {
  const map = world.state.map;
  const out = [...first];
  const base = first[0];
  if (base === undefined) return out;
  const bx = base % map.w;
  const by = (base - bx) / map.w;
  for (const [dx, dy] of AROUND) {
    const x = bx + dx;
    const y = by + dy;
    if (x < 0 || y < 0 || x >= map.w || y >= map.h) continue;
    const c = y * map.w + x;
    if (!out.includes(c)) out.push(c);
  }
  return out;
}

/** Lets a removed actor's survivors out onto free cells near where it stood. */
function releaseCrew(world: World, dead: Actor, cells: number[]): void {
  const crew = dead.dying?.crew ?? [];
  if (crew.length === 0) return;
  const state = world.state;
  const rules = world.rules;
  const structure = rules.structureById[dead.defId];
  const defId = structure?.crewType && rules.unitById[structure.crewType] ? structure.crewType : crewDefOf(rules, rules.unitById[dead.defId]);
  // Card 801: the pilot of an aircraft that died in the air comes down by parachute.
  const parachute = (dead.pos?.height ?? 0) > 0 && rules.unitById[dead.defId]?.kind === 'aircraft';
  const killer = dead.dying!.killer === NO_ACTOR ? undefined : getActor(state, dead.dying!.killer);
  const chase = structure !== undefined && killer?.pos !== undefined && !killer.dead && !isAlly(state, killer.owner, dead.owner);
  let at = 0;
  for (const hp of crew) {
    while (at < cells.length && !canSpawnAt(world, defId, dead.owner, cells[at]!)) at++;
    const cell = cells[at];
    if (cell === undefined) return;
    const s = spawnUnit(world, defId, dead.owner, cell, { facing: dead.facing ?? 0, mission: MISSION.guard, home: cell, hp });
    if (!s) continue;
    if (chase) assignAttack(s, killer.id, -1);
    world.events.push({ kind: 'survivorSpawned', tick: state.tick, id: s.id, owner: s.owner, from: dead.id, cell, ...(parachute ? { parachute: true } : {}) });
  }
}

/**
 * End of tick: ages every dying actor, removes the dead whose time is up
 * (and every dead projectile), emits `removed` for each removed unit or
 * structure, then lets their survivors out.
 */
export function updateDeaths(world: World): void {
  const state = world.state;
  const done: { actor: Actor; cells: number[] }[] = [];
  for (const a of state.actors) {
    const d = a.dying;
    if (!a.dead || !d) continue;
    d.age++;
    if (d.age < d.ticks) continue;
    let cells: number[] = [];
    if (d.crew.length > 0) {
      const covered = rulesHasStructure(world.rules, a.defId) ? footprintCells(world, a.id) : [];
      cells = crewCells(world, covered.length > 0 ? covered : a.pos ? [a.pos.cell] : []);
    }
    done.push({ actor: a, cells });
  }
  removeDeadActors(world);
  for (const { actor } of done) world.events.push({ kind: 'removed', tick: state.tick, id: actor.id });
  for (const { actor, cells } of done) releaseCrew(world, actor, cells);
}

function rulesHasStructure(rules: Rules, defId: string): boolean {
  return rules.unitById[defId] === undefined && rules.structureById[defId] !== undefined;
}
