/**
 * Sim events: what happened during a tick, for the UI, audio, advisor and AI
 * (research/05 "What this means" item 2, research/04 section 3). Events are
 * output only. The sim never reads them back and they are not hashed or
 * saved, so a listener can never change the outcome of a game; a listener
 * that wants to act sends a command through `world.enqueue`.
 *
 * The union lists every event the game will need (research/05 item 2).
 * Cards 201 and 202 emit only `spawned` and `moveArrived`; the cards that own
 * each system emit the rest.
 */
import type { ActorId, PlayerId } from '../core/ids';

interface At {
  /** Tick the event happened on. */
  tick: number;
}

export type SimEvent =
  | (At & { kind: 'spawned'; id: ActorId; defId: string; owner: PlayerId; cell: number })
  /** A move order ended: the unit reached its goal, or stopped in front of a blocked cell. */
  | (At & { kind: 'moveArrived'; id: ActorId; cell: number; blocked: boolean })
  /** Hit points removed by one hit (card 301). attacker is 0 (NO_ACTOR) when no actor caused it. */
  | (At & { kind: 'damaged'; victim: ActorId; attacker: ActorId; amount: number })
  /**
   * The victim reached 0 HP (card 304): it is dead and plays its death for
   * a few ticks (`dying`), then `removed` follows. attacker as for damaged.
   */
  | (At & { kind: 'destroyed'; victim: ActorId; attacker: ActorId })
  /** A player lost a unit (card 304), right after its `destroyed`: for the advisor, score and AI. */
  | (At & { kind: 'unitLost'; owner: PlayerId; id: ActorId; defId: string })
  /** A player lost a structure (card 304 shape; structures exist from card 401). */
  | (At & { kind: 'structureLost'; owner: PlayerId; id: ActorId; defId: string })
  /** A dead actor's dying period ended and it left the world: the UI drops it from selection and groups. */
  | (At & { kind: 'removed'; id: ActorId })
  /**
   * Infantry climbed out of a destroyed vehicle or building (`from`, already removed); a `spawned` comes with it.
   * Card 801: `parachute` is true for the pilot of an aircraft shot down in the air (the renderer may drop
   * it under `fx.parachute`); absent otherwise.
   */
  | (At & { kind: 'survivorSpawned'; id: ActorId; owner: PlayerId; from: ActorId; cell: number; parachute?: boolean })
  /**
   * A weapon fired (card 302). x, y is the muzzle point in leptons; barrel
   * is 0 or 1 (two-shooters alternate); projectile is the new projectile
   * actor, 0 for a shot that hit at once.
   */
  | (At & { kind: 'fired'; id: ActorId; weapon: string; x: number; y: number; barrel: number; target: ActorId; projectile: ActorId })
  /**
   * A charging weapon began its charge (card 407): the arc tower `id`
   * starts charging `weapon` at `target` (0 for a cell) and fires on the
   * charge's last tick, `ticks` ticks counting this one (so `ticks - 1`
   * ticks later), unless the charge breaks off (target lost, out of range,
   * power out), when it starts again with a new event. For the
   * charge-up sound and the bolt build-up effect, and the advisor's
   * "Arc Spire charging" line.
   */
  | (At & { kind: 'arcCharging'; id: ActorId; owner: PlayerId; weapon: string; target: ActorId; ticks: number })
  /** A shot landed at x, y in leptons (card 302): where a projectile burst or a hitscan shot struck. */
  | (At & { kind: 'impact'; weapon: string; source: ActorId; x: number; y: number })
  /** A produced unit left its factory (card 403): `id` is the new unit, `factory` the structure it came out of. */
  | (At & { kind: 'unitProduced'; id: ActorId; owner: PlayerId; defId: string; factory: ActorId })
  /**
   * A structure was put on the map (card 401): placed by a player, deployed
   * from an MCV, or set down by scenario setup. `cell` is the footprint's
   * top-left cell. A placed or deployed structure starts its build-up.
   */
  | (At & { kind: 'structurePlaced'; id: ActorId; owner: PlayerId; defId: string; cell: number })
  /**
   * A placeStructure command was refused (card 401): `reason` is a
   * PlaceReason from src/sim/systems/structures.ts (the first blocked cell's
   * reason, adjacency, or notReady). For the advisor's "cannot deploy here".
   */
  | (At & { kind: 'placementRefused'; player: PlayerId; defId: string; cell: number; reason: string })
  /** An MCV turned into a construction yard (card 401): `id` is the MCV (removed), `structure` the new yard. */
  | (At & { kind: 'deployed'; id: ActorId; structure: ActorId; owner: PlayerId })
  /** An MCV could not deploy where it stands (card 401); `reason` as for placementRefused, or moving. */
  | (At & { kind: 'deployRefused'; id: ActorId; owner: PlayerId; reason: string })
  /** A structure finished building and waits in the structure slot for placement (card 403). */
  | (At & { kind: 'structureReady'; owner: PlayerId; defId: string })
  /**
   * Production started (card 403), or a held item resumed (`resumed`).
   * `ticks` is the build time fixed for the remaining steps' rate.
   * `category` is a production category name (structure, infantry, vehicle, aircraft, vessel).
   */
  | (At & { kind: 'buildStarted'; player: PlayerId; category: string; defId: string; ticks: number; resumed: boolean })
  /** One of the 54 pay-as-you-go steps was paid (card 403): for the sidebar clock wipe. */
  | (At & { kind: 'buildProgress'; player: PlayerId; category: string; defId: string; step: number; steps: number })
  /** The player put an item on hold (card 403). */
  | (At & { kind: 'productionHeld'; player: PlayerId; category: string; defId: string })
  /**
   * An item was cancelled and `refund` (everything spent on it) returned
   * (card 403). `reason`: player (a cancel command), or the BuildReason
   * that ended it (factory, prerequisite, techLevel ...) when access was lost.
   */
  | (At & { kind: 'productionCancelled'; player: PlayerId; category: string; defId: string; refund: number; reason: string })
  /**
   * A queueBuild was refused (card 403): busy (the category already holds
   * an item), funds (cannot pay the first step), or a BuildReason from
   * src/sim/systems/techTree.ts. For "unable to comply, building in progress".
   */
  | (At & { kind: 'buildRefused'; player: PlayerId; defId: string; reason: string })
  /** Defs the player can build now and could not at the end of the last tick, in content order (card 403). */
  | (At & { kind: 'newOptions'; player: PlayerId; ids: string[] })
  /** Defs the player could build at the end of the last tick and no longer can (card 403). */
  | (At & { kind: 'optionsLost'; player: PlayerId; ids: string[] })
  /**
   * A harvester on the Harvest mission went idle (card 404): `reason` noOre
   * (nothing reachable within the far scan) or noRefinery (a load to dump and
   * no finished refinery). It looks again by itself every harvesterIdleRetryTicks.
   */
  | (At & { kind: 'harvesterIdle'; id: ActorId; owner: PlayerId; reason: 'noOre' | 'noRefinery' })
  /**
   * A harvester's field ran dry (card 404): nothing left within the near scan
   * of `cell`, the last cell it scooped. For the AI's economy manager.
   */
  | (At & { kind: 'oreDepleted'; cell: number; id: ActorId; owner: PlayerId })
  /** A harvester took a hit (card 404). It does not flee by itself; the AI listens and defends it. attacker as for damaged. */
  | (At & { kind: 'harvesterAttacked'; id: ActorId; owner: PlayerId; attacker: ActorId })
  /**
   * A harvester dumped its load at a refinery (card 404): `amount` credits of
   * ore, `stored` went into the player's stored ore, `lost` did not fit.
   */
  | (At & { kind: 'oreDelivered'; player: PlayerId; id: ActorId; refinery: ActorId; amount: number; stored: number; lost: number })
  /** Storage is full or nearly so (card 404): harvested ore was lost, or free storage is low. At most once per silosNeededAlertTicks per player. */
  | (At & { kind: 'silosNeeded'; player: PlayerId })
  /**
   * A cell's ore or gems changed (card 404): scooped, grown, spread or run
   * out. `type` is the RES code and `stage` the new stage. The terrain layer
   * redraws that cell's chunk.
   */
  | (At & { kind: 'resourceChanged'; cell: number; type: number; stage: number })
  | (At & { kind: 'enemySighted'; player: PlayerId; id: ActorId })
  /**
   * Cells the player revealed this tick (card 501): sight, the auto-reveal
   * around it, or a reveal hook. One event per player per pass. The shroud
   * and the minimap redraw just these cells and their neighbors.
   */
  | (At & { kind: 'cellRevealed'; player: PlayerId; cells: number[] })
  /** Cells shrouded again for the player (card 501): Shroud Regrows, or the blackout and lost-GPS hooks. */
  | (At & { kind: 'cellShrouded'; player: PlayerId; cells: number[] })
  /** The player's radar came up (card 501): a finished radar structure and enough power. */
  | (At & { kind: 'radarOnline'; player: PlayerId })
  /** The player's radar went down (card 501): the radar structure was lost, or power dropped. */
  | (At & { kind: 'radarOffline'; player: PlayerId })
  /** A player's power output or drain changed (card 402): placement, build-up, sale, loss, capture, or a plant's hit points. */
  | (At & { kind: 'powerChanged'; player: PlayerId; output: number; drain: number })
  /** Card 802: a support power finished charging (src/sim/systems/supportPowers.ts). Once per charge. */
  | (At & { kind: 'supportPowerReady'; player: PlayerId; power: string })
  /**
   * Card 802: a support power fired at `cell` (-1 for none) or `target` (0 for none). `aircraft` is the
   * loaner it sent (spy plane, cargo plane), 0 when it sent none.
   */
  | (At & { kind: 'supportPowerFired'; player: PlayerId; power: string; cell: number; target: ActorId; aircraft: ActorId })
  /** Card 802: a loaner aircraft reached its target cell and acts there (the photo, the first jump). */
  | (At & { kind: 'loanerArrived'; id: ActorId; owner: PlayerId; power: string; cell: number })
  /**
   * Card 802: a paratrooper jumped from loaner `from` and landed on `cell` (a `spawned` comes with it). The
   * renderer drops it under `fx.parachute` from the plane's height (x, y: the plane's point in leptons).
   */
  | (At & { kind: 'paradropped'; id: ActorId; owner: PlayerId; from: ActorId; cell: number; x: number; y: number; height: number })
  /** The player dropped into low power (card 402). Fires once until powerRestored (see src/sim/systems/power.ts for the hysteresis). */
  | (At & { kind: 'lowPower'; player: PlayerId })
  /** The player has been fully powered again for powerRestoredDelayTicks after a lowPower (card 402). */
  | (At & { kind: 'powerRestored'; player: PlayerId })
  /**
   * Money ran short (card 403): a production step or start, a structure
   * repair step or a depot repair step (card 405) could not be paid. At
   * most once per insufficientFundsAlertTicks per player.
   */
  | (At & { kind: 'insufficientFunds'; player: PlayerId })
  /**
   * A structure finished selling (card 405) and left the world: `refund`
   * went into credits, `ore` is stored ore that no longer fit the shrunken
   * storage and was moved into credits too. `removed` follows at the end of
   * the tick, then any survivors walk out.
   */
  | (At & { kind: 'structureSold'; id: ActorId; owner: PlayerId; defId: string; refund: number; ore: number })
  /** A structure's wrench went on or off (card 405). `reason`: player (toggleRepair), done (full HP), funds, sold or captured. */
  | (At & { kind: 'repairChanged'; id: ActorId; owner: PlayerId; on: boolean; reason: string })
  /** A unit at a service depot reached full HP and was released (card 405). */
  | (At & { kind: 'unitRepaired'; id: ActorId; owner: PlayerId; depot: ActorId })
  /** An engineer captured a structure (card 405): ownership moved from `from` to `to`, hit points kept. */
  | (At & { kind: 'structureCaptured'; id: ActorId; defId: string; from: PlayerId; to: PlayerId; engineer: ActorId })
  /** An engineer entered a structure above the capture threshold (card 405) and took `amount` HP off it (never the last one). */
  | (At & { kind: 'structureDamagedByEngineer'; id: ActorId; owner: PlayerId; engineer: ActorId; by: PlayerId; amount: number })
  /** An engineer entered an own or allied damaged structure and mended it to full (card 405). */
  | (At & { kind: 'structureRenovated'; id: ActorId; owner: PlayerId; engineer: ActorId })
  /** A player has no live combat-relevant objects left (card 405) and is out. Its remaining props stay. */
  | (At & { kind: 'playerDefeated'; player: PlayerId })
  /**
   * The game is over (card 405): every surviving player is allied with every
   * other. `winners` lists them ascending; `winner` is the first, -1 when
   * nobody survived. Fires once.
   */
  | (At & { kind: 'gameOver'; winner: PlayerId; winners: PlayerId[] })
  /** Card 801: a unit stepped aboard a landed transport (`id` leaves the map; the transport's `cargo` lists it). */
  | (At & { kind: 'boarded'; id: ActorId; transport: ActorId; owner: PlayerId })
  /** Card 801: a passenger stepped out of a landed transport onto `cell`. */
  | (At & { kind: 'unloaded'; id: ActorId; transport: ActorId; owner: PlayerId; cell: number })
  /** Card 902: a submarine finished diving; it is hidden from its enemies until it surfaces. */
  | (At & { kind: 'submerged'; id: ActorId; owner: PlayerId })
  /**
   * Card 902: a submarine began to surface (it shows again from this tick). `cause`: fire (it wants to
   * shoot), damage, scanner (an enemy ship, infantry or sensor building next to it) or sonar.
   */
  | (At & { kind: 'surfacing'; id: ActorId; owner: PlayerId; cause: 'fire' | 'damage' | 'scanner' | 'sonar' });

