import type { MapDef, PropInstance, ZoneDef, ZoneKind } from 'lib/map';
import { sampleTerrain } from 'lib/tacticalWorld';
import type { MapSnapshot, MapStore } from './mapStore';
import type { MapToolId, SculptBrushOp } from './mapTools';

const ZONE_KINDS: ZoneKind[] = ['deploy', 'extract', 'restricted', 'shadow', 'light', 'trigger'];
const SCULPT_OPS: Array<[SculptBrushOp, string]> = [
  ['raise', 'Raise'],
  ['lower', 'Lower'],
  ['smooth', 'Smooth'],
  ['flatten', 'Flatten'],
];

export interface PanelCallbacks {
  getActiveTool(): MapToolId;
  setActiveTool(id: MapToolId): void;
  getOptions(): {
    gridSnap: number;
    checkerSize: number;
    snapToGround: boolean;
    showZones: boolean;
    showWaypoints: boolean;
    showColliders: boolean;
    activeArchetype: string;
    activeZoneKind: ZoneKind;
    activeZoneShape: 'box' | 'cylinder';
    activeWaypointGroup: string;
    sculptOp: SculptBrushOp;
    brushRadius: number;
    brushStrength: number;
    testStatus: string;
  };
  setOption<K extends keyof ReturnType<PanelCallbacks['getOptions']>>(
    key: K,
    value: ReturnType<PanelCallbacks['getOptions']>[K],
  ): void;
}

