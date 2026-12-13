/**
 * Unit acknowledgements (card 503, research/06 section 8.2): one voice per
 * selection and one per order, never one per unit. The first unit of the
 * selection or the order speaks, from its pool: its owner's faction, and
 * infantry or the vehicle voice (aircraft and ships use the vehicle voice
 * until card 702 gives them their own). Each pool and category rotates
 * through its lines in order, so the pick is deterministic (the original
 * picked at random; rotation never repeats a line twice in a row).
 *
 * Hooks only: `play` gets a line id; until card 702 records the voices the
 * session plays a short beep for it.
 */
import type { ActorId } from '../core/ids';
import type { Command } from '../sim/commands';
import { VOICE_POOLS, voiceLineId, type VoiceCategory, type VoicePool } from './lines';

/** Requests closer together than this (real ms) are one command: a harvest click sends two commands at once. */
export const VOICE_GAP_MS = 150;

/** The pool for a faction and a unit kind. */
export function voicePoolFor(faction: string, kind: string): VoicePool {
  const side = faction === 'directorate' ? 'directorate' : 'concord';
  return `${side}_${kind === 'infantry' ? 'infantry' : 'vehicle'}`;
}

/** Rotates through each pool's lines. */
export class VoicePicker {
  private readonly turn = new Map<string, number>();

  pick(pool: VoicePool, category: VoiceCategory): string {
    const key = `${pool}.${category}`;
    const n = this.turn.get(key) ?? 0;
    const lines = VOICE_POOLS[pool][category];
    this.turn.set(key, n + 1);
    return voiceLineId(pool, category, n % lines.length);
  }
}

/** Orders that get an acknowledgement. Stop, scatter, deploy and production do not. */
const SPOKEN_ORDERS = new Set<Command['t']>(['move', 'moveGroup', 'attack', 'mission', 'harvest', 'enter']);

/** The units a command orders, or an empty list when it is not a spoken order. */
export function orderedUnits(cmd: Command): readonly ActorId[] {
  if (!SPOKEN_ORDERS.has(cmd.t)) return [];
  return 'ids' in cmd ? cmd.ids : [];
}

export interface VoiceUnitFacts {
  faction: string;
  kind: string;
}

export class UnitVoices {
  private lastAt = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly picker: VoicePicker,
    /** Faction and kind of an own live unit, or null (enemies, structures, the dead never speak). */
    private readonly unit: (id: ActorId) => VoiceUnitFacts | null,
    private readonly play: (lineId: string) => void,
    private readonly now: () => number,
  ) {}

  /** The selection changed to `ids`: the first own unit answers. Returns the line id played, or null. */
  select(ids: readonly ActorId[]): string | null {
    return this.speak(ids, 'select');
  }

  /** A command was issued: the first ordered unit answers. Returns the line id played, or null. */
  order(cmd: Command): string | null {
    return this.speak(orderedUnits(cmd), 'order');
  }

  private speak(ids: readonly ActorId[], category: VoiceCategory): string | null {
    let facts: VoiceUnitFacts | null = null;
    for (const id of ids) {
      facts = this.unit(id);
      if (facts) break;
    }
    if (!facts) return null;
    const t = this.now();
    if (t - this.lastAt < VOICE_GAP_MS) return null;
    this.lastAt = t;
    const id = this.picker.pick(voicePoolFor(facts.faction, facts.kind), category);
    this.play(id);
    return id;
  }
}
