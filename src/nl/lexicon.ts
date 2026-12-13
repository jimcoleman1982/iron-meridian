/**
 * The command bar lexicon (card 1202, research/09 section 4.3): every word
 * and phrase the offline grammar knows, with its class. Built once at load
 * from the content (each unit and structure gives its id, tags,
 * `voiceAliases` and both factions' display names, plural forms added by
 * rule) plus the static tables below (verbs per category, quantities,
 * compass words, landmarks, selectors, control groups, ordinals,
 * modifiers).
 *
 * Tags the parser emits are camelCase, as research/09 writes them
 * ("warFactory", "heavyTank"); src/sim/query.ts reads camelCase as the
 * content's snake_case, and a test checks every tag here names a content
 * tag or id. Card 1203's help overlay reads `HELP` and the lexicon's
 * `verbs` table so it never goes stale.
 *
 * Static entries win over content entries for the same phrase, so a
 * content alias such as "tank" (on two tank defs) reads as the generic
 * "tank" class, and a tag word such as "repair" stays a verb.
 */
import type { Command, Dir, LocationRef } from '../shared/command-schema';
import structuresJson from '../content/structures.json';
import unitsJson from '../content/units.json';

export type LandmarkName = Extract<LocationRef, { kind: 'landmark' }>['name'];

/** Verb categories. `goto` is move or camera; `hold` is guard; `set` only leads "set ... rally point" and "set speed". */
export type VerbCat =
  | 'build'
  | 'train'
  | 'setProduction'
  | 'cancelProduction'
  | 'select'
  | 'assignGroup'
  | 'move'
  | 'goto'
  | 'attack'
  | 'attackMove'
  | 'guard'
  | 'hold'
  | 'retreat'
  | 'stop'
  | 'scatter'
  | 'deploy'
  | 'sell'
  | 'repair'
  | 'place'
  | 'rally'
  | 'camera'
  | 'set';

export type Quantity = number | 'all' | 'half' | 'some' | 'max';

/** What one phrase means. */
export type LexEntry =
  | { cls: 'verb'; verb: VerbCat; canonical: boolean; off?: boolean; additive?: boolean }
  | { cls: 'unit'; tag: string; plural: boolean }
  | { cls: 'struct'; tag: string; plural: boolean }
  /** everyone, army, all units, everything */
  | { cls: 'army' }
  /** them, it, selected: the current selection */
  | { cls: 'them' }
  | { cls: 'qty'; value: Quantity }
  /** a, an */
  | { cls: 'art' }
  /** the, this, that */
  | { cls: 'the' }
  | { cls: 'owner'; owner: 'self' | 'enemy' }
  | { cls: 'state'; state: 'idle' | 'damaged' | 'new' }
  /** group, team, squad, control group */
  | { cls: 'groupWord' }
  | { cls: 'landmark'; name: LandmarkName }
  | { cls: 'dir'; dir: Dir }
  /** near: near, by, at ... (a place the subject is around); to: to, toward ... (a destination) */
  | { cls: 'rel'; rel: 'near' | 'to' | 'between' | 'from' }
  | { cls: 'of' }
  | { cls: 'as' }
  | { cls: 'ord'; n: number }
  | { cls: 'game'; action: 'pause' | 'resume' | 'faster' | 'slower' }
  /** speed, game speed */
  | { cls: 'speed' }
  | { cls: 'query'; what: 'credits' | 'power' | 'ready' | 'status' }
  | { cls: 'meta'; action: 'help' | 'undo' | 'repeat' }
  | { cls: 'and' }
  | { cls: 'then' }
  | { cls: 'except' }
  /** alpha to hotel: a grid column */
  | { cls: 'nato'; col: string }
  /** words that carry nothing: please, now, going, quickly ... */
  | { cls: 'filler' };

export type LexClass = LexEntry['cls'];

/** A unit or structure as the lexicon reads it from content (the content JSON and the loaded rules both fit). */
export interface ContentDef {
  id: string;
  tags: readonly string[];
  voiceAliases?: readonly string[];
  displayName: Readonly<Partial<Record<string, string>>>;
  builtAt?: readonly string[];
}

export interface TagLabel {
  one: string;
  many: string;
}