export type SimEventKind = SimEvent['kind'];
export type SimEventOf<K extends SimEventKind> = Extract<SimEvent, { kind: K }>;

/** Every kind in the union, for listeners that subscribe by name. */
export const SIM_EVENT_KINDS = [
  'spawned',
  'moveArrived',
  'damaged',
  'destroyed',
  'unitLost',
  'structureLost',
  'removed',
  'survivorSpawned',
  'fired',
  'arcCharging',
  'impact',
  'unitProduced',
  'structurePlaced',
  'placementRefused',
  'deployed',
  'deployRefused',
  'structureReady',
  'buildStarted',
  'buildProgress',
  'productionHeld',
  'productionCancelled',
  'buildRefused',
  'newOptions',
  'optionsLost',
  'harvesterIdle',
  'oreDepleted',
  'harvesterAttacked',
  'oreDelivered',
  'silosNeeded',
  'resourceChanged',
  'enemySighted',
  'cellRevealed',
  'cellShrouded',
  'radarOnline',
  'radarOffline',
  'powerChanged',
  'supportPowerReady',
  'supportPowerFired',
  'loanerArrived',
  'paradropped',
  'lowPower',
  'powerRestored',
  'insufficientFunds',
  'structureSold',
  'repairChanged',
  'unitRepaired',
  'structureCaptured',
  'structureDamagedByEngineer',
  'structureRenovated',
  'playerDefeated',
  'gameOver',
  'boarded',
  'unloaded',
  'submerged',
  'surfacing',
] as const satisfies readonly SimEventKind[];

