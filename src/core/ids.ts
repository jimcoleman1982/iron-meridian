/**
 * Numeric identifiers. Actors and players refer to each other by these ids,
 * never by object reference, so state stays plain data that can be saved,
 * hashed and replayed.
 */
export type ActorId = number;
export type PlayerId = number;

/** Id 0 is reserved as "no actor". Live actors start at 1. */
export const NO_ACTOR: ActorId = 0;
