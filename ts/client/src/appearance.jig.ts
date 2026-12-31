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
    'rogue-leather': {
      label: 'Rogue Leather',
      byArchetype: {
        'human-f': {
          mesh: 'mesh/unit.human-female.mesh.glb',
          overlays: ['mesh/unit.rogue-leather-f.mesh.glb'],
          textures: {
            rogue_leather_tan: 'tex/unit.rogue-leather-tan.tex.webp',
            rogue_leather_dark: 'tex/unit.rogue-leather-dark.tex.webp',
            rogue_corset: 'tex/unit.rogue-leather-corset.tex.webp',
            rogue_sleeve: 'tex/unit.rogue-leather-sleeve.tex.webp',
            rogue_trousers: 'tex/unit.rogue-leather-trousers.tex.webp',
            rogue_metal: 'tex/unit.rogue-leather-metal.tex.webp',
            rogue_lace: 'tex/unit.rogue-leather-lace.tex.webp',
          },
        },
      },
    },
  },
  gear: {},
};

export function defaultAppearance(index: number): UnitAppearance {
  const isFemale = index % 2 === 0;
  return {
    archetype: isFemale ? 'human-f' : 'human-m',
    outfit: isFemale ? 'rogue-leather' : 'base',
  };
}

export function createSandboxActorFactory(): UnitActorFactory {
  return createAppearanceActorFactory(
    APPEARANCE_CATALOG,
    (_unit, index) => defaultAppearance(index),
  );
}