export interface Lexicon {
  /** Phrase (lowercase words joined by one space) to its meanings; the first is the main one. */
  readonly phrases: ReadonlyMap<string, readonly LexEntry[]>;
  /** The longest phrase, in words. */
  readonly maxPhraseWords: number;
  /** Every single word any phrase uses: these are never corrected. */
  readonly words: ReadonlySet<string>;
  /** Words fuzzy correction may produce: every word except the protected ones. */
  readonly fuzzyWords: readonly string[];
  /** Words fuzzy correction never produces: destructive verbs and selection wideners (research/09 section 4.2 rule 3). */
  readonly protectedWords: ReadonlySet<string>;
  /** Words of the static command vocabulary (not content names): preferred when a fuzzy match ties. */
  readonly coreWords: ReadonlySet<string>;
  /** Readback words per tag: "heavyTank" reads "heavy tank" and "heavy tanks". */
  readonly labels: ReadonlyMap<string, TagLabel>;
  /** Every unit tag and structure tag the lexicon can emit. */
  readonly unitTags: ReadonlySet<string>;
  readonly structTags: ReadonlySet<string>;
  /** Verb phrases per category, canonical first (for the help overlay). */
  readonly verbs: Readonly<Record<VerbCat, readonly string[]>>;
  /** The tag of the structure that builds units with this tag ("infantry" is built at "barracks"). */
  factoryOf(unitTag: string): string | undefined;
}

// ---------------------------------------------------------------- static tables

/** Verb synonyms per category, canonical first (research/09 section 4.3, VERB). */
export const VERBS: Readonly<Record<VerbCat, readonly string[]>> = {
  build: ['build', 'construct', 'make', 'put up', 'erect', 'set up', 'queue', 'queue up', 'get me', 'i need', 'we need', 'create'],
  train: ['train', 'recruit', 'produce', 'order', 'hire'],
  setProduction: ['keep', 'keep making', 'keep building', 'keep training', 'keep producing', 'maintain', 'repeat', 'loop', 'always have', 'stop repeating'],
  cancelProduction: ['cancel', 'dequeue', 'unqueue', 'stop building', 'stop making', 'stop training', 'stop producing', 'remove from queue'],
  select: ['select', 'pick', 'grab', 'choose', 'take', 'get', 'add', 'also select', 'add to selection'],
  assignGroup: ['assign', 'assign to', 'bind', 'bind to', 'call', 'set as', 'make group'],
  move: ['move', 'send', 'head to', 'head', 'get over to', 'drive', 'fly', 'sail', 'walk', 'proceed to', 'travel to', 'position at'],
  goto: ['go to', 'go'],
  attack: ['attack', 'hit', 'kill', 'destroy', 'take out', 'strike', 'fire on', 'fire at', 'shoot', 'assault', 'bomb', 'torpedo', 'engage', 'raid', 'wipe out'],
  attackMove: ['attack move', 'a move', 'push', 'push to', 'advance', 'sweep', 'fight your way to', 'hunt', 'clear'],
  guard: ['guard', 'defend', 'protect', 'cover', 'escort', 'patrol', 'watch'],
  hold: ['hold', 'hold position', 'hold the line'],
  retreat: ['retreat', 'fall back', 'pull back', 'come home', 'go home', 'return to base', 'back to base', 'regroup', 'run away', 'withdraw', 'return'],
  stop: ['stop', 'halt', 'freeze', 'cease fire', 'hold fire', 'cancel orders', 'belay that', 'abort', 'stand down'],
  scatter: ['scatter', 'spread out', 'spread', 'disperse', 'split up'],
  deploy: ['deploy', 'unpack', 'set up base', 'set up camp', 'unfold'],
  sell: ['sell', 'sell off', 'scrap', 'liquidate'],
  repair: ['repair', 'fix', 'heal', 'mend', 'patch up', 'patch'],
  place: ['place', 'put', 'drop', 'plop', 'position'],
  rally: ['rally', 'rally point', 'set rally', 'set rally point', 'set the rally point', 'rally to', 'send new units to'],
  camera: ['show', 'show me', 'look at', 'center on', 'centre on', 'jump to', 'find', 'where is', 'where are', 'camera', 'camera to', 'view', 'zoom to', 'pan to'],
  set: ['set'],
};

