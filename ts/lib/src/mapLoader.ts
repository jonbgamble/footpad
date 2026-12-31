import { assetUrl, fetchAssetJson } from './asset.ts';
import { type MapDef, parseMapDef, parsePropCatalog, type PropCatalog } from './map.ts';

export const DEFAULT_SANDBOX_MAP = 'clearing';
export const DEFAULT_PROP_CATALOG = 'maps/props.json';

export async function loadPropCatalog(path = DEFAULT_PROP_CATALOG): Promise<PropCatalog> {
  return parsePropCatalog(await fetchAssetJson(assetUrl(path)));
}

export async function loadMapDef(mapId: string): Promise<MapDef> {
  return parseMapDef(await fetchAssetJson(assetUrl(`maps/${mapId}.json`)));
}

export async function loadMapBundle(
  mapId = DEFAULT_SANDBOX_MAP,
  catalogPath = DEFAULT_PROP_CATALOG,
): Promise<{ map: MapDef; catalog: PropCatalog }> {
  const [map, catalog] = await Promise.all([loadMapDef(mapId), loadPropCatalog(catalogPath)]);
  return { map, catalog };
}
