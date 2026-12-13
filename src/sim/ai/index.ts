/**
 * The skirmish AI's foundations (card 1101): what a player knows
 * (knowledge.ts), the static map analysis and base estimates
 * (mapAnalysis.ts), the legal placement search (placementSearch.ts) and
 * per-type strength (strength.ts). Cards 1102 to 1104 build the managers
 * on top; they read the world only through a SimView and act only through
 * world.enqueue, like a human player.
 */
export * from './knowledge';
export * from './mapAnalysis';
export * from './placementSearch';
export * from './strength';