export function renderLeftPanel(
  root: HTMLElement,
  store: MapStore,
  snap: MapSnapshot,
  cb: PanelCallbacks,
): void {
  const opts = cb.getOptions();
  const activeTool = cb.getActiveTool();
  root.replaceChildren();

  // Tools
  const toolSec = section('Tools');
  const toolGrid = div('btn-grid');
  const tools: Array<[MapToolId, string]> = [
    ['select', 'Select / Move'],
    ['place', 'Place Prop'],
    ['sculpt', 'Sculpt'],
    ['zone', 'Add Zone'],
    ['waypoint', 'Waypoint'],
    ['test', 'Test Path/LOS'],
  ];
  for (const [id, label] of tools) {
    const btn = button(label, () => cb.setActiveTool(id), activeTool === id);
    toolGrid.append(btn);
  }
  toolSec.append(toolGrid);
  if (opts.testStatus) {
    const status = div('hint');
    status.textContent = opts.testStatus;
    toolSec.append(status);
  }
  root.append(toolSec);

  // Placement / Snapping
  const snapSec = section('Snapping & Overlays');
  const snapRow = div('field');
  snapRow.append(labelSpan('Grid'), makeSelect(
    [
      ['0', 'Free'],
      ['0.5', '0.5m'],
      ['1', '1.0m'],
      ['2', '2.0m'],
    ],
    String(opts.gridSnap),
    (v) => cb.setOption('gridSnap', Number(v)),
  ));
  snapSec.append(snapRow);

  const checkerRow = div('field');
  const checkerInput = numberInput(opts.checkerSize, 1, (v) => {
    cb.setOption('checkerSize', Math.max(1, Math.round(v)));
  });
  checkerInput.min = '1';
  checkerRow.append(labelSpan('Checker (m)'), checkerInput);
  snapSec.append(checkerRow);

  const toggleRow1 = div('row');
  toggleRow1.append(
    checkbox('Snap Y', opts.snapToGround, (v) => cb.setOption('snapToGround', v)),
    checkbox('Colliders', opts.showColliders, (v) => cb.setOption('showColliders', v)),
  );
  const toggleRow2 = div('row');
  toggleRow2.append(
    checkbox('Zones', opts.showZones, (v) => cb.setOption('showZones', v)),
    checkbox('Waypoints', opts.showWaypoints, (v) => cb.setOption('showWaypoints', v)),
  );
  snapSec.append(toggleRow1, toggleRow2);
  root.append(snapSec);

  // Contextual tool palette
  if (activeTool === 'place') {
    const catSec = section('Prop Palette');
    const list = div('list');
    for (const arch of Object.values(snap.catalog)) {
      const btn = button(
        `${arch.id} (${arch.colliders.length})`,
        () => cb.setOption('activeArchetype', arch.id),
        opts.activeArchetype === arch.id,
        'list-item',
      );
      list.append(btn);
    }
    catSec.append(list);
    root.append(catSec);
  } else if (activeTool === 'sculpt') {
    const sSec = section('Heightfield Brush');
    if (snap.map.terrain.kind === 'flat') {
      const hint = div('hint');
      hint.textContent = 'Convert flat terrain to a heightfield before sculpting.';
      sSec.append(hint, button('Convert to Heightfield (2m)', () => store.convertToHeightfield(2)));
    } else {
      const opGrid = div('btn-grid');
      for (const [op, label] of SCULPT_OPS) {
        opGrid.append(button(label, () => cb.setOption('sculptOp', op), opts.sculptOp === op));
      }
      sSec.append(
        opGrid,
        rangeField('Radius', opts.brushRadius, 1, 14, 0.5, 'm', (v) => cb.setOption('brushRadius', v)),
        rangeField('Strength', opts.brushStrength, 0.1, 2, 0.1, '', (v) => cb.setOption('brushStrength', v)),
        button('Snap All Props to Ground', () => store.snapAllPropsToGround()),
      );
    }
    root.append(sSec);
  } else if (activeTool === 'zone') {
    const zSec = section('Zone Brush');
    const kField = div('field');
    kField.append(
      labelSpan('Kind'),
      makeSelect(
        ZONE_KINDS.map((k) => [k, k]),
        opts.activeZoneKind,
        (v) => cb.setOption('activeZoneKind', v as ZoneKind),
      ),
    );
    const sField = div('field');
    sField.append(
      labelSpan('Shape'),
      makeSelect(
        [
          ['box', 'Box'],
          ['cylinder', 'Cylinder'],
        ],
        opts.activeZoneShape,
        (v) => cb.setOption('activeZoneShape', v as 'box' | 'cylinder'),
      ),
    );
    zSec.append(kField, sField);
    root.append(zSec);
  } else if (activeTool === 'waypoint') {
    const wSec = section('Waypoint Group');
    const gField = div('field');
    const input = document.createElement('input');
    input.value = opts.activeWaypointGroup;
    input.addEventListener('change', () => cb.setOption('activeWaypointGroup', input.value.trim() || 'patrol-1'));
    gField.append(labelSpan('Group'), input);
    wSec.append(gField);
    root.append(wSec);
  }

  // Scene Lists
  const propsSec = section(`Props (${snap.map.props.length})`);
  const propList = div('list');
  for (const p of snap.map.props) {
    const active = snap.selection?.kind === 'prop' && snap.selection.id === p.id;
    const btn = button('', () => {
      cb.setActiveTool('select');
      store.select({ kind: 'prop', id: p.id });
    }, active, 'list-item');
    const nameSpan = document.createElement('span');
    nameSpan.textContent = p.id;
    const metaSpan = document.createElement('span');
    metaSpan.className = 'meta';
    metaSpan.textContent = p.archetype;
    btn.append(nameSpan, metaSpan);
    propList.append(btn);
  }
  propsSec.append(propList);
  root.append(propsSec);

  const zonesSec = section(`Zones (${snap.map.zones.length})`);
  const zoneList = div('list');
  for (const z of snap.map.zones) {
    const active = snap.selection?.kind === 'zone' && snap.selection.id === z.id;
    const btn = button('', () => {
      cb.setActiveTool('select');
      store.select({ kind: 'zone', id: z.id });
    }, active, 'list-item');
    const nameSpan = document.createElement('span');
    nameSpan.textContent = z.id;
    const metaSpan = document.createElement('span');
    metaSpan.className = 'meta';
    metaSpan.textContent = z.kind;
    btn.append(nameSpan, metaSpan);
    zoneList.append(btn);
  }
  zonesSec.append(zoneList);
  root.append(zonesSec);
}

export function renderRightPanel(root: HTMLElement, store: MapStore, snap: MapSnapshot): void {
  root.replaceChildren();
  const { map, selection } = snap;

  // Map metadata & terrain
  const mapSec = section('Map');
  const idField = div('field');
  const idInput = document.createElement('input');
  idInput.value = map.id;
  idInput.addEventListener('change', () => {
    const next = idInput.value.trim();
    if (next) store.commit((d) => { d.id = next; }, false);
  });
  idField.append(labelSpan('ID'), idInput);
  mapSec.append(idField);

  const terrainInfo = div('hint');
  if (map.terrain.kind === 'flat') {
    terrainInfo.textContent = `Terrain: flat ${map.terrain.width}×${map.terrain.depth}m (y=${map.terrain.y ?? 0})`;
    mapSec.append(terrainInfo);
    const convertBtn = button('Convert to Heightfield (2m)', () => store.convertToHeightfield(2));
    mapSec.append(convertBtn);
  } else {
    const w = (map.terrain.cols - 1) * map.terrain.cellSize;
    const d = (map.terrain.rows - 1) * map.terrain.cellSize;
    terrainInfo.textContent = `Terrain: heightfield ${w}×${d}m (${map.terrain.cols}×${map.terrain.rows} @ ${map.terrain.cellSize}m)`;
    mapSec.append(terrainInfo);
  }
  root.append(mapSec);

  // Selection Inspector
  if (!selection) {
    const empty = section('Inspector');
    const hint = div('hint');
    hint.textContent = 'Select a prop, zone, or waypoint in the viewport or lists.';
    empty.append(hint);
    root.append(empty);
    return;
  }

  if (selection.kind === 'prop') {
    const prop = map.props.find((p) => p.id === selection.id);
    if (!prop) return;
    renderPropInspector(root, store, map, prop);
  } else if (selection.kind === 'zone') {
    const zone = map.zones.find((z) => z.id === selection.id);
    if (!zone) return;
    renderZoneInspector(root, store, zone);
  } else if (selection.kind === 'waypoint') {
    const pt = map.waypoints?.[selection.group]?.[selection.index];
    if (!pt) return;
    const sec = section(`Waypoint ${selection.group}[${selection.index}]`);
    sec.append(vec3Field('Pos', pt, (x, y, z) => {
      store.commit((d) => {
        const w = d.waypoints?.[selection.group]?.[selection.index];
        if (w) { w.x = x; w.y = y; w.z = z; }
      }, false);
    }));
    sec.append(button('Delete Waypoint', () => store.deleteSelection(), false, 'danger'));
    root.append(sec);
  }
}

