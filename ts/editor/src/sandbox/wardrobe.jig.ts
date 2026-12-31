/**
 * THROW-AWAY JIG: compact wardrobe inspector for exercising human-f / human-m
 * rigs and body material tints in the sandbox before safehouse gear UI lands.
 */
import { APPEARANCE_CATALOG, defaultAppearance } from 'client/appearance.jig';
import type { Planner } from 'client/planner';
import type { Playback } from 'client/playback';
import type { Player } from 'client/player';
import { ENV_OWNER_ID, type UnitAppearance, type UnitId } from 'lib/gameJunk';

const BODY_TINT_SWATCHES = ['#c79678', '#e6baa0', '#b58467', '#8f6349', '#61412f'];

export function mountWardrobe(
  container: HTMLElement,
  player: Player,
  planner: Planner,
  playback: Playback,
): () => void {
  const byUnit = new Map<UnitId, UnitAppearance>();
  const section = document.createElement('div');
  section.className = 'section';
  container.append(section);

  const getOrInit = (unitId: UnitId, index: number, fallback?: UnitAppearance): UnitAppearance => {
    let app = byUnit.get(unitId);
    if (!app) {
      app = fallback ? { ...fallback } : defaultAppearance(index);
      byUnit.set(unitId, app);
    }
    return app;
  };

  const render = () => {
    const units = player.snapshot.mission?.units ?? [];
    const squad = units.filter(u => u.ownerId !== ENV_OWNER_ID);
    const unitId = planner.selectedUnitId ?? squad[0]?.id;
    const unitIdx = units.findIndex(u => u.id === unitId);
    if (!unitId || unitIdx < 0) {
      section.hidden = true;
      return;
    }
    section.hidden = false;
    const unit = units[unitIdx]!;
    const cur = getOrInit(unitId, unitIdx, unit.appearance);

    const update = (next: UnitAppearance) => {
      byUnit.set(unitId, next);
      playback.setUnitAppearance(unitId, next);
      render();
    };

    section.replaceChildren();

    const title = document.createElement('div');
    title.className = 'section-title';
    title.textContent = `Wardrobe · ${unit.name}`;
    section.append(title);

    const archRow = document.createElement('div');
    archRow.className = 'btn-grid';
    for (const [id, spec] of Object.entries(APPEARANCE_CATALOG.archetypes)) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = spec.label;
      if (cur.archetype === id) btn.className = 'active';
      btn.addEventListener('click', () => {
        const curOutfit = APPEARANCE_CATALOG.outfits[cur.outfit];
        const outfit = curOutfit?.byArchetype[id] ? cur.outfit : 'base';
        update({ ...cur, archetype: id, outfit });
      });
      archRow.append(btn);
    }
    section.append(archRow);

    const outfitEntries = Object.entries(APPEARANCE_CATALOG.outfits)
      .filter(([, spec]) => Boolean(spec.byArchetype[cur.archetype]));
    if (outfitEntries.length > 1) {
      const outfitRow = document.createElement('div');
      outfitRow.className = 'btn-grid';
      for (const [id, spec] of outfitEntries) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = spec.label;
        if (cur.outfit === id) btn.className = 'active';
        btn.addEventListener('click', () => update({ ...cur, outfit: id }));
        outfitRow.append(btn);
      }
      section.append(outfitRow);
    }

    const dyeRow = document.createElement('div');
    dyeRow.className = 'row';
    for (const hex of BODY_TINT_SWATCHES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = cur.tints?.body === hex ? 'swatch active' : 'swatch';
      btn.style.background = hex;
      btn.title = hex;
      btn.addEventListener('click', () => update({ ...cur, tints: { ...cur.tints, body: hex } }));
      dyeRow.append(btn);
    }
    section.append(dyeRow);
  };

  const unsubPlayer = player.subscribe(render);
  const unsubPlanner = planner.subscribe(render);
  render();

  return () => {
    unsubPlayer();
    unsubPlanner();
    section.remove();
  };
}
