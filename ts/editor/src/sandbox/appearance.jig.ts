/**
 * THROW-AWAY JIG: sandbox default unit appearance picker backed by
 * www/catalogs/units.json and www/catalogs/outfits.json.
 */
import { createAppearanceActorFactory, loadAppearanceCatalog } from 'client/appearance';
import type { UnitActorFactory } from 'client/playback';
import type { UnitAppearance } from 'lib/gameJunk';

export function defaultAppearance(index: number): UnitAppearance {
  const isFemale = index % 2 === 0;
  return {
    archetype: isFemale ? 'human-female' : 'human-male',
    outfit: 'base',
  };
}

export function createSandboxActorFactory(): UnitActorFactory {
  return createAppearanceActorFactory(
    loadAppearanceCatalog(),
    (_unit, index) => defaultAppearance(index),
  );
}
