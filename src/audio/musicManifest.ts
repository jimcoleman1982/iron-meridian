/**
 * The music manifest (card 703): what tools/music-prep.ts writes to
 * `public/audio/music/manifest.json` and the jukebox reads at run time.
 * Every track carries its author, license and the exact attribution line,
 * so the Credits screen (card 1302) and CREDITS.md come from one place.
 * Only CC0, CC-BY (any version) and OGA-BY are accepted; the schema
 * refuses anything else, so a share-alike or non-commercial track cannot
 * slip in.
 */
import * as v from 'valibot';

/** Licenses a track may carry, spelled as OpenGameArt shows them. */
export const ACCEPTED_LICENSES = ['CC0', 'CC-BY 3.0', 'CC-BY 4.0', 'OGA-BY 3.0', 'OGA-BY 4.0'] as const;
export type MusicLicense = (typeof ACCEPTED_LICENSES)[number];

/** menu: the title screen; game: the in-game rotation; sting: the end of a game. */
export const TRACK_ROLES = ['menu', 'game', 'sting'] as const;
export type TrackRole = (typeof TRACK_ROLES)[number];

export const MUSIC_DIR = 'audio/music';
export const MUSIC_MANIFEST_PATH = `${MUSIC_DIR}/manifest.json`;

export const TrackSchema = v.strictObject({
  slug: v.pipe(v.string(), v.regex(/^[a-z0-9][a-z0-9-]*$/)),
  role: v.picklist(TRACK_ROLES),
  title: v.pipe(v.string(), v.minLength(1)),
  author: v.pipe(v.string(), v.minLength(1)),
  license: v.picklist(ACCEPTED_LICENSES),
  licenseUrl: v.pipe(v.string(), v.url()),
  /** The OpenGameArt page the license and credit were copied from. */
  source: v.pipe(v.string(), v.url()),
  /** The credit line we show, built from the notice on the page. */
  attribution: v.pipe(v.string(), v.minLength(1)),
  /** Path under the site root, such as `audio/music/act-of-war.mp3`. */
  file: v.pipe(v.string(), v.regex(/^audio\/music\/[a-z0-9][a-z0-9-]*\.mp3$/)),
  /** Seconds, to one decimal. */
  duration: v.pipe(v.number(), v.minValue(1)),
});
export type Track = v.InferOutput<typeof TrackSchema>;

export const MusicManifestSchema = v.strictObject({
  version: v.literal(1),
  tracks: v.array(TrackSchema),
});
export type MusicManifest = v.InferOutput<typeof MusicManifestSchema>;
