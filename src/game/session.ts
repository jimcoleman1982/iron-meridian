/**
 * A play session: fetches a map JSON by URL, loads it through the headless
 * map loader (card 105) with the terrain content, and hands it on. The map
 * comes from `?map=` (a map id such as `dev-flat`, or a relative `.json`
 * path on this site), else the dev map.
 */
import * as v from 'valibot';
import terrainJson from '../content/terrain.json';
import { loadMap } from '../sim/map/load';
import type { GameMap } from '../sim/map/types';
import { TerrainSchema, type TerrainDef } from '../sim/rules/schema';

export const DEFAULT_MAP_PATH = 'assets/maps/dev-flat.json';
const MAP_ID = /^[a-z0-9][a-z0-9-]*$/;
const RELATIVE_JSON = /^[A-Za-z0-9._/-]+\.json$/;

/**
 * Map URL for a page query string, relative to the site base. Only map ids
 * and same-site relative paths are accepted; anything else falls back to
 * the dev map.
 */
export function mapUrlFromQuery(search: string, base: string): string {
  const raw = new URLSearchParams(search).get('map')?.trim() ?? '';
  const root = base.endsWith('/') ? base : `${base}/`;
  if (MAP_ID.test(raw)) return `${root}assets/maps/${raw}.json`;
  if (RELATIVE_JSON.test(raw) && !raw.includes('..') && !raw.startsWith('/')) return `${root}${raw}`;
  return `${root}${DEFAULT_MAP_PATH}`;
}

let terrainCache: TerrainDef[] | null = null;

function terrainContent(): TerrainDef[] {
  terrainCache ??= v.parse(v.array(TerrainSchema), terrainJson);
  return terrainCache;
}

export interface Session {
  url: string;
  map: GameMap;
}

export async function loadSession(url: string): Promise<Session> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`could not fetch map ${url} (HTTP ${res.status})`);
  const json: unknown = await res.json();
  return { url, map: loadMap(json, terrainContent()) };
}
