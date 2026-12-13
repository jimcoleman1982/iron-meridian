/**
 * The advisor (card 503, research/06 section 8.1): VESPER speaks the local
 * player's base news one line at a time.
 *
 * Queue rules, as the 1996 original: one line plays and at most one waits.
 * A request is dropped when that same line is playing or already waiting,
 * or when a line already waits; card 503 adds one exception, a more urgent
 * line (base under fire, the end of the game) takes the waiting slot from
 * a routine one. Base warnings each carry a cooldown of advisorCooldownTicks
 * (2 game minutes) from rules.json, counted in game ticks so it scales with
 * the game speed: under attack, low power, insufficient funds and silos
 * needed (plus harvester under fire, enemy detected and arc tower charging,
 * which would otherwise repeat as fast as the queue drains). A cooldown
 * starts when its line is accepted (played or waiting).
 *
 * The queue is pure: the clock and the thing that plays a line are
 * injected, so the tests drive it without audio. The line's length comes
 * from the sink (a placeholder second until card 702 has real recordings).
 */
import type { ActorId, PlayerId } from '../core/ids';
import type { SimEvent } from '../sim/events';
import { ADVISOR_LINES, type AdvisorCooldown, type AdvisorLineId } from './lines';

/** Plays a line and says how long it lasts in real milliseconds. */
export interface LineSink {
  start(id: AdvisorLineId): number;
}

export type RequestResult = 'played' | 'queued' | 'replaced' | 'duplicate' | 'full' | 'cooldown';

export class AdvisorQueue {
  private playing: { id: AdvisorLineId; until: number } | null = null;
  private waiting: AdvisorLineId | null = null;
  private readonly cooldownUntil = new Map<AdvisorCooldown, number>();
  private lastTick = -1;

  constructor(
    private readonly sink: LineSink,
    /** Ticks a warning stays quiet after it was accepted (advisorCooldownTicks). */
    private readonly cooldownTicks: number,
    /** Real milliseconds. */
    private readonly now: () => number,
  ) {}

  /** The line playing now, or null. */
  get current(): AdvisorLineId | null {
    this.update();
    return this.playing?.id ?? null;
  }

  /** The line waiting, or null. */
  get next(): AdvisorLineId | null {
    return this.waiting;
  }

  /** Asks for a line at game tick `tick`. */
  request(id: AdvisorLineId, tick: number): RequestResult {
    this.update();
    if (tick < this.lastTick) this.cooldownUntil.clear();
    this.lastTick = tick;
    const line = ADVISOR_LINES[id];
    const group: AdvisorCooldown | undefined = 'cooldown' in line ? line.cooldown : undefined;
    if (group && tick < (this.cooldownUntil.get(group) ?? Number.NEGATIVE_INFINITY)) return 'cooldown';
    if (this.playing?.id === id || this.waiting === id) return 'duplicate';
    let result: RequestResult;
    if (!this.playing) {
      this.begin(id);
      result = 'played';
    } else if (this.waiting === null) {
      this.waiting = id;
      result = 'queued';
    } else if (line.priority > ADVISOR_LINES[this.waiting].priority) {
      this.waiting = id;
      result = 'replaced';
    } else return 'full';
    if (group) this.cooldownUntil.set(group, tick + this.cooldownTicks);
    return result;
  }

  /** Moves on when the playing line has ended. Call once a frame. */
  update(): void {
    if (this.playing && this.now() >= this.playing.until) {
      this.playing = null;
      const next = this.waiting;
      this.waiting = null;
      if (next) this.begin(next);
    }
  }

  /** Drops the playing and waiting lines and the cooldowns (a load or a new game). */
  reset(): void {
    this.playing = null;
    this.waiting = null;
    this.cooldownUntil.clear();
    this.lastTick = -1;
  }

  private begin(id: AdvisorLineId): void {
    const ms = this.sink.start(id);
    this.playing = { id, until: this.now() + Math.max(1, ms) };
  }
}