type Listener = (e: SimEvent) => void;

/**
 * Typed publish and subscribe, used outside the sim: the session publishes
 * each tick's events after the tick ends. Listeners run in the order they
 * subscribed.
 */
export class SimEventBus {
  private readonly byKind: Partial<Record<SimEventKind, Listener[]>> = {};
  private readonly any: Listener[] = [];

  /** Subscribes to one kind. Returns an unsubscribe function. */
  on<K extends SimEventKind>(kind: K, fn: (e: SimEventOf<K>) => void): () => void {
    const list: Listener[] = (this.byKind[kind] ??= []);
    const l = fn as Listener;
    list.push(l);
    return () => {
      const i = list.indexOf(l);
      if (i >= 0) list.splice(i, 1);
    };
  }

  /** Subscribes to every event. Returns an unsubscribe function. */
  onAny(fn: (e: SimEvent) => void): () => void {
    this.any.push(fn);
    return () => {
      const i = this.any.indexOf(fn);
      if (i >= 0) this.any.splice(i, 1);
    };
  }

  publish(events: readonly SimEvent[]): void {
    for (const e of events) {
      const list = this.byKind[e.kind];
      if (list) for (const fn of [...list]) fn(e);
      for (const fn of [...this.any]) fn(e);
    }
  }
}
