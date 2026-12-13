import { describe, expect, it } from 'vitest';
import { defaultLexicon } from '../../src/nl/lexicon';
import { parseUtterance } from '../../src/nl/parse';
import { PATTERNS } from '../../src/nl/patterns';
import { GOLDEN_CASES } from './golden.fixture';

const lex = defaultLexicon();
const cmds = (t: string, opts?: Parameters<typeof parseUtterance>[2]) => parseUtterance(t, lex, opts).commands;

describe('the pattern table (research/09 section 5.2)', () => {
  it('has the 24 patterns, each with a weight and required slots', () => {
    expect(PATTERNS.map((p) => p.id)).toEqual(Array.from({ length: 24 }, (_, i) => `P${i + 1}`));
    for (const p of PATTERNS) {
      expect(p.required.length).toBeGreaterThan(0);
      expect(p.weight).toBeGreaterThan(0);
    }
  });
});

describe('chained commands', () => {
  it('splits on "then" and "and then"', () => {
    expect(cmds('build a power plant then build a refinery')).toStrictEqual([
      { op: 'build', struct: 'power' },
      { op: 'build', struct: 'refinery' },
    ]);
    expect(cmds('pause and then show me my base')).toStrictEqual([
      { op: 'game', action: 'pause' },
      { op: 'camera', to: { kind: 'landmark', name: 'myBase' } },
    ]);
  });

  it('splits on "and" only when an order follows', () => {
    expect(cmds('select group one and move north')).toStrictEqual([
      { op: 'select', subject: { kind: 'group', ids: [1] } },
      { op: 'move', subject: { kind: 'group', ids: [1] }, to: { kind: 'edge', dir: 'n' } },
    ]);
    expect(cmds('select tanks and infantry')).toStrictEqual([{ op: 'select', subject: { kind: 'type', tags: ['tank', 'infantry'], count: 'all' } }]);
    expect(cmds('build a barracks and train 3 riflemen')).toStrictEqual([
      { op: 'build', struct: 'barracks' },
      { op: 'train', unit: 'rifle', count: 3 },
    ]);
    expect(cmds('move between the bridge and my base')).toStrictEqual([
      { op: 'move', subject: { kind: 'selection' }, to: { kind: 'between', a: { kind: 'landmark', name: 'bridge' }, b: { kind: 'landmark', name: 'myBase' } } },
    ]);
  });

  it('carries a spoken subject into the next clause', () => {
    expect(cmds('group 1 attack the enemy base then retreat')).toStrictEqual([
      { op: 'attack', subject: { kind: 'group', ids: [1] }, target: { kind: 'landmark', name: 'enemyBase' } },
      { op: 'retreat', subject: { kind: 'group', ids: [1] } },
    ]);
    expect(cmds('group 1 attack the enemy base and group 2 guard the refinery')).toStrictEqual([
      { op: 'attack', subject: { kind: 'group', ids: [1] }, target: { kind: 'landmark', name: 'enemyBase' } },
      { op: 'guard', subject: { kind: 'group', ids: [2] }, at: { owner: 'self', structTag: 'refinery' } },
    ]);
  });

  it('a failing clause fails the utterance and keeps what was understood', () => {
    const r = parseUtterance('build a power plant then flarb the grobble', lex);
    expect(r.commands).toEqual([]);
    expect(r.error).toBeDefined();
    expect(r.understood).toBe('Build a power plant');
  });
});

