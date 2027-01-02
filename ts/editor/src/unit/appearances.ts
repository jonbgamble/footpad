import { loadAppearanceCatalog } from 'client/appearance.ts';
import { fetchAssetJson } from 'lib/asset.ts';
import type { UnitAppearance } from 'lib/unit.ts';

export type Appearances = Record<string, UnitAppearance>;
export const appearancesPath = 'catalogs/appearances.json';

/**
 * Authoring I/O for the mutable appearances catalog.
 *
 * Pure runtime code (`client`, `shard.worker`) must always resolve assets through `assetUrl()`
 * so requests hit content-hashed URLs. Editor authoring intentionally reads the unhashed
 * `/assets/` copy (to reflect in-place saves before a full manifest rebuild) and writes via
 * `/dev/appearances`.
 */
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

/** Writes the updated appearances catalog via the dev server (never used by runtime clients). */
export async function saveAppearances(previous: Appearances, appearances: Appearances) {
  const response = await fetch('/dev/appearances', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ previous, appearances }),
  });
  if (!response.ok) throw new Error((await response.json()).error);
}
