/**
 * Every spoken line in the game (card 503): the advisor VESPER's set
 * (research/11 section 2.5) and the unit acknowledgement pools (research/06
 * section 8.2), all worded new for Iron Meridian. Card 702 renders each id
 * to an audio file once; until then each line plays a placeholder beep and
 * the advisor's lines show as a caption.
 *
 * Advisor fields: `priority` lets a more urgent line take the waiting slot
 * from a less urgent one (0 routine, 1 critical, 2 the end of the game);
 * `cooldown` names a timer of advisorCooldownTicks (2 game minutes) that
 * holds the line back after it was accepted (research/06 section 8.1).
 */

export type AdvisorCooldown = 'underAttack' | 'harvester' | 'lowPower' | 'funds' | 'silos' | 'enemy' | 'arc';

export interface AdvisorLine {
  text: string;
  priority: 0 | 1 | 2;
  cooldown?: AdvisorCooldown;
}

export const ADVISOR_LINES = {
  structureReady: { text: 'Structure complete. Awaiting placement.', priority: 0 },
  building: { text: 'Construction underway.', priority: 0 },
  training: { text: 'Recruits in training.', priority: 0 },
  unitDeployed: { text: 'New unit in the field.', priority: 0 },
  productionHeld: { text: 'Production paused.', priority: 0 },
  productionCancelled: { text: 'Production cancelled. Credits returned.', priority: 0 },
  lineBusy: { text: 'Negative. That line is already working.', priority: 0 },
  unavailable: { text: 'Negative. Not available.', priority: 0 },
  fundsDepleted: { text: 'Funds depleted.', priority: 0, cooldown: 'funds' },
  storageFull: { text: 'Storage full. Build silos.', priority: 0, cooldown: 'silos' },
  powerCritical: { text: 'Power critical.', priority: 0, cooldown: 'lowPower' },
  powerRestored: { text: 'Power restored.', priority: 0 },
  baseUnderFire: { text: 'Base under fire.', priority: 1, cooldown: 'underAttack' },
  harvesterUnderFire: { text: 'Harvester under fire.', priority: 1, cooldown: 'harvester' },
  unitLost: { text: 'Unit down.', priority: 0 },
  structureLost: { text: 'Structure lost.', priority: 0 },
  signalOnline: { text: 'Signal online.', priority: 0 },
  signalOffline: { text: 'Signal offline.', priority: 0 },
  selectPlacement: { text: 'Select placement.', priority: 0 },
  cannotPlace: { text: 'Cannot place there.', priority: 0 },
  primarySet: { text: 'Primary facility set.', priority: 0 },
  reinforcements: { text: 'Reinforcements inbound.', priority: 0 },
  enemyDetected: { text: 'Enemy unit detected.', priority: 0, cooldown: 'enemy' },
  arcCharging: { text: 'Arc tower charging.', priority: 0, cooldown: 'arc' },
  repairing: { text: 'Repairs underway.', priority: 0 },
  unitRepaired: { text: 'Repairs complete.', priority: 0 },
  sold: { text: 'Sale complete.', priority: 0 },
  newOptions: { text: 'New blueprints available.', priority: 0 },
  upgradeAvailable: { text: 'Upgrade available.', priority: 0 },
  structureCaptured: { text: 'Structure captured.', priority: 0 },
  structureSeized: { text: 'Structure seized by the enemy.', priority: 1 },
  objectiveComplete: { text: 'Objective complete.', priority: 0 },
  objectiveFailed: { text: 'Objective failed.', priority: 0 },
  operationSuccessful: { text: 'Operation successful.', priority: 2 },
  operationFailed: { text: 'Operation failed.', priority: 2 },
} as const satisfies Record<string, AdvisorLine>;

export type AdvisorLineId = keyof typeof ADVISOR_LINES;

export const ADVISOR_LINE_IDS = Object.keys(ADVISOR_LINES) as AdvisorLineId[];

export function advisorLine(id: AdvisorLineId): AdvisorLine {
  return ADVISOR_LINES[id];
}

/** Unit voice pools: per faction, one for vehicles (and aircraft and ships) and one for infantry. */
export type VoicePool = 'concord_vehicle' | 'concord_infantry' | 'directorate_vehicle' | 'directorate_infantry';
export type VoiceCategory = 'select' | 'order';

export const VOICE_POOLS: Record<VoicePool, Record<VoiceCategory, readonly string[]>> = {
  concord_vehicle: {
    select: ['Crew ready.', 'Systems green.', 'Your move, commander.', 'Engine is warm.', 'Hatch sealed.', 'Awaiting your call.'],
    order: ['Rolling.', 'On our way.', 'Copy, moving.', 'Tracks turning.', 'Target noted.', 'Understood, engaging.'],
  },
  concord_infantry: {
    select: ['Squad here.', 'Here, sir.', 'Listening.', 'On my feet.', 'Go ahead.', 'Waiting on you.'],
    order: ['On it.', 'Moving now.', 'Right away.', 'Heading there.', 'Will do.', 'Taking the shot.'],
  },
  directorate_vehicle: {
    select: ['Machine ready.', 'Gunner at post.', 'Steel is warm.', 'Speak your order.', 'The armor waits.', 'Driver present.'],
    order: ['Forward.', 'As you command.', 'Treads moving.', 'Course set.', 'Gun laid on target.', 'No retreat.'],
  },
  directorate_infantry: {
    select: ['Present.', 'Orders?', 'I serve.', 'At attention.', 'Rifle ready.', 'Say the word.'],
    order: ['At once.', 'Going.', 'It will be done.', 'For the Directorate.', 'Advancing.', 'Opening fire.'],
  },
};

/** Line id of a unit voice line: `concord_vehicle.select.0`. */
export function voiceLineId(pool: VoicePool, category: VoiceCategory, index: number): string {
  return `${pool}.${category}.${index}`;
}

/** Every unit voice line id with its text, for card 702's render list. */
export function allVoiceLines(): { id: string; text: string }[] {
  const out: { id: string; text: string }[] = [];
  for (const pool of Object.keys(VOICE_POOLS) as VoicePool[]) {
    for (const cat of ['select', 'order'] as const) VOICE_POOLS[pool][cat].forEach((text, i) => out.push({ id: voiceLineId(pool, cat, i), text }));
  }
  return out;
}