/** Unit classes: tag and synonyms (research/09 section 4.3, UNIT). Tags must name content tags or ids. */
const UNIT_CLASSES: readonly (readonly [string, readonly string[]])[] = [
  ['tank', ['tank', 'tanks', 'armor', 'armour', 'armored units', 'armoured units']],
  ['lightTank', ['light tank', 'light tanks', 'scout tank', 'scout tanks', 'light armor']],
  ['mediumTank', ['medium tank', 'medium tanks', 'mediums', 'main tank', 'main tanks', 'battle tank', 'battle tanks']],
  ['heavyTank', ['heavy tank', 'heavy tanks', 'heavies', 'heavy armor']],
  ['superHeavyTank', ['super heavy tank', 'super heavy tanks', 'super heavy', 'super heavies']],
  ['artillery', ['artillery', 'arty', 'howitzer', 'howitzers', 'siege guns']],
  ['apc', ['apc', 'apcs', 'troop carrier', 'troop carriers']],
  ['infantry', ['infantry', 'soldiers', 'soldier', 'troops', 'men', 'guys', 'foot soldiers', 'grunts', 'infantrymen']],
  ['rifle', ['rifleman', 'riflemen', 'rifle infantry', 'rifles', 'rifle man', 'rifle men']],
  ['rocket', ['rocket soldier', 'rocket soldiers', 'rocketeer', 'rocketeers', 'rocket infantry', 'bazooka', 'bazookas', 'anti tank infantry', 'rocket man', 'rocket men']],
  ['engineer', ['engineer', 'engineers', 'engie', 'engies']],
  ['dog', ['dog', 'dogs', 'attack dog', 'attack dogs']],
  ['harvester', ['harvester', 'harvesters', 'harv', 'harvs', 'miner', 'miners', 'ore truck', 'ore trucks', 'collector', 'collectors']],
  ['mcv', ['mcv', 'mcvs', 'construction vehicle', 'construction vehicles', 'base truck', 'mobile base']],
  ['aircraft', ['aircraft', 'air', 'air units', 'air force', 'flyers']],
  ['helicopter', ['helicopter', 'helicopters', 'chopper', 'choppers', 'heli', 'helis']],
  ['gunship', ['gunship', 'gunships']],
  ['jet', ['jet', 'jets', 'fighter', 'fighters']],
  ['plane', ['plane', 'planes', 'airplane', 'airplanes']],
  ['naval', ['navy', 'ships', 'ship', 'boats', 'naval units', 'fleet', 'vessels']],
  ['gunboat', ['gunboat', 'gunboats', 'patrol boat', 'patrol boats', 'pt boat']],
  ['destroyer', ['destroyer', 'destroyers']],
  ['cruiser', ['cruiser', 'cruisers']],
  ['submarine', ['submarine', 'submarines', 'sub', 'subs']],
  ['transportShip', ['landing craft', 'transport ship', 'transport ships']],
  ['transport', ['transport', 'transports']],
  ['vehicle', ['vehicle', 'vehicles']],
];

/** Structure classes and categories (research/09 section 4.3, STRUCT). */
const STRUCT_CLASSES: readonly (readonly [string, readonly string[]])[] = [
  ['constructionYard', ['construction yard', 'construction yards', 'con yard', 'conyard', 'cy', 'hq', 'headquarters', 'yard']],
  ['power', ['power plant', 'power plants', 'power', 'generator', 'generators', 'power station', 'power stations', 'reactor', 'reactors']],
  ['advancedPowerPlant', ['advanced power plant', 'advanced power plants', 'advanced power', 'big power']],
  ['barracks', ['barracks', 'barrack', 'infantry factory', 'boot camp']],
  ['warFactory', ['war factory', 'war factories', 'factory', 'factories', 'vehicle factory', 'tank factory', 'weapons factory', 'wf']],
  ['refinery', ['refinery', 'refineries', 'ore refinery', 'ref']],
  ['silo', ['silo', 'silos', 'ore silo', 'ore silos', 'storage']],
  ['radar', ['radar', 'radar dome', 'dome', 'comms']],
  ['helipad', ['helipad', 'helipads', 'pad', 'pads', 'heliport']],
  ['airfield', ['airfield', 'airfields', 'airstrip', 'air base', 'hangar', 'runway']],
  ['navalYard', ['naval yard', 'naval yards', 'shipyard', 'shipyards', 'ship yard', 'dock', 'docks', 'port', 'harbor', 'harbour']],
  ['subPen', ['sub pen', 'sub pens', 'submarine pen', 'submarine pens']],
  ['serviceDepot', ['repair facility', 'repair bay', 'repair pad', 'service depot', 'depot', 'repair depot', 'repair shop']],
  ['techCenter', ['tech center', 'tech centre', 'tech centers', 'research lab', 'lab', 'tech']],
  ['wall', ['wall', 'walls', 'barrier', 'barriers']],
  ['pillbox', ['pillbox', 'pillboxes', 'bunker', 'bunkers']],
  ['turret', ['turret', 'turrets', 'gun tower', 'gun towers', 'gun turret', 'gun turrets']],
  ['defense', ['defense', 'defenses', 'defence', 'defences', 'base defense', 'base defenses']],
  ['superweapon', ['superweapon', 'superweapons']],
  ['structure', ['building', 'buildings', 'structure', 'structures']],
];

const LANDMARKS: readonly (readonly [LandmarkName, readonly string[]])[] = [
  ['myBase', ['my base', 'our base', 'home', 'base', 'home base', 'the base']],
  ['enemyBase', ['enemy base', 'their base', 'enemy hq', 'enemy headquarters', 'opponent base', 'hostile base', 'enemy camp']],
  ['ore', ['ore', 'ore field', 'ore fields', 'nearest ore', 'ore patch', 'field', 'fields', 'ore deposit', 'ore mine']],
  ['gems', ['gems', 'gem', 'gem field', 'gem fields', 'gems field', 'gem patch']],
  ['water', ['water', 'sea', 'ocean', 'lake', 'open water']],
  ['shore', ['shore', 'beach', 'coast', 'coastline', 'shoreline']],
  ['bridge', ['bridge', 'bridges']],
  ['front', ['front', 'front line', 'frontline', 'front lines']],
  ['center', ['center', 'centre', 'middle', 'map center', 'middle of the map', 'center of the map']],
  ['cursor', ['cursor', 'here', 'there', 'where im looking', 'mouse', 'the mouse', 'this spot', 'that spot', 'over here', 'over there']],
];

