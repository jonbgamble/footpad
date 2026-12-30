/**
 * THROW-AWAY DEV HARNESS: temporary appearance catalog + compact wardrobe UI
 * for exercising human-f / human-m base rigs, rigid bone-socket gear, and tints
 * before real game outfits and safehouse customization exist.
 *
 * Delete this file and remove its two lines in ts/client/src/client.main.ts when real specs land.
 */
import { createAppearanceActorFactory, type AppearanceCatalog } from './appearance';
import type { Planner } from './planner';
import type { Playback, UnitActorFactory } from './playback';
import type { Player } from './player';
import type { UnitAppearance, UnitId } from 'lib/protocol';

const SHARED_CLIPS = {
  walk: 'anim/unit.humanoid-walk.anim.glb',
  idle: 'anim/unit.humanoid-idle.anim.glb',
  nervousIdle: 'anim/unit.humanoid-idle-nervous.anim.glb',
};

export const DEV_CATALOG: AppearanceCatalog = {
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

const BODY_TINT_SWATCHES = ['#c79678', '#e6baa0', '#b58467', '#8f6349', '#61412f'];

export interface DevWardrobe {
  readonly actorFactory: UnitActorFactory;
  mount(hud: HTMLElement, player: Player, planner: Planner, playback: Playback): () => void;
}

export function createDevWardrobe(): DevWardrobe {
  const byUnit = new Map<UnitId, UnitAppearance>();

  const getOrInit = (unitId: UnitId, index: number): UnitAppearance => {
    let app = byUnit.get(unitId);
    if (!app) {
      app = {
        archetype: index % 2 === 0 ? 'human-f' : 'human-m',
        outfit: 'base',
      };
      byUnit.set(unitId, app);
    }
    return app;
  };

  return {
    actorFactory: createAppearanceActorFactory(DEV_CATALOG, (unit, index) => getOrInit(unit.id, index)),
    mount(hud, player, planner, playback) {
      const panel = document.createElement('div');
      panel.className = 'dev-wardrobe';
      hud.append(panel);

      const render = () => {
        const units = player.snapshot.mission?.units ?? [];
        const unitId = planner.selectedUnitId ?? units[0]?.id;
        const unitIdx = units.findIndex((u) => u.id === unitId);
        if (!unitId || unitIdx < 0) {
          panel.hidden = true;
          return;
        }
        panel.hidden = false;
        const cur = getOrInit(unitId, unitIdx);

        const update = (next: UnitAppearance) => {
          byUnit.set(unitId, next);
          playback.setUnitAppearance(unitId, next);
          render();
        };

        panel.replaceChildren();

        const title = document.createElement('div');
        title.className = 'dev-wardrobe-title';
        title.textContent = `Wardrobe · ${units[unitIdx]!.name}`;
        panel.append(title);

        // Archetype toggle
        const archRow = document.createElement('div');
        archRow.className = 'dev-wardrobe-row';
        for (const [id, spec] of Object.entries(DEV_CATALOG.archetypes)) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.textContent = spec.label;
          if (cur.archetype === id) btn.className = 'active';
          btn.addEventListener('click', () => update({ ...cur, archetype: id }));
          archRow.append(btn);
        }
        panel.append(archRow);

        // Skin tone swatches
        const dyeRow = document.createElement('div');
        dyeRow.className = 'dev-wardrobe-row';
        for (const hex of BODY_TINT_SWATCHES) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = cur.tints?.body === hex ? 'swatch active' : 'swatch';
          btn.style.background = hex;
          btn.title = hex;
          btn.addEventListener('click', () =>
            update({ ...cur, tints: { ...cur.tints, body: hex } }),
          );
          dyeRow.append(btn);
        }
        panel.append(dyeRow);
      };

      const unsubPlayer = player.subscribe(render);
      const unsubPlanner = planner.subscribe(render);
      render();

      return () => {
        unsubPlayer();
        unsubPlanner();
        panel.remove();
      };
    },
  };
}
