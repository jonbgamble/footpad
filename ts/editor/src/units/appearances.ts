import { loadAppearanceCatalog } from 'client/appearance';
import { fetchAssetJson } from 'lib/asset';
import type { UnitAppearance } from 'lib/gameJunk';

export type Appearances = Record<string, UnitAppearance>;
export const appearancesPath = 'catalogs/appearances.json';

export async function loadAppearances(existing?: Appearances) {
  const [catalog, custom] = await Promise.all([
    loadAppearanceCatalog(),
    existing ?? fetchAssetJson(`/assets/${appearancesPath}`) as Promise<Appearances>,
  ]);
  const defaults: Appearances = Object.fromEntries(
    Object.keys(catalog.archetypes).map(archetype => [archetype, { archetype, outfit: 'base' }]),
  );
  return { catalog, defaults, custom };
}

export async function saveAppearances(previous: Appearances, appearances: Appearances) {
  const response = await fetch('/dev/appearances', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ previous, appearances }),
  });
  if (!response.ok) throw new Error((await response.json()).error);
}
