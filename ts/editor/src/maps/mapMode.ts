import { PointerEventTypes } from '@babylonjs/core/Events/pointerEvents';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import type { Scene } from '@babylonjs/core/scene';
import { createBoardScene, isEditableTarget } from 'client/camera';
import { MapRenderer } from 'client/mapRenderer';
import { parseMapDef, parsePropCatalog } from 'lib/map';
import { DEFAULT_SANDBOX_MAP, loadMapBundle } from 'lib/mapLoader';
import type { EditorMode } from '../mode';
import { wrapSelectStepper } from '../selectStepper';
import { fetchServerMapList, pickJsonFile, saveJsonFile, saveMapToServer, serializeMapDef } from './fileIo';
import { MapOverlay } from './mapOverlay';
import { mountLeftPanel, mountRightPanel, type PanelCallbacks, type PanelOptions } from './mapPanels';
import { createBlankMap, MapStore } from './mapStore';
import { type ActiveMapToolId, createPlacePropTool, createSculptTool, createSelectTool, createTestQueryTool,
  type MapTool, type SculptBrushOp, type ToolContext } from './mapTools';

function createCheckerMaterial(scene: Scene): { mat: StandardMaterial; tex: DynamicTexture } {
  const tex = new DynamicTexture(
    'editorChecker',
    { width: 2, height: 2 },
    scene,
    false,
    Texture.NEAREST_SAMPLINGMODE,
  );
  const ctx = tex.getContext();
  ctx.fillStyle = '#3a4046';
  ctx.fillRect(0, 0, 1, 1);
  ctx.fillRect(1, 1, 1, 1);
  ctx.fillStyle = '#2e3439';
  ctx.fillRect(1, 0, 1, 1);
  ctx.fillRect(0, 1, 1, 1);
  tex.update(false);
  tex.wrapU = Texture.WRAP_ADDRESSMODE;
  tex.wrapV = Texture.WRAP_ADDRESSMODE;
  const mat = new StandardMaterial('editorCheckerMat', scene);
  mat.diffuseTexture = tex;
  mat.specularColor = new Color3(0.06, 0.06, 0.06);
  return { mat, tex };
}

