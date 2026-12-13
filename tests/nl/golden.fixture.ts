/**
 * The 40 example utterances of research/09 section 10 with their expected
 * commands, written from the table. Rows 38 and 39 hold two utterances
 * each; a row passes when every utterance in it parses exactly.
 *
 * Two tags differ from the table because the table's are placeholders and
 * ours must name content: "heli" is "helicopter" (row 21) and
 * "repairFacility" is "serviceDepot" (row 34, the content's
 * service_depot). Every other tag is the table's own.
 *
 * Context (the table's): a selection of 4 light tanks, so subjectless
 * orders go to the selection; row 39's second utterance has nothing
 * selected, so "go to" moves the camera.
 */
import type { Command } from '../../src/shared/command-schema';
import type { ParseOptions } from '../../src/nl/parse';

export interface GoldenCase {
  text: string;
  commands: Command[];
  opts?: ParseOptions;
  needsConfirm?: boolean;
}

export interface GoldenRow {
  row: number;
  cases: GoldenCase[];
}

const one = (row: number, text: string, commands: Command[], extra: Partial<GoldenCase> = {}): GoldenRow => ({ row, cases: [{ text, commands, ...extra }] });

export const GOLDEN: readonly GoldenRow[] = [
  one(1, 'Build a power plant.', [{ op: 'build', struct: 'power' }]),
  one(2, 'build a war factor', [{ op: 'build', struct: 'warFactory' }]),
  one(3, 'Construct a refinery near the ore field.', [{ op: 'build', struct: 'refinery', at: { kind: 'landmark', name: 'ore' } }]),
  one(4, 'Train five riflemen.', [{ op: 'train', unit: 'rifle', count: 5 }]),
  one(5, '3 heavy tanks', [{ op: 'train', unit: 'heavyTank', count: 3 }]),
  one(6, 'Make two harvesters', [{ op: 'train', unit: 'harvester', count: 2 }]),
  one(7, 'Build 4 tanks.', [{ op: 'train', unit: 'tank', count: 4 }]),
  one(8, 'Keep making rocket soldiers.', [{ op: 'setProduction', unit: 'rocket', keep: 'repeat' }]),
  one(9, 'Always have 3 harvesters', [{ op: 'setProduction', unit: 'harvester', keep: 3 }]),
  one(10, 'Cancel the medium tanks', [{ op: 'cancelProduction', item: 'mediumTank', count: 'all' }]),
  one(11, 'Select all tanks.', [{ op: 'select', subject: { kind: 'type', tags: ['tank'], count: 'all' } }]),
  one(12, 'All infantry', [{ op: 'select', subject: { kind: 'type', tags: ['infantry'], count: 'all' } }]),
  one(13, 'Select the tanks near the refinery', [
    { op: 'select', subject: { kind: 'type', tags: ['tank'], near: { kind: 'entity', ref: { owner: 'self', structTag: 'refinery' } } } },
  ]),
  one(14, 'Make them group 3', [{ op: 'assignGroup', subject: { kind: 'selection' }, group: 3 }]),
  one(15, 'Group one attack the enemy base.', [{ op: 'attack', subject: { kind: 'group', ids: [1] }, target: { kind: 'landmark', name: 'enemyBase' } }]),
  one(16, 'Move to the north.', [{ op: 'move', subject: { kind: 'selection' }, to: { kind: 'edge', dir: 'n' } }]),
  one(17, 'Send them north of my base', [
    { op: 'move', subject: { kind: 'selection' }, to: { kind: 'offset', from: { kind: 'landmark', name: 'myBase' }, dir: 'n' } },
  ]),
  one(18, 'Tanks, attack move to the enemy base', [
    { op: 'attackMove', subject: { kind: 'type', tags: ['tank'], count: 'all' }, to: { kind: 'landmark', name: 'enemyBase' } },
  ]),
  one(19, 'Push to the front.', [{ op: 'attackMove', subject: { kind: 'selection' }, to: { kind: 'landmark', name: 'front' } }]),
  one(20, 'Attack the enemy refinery', [{ op: 'attack', subject: { kind: 'selection' }, target: { owner: 'enemy', structTag: 'refinery' } }]),
  one(21, 'Helicopters, take out their power plants', [
    { op: 'attack', subject: { kind: 'type', tags: ['helicopter'], count: 'all' }, target: { owner: 'enemy', structTag: 'power' } },
  ]),
  one(22, 'Group 2 guard the refinery', [{ op: 'guard', subject: { kind: 'group', ids: [2] }, at: { owner: 'self', structTag: 'refinery' } }]),
  one(23, 'Hold the bridge.', [{ op: 'guard', subject: { kind: 'selection' }, at: { kind: 'landmark', name: 'bridge' } }]),
  one(24, 'Fall back!', [{ op: 'retreat', subject: { kind: 'selection' } }]),
  one(25, 'Everyone retreat to base', [{ op: 'retreat', subject: { kind: 'army' }, to: { kind: 'landmark', name: 'myBase' } }]),
  one(26, 'Stop.', [{ op: 'stop', subject: { kind: 'selection' } }]),
  one(27, 'Scatter', [{ op: 'scatter', subject: { kind: 'selection' } }]),
  one(28, 'Deploy the MCV.', [{ op: 'deploy', subject: { kind: 'type', tags: ['mcv'], count: 1 } }]),
  one(29, 'Deploy the m c v by the ore', [{ op: 'deploy', subject: { kind: 'type', tags: ['mcv'], count: 1 }, at: { kind: 'landmark', name: 'ore' } }]),
  one(30, 'Sell the silo', [{ op: 'sell', target: { owner: 'self', structTag: 'silo' } }], { needsConfirm: false }),
  one(31, 'Sell all power plants', [{ op: 'sell', target: { owner: 'self', structTag: 'power' }, count: 'all' }], { needsConfirm: true }),
  one(32, 'Repair the war factory', [{ op: 'repair', target: { owner: 'self', structTag: 'warFactory' } }]),
  one(33, 'Repair everything', [{ op: 'repair', target: { all: true } }]),
  one(34, 'Damaged tanks go to the repair bay', [
    { op: 'move', subject: { kind: 'type', tags: ['tank'], state: 'damaged' }, to: { kind: 'entity', ref: { owner: 'self', structTag: 'serviceDepot' } } },
  ]),
  one(35, 'Place it east of the construction yard', [
    { op: 'place', at: { kind: 'offset', from: { kind: 'entity', ref: { owner: 'self', structTag: 'constructionYard' } }, dir: 'e' } },
  ]),
  one(36, 'Set the war factory rally point to the front', [{ op: 'rally', factory: 'warFactory', to: { kind: 'landmark', name: 'front' } }]),
  one(37, 'New infantry go to the bridge', [{ op: 'rally', factory: 'barracks', unit: 'infantry', to: { kind: 'landmark', name: 'bridge' } }]),
  {
    row: 38,
    cases: [
      { text: 'Pause.', commands: [{ op: 'game', action: 'pause' }] },
      { text: 'Speed 4', commands: [{ op: 'game', action: 'setSpeed', value: 4 }] },
    ],
  },
  {
    row: 39,
    cases: [
      { text: 'Show me my base', commands: [{ op: 'camera', to: { kind: 'landmark', name: 'myBase' } }] },
      { text: 'go to the ore field', commands: [{ op: 'camera', to: { kind: 'landmark', name: 'ore' } }], opts: { hasSelection: false } },
    ],
  },
  one(40, 'Build a barracks then train 3 engineers and send them to the bridge', [
    { op: 'build', struct: 'barracks' },
    { op: 'train', unit: 'engineer', count: 3 },
    { op: 'rally', unit: 'engineer', to: { kind: 'landmark', name: 'bridge' } },
  ]),
];

/** Every utterance of the 40 rows, flat. */
export const GOLDEN_CASES: readonly GoldenCase[] = GOLDEN.flatMap((r) => r.cases);
