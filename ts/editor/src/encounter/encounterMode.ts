import { PointerEventTypes } from '@babylonjs/core/Events/pointerEvents';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh';
import { createBoardScene } from 'client/camera';
import { MapRenderer } from 'client/mapRenderer';
import type { EncounterDef, EncounterPod, EncounterSpawn, MissionType, WaypointGraph } from 'lib/encounter';
import { DEFAULT_SANDBOX_MAP, loadMapBundle } from 'lib/mapLoader';
import type { Vec3 } from 'lib/math';
import { createTacticalWorld } from 'lib/tacticalWorld';
import type { TacticalWorld } from 'lib/world';
import { bindEditorCamera } from '../cameraStore.ts';
import { fetchServerMapList, pickJsonFile, saveJsonFile } from '../map/fileIo.ts';
import type { EditorMode } from '../mode.ts';
import { wrapSelectStepper } from '../selectStepper.ts';
import { EncounterOverlay, type EncounterSelection } from './encounterOverlay.ts';

type EncounterTool = 'select' | 'deploy' | 'spawn' | 'node' | 'edge';

const MISSION_TYPES: readonly MissionType[] = ['assault'];

function createBlankEncounter(mapId: string): EncounterDef {
  return {
    id: `enc-${mapId}`,
    mapId,
    missionType: 'assault',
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
      ctx.fileActions.replaceChildren();
      ctx.leftPanel.replaceChildren();
      ctx.rightPanel.replaceChildren();
      ctx.docStatus.className = '';

      const canvas = document.createElement('canvas');
      canvas.className = 'editor-viewport';
      ctx.stage.append(canvas);

      let enc: EncounterDef = createBlankEncounter(DEFAULT_SANDBOX_MAP);
      let activeTool: EncounterTool = 'select';
      let selection: EncounterSelection;
      let activePodId: string | undefined;
      let pendingEdgeFrom: string | undefined;
      let spawnPodInputVal = '';
      let defaultEdgeWeight = 1;
      let world: TacticalWorld | undefined;
      let renderer: MapRenderer | undefined;

      const findPod = (id: string | undefined): EncounterPod | undefined =>
        id ? enc.pods.find(p => p.id === id) : undefined;
      const allUnitIds = () => enc.pods.flatMap(p => p.units.map(u => u.id));
      const ensureGraph = (
        pod: EncounterPod,
      ): WaypointGraph => (pod.waypointGraph ??= { nodes: {}, edges: [] });

      // Topbar controls: map selector, mission type selector, import/export/new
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
      typeSelect.setAttribute('aria-label', 'Mission type');
      for (const t of MISSION_TYPES) typeSelect.add(new Option(t, t));
      typeSelect.value = enc.missionType;

      const mkBtn = (label: string, onClick: () => void) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = label;
        b.addEventListener('click', onClick);
        return b;
      };

      const btnNew = mkBtn('New', () => {
        enc = createBlankEncounter(mapSelect.value || DEFAULT_SANDBOX_MAP);
        selection = undefined;
        activePodId = undefined;
        pendingEdgeFrom = undefined;
        syncAll();
      });
      const btnImport = mkBtn('Import', async () => {
        try {
          const picked = await pickJsonFile();
          if (!picked) return;
          const loaded = picked.data as EncounterDef;
          if (!loaded?.id || !loaded.mapId) throw new Error('Invalid EncounterDef JSON');
          enc = {
            ...loaded,
            missionType: loaded.missionType ?? 'assault',
            zones: Array.isArray(loaded.zones) ? loaded.zones : [],
            pods: Array.isArray(loaded.pods) ? loaded.pods : [],
            objectives: Array.isArray(loaded.objectives)
              ? loaded.objectives
              : [{ id: 'obj-clear', kind: 'defeat' }],
          };
          addMapOpt(enc.mapId);
          mapSelect.value = enc.mapId;
          mapStepper.sync();
          typeSelect.value = enc.missionType;
          selection = undefined;
          activePodId = enc.pods[0]?.id;
          pendingEdgeFrom = undefined;
          await loadMap(enc.mapId);
        } catch (err) {
          alert(err instanceof Error ? err.message : String(err));
        }
      });
      const btnExport = mkBtn('Export', () => {
        saveJsonFile(`${enc.id}.json`, enc);
      });

      ctx.fileActions.append(mapStepper.element, typeSelect, btnNew, btnImport, btnExport);

      const { engine, scene, camera } = createBoardScene(canvas, {
        getBounds: () => world?.map.bounds ?? { min: { x: -20, z: -20 }, max: { x: 20, z: 20 } },
      });
      const cameraBinding = bindEditorCamera(camera);
      const resizeObs = new ResizeObserver(() => engine.resize());
      resizeObs.observe(canvas);
      engine.runRenderLoop(() => scene.render());
      const overlay = new EncounterOverlay(scene);

      const loadMap = async (mapId: string) => {
        const bundle = await loadMapBundle(mapId);
        renderer?.dispose();
        world = createTacticalWorld(bundle.map, bundle.catalog);
        renderer = new MapRenderer(scene, bundle.map, bundle.catalog);
        enc.mapId = bundle.map.id;
        cameraBinding.activate(`encounter:${enc.id}`, bundle.map.bounds, {
          alpha: -Math.PI / 2,
          beta: Math.PI / 3,
        });
        syncAll();
      };

      const pickGround = (x: number, y: number): Vec3 | undefined => {
        if (!renderer) return undefined;
        const pick = scene.pick(x, y, (m: AbstractMesh) => renderer!.isWalkable(m));
        if (!pick?.hit || !pick.pickedPoint) return undefined;
        return {
          x: Math.round(pick.pickedPoint.x * 4) / 4,
          y: Math.round(pick.pickedPoint.y * 100) / 100,
          z: Math.round(pick.pickedPoint.z * 4) / 4,
        };
      };

      // Left panel: tools + graph/spawn list
      const toolSec = document.createElement('div');
      toolSec.className = 'section';
      const toolTitle = document.createElement('div');
      toolTitle.className = 'section-title';
      toolTitle.textContent = 'Tools';
      const toolGrid = document.createElement('div');
      toolGrid.className = 'btn-grid btn-group';
      const toolDefs: Array<[EncounterTool, string]> = [
        ['select', 'Select'],
        ['deploy', 'Deploy Zone'],
        ['spawn', 'Enemy Spawn'],
        ['node', 'Waypoint'],
        ['edge', 'Edge'],
      ];
      const toolBtns = new Map<EncounterTool, HTMLButtonElement>();
      for (const [id, label] of toolDefs) {
        const btn = mkBtn(label, () => {
          activeTool = id;
          pendingEdgeFrom = undefined;
          syncAll();
        });
        toolBtns.set(id, btn);
        toolGrid.append(btn);
      }
      const toolHint = document.createElement('div');
      toolHint.className = 'hint';
      toolSec.append(toolTitle, toolGrid, toolHint);

      const listsEl = document.createElement('div');
      ctx.leftPanel.append(toolSec, listsEl);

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
        ctx.docStatus.textContent = `${enc.id} · ${enc.missionType} · ${enc.pods.length} pods${podTag}`;
      };

      const renderLists = () => {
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
            syncAll();
          });
          wf.append(wl, wi);
          inspectorEl.append(
            wf,
            mkBtn('Delete Edge', () => {
              findPod(podId)?.waypointGraph?.edges.splice(idx, 1);
              selection = undefined;
              syncAll();
            }),
          );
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
          : 'Click zone, spawn, or waypoint node to inspect';
        overlay.sync(enc, selection, activePodId, pendingEdgeFrom);
        renderLists();
        renderInspector();
        syncStatus();
      };

      const pointerObs = scene.onPointerObservable.add(info => {
        if (info.type !== PointerEventTypes.POINTERDOWN || info.event.button !== 0) return;
        const pick = scene.pick(scene.pointerX, scene.pointerY);
        const encPick = (pick?.pickedMesh?.metadata as { encPick?: EncounterSelection } | null)?.encPick;

        if (activeTool === 'select') {
          selection = encPick;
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
            }
            selection = { kind: 'edge', podId: pod.id, index: g.edges.length - 1 };
          }
          pendingEdgeFrom = undefined;
          syncAll();
          return;
        }

        const pt = pickGround(scene.pointerX, scene.pointerY);
        if (!pt) return;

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
          const id = nextId('e', allUnitIds());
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
          selection = { kind: 'node', podId: pod.id, id };
          syncAll();
        }
      });

      mapSelect.addEventListener('change', () => {
        if (mapSelect.value) loadMap(mapSelect.value).catch(err => console.error(err));
      });
      typeSelect.addEventListener('change', () => {
        enc.missionType = typeSelect.value as MissionType;
        syncStatus();
      });

      fetchServerMapList().then(list => {
        if (!list) return;
        for (const id of list) addMapOpt(id);
        mapStepper.sync();
      });

      try {
        await loadMap(enc.mapId);
      } catch (err) {
        console.error('Failed to load encounter map:', err);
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
          ctx.fileActions.replaceChildren();
          ctx.leftPanel.replaceChildren();
          ctx.rightPanel.replaceChildren();
          ctx.stage.replaceChildren();
        },
      };
    },
  };
}