const DIRS_WORDS: readonly (readonly [Dir, readonly string[]])[] = [
  ['n', ['north', 'up', 'top', 'northern', 'northward', 'upper']],
  ['s', ['south', 'down', 'bottom', 'southern', 'southward', 'lower']],
  ['e', ['east', 'right', 'eastern', 'eastward']],
  ['w', ['west', 'left', 'western', 'westward']],
  ['ne', ['northeast', 'north east', 'top right', 'upper right', 'northeastern', 'north eastern']],
  ['nw', ['northwest', 'north west', 'top left', 'upper left', 'northwestern', 'north western']],
  ['se', ['southeast', 'south east', 'bottom right', 'lower right', 'southeastern', 'south eastern']],
  ['sw', ['southwest', 'south west', 'bottom left', 'lower left', 'southwestern', 'south western']],
];

const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'];

const NATO_WORDS: readonly (readonly [string, string])[] = [
  ['alpha', 'a'],
  ['alfa', 'a'],
  ['bravo', 'b'],
  ['charlie', 'c'],
  ['delta', 'd'],
  ['echo', 'e'],
  ['foxtrot', 'f'],
  ['golf', 'g'],
  ['hotel', 'h'],
];

/** The rest of the static table: selectors, quantities, relations, game words, questions, meta, fillers. */
const OTHER: readonly (readonly [string, LexEntry])[] = [
  ...['army', 'everyone', 'everybody', 'everything', 'all units', 'all forces', 'whole army', 'military', 'units', 'forces', 'all my units', 'all my forces'].map(
    (p) => [p, { cls: 'army' }] as const,
  ),
  ...['them', 'it', 'they', 'those', 'these', 'selected', 'selection', 'the selection', 'current selection', 'selected units', 'my guys', 'those guys', 'these guys', 'this group', 'that group'].map(
    (p) => [p, { cls: 'them' }] as const,
  ),
  ['all', { cls: 'qty', value: 'all' }],
  ['every', { cls: 'qty', value: 'all' }],
  ['each', { cls: 'qty', value: 'all' }],
  ['all the', { cls: 'qty', value: 'all' }],
  ['all of the', { cls: 'qty', value: 'all' }],
  ['all of my', { cls: 'qty', value: 'all' }],
  ['the rest', { cls: 'qty', value: 'all' }],
  ['the rest of the', { cls: 'qty', value: 'all' }],
  ['rest', { cls: 'qty', value: 'all' }],
  ['remaining', { cls: 'qty', value: 'all' }],
  ['half', { cls: 'qty', value: 'half' }],
  ['half the', { cls: 'qty', value: 'half' }],
  ['half of the', { cls: 'qty', value: 'half' }],
  ['half of', { cls: 'qty', value: 'half' }],
  ['some', { cls: 'qty', value: 'some' }],
  ['many', { cls: 'qty', value: 5 }],
  ['lots of', { cls: 'qty', value: 5 }],
  ['a lot of', { cls: 'qty', value: 5 }],
  ['max', { cls: 'qty', value: 'max' }],
  ['maximum', { cls: 'qty', value: 'max' }],
  ['as many as possible', { cls: 'qty', value: 'max' }],
  ['as many as you can', { cls: 'qty', value: 'max' }],
  ['a', { cls: 'art' }],
  ['an', { cls: 'art' }],
  ['another', { cls: 'art' }],
  ['the', { cls: 'the' }],
  ['this', { cls: 'the' }],
  ['that', { cls: 'the' }],
  ['my', { cls: 'owner', owner: 'self' }],
  ['our', { cls: 'owner', owner: 'self' }],
  ['own', { cls: 'owner', owner: 'self' }],
  ['enemy', { cls: 'owner', owner: 'enemy' }],
  ['enemys', { cls: 'owner', owner: 'enemy' }],
  ['their', { cls: 'owner', owner: 'enemy' }],
  ['theirs', { cls: 'owner', owner: 'enemy' }],
  ['hostile', { cls: 'owner', owner: 'enemy' }],
  ['opponent', { cls: 'owner', owner: 'enemy' }],
  ['opponents', { cls: 'owner', owner: 'enemy' }],
  ['idle', { cls: 'state', state: 'idle' }],
  ['lazy', { cls: 'state', state: 'idle' }],
  ['damaged', { cls: 'state', state: 'damaged' }],
  ['hurt', { cls: 'state', state: 'damaged' }],
  ['wounded', { cls: 'state', state: 'damaged' }],
  ['injured', { cls: 'state', state: 'damaged' }],
  ['new', { cls: 'state', state: 'new' }],
  ['fresh', { cls: 'state', state: 'new' }],
  ['newest', { cls: 'state', state: 'new' }],
  ['group', { cls: 'groupWord' }],
  ['groups', { cls: 'groupWord' }],
  ['team', { cls: 'groupWord' }],
  ['squad', { cls: 'groupWord' }],
  ['control group', { cls: 'groupWord' }],
  ['group number', { cls: 'groupWord' }],
  ['team number', { cls: 'groupWord' }],
  ...['near', 'nearby', 'by', 'next to', 'beside', 'around', 'close to', 'at', 'on', 'in', 'inside', 'near to'].map(
    (p) => [p, { cls: 'rel', rel: 'near' }] as const,
  ),
  ...['to', 'toward', 'towards', 'into', 'onto', 'past', 'over', 'over to', 'up to', 'out to'].map((p) => [p, { cls: 'rel', rel: 'to' }] as const),
  ['between', { cls: 'rel', rel: 'between' }],
  ['from', { cls: 'rel', rel: 'from' }],
  ['of', { cls: 'of' }],
  ['as', { cls: 'as' }],
  ['pause', { cls: 'game', action: 'pause' }],
  ['pause the game', { cls: 'game', action: 'pause' }],
  ['pause game', { cls: 'game', action: 'pause' }],
  ['unpause', { cls: 'game', action: 'resume' }],
  ['resume', { cls: 'game', action: 'resume' }],
  ['continue', { cls: 'game', action: 'resume' }],
  ['resume the game', { cls: 'game', action: 'resume' }],
  ['faster', { cls: 'game', action: 'faster' }],
  ['speed up', { cls: 'game', action: 'faster' }],
  ['go faster', { cls: 'game', action: 'faster' }],
  ['slower', { cls: 'game', action: 'slower' }],
  ['slow down', { cls: 'game', action: 'slower' }],
  ['go slower', { cls: 'game', action: 'slower' }],
  ['speed', { cls: 'speed' }],
  ['game speed', { cls: 'speed' }],
  ['set speed', { cls: 'speed' }],
  ['set the speed', { cls: 'speed' }],
  ['set game speed', { cls: 'speed' }],
  ['set the game speed', { cls: 'speed' }],
  ...['how much money', 'how much money do i have', 'money', 'credits', 'cash', 'funds', 'how much cash', 'how many credits', 'how many credits do i have'].map(
    (p) => [p, { cls: 'query', what: 'credits' }] as const,
  ),
  ...['how much power', 'power status', 'power level', 'whats my power', 'what is my power'].map((p) => [p, { cls: 'query', what: 'power' }] as const),
  ...['what is ready', 'whats ready', 'is anything ready', 'anything ready', 'what can i build'].map((p) => [p, { cls: 'query', what: 'ready' }] as const),
  ...['status', 'report', 'status report', 'sitrep', 'how are we doing'].map((p) => [p, { cls: 'query', what: 'status' }] as const),
  ...['help', 'commands', 'what can i say', 'help me', 'show help', 'list commands'].map((p) => [p, { cls: 'meta', action: 'help' }] as const),
  ...['undo', 'undo that', 'never mind', 'nevermind', 'take that back', 'scratch that'].map((p) => [p, { cls: 'meta', action: 'undo' }] as const),
  ...['again', 'do that again', 'repeat that', 'same again', 'one more time'].map((p) => [p, { cls: 'meta', action: 'repeat' }] as const),
  ['and', { cls: 'and' }],
  ['plus', { cls: 'and' }],
  ['along with', { cls: 'and' }],
  ['then', { cls: 'then' }],
  ['and then', { cls: 'then' }],
  ['after that', { cls: 'then' }],
  ['afterwards', { cls: 'then' }],
  ['except', { cls: 'except' }],
  ['except the', { cls: 'except' }],
  ['but not', { cls: 'except' }],
  ['but not the', { cls: 'except' }],
  ['without', { cls: 'except' }],
  ['other than', { cls: 'except' }],
  ...[
    'please',
    'now',
    'going',
    'coming',
    'in production',
    'quickly',
    'carefully',
    'immediately',
    'right away',
    'asap',
    'for me',
    'me',
    'us',
    'is',
    'are',
    'with',
    'for',
    'too',
    'thanks',
    'out',
    'ones',
    'number',
    'position',
    'point',
    'location',
    'area',
    'side',
    'edge',
    'corner',
    'part',
    'of the map',
    'on the map',
    'map',
  ].map((p) => [p, { cls: 'filler' }] as const),
];

