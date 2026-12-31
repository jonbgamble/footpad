/**
 * THROW-AWAY JIG: sandbox default unit appearance picker backed by
 * www/catalogs/units.json and www/catalogs/outfits.json.
 */
import type { UnitAppearance } from 'lib/gameJunk';
import { createAppearanceActorFactory, loadAppearanceCatalog } from './appearance';
import type { UnitActorFactory } from './playback';

export function defaultAppearance(index: number): UnitAppearance {
  const isFemale = index % 2 === 0;
  return {
    archetype: isFemale ? 'human-female' : 'human-male',
    outfit: isFemale ? 'scout-corset' : 'base',
  };
}

export function createSandboxActorFactory(): UnitActorFactory {
  return createAppearanceActorFactory(
    loadAppearanceCatalog(),
    (_unit, index) => defaultAppearance(index),
  );
}
