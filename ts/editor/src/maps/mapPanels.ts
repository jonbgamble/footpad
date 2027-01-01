import type { PropInstance, ZoneDef, ZoneKind } from 'lib/map';
import { wrapSelectStepper } from '../selectStepper';
import type { MapSnapshot, MapStore } from './mapStore';
import type { ActiveMapToolId, SculptBrushOp } from './mapTools';

const ZONE_KINDS: ZoneKind[] = ['deploy', 'extract', 'restricted', 'shadow', 'light', 'trigger'];
const SCULPT_OPS: Array<[SculptBrushOp, string]> = [
  ['raise', 'Raise'],
  ['lower', 'Lower'],
  ['smooth', 'Smooth'],
  ['flatten', 'Flatten'],
];

export interface PanelOptions {
  gridSnap: number;
  checkerSize: number;
  snapToGround: boolean;
  showZones: boolean;
  showWaypoints: boolean;
  showColliders: boolean;
  activeArchetype: string;
  sculptOp: SculptBrushOp;
  brushRadius: number;
  brushStrength: number;
  testStatus: string;
}

export interface PanelCallbacks {
  getActiveTool(): ActiveMapToolId;
  setActiveTool(id: ActiveMapToolId): void;
  getOptions(): PanelOptions;
  setOption<K extends keyof PanelOptions>(key: K, value: PanelOptions[K]): void;
}

export interface PanelController {
  sync(snap: MapSnapshot): void;
}

/**
 * Retained-DOM left sidebar controller (tools, snapping/overlays, contextual tool palette, prop list).
 * Updates values and active states in place so input focus, Tab navigation, sliders, and list scroll survive edits.
 */