/** What the advisor needs to know about an actor named in an event. */
export interface ActorFacts {
  owner: PlayerId;
  structure: boolean;
}

export interface AdvisorContext {
  readonly player: PlayerId;
  /** Owner and kind of an actor, or null when it is gone. */
  actor(id: ActorId): ActorFacts | null;
}

/** Production categories that start with "training" rather than "building". */
const TRAINING = new Set(['infantry']);

/**
 * The advisor line a sim event calls for, for the local player, or null.
 * Kinds from card 501 (radarOnline, radarOffline) are matched by name so
 * this compiles with or without them in the event union.
 */
export function advisorLineFor(e: SimEvent, ctx: AdvisorContext): AdvisorLineId | null {
  const me = ctx.player;
  switch (e.kind) {
    case 'damaged': {
      const v = ctx.actor(e.victim);
      return v && v.owner === me && v.structure ? 'baseUnderFire' : null;
    }
    case 'structureDamagedByEngineer':
      return e.owner === me ? 'baseUnderFire' : null;
    case 'harvesterAttacked':
      return e.owner === me ? 'harvesterUnderFire' : null;
    case 'structureReady':
      return e.owner === me ? 'structureReady' : null;
    case 'unitProduced':
      return e.owner === me ? 'unitDeployed' : null;
    case 'buildStarted':
      if (e.player !== me || e.resumed) return null;
      return TRAINING.has(e.category) ? 'training' : 'building';
    case 'productionHeld':
      return e.player === me ? 'productionHeld' : null;
    case 'productionCancelled':
      return e.player === me ? 'productionCancelled' : null;
    case 'buildRefused':
      if (e.player !== me) return null;
      return e.reason === 'busy' ? 'lineBusy' : e.reason === 'funds' ? 'fundsDepleted' : 'unavailable';
    case 'newOptions':
      return e.player === me && e.ids.length > 0 ? 'newOptions' : null;
    case 'placementRefused':
      return e.player === me ? 'cannotPlace' : null;
    case 'deployRefused':
      return e.owner === me ? 'cannotPlace' : null;
    case 'insufficientFunds':
      return e.player === me ? 'fundsDepleted' : null;
    case 'silosNeeded':
      return e.player === me ? 'storageFull' : null;
    case 'lowPower':
      return e.player === me ? 'powerCritical' : null;
    case 'powerRestored':
      return e.player === me ? 'powerRestored' : null;
    case 'unitLost':
      return e.owner === me ? 'unitLost' : null;
    case 'structureLost':
      return e.owner === me ? 'structureLost' : null;
    case 'structureSold':
      return e.owner === me ? 'sold' : null;
    case 'repairChanged':
      return e.owner === me && e.on ? 'repairing' : null;
    case 'unitRepaired':
      return e.owner === me ? 'unitRepaired' : null;
    case 'structureCaptured':
      if (e.to === me) return 'structureCaptured';
      return e.from === me ? 'structureSeized' : null;
    case 'enemySighted':
      return e.player === me ? 'enemyDetected' : null;
    case 'arcCharging':
      return e.owner === me ? 'arcCharging' : null;
    case 'playerDefeated':
      return e.player === me ? 'operationFailed' : null;
    case 'gameOver':
      return e.winners.includes(me) ? 'operationSuccessful' : 'operationFailed';
    default: {
      const kind: string = e.kind;
      const player = (e as { player?: unknown }).player;
      if (player !== me) return null;
      if (kind === 'radarOnline') return 'signalOnline';
      if (kind === 'radarOffline') return 'signalOffline';
      return null;
    }
  }
}

/** Subscribes an advisor queue to a game's events. Returns the unsubscribe function. */
export function listenAdvisor(
  bus: { onAny(fn: (e: SimEvent) => void): () => void },
  queue: AdvisorQueue,
  ctx: AdvisorContext,
): () => void {
  return bus.onAny((e) => {
    const id = advisorLineFor(e, ctx);
    if (id) queue.request(id, e.tick);
  });
}