/** Phrases with a second meaning, added after the main tables (main meaning first). */
const ALTERNATES: readonly (readonly [string, LexEntry])[] = [
  ['power', { cls: 'query', what: 'power' }],
  ['repeat', { cls: 'meta', action: 'repeat' }],
  ['rally point', { cls: 'landmark', name: 'rally' }],
  ['rally', { cls: 'landmark', name: 'rally' }],
];

/** Words fuzzy correction never produces (research/09 section 4.2 rule 3; card 1202). */
export const PROTECTED_WORDS: readonly string[] = [
  'sell',
  'scrap',
  'liquidate',
  'cancel',
  'dequeue',
  'unqueue',
  'all',
  'every',
  'each',
  'everyone',
  'everybody',
  'everything',
  'army',
  'whole',
  'military',
  'forces',
  'units',
];

/** Mass nouns read as plural ("select infantry" means all of it). */
const MASS_NOUNS = new Set(['infantry', 'artillery', 'arty', 'armor', 'armour', 'aircraft', 'air', 'air force', 'navy', 'fleet', 'men', 'troops', 'military']);
/** Final words ending in s that are singular. */
const SINGULAR_S = new Set(['barracks', 'headquarters', 'comms', 'gems', 'works', 'sandbags']);

// ---------------------------------------------------------------- helpers

