/**
 * THROW-AWAY JIG: hardcoded humanoid appearance catalog & default actor factory
 * exercising human-f / human-m rigs until data-driven outfit/archetype catalogs land.
 */
import type { UnitAppearance } from 'lib/gameJunk';
import { type AppearanceCatalog, createAppearanceActorFactory } from './appearance';
import type { UnitActorFactory } from './playback';

const SHARED_CLIPS = {
  walk: 'anim/unit.humanoid-walk.anim.glb',
  idle: 'anim/unit.humanoid-idle.anim.glb',
  nervousIdle: 'anim/unit.humanoid-idle-nervous.anim.glb',
};

export const APPEARANCE_CATALOG: AppearanceCatalog = {
  archetypes: {
    'human-f': {
      label: 'Human F',
      defaultIdle: 'nervousIdle',
      clips: SHARED_CLIPS,
      sockets: {
        helm: { bone: 'mixamorig:Head' },
      },
    },
    'human-m': {
      label: 'Human M',
      defaultIdle: 'idle',
      clips: SHARED_CLIPS,
      sockets: {
        helm: { bone: 'mixamorig:Head' },
      },
    },
  },
  outfits: {
    base: {
      label: 'Base Body',
      byArchetype: {
        'human-f': { mesh: 'mesh/unit.human-female.mesh.glb' },
        'human-m': { mesh: 'mesh/unit.human-male.mesh.glb' },
      },
    },
  },
  gear: {},
};

export function defaultAppearance(index: number): UnitAppearance {
  return {
    archetype: index % 2 === 0 ? 'human-f' : 'human-m',
    outfit: 'base',
  };
}

export function createSandboxActorFactory(): UnitActorFactory {
  return createAppearanceActorFactory(
    APPEARANCE_CATALOG,
    (_unit, index) => defaultAppearance(index),
  );
}