function renderPropInspector(root: HTMLElement, store: MapStore, map: MapDef, prop: PropInstance): void {
  const sec = section(`Prop · ${prop.archetype}`);

  const idField = div('field');
  const idInput = document.createElement('input');
  idInput.value = prop.id;
  idInput.addEventListener('change', () => {
    const next = idInput.value.trim();
    if (!next || next === prop.id || map.props.some((p) => p.id === next)) return;
    store.commit((d) => {
      const target = d.props.find((p) => p.id === prop.id);
      if (target) target.id = next;
    });
    store.select({ kind: 'prop', id: next });
  });
  idField.append(labelSpan('ID'), idInput);
  sec.append(idField);

  sec.append(vec3Field('Pos', prop.pos, (x, y, z) => {
    store.commit((d) => {
      const target = d.props.find((p) => p.id === prop.id);
      if (target) target.pos = { x, y, z };
    });
  }));

  const radToDeg = (r = 0) => Math.round((r * 180) / Math.PI);
  const degToRad = (d: number) => Number((((((d % 360) + 360) % 360) * Math.PI) / 180).toFixed(6));
  sec.append(
    vec3AxisField(
      'Rot (deg)',
      { x: radToDeg(prop.rotX), y: radToDeg(prop.rotY), z: radToDeg(prop.rotZ) },
      (axis, deg) => {
        store.commit((d) => {
          const target = d.props.find((p) => p.id === prop.id);
          if (!target) return;
          const key = axis === 'x' ? 'rotX' : axis === 'y' ? 'rotY' : 'rotZ';
          const wrapped = ((deg % 360) + 360) % 360;
          target[key] = wrapped === 0 ? undefined : degToRad(wrapped);
        });
      },
      5,
    ),
  );

  const scale = prop.scale ?? { x: 1, y: 1, z: 1 };
  sec.append(vec3Field('Scale', scale, (x, y, z) => {
    store.commit((d) => {
      const target = d.props.find((p) => p.id === prop.id);
      if (target) target.scale = { x: Math.max(0.05, x), y: Math.max(0.05, y), z: Math.max(0.05, z) };
    });
  }, 0.1));

  const flags = div('row');
  flags.append(
    checkbox('Dynamic', Boolean(prop.dynamic), (v) => {
      store.commit((d) => {
        const target = d.props.find((p) => p.id === prop.id);
        if (target) target.dynamic = v || undefined;
      }, false);
    }),
    checkbox('Active', prop.active !== false, (v) => {
      store.commit((d) => {
        const target = d.props.find((p) => p.id === prop.id);
        if (target) target.active = v ? undefined : false;
      });
    }),
  );
  sec.append(flags);

  const actions = div('btn-grid');
  actions.append(
    button('Snap Ground', () => {
      const g = sampleTerrain(map.terrain, prop.pos.x, prop.pos.z);
      if (!g) return;
      store.commit((d) => {
        const target = d.props.find((p) => p.id === prop.id);
        if (target) target.pos.y = Math.round(g.y * 100) / 100;
      });
    }),
    button('Delete', () => store.deleteSelection(), false, 'danger'),
  );
  sec.append(actions);
  root.append(sec);
}