export function mountLeftPanel(
  root: HTMLElement,
  store: MapStore,
  cb: PanelCallbacks,
): PanelController {
  root.replaceChildren();

  // 1. Tools
  const toolSec = section('Tools');
  const toolGrid = div('btn-grid');
  const toolDefs: Array<[ActiveMapToolId, string]> = [
    ['select', 'Select / Move'],
    ['place', 'Place Prop'],
    ['sculpt', 'Sculpt'],
    ['test', 'Test Path/LOS'],
  ];
  const toolButtons = new Map<ActiveMapToolId, HTMLButtonElement>();
  for (const [id, label] of toolDefs) {
    const btn = button(label, () => cb.setActiveTool(id));
    toolButtons.set(id, btn);
    toolGrid.append(btn);
  }
  const statusEl = div('hint');
  statusEl.hidden = true;
  toolSec.append(toolGrid, statusEl);
  root.append(toolSec);

  // 2. Snapping & Overlays
  const snapSec = section('Snapping & Overlays');
  const snapRow = div('field');
  const gridSelect = makeSelect(
    [
      ['0', 'Free'],
      ['0.5', '0.5m'],
      ['1', '1.0m'],
      ['2', '2.0m'],
    ],
    String(cb.getOptions().gridSnap),
    v => cb.setOption('gridSnap', Number(v)),
  );
  snapRow.append(labelSpan('Grid'), gridSelect.element);

  const checkerRow = div('field');
  const checkerInput = document.createElement('input');
  checkerInput.type = 'number';
  checkerInput.min = '1';
  checkerInput.step = '1';
  checkerInput.value = String(cb.getOptions().checkerSize);
  checkerInput.addEventListener('change', () => {
    const parsed = Number(checkerInput.value);
    const clamped = Number.isFinite(parsed) ? Math.max(1, Math.round(parsed)) : cb.getOptions().checkerSize;
    checkerInput.value = String(clamped);
    cb.setOption('checkerSize', clamped);
  });
  checkerRow.append(labelSpan('Checker (m)'), checkerInput);

  const toggleRow = div('row');
  const snapYToggle = checkbox('Snap Y', cb.getOptions().snapToGround, v => cb.setOption('snapToGround', v));
  const collidersToggle = checkbox(
    'Colliders',
    cb.getOptions().showColliders,
    v => cb.setOption('showColliders', v),
  );
  toggleRow.append(snapYToggle.label, collidersToggle.label);
  snapSec.append(snapRow, checkerRow, toggleRow);
  root.append(snapSec);

  // 3a. Contextual: Prop Palette
  const placeSec = section('Prop Palette');
  const paletteList = div('list');
  placeSec.append(paletteList);
  root.append(placeSec);
  let lastCatalogSig = '';
  const paletteButtons = new Map<string, HTMLButtonElement>();

  // 3b. Contextual: Heightfield Brush
  const sculptSec = section('Heightfield Brush');
  const sculptFlatBox = div('section');
  sculptFlatBox.style.borderBottom = 'none';
  sculptFlatBox.style.paddingBottom = '0';
  const sculptFlatHint = div('hint');
  sculptFlatHint.textContent = 'Convert flat terrain to a heightfield before sculpting.';
  sculptFlatBox.append(
    sculptFlatHint,
    button('Convert to Heightfield (2m)', () => store.convertToHeightfield(2)),
  );

  const sculptControlsBox = div('section');
  sculptControlsBox.style.borderBottom = 'none';
  sculptControlsBox.style.paddingBottom = '0';
  const opGrid = div('btn-grid');
  const opButtons = new Map<SculptBrushOp, HTMLButtonElement>();
  for (const [op, label] of SCULPT_OPS) {
    const btn = button(label, () => cb.setOption('sculptOp', op));
    opButtons.set(op, btn);
    opGrid.append(btn);
  }
  const radiusControl = rangeField(
    'Radius',
    cb.getOptions().brushRadius,
    1,
    14,
    0.5,
    'm',
    v => cb.setOption('brushRadius', v),
  );
  const strengthControl = rangeField(
    'Strength',
    cb.getOptions().brushStrength,
    0.1,
    2,
    0.1,
    '',
    v => cb.setOption('brushStrength', v),
  );
  sculptControlsBox.append(
    opGrid,
    radiusControl.el,
    strengthControl.el,
    button('Snap All Props to Ground', () => store.snapAllPropsToGround()),
  );
  sculptSec.append(sculptFlatBox, sculptControlsBox);
  root.append(sculptSec);

  // 4. Props list
  const propsSec = document.createElement('div');
  propsSec.className = 'section';
  const propsTitle = div('section-title');
  const propList = div('list');
  propsSec.append(propsTitle, propList);
  root.append(propsSec);

  interface PropRow {
    id: string;
    btn: HTMLButtonElement;
    name: HTMLSpanElement;
    meta: HTMLSpanElement;
  }
  const propRows: PropRow[] = [];

  return {
    sync(snap) {
      const opts = cb.getOptions();
      const activeTool = cb.getActiveTool();

      for (const [id, btn] of toolButtons) {
        btn.classList.toggle('active', id === activeTool);
      }
      statusEl.hidden = !opts.testStatus;
      statusEl.textContent = opts.testStatus;

      syncControlValue(gridSelect.select, String(opts.gridSnap));
      gridSelect.sync();
      syncControlValue(checkerInput, String(opts.checkerSize));
      snapYToggle.input.checked = opts.snapToGround;
      collidersToggle.input.checked = opts.showColliders;

      // Contextual palettes
      placeSec.hidden = activeTool !== 'place';
      if (activeTool === 'place') {
        const entries = Object.values(snap.catalog);
        const sig = entries.map(a => `${a.id}:${a.colliders.length}`).join('|');
        if (sig !== lastCatalogSig) {
          lastCatalogSig = sig;
          paletteButtons.clear();
          paletteList.replaceChildren();
          for (const arch of entries) {
            const btn = button(
              `${arch.id} (${arch.colliders.length})`,
              () => cb.setOption('activeArchetype', arch.id),
              false,
              'list-item',
            );
            paletteButtons.set(arch.id, btn);
            paletteList.append(btn);
          }
        }
        for (const [id, btn] of paletteButtons) {
          btn.classList.toggle('active', id === opts.activeArchetype);
        }
      }

      sculptSec.hidden = activeTool !== 'sculpt';
      if (activeTool === 'sculpt') {
        const isFlat = snap.map.terrain.kind === 'flat';
        sculptFlatBox.hidden = !isFlat;
        sculptControlsBox.hidden = isFlat;
        if (!isFlat) {
          for (const [op, btn] of opButtons) {
            btn.classList.toggle('active', op === opts.sculptOp);
          }
          radiusControl.sync(opts.brushRadius);
          strengthControl.sync(opts.brushStrength);
        }
      }

      // Props list (reconciled in place to preserve scrollTop)
      const props = snap.map.props;
      propsTitle.textContent = `Props (${props.length})`;
      while (propRows.length > props.length) {
        propRows.pop()!.btn.remove();
      }
      for (let i = 0; i < props.length; i++) {
        const p = props[i]!;
        let row = propRows[i];
        if (!row) {
          const name = document.createElement('span');
          const meta = document.createElement('span');
          meta.className = 'meta';
          const newRow: PropRow = {
            id: p.id,
            btn: button(
              '',
              () => {
                cb.setActiveTool('select');
                store.select({ kind: 'prop', id: newRow.id });
              },
              false,
              'list-item',
            ),
            name,
            meta,
          };
          newRow.btn.append(name, meta);
          propList.append(newRow.btn);
          propRows.push(newRow);
          row = newRow;
        }
        row.id = p.id;
        row.name.textContent = p.id;
        row.meta.textContent = p.archetype;
        row.btn.classList.toggle('active', snap.selection?.kind === 'prop' && snap.selection.id === p.id);
      }
    },
  };
}

