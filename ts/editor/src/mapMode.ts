import type { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera';
import { PointerEventTypes } from '@babylonjs/core/Events/pointerEvents';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import type { Scene } from '@babylonjs/core/scene';
import { isEditableTarget } from 'client/camera';
import { DEFAULT_SANDBOX_MAP, loadMapBundle } from 'client/mapLoader';
import { MapRenderer } from 'client/mapRenderer';
import { parseMapDef, parsePropCatalog, type ZoneKind } from 'lib/map';
import { pickJsonFile, saveJsonFile, serializeMapDef } from './fileIo';
import { MapOverlay } from './mapOverlay';
import { renderLeftPanel, renderRightPanel, type PanelCallbacks } from './mapPanels';
import { createBlankMap, MapStore } from './mapStore';
import {
  createPlacePropTool,
  createSculptTool,
  createSelectTool,
  createTestQueryTool,
  createWaypointTool,
  createZoneTool,
  type MapTool,
  type MapToolId,
  type SculptBrushOp,
  type ToolContext,
} from './mapTools';

export interface EditorModeContext {
  readonly scene: Scene;
  readonly canvas: HTMLCanvasElement;
  readonly camera: ArcRotateCamera;
  readonly leftPanel: HTMLElement;
  readonly rightPanel: HTMLElement;
  readonly fileActions: HTMLElement;
  readonly docStatus: HTMLElement;
  setBoundsProvider(fn: (() => { min: { x: number; z: number }; max: { x: number; z: number } }) | undefined): void;
}

function createCheckerMaterial(scene: Scene): { mat: StandardMaterial; tex: DynamicTexture } {
  const tex = new DynamicTexture('editorChecker', { width: 2, height: 2 }, scene, false, Texture.NEAREST_SAMPLINGMODE);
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

export interface EditorMode {
  readonly id: string;
  readonly label: string;
  mount(ctx: EditorModeContext): Promise<() => void>;
}

export function createMapEditorMode(): EditorMode {
  return {
    id: 'map',
    label: 'Map',
    async mount(ctx) {
      let initial: Awaited<ReturnType<typeof loadMapBundle>>;
      try {
        initial = await loadMapBundle(DEFAULT_SANDBOX_MAP);
      } catch {
        initial = { map: createBlankMap('untitled', 40, 40, 'flat'), catalog: {} };
      }

      const store = new MapStore(initial.map, initial.catalog);
      const overlay = new MapOverlay(ctx.scene);
      let renderer: MapRenderer | undefined;
      let checkerTex: DynamicTexture | undefined;

      ctx.setBoundsProvider(() => store.snapshot.map.bounds);

      const opts = {
        gridSnap: 0.5,
        checkerSize: 1,
        snapToGround: true,
        showZones: true,
        showWaypoints: true,
        showColliders: false,
        activeArchetype: Object.keys(initial.catalog)[0] ?? '',
        activeZoneKind: 'deploy' as ZoneKind,
        activeZoneShape: 'box' as 'box' | 'cylinder',
        activeWaypointGroup: 'patrol-1',
        sculptOp: 'raise' as SculptBrushOp,
        brushRadius: 4,
        brushStrength: 0.8,
        testStatus: '',
      };

      const tools: Record<MapToolId, MapTool> = {
        select: createSelectTool(),
        place: createPlacePropTool(),
        sculpt: createSculptTool(),
        zone: createZoneTool(),
        waypoint: createWaypointTool(),
        test: createTestQueryTool(),
      };
      let activeTool: MapTool = tools.select;

      const makeToolCtx = (): ToolContext => ({
        scene: ctx.scene,
        canvas: ctx.canvas,
        camera: ctx.camera,
        store,
        overlay,
        getRenderer: () => renderer,
        gridSnap: opts.gridSnap,
        snapToGround: opts.snapToGround,
        activeArchetype: opts.activeArchetype,
        activeZoneKind: opts.activeZoneKind,
        activeZoneShape: opts.activeZoneShape,
        activeWaypointGroup: opts.activeWaypointGroup,
        sculptOp: opts.sculptOp,
        brushRadius: opts.brushRadius,
        brushStrength: opts.brushStrength,
        setStatus: (text) => {
          opts.testStatus = text;
          refreshPanels();
        },
      });

      const setActiveTool = (id: MapToolId) => {
        if (activeTool.id === id) return;
        activeTool.deactivate?.(makeToolCtx());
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
        getActiveTool: () => activeTool.id,
        setActiveTool,
        getOptions: () => opts,
        setOption(key, value) {
          opts[key] = value;
          if (key === 'checkerSize') applyChecker();
          const snap = store.snapshot;
          overlay.sync(snap.map, snap.catalog, snap.selection, opts);
          refreshPanels();
        },
      };

      const refreshTopBar = () => {
        const snap = store.snapshot;
        ctx.docStatus.textContent = `${snap.map.id}${snap.dirty ? ' *' : ''} · ${snap.map.props.length} props`;
        ctx.docStatus.className = snap.dirty ? 'dirty' : '';
        btnUndo.disabled = !snap.canUndo;
        btnRedo.disabled = !snap.canRedo;
      };

      const refreshPanels = () => {
        const snap = store.snapshot;
        renderLeftPanel(ctx.leftPanel, store, snap, panelCallbacks);
        renderRightPanel(ctx.rightPanel, store, snap);
        refreshTopBar();
      };

      const rebuildVisuals = () => {
        const snap = store.snapshot;
        renderer?.dispose();
        renderer = new MapRenderer(ctx.scene, snap.map, snap.catalog);
        const oldMat = renderer.ground.material;
        const next = createCheckerMaterial(ctx.scene);
        checkerTex = next.tex;
        renderer.ground.material = next.mat;
        oldMat?.dispose(false, true);
        applyChecker();
        overlay.sync(snap.map, snap.catalog, snap.selection, opts);
      };

      // Topbar file actions
      const mkBtn = (label: string, onClick: () => void) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = label;
        b.addEventListener('click', onClick);
        return b;
      };

      const btnNew = mkBtn('New Flat', () => store.loadMap(createBlankMap('untitled', 60, 60, 'flat')));
      const btnNewHf = mkBtn('New Heightfield', () =>
        store.loadMap(createBlankMap('untitled', 60, 60, 'heightfield', 2)),
      );
      const btnOpen = mkBtn('Open Map', async () => {
        try {
          const picked = await pickJsonFile();
          if (!picked) return;
          store.loadMap(parseMapDef(picked.data));
        } catch (err) {
          alert(err instanceof Error ? err.message : String(err));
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
      const btnSave = mkBtn('Save Map', async () => {
        const snap = store.snapshot;
        if (await saveJsonFile(`${snap.map.id}.json`, serializeMapDef(snap.map))) {
          store.markSaved();
        }
      });
      const btnUndo = mkBtn('Undo', () => store.undo());
      const btnRedo = mkBtn('Redo', () => store.redo());
      ctx.fileActions.replaceChildren(btnNew, btnNewHf, btnOpen, btnCatalog, btnSave, btnUndo, btnRedo);

      const rotStepEl = document.getElementById('cheat-rot-step');
      let shiftHeld = false;
      const syncCheatSheet = () => {
        if (!rotStepEl) return;
        const propSelected = store.snapshot.selection?.kind === 'prop';
        rotStepEl.textContent = shiftHeld && propSelected ? '5°' : '45°';
      };

      const unsub = store.subscribe((snap, change) => {
        if (change === 'full') {
          overlay.setBrushRing();
          if (activeTool.id === 'sculpt') {
            opts.testStatus =
              snap.map.terrain.kind === 'flat'
                ? 'Map is flat — convert to heightfield in the panel to sculpt'
                : '';
          } else if (activeTool.id === 'test') {
            activeTool.deactivate?.(makeToolCtx());
            activeTool.activate?.(makeToolCtx());
          }
          rebuildVisuals();
        } else {
          overlay.sync(snap.map, snap.catalog, snap.selection, opts, change);
        }

        if (change === 'gesture') refreshTopBar();
        else refreshPanels();
        syncCheatSheet();
      });

      const pointerObs = ctx.scene.onPointerObservable.add((info) => {
        const tctx = makeToolCtx();
        if (info.type === PointerEventTypes.POINTERDOWN && info.event.button === 0) {
          activeTool.onPointerDown?.(tctx, ctx.scene.pointerX, ctx.scene.pointerY, info.event.shiftKey);
        } else if (info.type === PointerEventTypes.POINTERMOVE) {
          activeTool.onPointerMove?.(tctx, ctx.scene.pointerX, ctx.scene.pointerY, info.event.shiftKey);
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
      window.addEventListener('pointerup', (ev) => {
        if (ev.button === 0) activeTool.onPointerUp?.(makeToolCtx());
      }, { signal: abort.signal });
      window.addEventListener('keyup', (ev) => setShift(ev.shiftKey), { signal: abort.signal });
      window.addEventListener('blur', () => {
        setShift(false);
        activeTool.onPointerUp?.(makeToolCtx());
      }, { signal: abort.signal });
      window.addEventListener(
        'keydown',
        (ev) => {
          setShift(ev.shiftKey);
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
            !ev.ctrlKey &&
            !ev.metaKey &&
            !ev.altKey &&
            (ev.code === 'KeyX' || ev.code === 'KeyY' || ev.code === 'KeyZ')
          ) {
            const sel = store.snapshot.selection;
            if (sel?.kind !== 'prop') return;
            ev.preventDefault();
            const axis: 'rotX' | 'rotY' | 'rotZ' =
              ev.code === 'KeyX' ? 'rotX' : ev.code === 'KeyY' ? 'rotY' : 'rotZ';
            const stepDeg = ev.shiftKey ? 5 : 45;
            store.commit((d) => {
              const p = d.props.find((x) => x.id === sel.id);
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

      return () => {
        abort.abort();
        ctx.scene.onPointerObservable.remove(pointerObs);
        activeTool.deactivate?.(makeToolCtx());
        unsub();
        overlay.dispose();
        renderer?.dispose();
        ctx.fileActions.replaceChildren();
        ctx.leftPanel.replaceChildren();
        ctx.rightPanel.replaceChildren();
      };
    },
  };
}