function renderZoneInspector(root: HTMLElement, store: MapStore, zone: ZoneDef): void {
  const sec = section(`Zone · ${zone.kind}`);

  const kindField = div('field');
  kindField.append(
    labelSpan('Kind'),
    makeSelect(
      ZONE_KINDS.map((k) => [k, k]),
      zone.kind,
      (v) => {
        store.commit((d) => {
          const target = d.zones.find((z) => z.id === zone.id);
          if (target) target.kind = v as ZoneKind;
        }, false);
      },
    ),
  );
  sec.append(kindField);

  if (zone.shape.kind === 'box') {
    const s = zone.shape;
    sec.append(vec3Field('Min', s.min, (x, y, z) => {
      store.commit((d) => {
        const target = d.zones.find((zn) => zn.id === zone.id);
        if (target?.shape.kind === 'box') target.shape.min = { x, y, z };
      }, false);
    }));
    sec.append(vec3Field('Max', s.max, (x, y, z) => {
      store.commit((d) => {
        const target = d.zones.find((zn) => zn.id === zone.id);
        if (target?.shape.kind === 'box') target.shape.max = { x, y, z };
      }, false);
    }));
  } else if (zone.shape.kind === 'cylinder') {
    const s = zone.shape;
    sec.append(vec3Field('Base', s.base, (x, y, z) => {
      store.commit((d) => {
        const target = d.zones.find((zn) => zn.id === zone.id);
        if (target?.shape.kind === 'cylinder') target.shape.base = { x, y, z };
      }, false);
    }));
    const radField = div('field');
    radField.append(labelSpan('Radius'), numberInput(s.radius, 0.25, (r) => {
      store.commit((d) => {
        const target = d.zones.find((zn) => zn.id === zone.id);
        if (target?.shape.kind === 'cylinder') target.shape.radius = Math.max(0.2, r);
      }, false);
    }));
    const hField = div('field');
    hField.append(labelSpan('Height'), numberInput(s.height, 0.25, (h) => {
      store.commit((d) => {
        const target = d.zones.find((zn) => zn.id === zone.id);
        if (target?.shape.kind === 'cylinder') target.shape.height = Math.max(0.2, h);
      }, false);
    }));
    sec.append(radField, hField);
  }

  sec.append(button('Delete Zone', () => store.deleteSelection(), false, 'danger'));
  root.append(sec);
}

// --- Tiny DOM helpers ---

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

function checkbox(label: string, checked: boolean, onChange: (v: boolean) => void): HTMLLabelElement {
  const lbl = document.createElement('label');
  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.checked = checked;
  cb.addEventListener('change', () => onChange(cb.checked));
  lbl.append(cb, label);
  return lbl;
}

function rangeField(
  label: string,
  value: number,
  min: number,
  max: number,
  step: number,
  unit: string,
  onChange: (v: number) => void,
): HTMLElement {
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
    readout.textContent = `${range.value}${unit}`;
  });
  range.addEventListener('change', () => onChange(Number(range.value)));
  wrap.append(range, readout);
  row.append(labelSpan(label), wrap);
  return row;
}

function makeSelect(options: Array<[string, string]>, value: string, onChange: (v: string) => void): HTMLSelectElement {
  const sel = document.createElement('select');
  for (const [val, label] of options) {
    const opt = document.createElement('option');
    opt.value = val;
    opt.textContent = label;
    if (val === value) opt.selected = true;
    sel.append(opt);
  }
  sel.addEventListener('change', () => onChange(sel.value));
  return sel;
}

function numberInput(value: number, step: number, onCommit: (v: number) => void): HTMLInputElement {
  const input = document.createElement('input');
  input.type = 'number';
  input.step = String(step);
  input.value = String(Math.round(value * 100) / 100);
  input.addEventListener('change', () => {
    const parsed = Number(input.value);
    if (Number.isFinite(parsed)) onCommit(parsed);
  });
  return input;
}

function vec3AxisField(
  label: string,
  val: { x: number; y: number; z: number },
  onAxisCommit: (axis: 'x' | 'y' | 'z', v: number) => void,
  step = 0.25,
): HTMLElement {
  const row = div('field');
  const wrap = div('vec3');
  wrap.append(
    numberInput(val.x, step, (nx) => onAxisCommit('x', nx)),
    numberInput(val.y, step, (ny) => onAxisCommit('y', ny)),
    numberInput(val.z, step, (nz) => onAxisCommit('z', nz)),
  );
  row.append(labelSpan(label), wrap);
  return row;
}

function vec3Field(
  label: string,
  val: { x: number; y: number; z: number },
  onCommit: (x: number, y: number, z: number) => void,
  step = 0.25,
): HTMLElement {
  return vec3AxisField(
    label,
    val,
    (axis, next) =>
      onCommit(axis === 'x' ? next : val.x, axis === 'y' ? next : val.y, axis === 'z' ? next : val.z),
    step,
  );
}