/**
 * Retained-DOM right sidebar controller (map metadata + selected prop inspector).
 */
export function mountRightPanel(root: HTMLElement, store: MapStore): PanelController {
  root.replaceChildren();

  // 1. Map metadata & terrain
  const mapSec = section('Map');
  const mapIdField = div('field');
  const mapIdInput = document.createElement('input');
  mapIdInput.addEventListener('change', () => {
    const next = mapIdInput.value.trim();
    if (next && next !== store.snapshot.map.id) {
      store.commit(d => {
        d.id = next;
      }, false);
    } else {
      mapIdInput.value = store.snapshot.map.id;
    }
  });
  mapIdField.append(labelSpan('ID'), mapIdInput);

  const terrainInfo = div('hint');
  const convertBtn = button('Convert to Heightfield (2m)', () => store.convertToHeightfield(2));
  mapSec.append(mapIdField, terrainInfo, convertBtn);
  root.append(mapSec);

  // 2. Empty inspector state
  const emptySec = section('Inspector');
  const emptyHint = div('hint');
  emptyHint.textContent = 'Select a prop in the viewport or list.';
  emptySec.append(emptyHint);
  root.append(emptySec);

  // 3. Prop inspector (retained inputs)
  const propSec = document.createElement('div');
  propSec.className = 'section';
  const propTitle = div('section-title');
  propSec.append(propTitle);

  let currentPropId = '';
  const getCurrentProp = (): PropInstance | undefined =>
    store.snapshot.map.props.find(p => p.id === currentPropId);

  const propIdField = div('field');
  const propIdInput = document.createElement('input');
  propIdInput.addEventListener('change', () => {
    const prop = getCurrentProp();
    if (!prop) return;
    const next = propIdInput.value.trim();
    if (!next || next === prop.id || store.snapshot.map.props.some(p => p.id === next)) {
      propIdInput.value = prop.id;
      return;
    }
    const oldId = prop.id;
    currentPropId = next;
    store.commit(
      d => {
        const target = d.props.find(p => p.id === oldId);
        if (target) target.id = next;
      },
      true,
      { kind: 'prop', id: next },
    );
  });
  propIdField.append(labelSpan('ID'), propIdInput);
  propSec.append(propIdField);

  const posControl = vec3Control('Pos', 0.25, (axis, val) => {
    const id = currentPropId;
    if (!id) return;
    store.commit(d => {
      const target = d.props.find(p => p.id === id);
      if (target) target.pos[axis] = val;
    });
  });
  propSec.append(posControl.el);

  const radToDeg = (r = 0) => Math.round((r * 180) / Math.PI);
  const degToRad = (deg: number) => Number((((((deg % 360) + 360) % 360) * Math.PI) / 180).toFixed(6));

  const rotControl = vec3Control('Rot (deg)', 5, (axis, deg) => {
    const id = currentPropId;
    if (!id) return;
    const wrapped = ((deg % 360) + 360) % 360;
    const key = axis === 'x' ? 'rotX' : axis === 'y' ? 'rotY' : 'rotZ';
    store.commit(d => {
      const target = d.props.find(p => p.id === id);
      if (target) target[key] = wrapped === 0 ? undefined : degToRad(wrapped);
    });
    return wrapped;
  });
  propSec.append(rotControl.el);

  const scaleControl = vec3Control('Scale', 0.1, (axis, val) => {
    const id = currentPropId;
    if (!id) return;
    const clamped = Math.max(0.05, val);
    store.commit(d => {
      const target = d.props.find(p => p.id === id);
      if (!target) return;
      target.scale ??= { x: 1, y: 1, z: 1 };
      target.scale[axis] = clamped;
    });
    return clamped;
  });
  propSec.append(scaleControl.el);

  const flagsRow = div('row');
  const dynToggle = checkbox('Dynamic', false, v => {
    const id = currentPropId;
    if (!id) return;
    store.commit(d => {
      const target = d.props.find(p => p.id === id);
      if (target) target.dynamic = v || undefined;
    }, false);
  });
  const activeToggle = checkbox('Active', true, v => {
    const id = currentPropId;
    if (!id) return;
    store.commit(d => {
      const target = d.props.find(p => p.id === id);
      if (target) target.active = v ? undefined : false;
    });
  });
  flagsRow.append(dynToggle.label, activeToggle.label);
  propSec.append(flagsRow);

  const actionsGrid = div('btn-grid');
  actionsGrid.append(
    button('Snap Ground', () => {
      if (currentPropId) store.snapPropToGround(currentPropId);
    }),
    button('Delete', () => store.deleteSelection(), false, 'danger'),
  );
  propSec.append(actionsGrid);
  root.append(propSec);

  return {
    sync(snap) {
      const { map, selection } = snap;
      syncControlValue(mapIdInput, map.id);

      if (map.terrain.kind === 'flat') {
        terrainInfo.textContent = `Terrain: flat ${map.terrain.width}×${map.terrain.depth}m (y=${
          map.terrain.y ?? 0
        })`;
        convertBtn.hidden = false;
      } else {
        const w = (map.terrain.cols - 1) * map.terrain.cellSize;
        const d = (map.terrain.rows - 1) * map.terrain.cellSize;
        terrainInfo.textContent =
          `Terrain: heightfield ${w}×${d}m (${map.terrain.cols}×${map.terrain.rows} @ ${map.terrain.cellSize}m)`;
        convertBtn.hidden = true;
      }

      const prop = selection?.kind === 'prop' ? map.props.find(p => p.id === selection.id) : undefined;
      if (!prop) {
        currentPropId = '';
        emptySec.hidden = false;
        propSec.hidden = true;
        return;
      }

      const selectionChanged = prop.id !== currentPropId;
      currentPropId = prop.id;
      emptySec.hidden = true;
      propSec.hidden = false;

      propTitle.textContent = `Prop · ${prop.archetype}`;
      syncControlValue(propIdInput, prop.id, selectionChanged);
      posControl.sync(prop.pos, selectionChanged);
      rotControl.sync(
        { x: radToDeg(prop.rotX), y: radToDeg(prop.rotY), z: radToDeg(prop.rotZ) },
        selectionChanged,
      );
      scaleControl.sync(prop.scale ?? { x: 1, y: 1, z: 1 }, selectionChanged);
      dynToggle.input.checked = Boolean(prop.dynamic);
      activeToggle.input.checked = prop.active !== false;
    },
  };
}

