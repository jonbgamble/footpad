import { PointerEventTypes } from '@babylonjs/core/Events/pointerEvents';
import { createBoardScene } from 'client/camera.ts';
import { MapRenderer } from 'client/mapRenderer.ts';
import { applyEncounterToMap, type EncounterDef, type EncounterPod, type EncounterSpawn, type EncounterType,
  parseEncounterDef, validateEncounterDef, type WaypointGraph } from 'lib/encounter.ts';
import type { MapDef, PropCatalog } from 'lib/map.ts';
import { loadMapBundle } from 'lib/mapLoader.ts';
import type { Vec3 } from 'lib/math.ts';
import { createTacticalWorld } from 'lib/tacticalWorld.ts';
import type { TacticalWorld } from 'lib/world.ts';
import { bindEditorCamera } from '../cameraStore.ts';
import { fetchServerEncounterList, fetchServerMapList, saveEncounterToServer,
  saveJsonFile } from '../fileIo.ts';
import type { EditorMode } from '../mode.ts';
import { pickWalkablePoint } from '../propEditor.ts';
import { wrapSelectStepper } from '../selectStepper.ts';
import { EncounterOverlay, type EncounterSelection } from './encounterOverlay.ts';

type EncounterTool = 'select' | 'deploy' | 'spawn' | 'node' | 'edge' | 'prop';

const ENCOUNTER_TYPES: readonly EncounterType[] = ['assault'];

function createBlankEncounter(mapId: string): EncounterDef {
  return {
    id: `enc-${mapId}`,
    mapId,
    encounterType: 'assault',
    zones: [],
    pods: [],
    objectives: [{ id: 'obj-clear', kind: 'defeat' }],
  };
}

function nextId(prefix: string, used: Iterable<string>): string {
  const set = new Set(used);
  let i = 1;
  while (set.has(`${prefix}${i}`)) i++;
  return `${prefix}${i}`;
}

