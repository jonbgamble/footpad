/**
 * THROW-AWAY JIG: compact wardrobe inspector for exercising human-female / human-male
 * rigs and body material tints in the sandbox before safehouse gear UI lands.
 */
import { type AppearanceCatalog, loadAppearanceCatalog, resolveEffectiveTints } from 'client/appearance';
import { defaultAppearance } from 'client/appearance.jig';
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
  let catalog: AppearanceCatalog | undefined;
  const section = document.createElement('div');
  section.className = 'section';
  container.append(section);

  loadAppearanceCatalog()
    .then(data => {
      catalog = data;
      if (section.isConnected) render();
    })
    .catch(err => console.warn('Failed to load appearance catalog:', err));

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
    if (!catalog || !unitId || unitIdx < 0) {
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
    for (const [id, spec] of Object.entries(catalog.archetypes)) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = spec.label;
      if (cur.archetype === id) btn.className = 'active';
      btn.addEventListener('click', () => {
        const curOutfit = catalog!.outfits[cur.outfit];
        const outfit = curOutfit?.byArchetype[id] ? cur.outfit : 'base';
        update({ ...cur, archetype: id, outfit, baseTint: undefined });
      });
      archRow.append(btn);
    }
    section.append(archRow);

    const outfitEntries = Object.entries(catalog.outfits)
      .filter(([, spec]) => Boolean(spec.byArchetype[cur.archetype]));
    if (outfitEntries.length > 1) {
      const outfitRow = document.createElement('div');
      outfitRow.className = 'btn-grid';
      for (const [id, spec] of outfitEntries) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = spec.label;
        if (cur.outfit === id) btn.className = 'active';
        btn.addEventListener('click', () => update({ ...cur, outfit: id, baseTint: undefined }));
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

    const outfitSpec = catalog.outfits[cur.outfit];
    const outfitAsset = outfitSpec?.byArchetype[cur.archetype];
    if (!outfitSpec || !outfitAsset) return;

    const presetNames = Array.from(new Set([
      ...Object.keys(outfitSpec.baseTints ?? {}),
      ...Object.keys(outfitAsset.baseTints ?? {}),
    ]));
    if (presetNames.length > 1) {
      const presetRow = document.createElement('div');
      presetRow.className = 'btn-grid';
      const activePreset = cur.baseTint ?? 'default';
      for (const name of presetNames) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = name;
        if (activePreset === name) btn.className = 'active';
        btn.addEventListener('click', () => {
          const body = cur.tints?.body;
          update({ ...cur, baseTint: name, tints: body ? { body } : undefined });
        });
        presetRow.append(btn);
      }
      section.append(presetRow);
    }

    const effectiveDefaults = resolveEffectiveTints(outfitSpec, outfitAsset, {
      ...cur,
      tints: undefined,
    }) ?? {};
    const slotNames = Array.from(new Set([
      ...Object.keys(effectiveDefaults),
      ...Object.keys(outfitAsset.textures ?? {}),
    ]));
    if (slotNames.length > 0) {
      const head = document.createElement('div');
      head.className = 'section-head';
      const label = document.createElement('span');
      label.className = 'section-title';
      label.textContent = 'Outfit Dyes';
      const reset = document.createElement('button');
      reset.type = 'button';
      reset.textContent = 'Reset';
      reset.addEventListener('click', () => {
        const body = cur.tints?.body;
        update({ ...cur, tints: body ? { body } : undefined });
      });
      head.append(label, reset);
      section.append(head);

      for (const slot of slotNames) {
        const row = document.createElement('div');
        row.className = 'field';
        const name = document.createElement('span');
        name.textContent = slot;
        const input = document.createElement('input');
        input.type = 'color';
        input.value = cur.tints?.[slot] ?? effectiveDefaults[slot] ?? '#ffffff';
        input.style.width = '100%';
        input.style.height = '24px';
        input.style.padding = '1px';
        input.addEventListener('input', () => {
          const latest = byUnit.get(unitId) ?? cur;
          const next: UnitAppearance = { ...latest, tints: { ...latest.tints, [slot]: input.value } };
          byUnit.set(unitId, next);
          playback.setUnitAppearance(unitId, next);
        });
        row.append(name, input);
        section.append(row);
      }
    }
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
