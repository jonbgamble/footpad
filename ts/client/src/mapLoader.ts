import { type MapDef, parseMapDef, parsePropCatalog, type PropCatalog } from 'lib/map';
import { assetUrl } from './asset';

export const DEFAULT_SANDBOX_MAP = 'clearing';
export const DEFAULT_PROP_CATALOG = 'maps/props.json';

async function fetchJson(url: string): Promise<unknown> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to fetch ${url}: ${res.status}`);
  return res.json();
}

export async function loadPropCatalog(path = DEFAULT_PROP_CATALOG): Promise<PropCatalog> {
  return parsePropCatalog(await fetchJson(assetUrl(path)));
}

export async function loadMapDef(mapId: string): Promise<MapDef> {
  return parseMapDef(await fetchJson(assetUrl(`maps/${mapId}.json`)));
}

export async function loadMapBundle(
  mapId = DEFAULT_SANDBOX_MAP,
  catalogPath = DEFAULT_PROP_CATALOG,
): Promise<{ map: MapDef; catalog: PropCatalog }> {
  const [map, catalog] = await Promise.all([loadMapDef(mapId), loadPropCatalog(catalogPath)]);
  return { map, catalog };
}