export function createEncounterMode(): EditorMode {
  return {
    id: 'encounter',
    label: 'Encounter',
    route: '/encounter',
    async mount(ctx) {
      ctx.topbar.hidden = false;
      ctx.leftPanel.hidden = false;
      ctx.rightPanel.hidden = false;
      ctx.bottomPanel.hidden = true;
      ctx.stage.replaceChildren();
      ctx.leftPanel.replaceChildren();
      ctx.rightPanel.replaceChildren();
      ctx.docStatus.className = '';

      const canvas = document.createElement('canvas');
      canvas.className = 'editor-viewport';
      ctx.stage.append(canvas);

      let enc: EncounterDef = createBlankEncounter('clearing');
      let baseMap: MapDef | undefined;
      let catalog: PropCatalog = {};
      let activeTool: EncounterTool = 'select';
      let activeArchetype = '';
      let selection: EncounterSelection;
      let activePodId: string | undefined;
      let pendingEdgeFrom: string | undefined;
      let spawnPodInputVal = '';
      let defaultEdgeWeight = 1;
      let dirty = false;
      let serverEncountersAvailable = false;
      let world: TacticalWorld | undefined;
      let renderer: MapRenderer | undefined;
      let dragging: Exclude<EncounterSelection, { kind: 'edge' }>;

      const findPod = (id: string | undefined): EncounterPod | undefined =>
        id ? enc.pods.find(p => p.id === id) : undefined;
      const allUnitIds = () => enc.pods.flatMap(p => p.units.map(u => u.id));
      const allPropIds = () => [
        ...(baseMap?.props.map(p => p.id) ?? []),
        ...(enc.props?.map(p => p.id) ?? []),
      ];
      const ensureGraph = (
        pod: EncounterPod,
      ): WaypointGraph => (pod.waypointGraph ??= { nodes: {}, edges: [] });

      // Topbar controls: encounter selector, map selector, encounter type, new/save
      const encSelect = document.createElement('select');
      encSelect.setAttribute('aria-label', 'Encounter');
      const encStepper = wrapSelectStepper(encSelect);
      const addEncOpt = (id: string) => {
        if (![...encSelect.options].some(o => o.value === id)) {
          encSelect.add(new Option(id, id));
        }
      };

      const mapSelect = document.createElement('select');
      mapSelect.setAttribute('aria-label', 'Map');
      const mapStepper = wrapSelectStepper(mapSelect);
      const addMapOpt = (id: string) => {
        if (![...mapSelect.options].some(o => o.value === id)) {
          mapSelect.add(new Option(id, id));
        }
      };
      addMapOpt(enc.mapId);
      mapSelect.value = enc.mapId;
      mapStepper.sync();

      const typeSelect = document.createElement('select');
      typeSelect.setAttribute('aria-label', 'Encounter type');
      for (const t of ENCOUNTER_TYPES) typeSelect.add(new Option(t, t));
      typeSelect.value = enc.encounterType;

      const mkBtn = (label: string, onClick: () => void) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = label;
        b.addEventListener('click', onClick);
        return b;
      };

      const saveCurrent = async () => {
        if (serverEncountersAvailable && (await saveEncounterToServer(enc))) {
          addEncOpt(enc.id);
          encSelect.value = enc.id;
          encStepper.sync();
          dirty = false;
          syncStatus();
          return;
        }
        if (await saveJsonFile(`${enc.id}.json`, enc)) {
          dirty = false;
          syncStatus();
        }
      };

      const btnNew = mkBtn('New', () => {
        enc = createBlankEncounter(mapSelect.value || 'clearing');
        enc.id = nextId('enc-', [...encSelect.options].map(o => o.value));
        dirty = true;
        selection = undefined;
        activePodId = undefined;
        pendingEdgeFrom = undefined;
        rebuildMapVisuals();
        syncAll();
      });
      const btnSave = mkBtn('Save', () => {
        saveCurrent();
      });

      const actionsSec = document.createElement('div');
      actionsSec.className = 'section';
      actionsSec.innerHTML = '<div class="section-title">Document</div><div id="encounter-actions"></div>';
      const encounterActions = actionsSec.querySelector<HTMLElement>('#encounter-actions')!;
      encounterActions.className = 'btn-grid';
      encounterActions.append(encStepper.element, mapStepper.element, typeSelect, btnNew, btnSave);
      ctx.leftPanel.append(actionsSec);

      const { engine, scene, camera } = createBoardScene(canvas, {
        getBounds: () => world?.map.bounds ?? { min: { x: -20, z: -20 }, max: { x: 20, z: 20 } },
      });
      const cameraBinding = bindEditorCamera(camera);
      const resizeObs = new ResizeObserver(() => engine.resize());
      resizeObs.observe(canvas);
      engine.runRenderLoop(() => scene.render());
      const overlay = new EncounterOverlay(scene);

      const rebuildMapVisuals = () => {
        if (!baseMap) return;
        const merged = applyEncounterToMap(baseMap, enc);
        renderer?.dispose();
        world = createTacticalWorld(merged, catalog);
        renderer = new MapRenderer(scene, merged, catalog);
      };

      const loadMap = async (mapId: string) => {
        const bundle = await loadMapBundle(mapId);
        baseMap = bundle.map;
        catalog = bundle.catalog;
        if (!activeArchetype || !catalog[activeArchetype]) {
          activeArchetype = Object.keys(catalog)[0] ?? '';
        }
        enc.mapId = bundle.map.id;
        rebuildMapVisuals();
        cameraBinding.activate(`encounter:${enc.id}`, bundle.map.bounds, {
          alpha: -Math.PI / 2,
          beta: Math.PI / 3,
        });
        syncAll();
      };

      const loadEncounter = async (encId: string) => {
        const res = await fetch(`/assets/encounters/${encodeURIComponent(encId)}.json`, {
          cache: 'no-store',
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        enc = parseEncounterDef(await res.json());
        dirty = false;
        addEncOpt(enc.id);
        encSelect.value = enc.id;
        encStepper.sync();
        addMapOpt(enc.mapId);
        mapSelect.value = enc.mapId;
        mapStepper.sync();
        typeSelect.value = enc.encounterType;
        selection = undefined;
        activePodId = enc.pods[0]?.id;
        pendingEdgeFrom = undefined;
        await loadMap(enc.mapId);
      };

      const pickGround = (x: number, y: number, ignorePropId?: string): Vec3 | undefined =>
        pickWalkablePoint(scene, renderer, world, x, y, { gridSnap: 0.25, snapToGround: true, ignorePropId });

      // Left panel: tools + graph/spawn list
      const toolSec = document.createElement('div');
      toolSec.className = 'section';
      const toolTitle = document.createElement('div');
      toolTitle.className = 'section-title';
      toolTitle.textContent = 'Tools';
      const toolGrid = document.createElement('div');
      toolGrid.className = 'btn-grid btn-group';
      const toolDefs: Array<[EncounterTool, string]> = [
        ['select', 'Select / Move'],
        ['deploy', 'Deploy Zone'],
        ['spawn', 'Enemy Spawn'],
        ['node', 'Waypoint'],
        ['edge', 'Edge'],
        ['prop', 'Place Prop'],
      ];
      const toolBtns = new Map<EncounterTool, HTMLButtonElement>();
      for (const [id, label] of toolDefs) {
        const btn = mkBtn(label, () => {
          activeTool = id;
          pendingEdgeFrom = undefined;
          dragging = undefined;
          overlay.setGhost(undefined, catalog);
          syncAll();
        });
        toolBtns.set(id, btn);
        toolGrid.append(btn);
      }
      const toolHint = document.createElement('div');
      toolHint.className = 'hint';
      toolSec.append(toolTitle, toolGrid, toolHint);

      const propPaletteSec = document.createElement('div');
      propPaletteSec.className = 'section';
      const propPaletteTitle = document.createElement('div');
      propPaletteTitle.className = 'section-title';
      propPaletteTitle.textContent = 'Prop Palette';
      const propPaletteList = document.createElement('div');
      propPaletteList.className = 'list';
      propPaletteSec.append(propPaletteTitle, propPaletteList);

      const listsEl = document.createElement('div');
      ctx.leftPanel.append(toolSec, propPaletteSec, listsEl);

      // Right panel: encounter metadata + tool options + inspector
      const metaSec = document.createElement('div');
      metaSec.className = 'section';
      const metaTitle = document.createElement('div');
      metaTitle.className = 'section-title';
      metaTitle.textContent = 'Encounter';
      const idField = document.createElement('div');
      idField.className = 'field';
      const idLbl = document.createElement('span');
      idLbl.textContent = 'ID';
      const idInput = document.createElement('input');
      idInput.addEventListener('change', () => {
        const next = idInput.value.trim();
        if (next) enc.id = next;
        syncStatus();
      });
      idField.append(idLbl, idInput);

      const podField = document.createElement('div');
      podField.className = 'field';
      const podLbl = document.createElement('span');
      podLbl.textContent = 'Pod ID';
      const podInput = document.createElement('input');
      podInput.placeholder = 'auto (new pod)';
      podInput.addEventListener('change', () => {
        spawnPodInputVal = podInput.value.trim();
      });
      podField.append(podLbl, podInput);

      const weightField = document.createElement('div');
      weightField.className = 'field';
      const weightLbl = document.createElement('span');
      weightLbl.textContent = 'Edge wt';
      const weightInput = document.createElement('input');
      weightInput.type = 'number';
      weightInput.min = '0.1';
      weightInput.step = '0.5';
      weightInput.value = '1';
      weightInput.addEventListener('change', () => {
        const n = Number(weightInput.value);
        defaultEdgeWeight = Number.isFinite(n) && n > 0 ? n : 1;
        weightInput.value = String(defaultEdgeWeight);
      });
      weightField.append(weightLbl, weightInput);

      metaSec.append(metaTitle, idField, podField, weightField);

      const inspectorEl = document.createElement('div');
      inspectorEl.className = 'section';
      ctx.rightPanel.append(metaSec, inspectorEl);

      const syncStatus = () => {
        const pod = findPod(activePodId);
        const g = pod?.waypointGraph;
        const nodes = g ? Object.keys(g.nodes).length : 0;
        const edges = g ? g.edges.length : 0;
        const podTag = pod ? ` · ${pod.id}: ${nodes}n/${edges}e` : '';
        const issues = validateEncounterDef(enc);
        const issueTag = issues.length > 0
          ? ` · ${issues.length} issue${issues.length === 1 ? '' : 's'}`
          : '';
        ctx.docStatus.textContent = `${enc.id}${
          dirty ? ' *' : ''
        } · ${enc.encounterType} · ${enc.pods.length} pods${podTag}${issueTag}`;
        ctx.docStatus.className = dirty ? 'dirty' : '';
      };

      const renderLists = () => {
        propPaletteSec.hidden = activeTool !== 'prop';
        if (activeTool === 'prop') {
          propPaletteList.replaceChildren();
          for (const arch of Object.values(catalog)) {
            const btn = mkBtn(`${arch.id} (${arch.colliders.length})`, () => {
              activeArchetype = arch.id;
              renderLists();
            });
            btn.className = arch.id === activeArchetype ? 'list-item active' : 'list-item';
            propPaletteList.append(btn);
          }
        }

        listsEl.replaceChildren();
        const mkList = (title: string,
          items: Array<{ label: string; meta?: string; active: boolean; onClick: () => void }>) =>
        {
          const sec = document.createElement('div');
          sec.className = 'section';
          const h = document.createElement('div');
          h.className = 'section-title';
          h.textContent = title;
          const list = document.createElement('div');
          list.className = 'list';
          for (const it of items) {
            const btn = mkBtn('', it.onClick);
            btn.className = it.active ? 'list-item active' : 'list-item';
            const name = document.createElement('span');
            name.textContent = it.label;
            btn.append(name);
            if (it.meta) {
              const m = document.createElement('span');
              m.className = 'meta';
              m.textContent = it.meta;
              btn.append(m);
            }
            list.append(btn);
          }
          sec.append(h, list);
          listsEl.append(sec);
        };

        const encProps = enc.props ?? [];
        mkList(
          `Encounter Props (${encProps.length})`,
          encProps.map(p => ({
            label: p.id,
            meta: p.archetype,
            active: selection?.kind === 'prop' && selection.id === p.id,
            onClick: () => {
              selection = { kind: 'prop', id: p.id };
              syncAll();
            },
          })),
        );

        mkList(
          `Pods (${enc.pods.length})`,
          enc.pods.map(pod => ({
            label: pod.id,
            meta: `${pod.units.length}u${pod.startNodeId ? ` · ${pod.startNodeId}` : ''}`,
            active: pod.id === activePodId,
            onClick: () => {
              activePodId = pod.id;
              selection = pod.units[0] ? { kind: 'spawn', podId: pod.id, id: pod.units[0].id } : undefined;
              syncAll();
            },
          })),
        );

        const activePod = findPod(activePodId);
        const edgeList = activePod?.waypointGraph?.edges ?? [];
        mkList(
          activePod ? `Edges: ${activePod.id} (${edgeList.length})` : 'Edges (select pod)',
          edgeList.map((e, i) => ({
            label: `${e.from} → ${e.to}`,
            meta: `w=${e.weight ?? 1}`,
            active: selection?.kind === 'edge' && selection.podId === activePod?.id
              && selection.index === i,
            onClick: () => {
              if (!activePod) return;
              selection = { kind: 'edge', podId: activePod.id, index: i };
              syncAll();
            },
          })),
        );
      };

      const renderInspector = () => {
        inspectorEl.replaceChildren();
        const title = document.createElement('div');
        title.className = 'section-title';
        title.textContent = 'Inspector';
        inspectorEl.append(title);

        if (!selection) {
          const hint = document.createElement('div');
          hint.className = 'hint';
          hint.textContent = 'Select a zone, spawn, node, or edge.';
          inspectorEl.append(hint);
          return;
        }

        if (selection.kind === 'zone') {
          const zoneId = selection.id;
          const z = enc.zones.find(item => item.id === zoneId);
          if (!z) return;
          const info = document.createElement('div');
          info.className = 'hint';
          info.textContent = `Zone · ${z.kind} (${z.id})`;
          inspectorEl.append(
            info,
            mkBtn('Delete Zone', () => {
              enc.zones = enc.zones.filter(item => item.id !== z.id);
              selection = undefined;
              syncAll();
            }),
          );
          return;
        }

        if (selection.kind === 'spawn') {
          const { podId, id: spawnId } = selection;
          const pod = findPod(podId);
          const s = pod?.units.find(item => item.id === spawnId);
          if (!pod || !s) return;

          const info = document.createElement('div');
          info.className = 'hint';
          info.textContent = `${s.id} in ${pod.id} (${pod.units.length} unit${
            pod.units.length === 1 ? '' : 's'
          })`;

          const nf = document.createElement('div');
          nf.className = 'field';
          const nl = document.createElement('span');
          nl.textContent = 'Start node';
          const ns = document.createElement('select');
          ns.add(new Option('(nearest)', ''));
          for (const nodeId of Object.keys(pod.waypointGraph?.nodes ?? {})) {
            ns.add(new Option(nodeId, nodeId));
          }
          ns.value = pod.startNodeId ?? '';
          ns.addEventListener('change', () => {
            pod.startNodeId = ns.value || undefined;
            syncAll();
          });
          nf.append(nl, ns);

          inspectorEl.append(
            info,
            nf,
            mkBtn('Delete Spawn', () => {
              pod.units = pod.units.filter(item => item.id !== s.id);
              if (pod.units.length === 0) {
                enc.pods = enc.pods.filter(p => p.id !== pod.id);
                if (activePodId === pod.id) activePodId = enc.pods[0]?.id;
              }
              selection = undefined;
              syncAll();
            }),
          );
          return;
        }

        if (selection.kind === 'node') {
          const { podId, id } = selection;
          const pod = findPod(podId);
          if (!pod) return;
          const info = document.createElement('div');
          info.className = 'hint';
          info.textContent = `Node ${id} (${pod.id})`;
          inspectorEl.append(
            info,
            mkBtn('Delete Node', () => {
              const g = pod.waypointGraph;
              if (!g) return;
              delete g.nodes[id];
              g.edges = g.edges.filter(e => e.from !== id && e.to !== id);
              if (pod.startNodeId === id) delete pod.startNodeId;
              dirty = true;
              selection = undefined;
              syncAll();
            }),
          );
          return;
        }

        if (selection.kind === 'edge') {
          const { podId, index: idx } = selection;
          const edge = findPod(podId)?.waypointGraph?.edges[idx];
          if (!edge) return;
          const wf = document.createElement('div');
          wf.className = 'field';
          const wl = document.createElement('span');
          wl.textContent = `${edge.from}→${edge.to}`;
          const wi = document.createElement('input');
          wi.type = 'number';
          wi.min = '0.1';
          wi.step = '0.5';
          wi.value = String(edge.weight ?? 1);
          wi.addEventListener('change', () => {
            const n = Number(wi.value);
            edge.weight = Number.isFinite(n) && n > 0 ? n : 1;
            dirty = true;
            syncAll();
          });
          wf.append(wl, wi);
          inspectorEl.append(
            wf,
            mkBtn('Delete Edge', () => {
              findPod(podId)?.waypointGraph?.edges.splice(idx, 1);
              dirty = true;
              selection = undefined;
              syncAll();
            }),
          );
          return;
        }

        if (selection.kind === 'prop') {
          const propId = selection.id;
          const prop = enc.props?.find(p => p.id === propId);
          if (!prop) return;
          const info = document.createElement('div');
          info.className = 'hint';
          info.textContent = `${prop.id} · ${prop.archetype}`;
          const rf = document.createElement('div');
          rf.className = 'field';
          const rl = document.createElement('span');
          rl.textContent = 'Yaw (°)';
          const ri = document.createElement('input');
          ri.type = 'number';
          ri.step = '15';
          ri.value = String(Math.round(((prop.rotY ?? 0) * 180) / Math.PI));
          ri.addEventListener('change', () => {
            const deg = Number(ri.value);
            prop.rotY = Number.isFinite(deg) ? (deg * Math.PI) / 180 : 0;
            dirty = true;
            rebuildMapVisuals();
            syncAll();
          });
          rf.append(rl, ri);
          inspectorEl.append(
            info,
            rf,
            mkBtn('Delete Prop', () => {
              enc.props = (enc.props ?? []).filter(p => p.id !== prop.id);
              if (enc.props.length === 0) delete enc.props;
              dirty = true;
              selection = undefined;
              rebuildMapVisuals();
              syncAll();
            }),
          );
        }
      };

      const validationSec = document.createElement('div');
      validationSec.className = 'section';
      ctx.rightPanel.append(validationSec);

      const renderValidation = () => {
        validationSec.replaceChildren();
        const issues = validateEncounterDef(enc);
        if (issues.length === 0) {
          validationSec.hidden = true;
          return;
        }
        validationSec.hidden = false;
        const h = document.createElement('div');
        h.className = 'section-title';
        h.textContent = `Validation (${issues.length})`;
        validationSec.append(h);
        for (const msg of issues) {
          const item = document.createElement('div');
          item.className = 'hint';
          item.textContent = `• ${msg}`;
          validationSec.append(item);
        }
      };

      const syncAll = () => {
        if (selection && 'podId' in selection) activePodId = selection.podId;
        idInput.value = enc.id;
        for (const [id, btn] of toolBtns) btn.classList.toggle('active', id === activeTool);
        toolHint.textContent = activeTool === 'edge'
          ? (pendingEdgeFrom
            ? `Click target node from "${pendingEdgeFrom}"`
            : activePodId
            ? `Click source → target node (${activePodId})`
            : 'Select a pod first')
          : activeTool === 'deploy'
          ? 'Click ground to place/move starting deploy zone'
          : activeTool === 'spawn'
          ? 'Click ground to add enemy spawn (Pod ID groups units)'
          : activeTool === 'node'
          ? (activePodId
            ? `Click ground to add waypoint for "${activePodId}"`
            : 'Select a pod first to author its graph')
          : activeTool === 'prop'
          ? `Click ground to place encounter prop "${activeArchetype}"`
          : 'Click to inspect; drag zone, spawn, node, or encounter prop';
        overlay.sync(enc, selection, activePodId, pendingEdgeFrom, catalog);
        renderLists();
        renderInspector();
        renderValidation();
        syncStatus();
      };

      const pointerObs = scene.onPointerObservable.add(info => {
        if (info.type === PointerEventTypes.POINTERMOVE) {
          if (activeTool === 'prop') {
            const pt = pickGround(scene.pointerX, scene.pointerY);
            overlay.setGhost(pt ? activeArchetype : undefined, catalog, pt);
            return;
          }
          if (activeTool === 'select' && dragging) {
            const pt = pickGround(
              scene.pointerX,
              scene.pointerY,
              dragging.kind === 'prop' ? dragging.id : undefined,
            );
            if (!pt) return;
            if (dragging.kind === 'zone') {
              const z = enc.zones.find(item => item.id === dragging!.id);
              if (z?.shape.kind === 'box') {
                const hw = (z.shape.max.x - z.shape.min.x) * 0.5;
                const hd = (z.shape.max.z - z.shape.min.z) * 0.5;
                const h = z.shape.max.y - z.shape.min.y;
                z.shape.min = { x: pt.x - hw, y: pt.y - 0.25, z: pt.z - hd };
                z.shape.max = { x: pt.x + hw, y: pt.y - 0.25 + h, z: pt.z + hd };
              } else if (z?.shape.kind === 'cylinder') {
                z.shape.base = { ...pt };
              }
            } else if (dragging.kind === 'spawn') {
              const dragSpawn = dragging;
              const s = findPod(dragSpawn.podId)?.units.find(u => u.id === dragSpawn.id);
              if (s) s.position = { ...pt };
            } else if (dragging.kind === 'node') {
              const g = findPod(dragging.podId)?.waypointGraph;
              if (g && Object.hasOwn(g.nodes, dragging.id)) g.nodes[dragging.id] = { ...pt };
            } else if (dragging.kind === 'prop') {
              const dragProp = dragging;
              const p = enc.props?.find(item => item.id === dragProp.id);
              if (p) {
                p.pos = { ...pt };
                renderer?.getPropNode(p.id)?.position.set(p.pos.x, p.pos.y, p.pos.z);
              }
            }
            dirty = true;
            overlay.sync(enc, selection, activePodId, pendingEdgeFrom, catalog);
          }
          return;
        }

        if (info.type === PointerEventTypes.POINTERUP && info.event.button === 0) {
          if (dragging) {
            if (dragging.kind === 'prop') rebuildMapVisuals();
            dragging = undefined;
            syncAll();
          }
          return;
        }

        if (info.type !== PointerEventTypes.POINTERDOWN || info.event.button !== 0) return;
        const pick = scene.pick(scene.pointerX, scene.pointerY);
        const meta = pick?.pickedMesh?.metadata as {
          encPick?: EncounterSelection;
          propId?: string;
        } | null;
        const encPick = meta?.encPick;

        if (activeTool === 'select') {
          if (encPick) {
            selection = encPick;
            if (encPick.kind !== 'edge') dragging = encPick;
            syncAll();
            return;
          }
          if (meta?.propId && enc.props?.some(p => p.id === meta.propId)) {
            selection = { kind: 'prop', id: meta.propId };
            dragging = { kind: 'prop', id: meta.propId };
            syncAll();
            return;
          }
          selection = undefined;
          syncAll();
          return;
        }

        if (activeTool === 'edge') {
          if (encPick?.kind !== 'node') {
            pendingEdgeFrom = undefined;
            syncAll();
            return;
          }
          if (!pendingEdgeFrom) {
            activePodId = encPick.podId;
            pendingEdgeFrom = encPick.id;
            syncAll();
            return;
          }
          const pod = findPod(encPick.podId);
          if (pod && activePodId === pod.id && pendingEdgeFrom !== encPick.id) {
            const g = ensureGraph(pod);
            const existing = g.edges.find(
              e => e.from === pendingEdgeFrom && e.to === encPick.id,
            );
            if (!existing) {
              g.edges.push({
                from: pendingEdgeFrom,
                to: encPick.id,
                ...(defaultEdgeWeight !== 1 ? { weight: defaultEdgeWeight } : {}),
              });
              dirty = true;
            }
            selection = { kind: 'edge', podId: pod.id, index: g.edges.length - 1 };
          }
          pendingEdgeFrom = undefined;
          syncAll();
          return;
        }

        const pt = pickGround(scene.pointerX, scene.pointerY);
        if (!pt) return;

        if (activeTool === 'prop') {
          if (!activeArchetype) return;
          const id = nextId(`enc-${activeArchetype}-`, allPropIds());
          (enc.props ??= []).push({ id, archetype: activeArchetype, pos: pt });
          dirty = true;
          selection = { kind: 'prop', id };
          rebuildMapVisuals();
          syncAll();
          return;
        }

        if (activeTool === 'deploy') {
          // 'assault' uses a single starting deploy zone.
          const z = {
            id: 'deploy-1',
            kind: 'deploy' as const,
            shape: {
              kind: 'box' as const,
              min: { x: pt.x - 3, y: pt.y - 0.25, z: pt.z - 3 },
              max: { x: pt.x + 3, y: pt.y + 2.25, z: pt.z + 3 },
            },
          };
          enc.zones = [...enc.zones.filter(item => item.kind !== 'deploy'), z];
          dirty = true;
          selection = { kind: 'zone', id: z.id };
          syncAll();
          return;
        }

        if (activeTool === 'spawn') {
          const targetPodId = spawnPodInputVal || nextId('pod-', enc.pods.map(p => p.id));
          let pod = findPod(targetPodId);
          if (!pod) {
            pod = { id: targetPodId, units: [] };
            enc.pods.push(pod);
          }
          const id = nextId('enemy-', allUnitIds());
          const spawn: EncounterSpawn = {
            id,
            name: `Enemy ${id}`,
            position: pt,
            facing: 0,
            ap: 3,
            maxAp: 3,
            moveRate: 4.2,
            appearance: { archetype: 'human-male', outfit: 'base' },
          };
          pod.units.push(spawn);
          dirty = true;
          activePodId = pod.id;
          selection = { kind: 'spawn', podId: pod.id, id };
          syncAll();
          return;
        }

        if (activeTool === 'node') {
          const pod = findPod(activePodId);
          if (!pod) return;
          const g = ensureGraph(pod);
          const id = nextId('w', Object.keys(g.nodes));
          g.nodes[id] = pt;
          dirty = true;
          selection = { kind: 'node', podId: pod.id, id };
          syncAll();
        }
      });

      encSelect.addEventListener('change', () => {
        if (encSelect.value) {
          loadEncounter(encSelect.value).catch(err => console.error(err));
        }
      });
      mapSelect.addEventListener('change', () => {
        if (mapSelect.value) {
          dirty = true;
          loadMap(mapSelect.value).catch(err => console.error(err));
        }
      });
      typeSelect.addEventListener('change', () => {
        enc.encounterType = typeSelect.value as EncounterType;
        dirty = true;
        syncStatus();
      });

      fetchServerMapList().then(list => {
        if (!list) return;
        for (const id of list) addMapOpt(id);
        mapStepper.sync();
      });

      const encList = await fetchServerEncounterList();
      if (encList) {
        serverEncountersAvailable = true;
        for (const id of encList) addEncOpt(id);
        encStepper.sync();
      }

      const initialEncId = encList?.includes('clearing-ambush')
        ? 'clearing-ambush'
        : encList?.[0];

      try {
        if (initialEncId) await loadEncounter(initialEncId);
        else await loadMap(enc.mapId);
      } catch (err) {
        console.error('Failed to load encounter:', err);
        syncAll();
      }

      return {
        async onAssetsRefreshed() {
          await loadMap(enc.mapId);
        },
        dispose() {
          scene.onPointerObservable.remove(pointerObs);
          cameraBinding.dispose();
          overlay.dispose();
          renderer?.dispose();
          resizeObs.disconnect();
          scene.dispose();
          engine.dispose();
          ctx.docStatus.textContent = '';
          ctx.leftPanel.replaceChildren();
          ctx.rightPanel.replaceChildren();
          ctx.stage.replaceChildren();
        },
      };
    },
  };
}