describe('the 22 categories beyond the goldens', () => {
  it('set production, cancel, groups', () => {
    expect(cmds('stop repeating harvesters')).toStrictEqual([{ op: 'setProduction', unit: 'harvester', keep: 'off' }]);
    expect(cmds('repeat harvesters')).toStrictEqual([{ op: 'setProduction', unit: 'harvester', keep: 'repeat' }]);
    expect(cmds('keep 5 harvesters')).toStrictEqual([{ op: 'setProduction', unit: 'harvester', keep: 5 }]);
    expect(cmds('cancel 2 riflemen')).toStrictEqual([{ op: 'cancelProduction', item: 'rifle', count: 2 }]);
    expect(cmds('stop building the war factory')).toStrictEqual([{ op: 'cancelProduction', item: 'warFactory' }]);
    expect(cmds('assign the tanks to group 4')).toStrictEqual([{ op: 'assignGroup', subject: { kind: 'type', tags: ['tank'] }, group: 4 }]);
    expect(cmds('call them team 5')).toStrictEqual([{ op: 'assignGroup', subject: { kind: 'selection' }, group: 5 }]);
  });

  it('subjects: counts, states, groups, unions, except', () => {
    expect(cmds('select 3 tanks')).toStrictEqual([{ op: 'select', subject: { kind: 'type', tags: ['tank'], count: 3 } }]);
    expect(cmds('select idle harvesters')).toStrictEqual([{ op: 'select', subject: { kind: 'type', tags: ['harvester'], state: 'idle' } }]);
    expect(cmds('select half the infantry')).toStrictEqual([{ op: 'select', subject: { kind: 'type', tags: ['infantry'], count: 'half' } }]);
    expect(cmds('groups 1 and 2 attack the enemy base')[0]).toMatchObject({ subject: { kind: 'group', ids: [1, 2] } });
    expect(cmds('group 1 and all tanks scatter')).toStrictEqual([
      { op: 'scatter', subject: { kind: 'union', parts: [{ kind: 'group', ids: [1] }, { kind: 'type', tags: ['tank'], count: 'all' }] } },
    ]);
    expect(cmds('all tanks except heavy tanks')).toStrictEqual([{ op: 'select', subject: { kind: 'type', tags: ['tank'], count: 'all', except: ['heavyTank'] } }]);
    expect(cmds('add the harvesters')).toStrictEqual([{ op: 'select', subject: { kind: 'type', tags: ['harvester'] }, additive: true }]);
  });

  it('places: edges, offsets, landmark directions, entities, groups, grid, cursor', () => {
    const to = (t: string) => {
      const c = cmds(t)[0];
      return c && 'to' in c ? c.to : undefined;
    };
    expect(to('move to the top left')).toStrictEqual({ kind: 'edge', dir: 'nw' });
    expect(to('move up')).toStrictEqual({ kind: 'edge', dir: 'n' });
    expect(to('move to the ore field to the north')).toStrictEqual({ kind: 'landmark', name: 'ore', dir: 'n' });
    expect(to('move to the northern ore field')).toStrictEqual({ kind: 'landmark', name: 'ore', dir: 'n' });
    expect(to('move to the second barracks')).toStrictEqual({ kind: 'entity', ref: { owner: 'self', structTag: 'barracks', ordinal: 2 } });
    expect(to('move to group 2')).toStrictEqual({ kind: 'group', id: 2 });
    expect(to('move to bravo 4')).toStrictEqual({ kind: 'grid', col: 'b', row: 4 });
    expect(to('move to c 7')).toStrictEqual({ kind: 'grid', col: 'c', row: 7 });
    expect(to('move here')).toStrictEqual({ kind: 'landmark', name: 'cursor' });
    expect(to('move to the gems')).toStrictEqual({ kind: 'landmark', name: 'gems' });
    expect(to('move to the shore')).toStrictEqual({ kind: 'landmark', name: 'shore' });
    expect(to('move to the middle')).toStrictEqual({ kind: 'landmark', name: 'center' });
  });

  it('attack targets default to the enemy; "the base" under attack is theirs', () => {
    expect(cmds('attack tanks')).toStrictEqual([{ op: 'attack', subject: { kind: 'selection' }, target: { owner: 'enemy', unitTag: 'tank' } }]);
    expect(cmds('attack the base')).toStrictEqual([{ op: 'attack', subject: { kind: 'selection' }, target: { kind: 'landmark', name: 'enemyBase' } }]);
    expect(cmds('attack the enemy')).toStrictEqual([{ op: 'attack', subject: { kind: 'selection' }, target: { kind: 'landmark', name: 'enemyBase' } }]);
    expect(cmds('all tanks attack the enemy base')).toStrictEqual([
      { op: 'attack', subject: { kind: 'type', tags: ['tank'], count: 'all' }, target: { kind: 'landmark', name: 'enemyBase' } },
    ]);
  });

  it('guard, hold, deploy, repair, place, rally, game, camera, query, meta', () => {
    expect(cmds('hold')).toStrictEqual([{ op: 'guard', subject: { kind: 'selection' } }]);
    expect(cmds('guard here')).toStrictEqual([{ op: 'guard', subject: { kind: 'selection' }, at: { kind: 'landmark', name: 'cursor' } }]);
    expect(cmds('unpack', { hasSelection: false })).toStrictEqual([{ op: 'deploy', subject: { kind: 'type', tags: ['mcv'], count: 1 } }]);
    expect(cmds('damaged tanks repair')).toStrictEqual([
      { op: 'repair', target: { owner: 'self', structTag: 'serviceDepot' }, subject: { kind: 'type', tags: ['tank'], state: 'damaged' } },
    ]);
    expect(cmds('repair the base')).toStrictEqual([{ op: 'repair', target: { all: true } }]);
    expect(cmds('place the power plant near my base')).toStrictEqual([{ op: 'place', struct: 'power', at: { kind: 'landmark', name: 'myBase' } }]);
    expect(cmds('rally tanks at the front')).toStrictEqual([{ op: 'rally', unit: 'tank', to: { kind: 'landmark', name: 'front' } }]);
    expect(cmds('faster')).toStrictEqual([{ op: 'game', action: 'faster' }]);
    expect(cmds('slow down')).toStrictEqual([{ op: 'game', action: 'slower' }]);
    expect(cmds('resume')).toStrictEqual([{ op: 'game', action: 'resume' }]);
    expect(cmds('set the game speed to 3')).toStrictEqual([{ op: 'game', action: 'setSpeed', value: 3 }]);
    expect(cmds('speed to')).toStrictEqual([{ op: 'game', action: 'setSpeed', value: 2 }]);
    expect(cmds('show group 2')).toStrictEqual([{ op: 'camera', to: { kind: 'group', id: 2 } }]);
    expect(cmds('look at the enemy base')).toStrictEqual([{ op: 'camera', to: { kind: 'landmark', name: 'enemyBase' } }]);
    expect(cmds('how much money')).toStrictEqual([{ op: 'query', what: 'credits' }]);
    expect(cmds('what is ready')).toStrictEqual([{ op: 'query', what: 'ready' }]);
    expect(cmds('power')).toStrictEqual([{ op: 'query', what: 'power' }]);
    expect(cmds('status')).toStrictEqual([{ op: 'query', what: 'status' }]);
    expect(cmds('help')).toStrictEqual([{ op: 'meta', action: 'help' }]);
    expect(cmds('undo that')).toStrictEqual([{ op: 'meta', action: 'undo' }]);
    expect(cmds('repeat')).toStrictEqual([{ op: 'meta', action: 'repeat' }]);
  });

  it('dictation homophones: "to" and "for" before a unit are numbers', () => {
    expect(cmds('train to tanks')).toStrictEqual([{ op: 'train', unit: 'tank', count: 2 }]);
    expect(cmds('build for walls')).toStrictEqual([{ op: 'build', struct: 'wall', count: 4 }]);
  });
});