export function createMapEditorMode(): EditorMode {
  return {
    id: 'map',
    label: 'Map',
    route: '/editor',
    async mount(ctx) {
      ctx.topbar.hidden = false;
      ctx.leftPanel.hidden = false;
      ctx.rightPanel.hidden = false;
      ctx.bottomPanel.hidden = true;
      ctx.stage.replaceChildren();
      ctx.leftPanel.replaceChildren();
      ctx.rightPanel.replaceChildren();
      ctx.fileActions.replaceChildren();

      const canvas = document.createElement('canvas');
      canvas.className = 'editor-viewport';
      const controlsEl = document.createElement('footer');
      controlsEl.className = 'editor-controls';
      const rotStepEl = document.createElement('span');
      rotStepEl.textContent = '45°';
      controlsEl.innerHTML =
        '<div><strong>Camera:</strong> WASD pan · Q/E rotate · Right-Drag/Wheel orbit, tilt &amp; zoom &nbsp;|&nbsp; <strong>Edit:</strong> Ctrl+S save · Ctrl+Z/Y undo/redo · Del delete</div>';
      const toolHintLine = document.createElement('div');
      toolHintLine.innerHTML =
        '<strong>Select:</strong> Click pick · Drag move · X/Y/Z rotate <span class="rot-step-slot"></span> (Shift: 5°) &nbsp;|&nbsp; <strong>Sculpt:</strong> Drag brush · Shift invert Raise/Lower &nbsp;|&nbsp; <strong>Place/Test:</strong> Click surface';
      toolHintLine.querySelector('.rot-step-slot')!.replaceWith(rotStepEl);
      controlsEl.append(toolHintLine);
      ctx.stage.append(canvas, controlsEl);

      let initial: Awaited<ReturnType<typeof loadMapBundle>>;
      try {
        initial = await loadMapBundle(DEFAULT_SANDBOX_MAP);
      } catch {
        initial = { map: createBlankMap('untitled', 40, 40, 'flat'), catalog: {} };
      }

      const store = new MapStore(initial.map, initial.catalog);
      const { engine, scene, camera } = createBoardScene(canvas, {
        getBounds: () => store.snapshot.map.bounds,
      });
      const resizeObs = new ResizeObserver(() => engine.resize());
      resizeObs.observe(canvas);
      engine.runRenderLoop(() => scene.render());

      const overlay = new MapOverlay(scene);
      let renderer: MapRenderer | undefined;
      let checkerTex: DynamicTexture | undefined;

      const opts: PanelOptions = {
        gridSnap: 0.5,
        checkerSize: 1,
        snapToGround: true,
        // PARKED FOR ENCOUNTER EDITOR: zones & waypoints stay hidden during terrain/prop authoring.
        showZones: false,
        showWaypoints: false,
        showColliders: false,
        activeArchetype: Object.keys(initial.catalog)[0] ?? '',
        sculptOp: 'raise' as SculptBrushOp,
        brushRadius: 4,
        brushStrength: 0.8,
        testStatus: '',
      };

      const tools: Record<ActiveMapToolId, MapTool> = {
        select: createSelectTool(),
        place: createPlacePropTool(),
        sculpt: createSculptTool(),
        test: createTestQueryTool(),
      };
      let activeToolId: ActiveMapToolId = 'select';
      let activeTool: MapTool = tools.select;

      const makeToolCtx = (): ToolContext => ({
        scene,
        canvas,
        camera,
        store,
        overlay,
        getRenderer: () => renderer,
        gridSnap: opts.gridSnap,
        snapToGround: opts.snapToGround,
        activeArchetype: opts.activeArchetype,
        sculptOp: opts.sculptOp,
        brushRadius: opts.brushRadius,
        brushStrength: opts.brushStrength,
        setStatus: text => {
          opts.testStatus = text;
          refreshPanels();
        },
      });

      const setActiveTool = (id: ActiveMapToolId) => {
        if (activeToolId === id) return;
        activeTool.deactivate?.(makeToolCtx());
        activeToolId = id;
        activeTool = tools[id];
        activeTool.activate?.(makeToolCtx());
        refreshPanels();
      };

      const applyChecker = () => {
        if (!checkerTex) return;
        const { terrain } = store.snapshot.map;
        const width = terrain.kind === 'flat' ? terrain.width : (terrain.cols - 1) * terrain.cellSize;
        const depth = terrain.kind === 'flat' ? terrain.depth : (terrain.rows - 1) * terrain.cellSize;
        checkerTex.uScale = width / (opts.checkerSize * 2);
        checkerTex.vScale = depth / (opts.checkerSize * 2);
      };

      const panelCallbacks: PanelCallbacks = {
        getActiveTool: () => activeToolId,
        setActiveTool,
        getOptions: () => opts,
        setOption(key, value) {
          opts[key] = value;
          if (key === 'checkerSize') applyChecker();
          const snap = store.snapshot;
          if (key === 'showColliders' || key === 'showZones' || key === 'showWaypoints') {
            overlay.sync(snap.map, snap.catalog, snap.selection, opts);
          }
          refreshPanels();
        },
      };

      // Topbar file actions & dev-server map switcher
      const mkBtn = (label: string, onClick: () => void) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = label;
        b.addEventListener('click', onClick);
        return b;
      };

      const knownMaps = new Set<string>([initial.map.id]);
      let serverMapsAvailable = false;
      const mapSelect = document.createElement('select');
      mapSelect.title = 'Switch map in www/maps/';
      mapSelect.setAttribute('aria-label', 'Map');
      const mapStepper = wrapSelectStepper(mapSelect);
      mapStepper.element.hidden = true;

      const syncMapSelect = () => {
        if (!serverMapsAvailable) return;
        const currentId = store.snapshot.map.id;
        const sorted = [...new Set([...knownMaps, currentId])].sort();
        const sig = sorted.join('\0');
        if (mapSelect.dataset.sig !== sig) {
          mapSelect.dataset.sig = sig;
          mapSelect.replaceChildren();
          for (const id of sorted) {
            const opt = document.createElement('option');
            opt.value = id;
            opt.textContent = `${id}.json`;
            mapSelect.append(opt);
          }
        }
        if (document.activeElement !== mapSelect) {
          mapSelect.value = currentId;
        }
        mapStepper.sync();
      };

      mapSelect.addEventListener('change', async () => {
        const nextId = mapSelect.value;
        const cur = store.snapshot;
        if (!nextId || nextId === cur.map.id) return;
        if (cur.dirty && !confirm(`Discard unsaved changes to "${cur.map.id}"?`)) {
          mapSelect.value = cur.map.id;
          mapStepper.sync();
          return;
        }
        try {
          const res = await fetch(`/assets/maps/${encodeURIComponent(nextId)}.json`, { cache: 'no-store' });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          store.loadMap(parseMapDef(await res.json()));
        } catch (err) {
          alert(`Failed to load ${nextId}.json: ${err instanceof Error ? err.message : String(err)}`);
          mapSelect.value = store.snapshot.map.id;
          mapStepper.sync();
        }
      });

      fetchServerMapList().then(list => {
        if (!list) return;
        serverMapsAvailable = true;
        for (const id of list) knownMaps.add(id);
        mapStepper.element.hidden = false;
        syncMapSelect();
      });

      const saveCurrentMap = async () => {
        if (
          document.activeElement instanceof HTMLInputElement
          && (ctx.leftPanel.contains(document.activeElement)
            || ctx.rightPanel.contains(document.activeElement))
        ) {
          document.activeElement.dispatchEvent(new Event('change'));
        }
        const snap = store.snapshot;
        if (serverMapsAvailable && (await saveMapToServer(snap.map))) {
          knownMaps.add(snap.map.id);
          store.markSaved();
          syncMapSelect();
          return;
        }
        if (await saveJsonFile(`${snap.map.id}.json`, serializeMapDef(snap.map))) {
          store.markSaved();
        }
      };

      const btnNew = mkBtn('New Flat', () => store.loadMap(createBlankMap('untitled', 60, 60, 'flat')));
      const btnNewHf = mkBtn(
        'New Heightfield',
        () => store.loadMap(createBlankMap('untitled', 60, 60, 'heightfield', 2)),
      );
      const btnSave = mkBtn('Save', () => {
        saveCurrentMap();
      });
      const btnOpen = mkBtn('Import', async () => {
        try {
          const picked = await pickJsonFile();
          if (!picked) return;
          store.loadMap(parseMapDef(picked.data));
        } catch (err) {
          alert(err instanceof Error ? err.message : String(err));
        }
      });
      const btnExport = mkBtn('Export', async () => {
        const snap = store.snapshot;
        if (await saveJsonFile(`${snap.map.id}.json`, serializeMapDef(snap.map))) {
          store.markSaved();
        }
      });
      const btnCatalog = mkBtn('Load Catalog', async () => {
        try {
          const picked = await pickJsonFile();
          if (!picked) return;
          const catalog = parsePropCatalog(picked.data);
          if (!opts.activeArchetype || !catalog[opts.activeArchetype]) {
            opts.activeArchetype = Object.keys(catalog)[0] ?? '';
          }
          store.setCatalog(catalog);
        } catch (err) {
          alert(err instanceof Error ? err.message : String(err));
        }
      });
      const btnUndo = mkBtn('Undo', () => store.undo());
      const btnRedo = mkBtn('Redo', () => store.redo());
      ctx.fileActions.replaceChildren(
        mapStepper.element,
        btnNew,
        btnNewHf,
        btnSave,
        btnOpen,
        btnExport,
        btnCatalog,
        btnUndo,
        btnRedo,
      );

      const leftPanelCtrl = mountLeftPanel(ctx.leftPanel, store, panelCallbacks);
      const rightPanelCtrl = mountRightPanel(ctx.rightPanel, store);

      const refreshTopBar = () => {
        const snap = store.snapshot;
        ctx.docStatus.textContent = `${snap.map.id}${
          snap.dirty ? ' *' : ''
        } · ${snap.map.props.length} props`;
        ctx.docStatus.className = snap.dirty ? 'dirty' : '';
        btnUndo.disabled = !snap.canUndo;
        btnRedo.disabled = !snap.canRedo;
        syncMapSelect();
      };

      const refreshPanels = () => {
        const snap = store.snapshot;
        leftPanelCtrl.sync(snap);
        rightPanelCtrl.sync(snap);
        refreshTopBar();
      };

      // TODO(scalability): Route prop add/remove/transform commits through incremental MapRenderer
      // methods instead of disposing and recreating the full MapRenderer once .glb props land.
      const rebuildVisuals = () => {
        const snap = store.snapshot;
        renderer?.dispose();
        renderer = new MapRenderer(scene, snap.map, snap.catalog);
        const oldMat = renderer.ground.material;
        const next = createCheckerMaterial(scene);
        checkerTex = next.tex;
        renderer.ground.material = next.mat;
        oldMat?.dispose(false, true);
        applyChecker();
        overlay.sync(snap.map, snap.catalog, snap.selection, opts);
      };

      let shiftHeld = false;
      const syncCheatSheet = () => {
        const propSelected = store.snapshot.selection?.kind === 'prop';
        rotStepEl.textContent = shiftHeld && propSelected ? '5°' : '45°';
      };

      const unsub = store.subscribe((snap, change) => {
        if (change === 'full') {
          overlay.setBrushRing();
          if (activeToolId === 'sculpt') {
            opts.testStatus = snap.map.terrain.kind === 'flat'
              ? 'Map is flat — convert to heightfield in the panel to sculpt'
              : '';
          } else if (activeToolId === 'test') {
            activeTool.deactivate?.(makeToolCtx());
            activeTool.activate?.(makeToolCtx());
          }
          rebuildVisuals();
        } else {
          overlay.sync(snap.map, snap.catalog, snap.selection, opts, change);
        }

        if (change === 'gesture') {
          rightPanelCtrl.sync(snap);
          refreshTopBar();
        } else {
          refreshPanels();
        }
        syncCheatSheet();
      });

      const pointerObs = scene.onPointerObservable.add(info => {
        const tctx = makeToolCtx();
        if (info.type === PointerEventTypes.POINTERDOWN && info.event.button === 0) {
          activeTool.onPointerDown?.(tctx, scene.pointerX, scene.pointerY, info.event.shiftKey);
        } else if (info.type === PointerEventTypes.POINTERMOVE) {
          activeTool.onPointerMove?.(tctx, scene.pointerX, scene.pointerY, info.event.shiftKey);
        } else if (info.type === PointerEventTypes.POINTERUP && info.event.button === 0) {
          activeTool.onPointerUp?.(tctx);
        }
      });

      const abort = new AbortController();
      const setShift = (next: boolean) => {
        if (shiftHeld === next) return;
        shiftHeld = next;
        syncCheatSheet();
      };
      window.addEventListener(
        'pointerup',
        ev => {
          if (ev.button === 0) activeTool.onPointerUp?.(makeToolCtx());
        },
        { signal: abort.signal },
      );
      window.addEventListener('keyup', ev => setShift(ev.shiftKey), { signal: abort.signal });
      window.addEventListener(
        'blur',
        () => {
          setShift(false);
          activeTool.onPointerUp?.(makeToolCtx());
        },
        { signal: abort.signal },
      );
      window.addEventListener(
        'keydown',
        ev => {
          setShift(ev.shiftKey);
          if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && ev.code === 'KeyS') {
            ev.preventDefault();
            saveCurrentMap();
            return;
          }
          if (isEditableTarget(ev.target)) return;
          if ((ev.ctrlKey || ev.metaKey) && ev.code === 'KeyZ') {
            ev.preventDefault();
            activeTool.onPointerUp?.(makeToolCtx());
            if (ev.shiftKey) store.redo();
            else store.undo();
          } else if ((ev.ctrlKey || ev.metaKey) && ev.code === 'KeyY') {
            ev.preventDefault();
            activeTool.onPointerUp?.(makeToolCtx());
            store.redo();
          } else if (ev.code === 'Delete' || ev.code === 'Backspace') {
            activeTool.onPointerUp?.(makeToolCtx());
            if (store.deleteSelection()) ev.preventDefault();
          } else if (
            !ev.ctrlKey
            && !ev.metaKey
            && !ev.altKey
            && (ev.code === 'KeyX' || ev.code === 'KeyY' || ev.code === 'KeyZ')
          ) {
            const sel = store.snapshot.selection;
            if (sel?.kind !== 'prop') return;
            ev.preventDefault();
            const axis: 'rotX' | 'rotY' | 'rotZ' = ev.code === 'KeyX'
              ? 'rotX'
              : ev.code === 'KeyY'
              ? 'rotY'
              : 'rotZ';
            const stepDeg = ev.shiftKey ? 5 : 45;
            store.commit(d => {
              const p = d.props.find(x => x.id === sel.id);
              if (!p) return;
              const curDeg = Math.round(((p[axis] ?? 0) * 180) / Math.PI);
              const nextDeg = (curDeg + stepDeg) % 360;
              p[axis] = nextDeg === 0 ? undefined : Number(((nextDeg * Math.PI) / 180).toFixed(6));
            });
          }
        },
        { signal: abort.signal },
      );

      activeTool.activate?.(makeToolCtx());

      return {
        canUnmount: () =>
          !store.snapshot.dirty
          || confirm(`Discard unsaved changes to "${store.snapshot.map.id}"?`),
        dispose() {
          abort.abort();
          scene.onPointerObservable.remove(pointerObs);
          activeTool.deactivate?.(makeToolCtx());
          unsub();
          overlay.dispose();
          renderer?.dispose();
          resizeObs.disconnect();
          scene.dispose();
          engine.dispose();
          ctx.docStatus.textContent = '';
          ctx.docStatus.className = '';
          ctx.fileActions.replaceChildren();
          ctx.leftPanel.replaceChildren();
          ctx.rightPanel.replaceChildren();
          ctx.stage.replaceChildren();
        },
      };
    },
  };
}