// PARKED FOR ENCOUNTER EDITOR: zone & waypoint inspectors belong in the future
// mission/encounter mode once our first encounter has been designed in code.
export function renderParkedZoneInspector(root: HTMLElement, store: MapStore, zone: ZoneDef): void {
  const sec = section(`Zone · ${zone.kind}`);
  const kindField = div('field');
  kindField.append(
    labelSpan('Kind'),
    makeSelect(
      ZONE_KINDS.map(k => [k, k]),
      zone.kind,
      v => {
        store.commit(d => {
          const target = d.zones.find(z => z.id === zone.id);
          if (target) target.kind = v as ZoneKind;
        }, false);
      },
    ).element,
  );
  sec.append(kindField, button('Delete Zone', () => store.deleteSelection(), false, 'danger'));
  root.append(sec);
}

// --- Retained DOM helpers ---

function syncControlValue(el: HTMLInputElement | HTMLSelectElement, next: string, force = false): void {
  if ((force || document.activeElement !== el) && el.value !== next) {
    el.value = next;
  }
}

function formatNum(v: number): string {
  return String(Math.round(v * 100) / 100);
}

function section(title: string): HTMLElement {
  const el = div('section');
  const h = div('section-title');
  h.textContent = title;
  el.append(h);
  return el;
}

