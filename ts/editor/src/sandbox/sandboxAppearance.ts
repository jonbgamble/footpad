/**
 * THROW-AWAY JIG: sandbox default unit appearance picker backed by
 * www/catalogs/units.json and www/catalogs/outfits.json.
 */
import { createAppearanceActorFactory, loadAppearanceCatalog } from 'client/appearance.ts';
import type { UnitActorFactory } from 'client/playback.ts';
import type { UnitAppearance } from 'lib/unit.ts';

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