describe('failures (research/09 section 10, failure examples)', () => {
  it('"attack" with nothing selected and no last subject: noSubject', () => {
    const r = parseUtterance('attack', lex, { hasSelection: false });
    expect(r.commands).toEqual([]);
    expect(r.error?.code).toBe('noSubject');
    expect(r.error?.message).toContain('Who should attack');
  });

  it('"attack" with the last subject known goes to them', () => {
    expect(cmds('retreat', { hasSelection: false, hasLastSubject: true })).toStrictEqual([{ op: 'retreat', subject: { kind: 'lastSubject' } }]);
  });

  it('"build a tech center" parses; the resolver decides it is not available yet', () => {
    expect(cmds('build a tech center')).toStrictEqual([{ op: 'build', struct: 'techCenter' }]);
  });

  it('"train rifel men": fuzzy hit, accepted, the correction reported', () => {
    const r = parseUtterance('train rifel men', lex);
    expect(r.commands).toStrictEqual([{ op: 'train', unit: 'rifle', count: 1 }]);
    expect(r.corrections).toContainEqual({ from: 'rifel', to: 'rifle', kind: 'fuzzy' });
    expect(r.confidence).toBeLessThan(1);
  });

  it('"sel the silo": never fuzzy-matched to sell; noVerb with "sell the silo" offered', () => {
    const r = parseUtterance('sel the silo', lex);
    expect(r.error?.code).toBe('noVerb');
    expect(r.error?.suggestions?.[0]).toBe('sell the silo');
  });

  it('gives at most three suggestions, and some even for gibberish', () => {
    for (const t of ['xyzzy plugh', 'attack', 'move', 'build', 'sell']) {
      const r = parseUtterance(t, lex, { hasSelection: t !== 'attack' });
      expect(r.error, t).toBeDefined();
      expect(r.error!.suggestions!.length, t).toBeGreaterThan(0);
      expect(r.error!.suggestions!.length, t).toBeLessThanOrEqual(3);
    }
  });

  it('an unknown word never turns a verbless clause into a select', () => {
    expect(cmds('frobnicate the tanks')).toEqual([]);
  });

  it('empty input is a parse failure', () => {
    expect(parseUtterance('', lex).error?.code).toBe('parseFail');
    expect(parseUtterance('please.', lex).error).toBeDefined();
  });
});

describe('parse is pure and fast', () => {
  it('the same input gives the same result, and the lexicon is not changed', () => {
    const before = lex.phrases.size;
    for (const c of GOLDEN_CASES) expect(parseUtterance(c.text, lex, c.opts)).toStrictEqual(parseUtterance(c.text, lex, c.opts));
    expect(lex.phrases.size).toBe(before);
  });

  it('parses the 40 golden utterances in under 50 ms in total', () => {
    for (const c of GOLDEN_CASES) parseUtterance(c.text, lex, c.opts); // warm up
    let best = Number.POSITIVE_INFINITY;
    for (let run = 0; run < 5; run++) {
      const t0 = performance.now();
      for (const c of GOLDEN_CASES) parseUtterance(c.text, lex, c.opts);
      best = Math.min(best, performance.now() - t0);
    }
    expect(best).toBeLessThan(50);
  });
});