function div(cls: string): HTMLDivElement {
  const el = document.createElement('div');
  el.className = cls;
  return el;
}

function labelSpan(text: string): HTMLSpanElement {
  const s = document.createElement('span');
  s.textContent = text;
  return s;
}

function button(label: string, onClick: () => void, active = false, extraClass?: string): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = label;
  if (active) b.classList.add('active');
  if (extraClass) b.classList.add(extraClass);
  b.addEventListener('click', onClick);
  return b;
}

function checkbox(
  label: string,
  checked: boolean,
  onChange: (v: boolean) => void,
): { label: HTMLLabelElement; input: HTMLInputElement } {
  const lbl = document.createElement('label');
  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.checked = checked;
  cb.addEventListener('change', () => onChange(cb.checked));
  lbl.append(cb, label);
  return { label: lbl, input: cb };
}

function rangeField(
  label: string,
  value: number,
  min: number,
  max: number,
  step: number,
  unit: string,
  onChange: (v: number) => void,
): { el: HTMLElement; sync(next: number): void } {
  const row = div('field');
  const wrap = div('row');
  const range = document.createElement('input');
  range.type = 'range';
  range.min = String(min);
  range.max = String(max);
  range.step = String(step);
  range.value = String(value);
  range.style.flex = '1';
  const readout = document.createElement('span');
  readout.textContent = `${value}${unit}`;
  readout.style.minWidth = '34px';
  readout.style.textAlign = 'right';
  range.addEventListener('input', () => {
    const next = Number(range.value);
    readout.textContent = `${next}${unit}`;
    onChange(next);
  });
  wrap.append(range, readout);
  row.append(labelSpan(label), wrap);
  return {
    el: row,
    sync(next) {
      syncControlValue(range, String(next));
      readout.textContent = `${next}${unit}`;
    },
  };
}

function makeSelect(
  options: Array<[string, string]>,
  value: string,
  onChange: (v: string) => void,
) {
  const sel = document.createElement('select');
  for (const [val, label] of options) {
    const opt = document.createElement('option');
    opt.value = val;
    opt.textContent = label;
    if (val === value) opt.selected = true;
    sel.append(opt);
  }
  sel.addEventListener('change', () => onChange(sel.value));
  return wrapSelectStepper(sel);
}

function vec3Control(
  label: string,
  step: number,
  onAxisCommit: (axis: 'x' | 'y' | 'z', v: number) => number | void,
): { el: HTMLElement; sync(val: { x: number; y: number; z: number }, force?: boolean): void } {
  const row = div('field');
  const wrap = div('vec3');
  const axes = ['x', 'y', 'z'] as const;
  const inputs = axes.map(axis => {
    const input = document.createElement('input');
    input.type = 'number';
    input.step = String(step);
    input.value = '0';
    input.addEventListener('change', () => {
      const parsed = Number(input.value);
      if (!Number.isFinite(parsed)) return;
      const committed = onAxisCommit(axis, parsed);
      input.value = formatNum(committed ?? parsed);
    });
    return input;
  });
  wrap.append(...inputs);
  row.append(labelSpan(label), wrap);
  return {
    el: row,
    sync(val, force = false) {
      syncControlValue(inputs[0]!, formatNum(val.x), force);
      syncControlValue(inputs[1]!, formatNum(val.y), force);
      syncControlValue(inputs[2]!, formatNum(val.z), force);
    },
  };
}