/** snake_case to camelCase: "heavy_tank" reads "heavyTank". */
export function camelTag(tag: string): string {
  return tag.replace(/_([a-z0-9])/g, (_m, c: string) => c.toUpperCase());
}

/** camelCase or snake_case to words: "heavyTank" reads "heavy tank". */
export function tagWords(tag: string): string {
  return tag
    .replace(/[A-Z]/g, (c) => ` ${c.toLowerCase()}`)
    .replace(/_/g, ' ')
    .trim();
}

/** Lowercase words, one space, letters and digits only. */
export function phraseOf(text: string): string {
  return text
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** The plural of a phrase, by rule on its last word. */
export function pluralPhrase(phrase: string): string {
  const words = phrase.split(' ');
  const last = words.pop() ?? '';
  let p: string;
  if (/man$/.test(last)) p = `${last.slice(0, -3)}men`;
  else if (/[^aeiou]y$/.test(last)) p = `${last.slice(0, -1)}ies`;
  else if (/(s|x|z|ch|sh)$/.test(last)) p = `${last}es`;
  else if (/(ief)$/.test(last)) p = `${last.slice(0, -1)}ves`;
  else p = `${last}s`;
  return [...words, p].join(' ');
}

/** Does this phrase read as plural? */
export function isPluralPhrase(phrase: string): boolean {
  const last = phrase.split(' ').pop() ?? '';
  if (MASS_NOUNS.has(phrase) || MASS_NOUNS.has(last)) return true;
  if (SINGULAR_S.has(last)) return false;
  if (/men$/.test(last)) return true;
  return /s$/.test(last) && !/ss$/.test(last);
}

// ---------------------------------------------------------------- build

/** Content defs from the bundled JSON. */
export const CONTENT_UNITS = unitsJson as unknown as readonly ContentDef[];
export const CONTENT_STRUCTURES = structuresJson as unknown as readonly ContentDef[];

/**
 * Builds the lexicon from content defs (the bundled content when none are
 * given). Pure: the same defs always give the same lexicon.
 */
export function buildLexicon(units: readonly ContentDef[] = CONTENT_UNITS, structures: readonly ContentDef[] = CONTENT_STRUCTURES): Lexicon {
  const phrases = new Map<string, LexEntry[]>();
  const labels = new Map<string, TagLabel>();
  const unitTags = new Set<string>();
  const structTags = new Set<string>();

  /** Adds a meaning. A phrase already holding a main meaning keeps it unless `alternate`. */
  const add = (raw: string, entry: LexEntry, alternate = false): void => {
    const phrase = phraseOf(raw);
    if (!phrase) return;
    const list = phrases.get(phrase);
    if (!list) {
      phrases.set(phrase, [entry]);
      return;
    }
    if (alternate && !list.some((e) => e.cls === entry.cls)) list.push(entry);
  };

  const label = (tag: string, list: readonly string[]): void => {
    if (labels.has(tag)) return;
    const first = phraseOf(list[0] ?? tagWords(tag));
    if (MASS_NOUNS.has(first)) {
      labels.set(tag, { one: first, many: first });
      return;
    }
    const one = list.map(phraseOf).find((p) => !isPluralPhrase(p)) ?? tagWords(tag);
    const many = list.map(phraseOf).find((p) => p !== one && isPluralPhrase(p) && p.startsWith(one.split(' ')[0] ?? '')) ?? pluralPhrase(one);
    labels.set(tag, { one, many: MASS_NOUNS.has(one) ? one : many });
  };

  const addClass = (kind: 'unit' | 'struct', tag: string, list: readonly string[]): void => {
    for (const p of list) {
      const phrase = phraseOf(p);
      add(phrase, { cls: kind, tag, plural: isPluralPhrase(phrase) });
      if (!isPluralPhrase(phrase) && !MASS_NOUNS.has(phrase)) add(pluralPhrase(phrase), { cls: kind, tag, plural: true });
    }
    (kind === 'unit' ? unitTags : structTags).add(tag);
    label(tag, list);
  };

  // Static tables first: they win over content for the same phrase.
  for (const [cat, list] of Object.entries(VERBS) as [VerbCat, readonly string[]][]) {
    list.forEach((p, i) => {
      const entry: LexEntry = { cls: 'verb', verb: cat, canonical: i === 0 };
      if (p === 'stop repeating') entry.off = true;
      if (p === 'add' || p === 'also select' || p === 'add to selection') entry.additive = true;
      add(p, entry);
    });
  }
  for (const [name, list] of LANDMARKS) for (const p of list) add(p, { cls: 'landmark', name });
  for (const [dir, list] of DIRS_WORDS) for (const p of list) add(p, { cls: 'dir', dir });
  ORDINALS.forEach((p, i) => add(p, { cls: 'ord', n: i + 1 }));
  add('last', { cls: 'filler' });
  for (const [word, col] of NATO_WORDS) add(word, { cls: 'nato', col });
  for (const [p, e] of OTHER) add(p, e);
  for (const [tag, list] of UNIT_CLASSES) addClass('unit', tag, list);
  for (const [tag, list] of STRUCT_CLASSES) addClass('struct', tag, list);
  for (const [p, e] of ALTERNATES) add(p, e, true);

  const coreWords = new Set<string>();
  for (const p of phrases.keys()) for (const w of p.split(' ')) coreWords.add(w);

  // Content: every def's id, tags, aliases and display names.
  const defPhrases = (kind: 'unit' | 'struct', defs: readonly ContentDef[]): void => {
    const tagCount = new Map<string, number>();
    for (const d of defs) for (const t of d.tags) tagCount.set(t, (tagCount.get(t) ?? 0) + 1);
    /** The def's own tag: its first tag no other def of its kind carries, else its id. */
    const own = (d: ContentDef): string => camelTag(d.tags.find((t) => tagCount.get(t) === 1) ?? d.id);
    const byPhrase = new Map<string, ContentDef[]>();
    const push = (raw: string, d: ContentDef): void => {
      const p = phraseOf(raw);
      if (!p) return;
      const list = byPhrase.get(p) ?? [];
      if (!list.includes(d)) list.push(d);
      byPhrase.set(p, list);
    };
    for (const d of defs) {
      const names = [...(d.voiceAliases ?? []), ...Object.values(d.displayName).filter((n): n is string => typeof n === 'string'), tagWords(d.id)];
      for (const n of names) {
        push(n, d);
        const p = phraseOf(n);
        if (!/s$/.test(p)) push(pluralPhrase(p), d);
      }
      for (const t of d.tags) push(tagWords(t), d);
    }
    for (const d of defs) {
      const tag = own(d);
      const aliases = [...(d.voiceAliases ?? []), ...Object.values(d.displayName).filter((n): n is string => typeof n === 'string')];
      label(tag, aliases.length > 0 ? aliases : [tagWords(d.id)]);
    }
    for (const [phrase, list] of [...byPhrase.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
      if (phrases.has(phrase)) continue;
      let tag: string;
      const tagHit = list.length > 1 ? undefined : list[0];
      if (tagHit) {
        // One def: a phrase that is one of its tags names that tag (it may cover more defs of the other kind), else the def.
        const asTag = tagHit.tags.find((t) => tagWords(t) === phrase);
        tag = asTag !== undefined && (tagCount.get(asTag) ?? 0) > 1 ? camelTag(asTag) : own(tagHit);
      } else {
        // Several defs: their most specific shared tag, else the first def.
        const shared = list[0]!.tags.filter((t) => list.every((d) => d.tags.includes(t)));
        shared.sort((a, b) => (tagCount.get(a) ?? 0) - (tagCount.get(b) ?? 0));
        tag = shared[0] !== undefined ? camelTag(shared[0]) : own(list[0]!);
      }
      add(phrase, { cls: kind, tag, plural: isPluralPhrase(phrase) });
      (kind === 'unit' ? unitTags : structTags).add(tag);
      if (!labels.has(tag)) label(tag, [tagWords(tag)]);
    }
  };
  defPhrases('struct', structures);
  defPhrases('unit', units);

  const words = new Set<string>();
  let maxPhraseWords = 1;
  for (const p of phrases.keys()) {
    const parts = p.split(' ');
    maxPhraseWords = Math.max(maxPhraseWords, parts.length);
    for (const w of parts) words.add(w);
  }
  const protectedWords = new Set(PROTECTED_WORDS);
  const fuzzyWords = [...words].filter((w) => !protectedWords.has(w) && !/^\d+$/.test(w)).sort();

  // Unit tag to the tag of the structure that builds it, through the first matching def's builtAt.
  const structById = new Map(structures.map((s) => [s.id, s] as const));
  const factoryOf = (unitTag: string): string | undefined => {
    const snake = unitTag.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
    const def = units.find((u) => u.id === snake || u.tags.includes(snake));
    const at = def?.builtAt?.[0];
    const s = at !== undefined ? structById.get(at) : undefined;
    if (!s) return undefined;
    const first = phraseOf(s.voiceAliases?.[0] ?? tagWords(s.id));
    const e = phrases.get(first)?.find((x): x is Extract<LexEntry, { cls: 'struct' }> => x.cls === 'struct');
    return e?.tag;
  };

  return { phrases, maxPhraseWords, words, fuzzyWords, protectedWords, coreWords, labels, unitTags, structTags, verbs: VERBS, factoryOf };
}

let cached: Lexicon | undefined;

/** The lexicon of the bundled content, built once. */
export function defaultLexicon(): Lexicon {
  cached ??= buildLexicon();
  return cached;
}

/** The label of a tag, singular or plural. */
export function labelOf(lexicon: Lexicon, tag: string, many: boolean): string {
  const l = lexicon.labels.get(tag) ?? { one: tagWords(tag), many: pluralPhrase(tagWords(tag)) };
  return many ? l.many : l.one;
}

// ---------------------------------------------------------------- help overlay

export interface HelpCategory {
  /** research/09 section 3 id, C1 to C22. */
  id: string;
  title: string;
  op: Command['op'];
  /** Three phrases that parse to this op (a test checks each). */
  examples: readonly string[];
}

/** The help overlay's phrases by category (card 1203 reads this). */
export const HELP: readonly HelpCategory[] = [
  { id: 'C1', title: 'Build', op: 'build', examples: ['build a power plant', 'construct a refinery near the ore', 'build a war factory'] },
  { id: 'C2', title: 'Train', op: 'train', examples: ['train 5 riflemen', 'make 2 harvesters', '3 heavy tanks'] },
  { id: 'C3', title: 'Keep producing', op: 'setProduction', examples: ['keep making rocket soldiers', 'always have 3 harvesters', 'stop repeating harvesters'] },
  { id: 'C4', title: 'Cancel production', op: 'cancelProduction', examples: ['cancel the medium tanks', 'cancel 2 riflemen', 'stop building the war factory'] },
  { id: 'C5', title: 'Select', op: 'select', examples: ['select all tanks', 'all infantry', 'select group 2'] },
  { id: 'C6', title: 'Control groups', op: 'assignGroup', examples: ['make them group 3', 'assign to group 4', 'call them group 1'] },
  { id: 'C7', title: 'Move', op: 'move', examples: ['move to the north', 'send them north of my base', 'group 1 go to the bridge'] },
  { id: 'C8', title: 'Attack', op: 'attack', examples: ['group 1 attack the enemy base', 'attack the enemy refinery', 'helicopters take out their power plants'] },
  { id: 'C9', title: 'Attack-move', op: 'attackMove', examples: ['tanks attack move to the enemy base', 'push to the front', 'advance to the bridge'] },
  { id: 'C10', title: 'Guard', op: 'guard', examples: ['group 2 guard the refinery', 'hold the bridge', 'guard here'] },
  { id: 'C11', title: 'Retreat', op: 'retreat', examples: ['fall back', 'everyone retreat to base', 'group 2 retreat'] },
  { id: 'C12', title: 'Stop', op: 'stop', examples: ['stop', 'halt', 'stop the tanks'] },
  { id: 'C13', title: 'Scatter', op: 'scatter', examples: ['scatter', 'spread out', 'infantry scatter'] },
  { id: 'C14', title: 'Deploy', op: 'deploy', examples: ['deploy the mcv', 'deploy the mcv by the ore', 'unpack'] },
  { id: 'C15', title: 'Sell', op: 'sell', examples: ['sell the silo', 'sell all power plants', 'sell the second silo'] },
  { id: 'C16', title: 'Repair', op: 'repair', examples: ['repair the war factory', 'repair everything', 'damaged tanks repair'] },
  { id: 'C17', title: 'Place', op: 'place', examples: ['place it east of the construction yard', 'place the power plant near my base', 'put it here'] },
  { id: 'C18', title: 'Rally', op: 'rally', examples: ['set the war factory rally point to the front', 'new infantry go to the bridge', 'rally tanks at the front'] },
  { id: 'C19', title: 'Game speed', op: 'game', examples: ['pause', 'speed 4', 'faster'] },
  { id: 'C20', title: 'Camera', op: 'camera', examples: ['show me my base', 'look at the enemy base', 'show group 2'] },
  { id: 'C21', title: 'Ask', op: 'query', examples: ['how much money', 'what is ready', 'power'] },
  { id: 'C22', title: 'Help and undo', op: 'meta', examples: ['help', 'undo', 'do that again'] },
];
