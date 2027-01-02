import { type AppearanceCatalog, resolveEffectiveTints } from 'client/appearance.ts';
import type { UnitAppearance } from 'lib/unit.ts';
import { colorSwatch, openColorPicker } from '../colorControls.ts';
import { wrapSelectStepper } from '../selectStepper.ts';

const features = ['body', 'iris', 'brows', 'hair'];
const complexions = [
  '#ffe2ce',
  '#f5d3be',
  '#eec4aa',
  '#e9b89c',
  '#e2ab8b',
  '#d79f7d',
  '#ca9173',
  '#bb8466',
  '#ad795d',
  '#9e684e',
  '#885741',
  '#764934',
  '#633c2e',
  '#513026',
  '#40261e',
  '#301d19',
];

export function renderModelFields(
  panel: HTMLFieldSetElement,
  { archetypes, outfits, hair }: AppearanceCatalog,
  app: UnitAppearance,
  update: (appearance: UnitAppearance, rebuild?: boolean) => void,
) {
  function field(label: string, value: string, choices: HTMLOptionElement[],
    change: (value: string) => void)
  {
    const row = document.createElement('label');
    const input = document.createElement('select');
    input.setAttribute('aria-label', label);
    input.append(...choices);
    input.value = value;
    input.onchange = () => change(input.value);
    row.append(label, wrapSelectStepper(input).element);
    panel.append(row);
  }

  panel.innerHTML = '<div class="section-title">Model</div>';
  const bodyTints = () =>
    Object.fromEntries(Object.entries(app.tints ?? {}).filter(([key]) => features.includes(key)));
  const bases = Object.entries(archetypes).map(([id, spec]) => new Option(spec.label, id));
  field('Base', app.archetype, bases, archetype => {
    update(
      outfits[app.outfit]?.byArchetype[archetype]
        ? { ...app, archetype }
        : { ...app, archetype, outfit: 'base', baseTint: undefined, tints: bodyTints() },
    );
  });
  const compatible = Object.entries(outfits).filter(([, outfit]) => outfit.byArchetype[app.archetype]);
  field('Outfit', app.outfit, compatible.map(([id, spec]) => new Option(spec.label, id)), outfit => {
    update({ ...app, outfit, baseTint: undefined, tints: bodyTints() });
  });
  const styles = Object.entries(hair).filter(([, style]) => style.byArchetype[app.archetype]);
  field('Hair', app.hair ?? '', [
    new Option('None', ''),
    ...styles.map(([id, style]) => new Option(style.label, id)),
  ], value => {
    update({ ...app, hair: value || undefined });
  });
  const outfit = outfits[app.outfit];
  const asset = outfit?.byArchetype[app.archetype];
  if (!outfit || !asset) return;
  const presets = Object.keys({ ...outfit.baseTints, ...asset.baseTints });
  if (presets.length > 1) {
    field('Preset', app.baseTint ?? 'default', presets.map(key => new Option(key, key)), baseTint => {
      update({ ...app, baseTint, tints: bodyTints() });
    });
  }
  const colors = { ...archetypes[app.archetype]?.tints, ...resolveEffectiveTints(outfit, asset, app) };
  const palette = document.createElement('div');
  palette.className = 'skin-palette';
  for (const body of complexions) {
    palette.append(
      colorSwatch(`Skin ${body}`, body, () => update({ ...app, tints: { ...app.tints, body } })),
    );
  }
  panel.append(palette);
  const slots = new Set([...features, ...Object.keys(asset.textures ?? {}), ...Object.keys(colors ?? {})]);
  for (const slot of slots) {
    if (slot === 'hair' && !app.hair) continue;
    const row = document.createElement('label');
    const name = slot === 'hair' ? 'Hair color' : slot;
    const color = colorSwatch(name, colors[slot] ?? '#ffffff', swatch => {
      const before = app;
      openColorPicker(panel, swatch, hex => {
        app = { ...app, tints: { ...app.tints, [slot]: hex } };
        update(app, false);
      }, () => update(app = before, false));
    });
    row.append(name, color);
    panel.append(row);
  }
  const reset = document.createElement('button');
  reset.textContent = 'Reset tints';
  reset.onclick = () => update({ ...app, tints: undefined });
  panel.append(reset);
}
