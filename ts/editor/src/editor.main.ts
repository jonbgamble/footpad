import '@babylonjs/core/Culling/ray';
import { initManifest } from 'client/asset';
import { createBoardScene } from 'client/camera';
import { createMapEditorMode, type EditorMode } from './mapMode';

const canvas = document.getElementById('viewport') as HTMLCanvasElement;
const modeTabsEl = document.getElementById('mode-tabs')!;
const fileActionsEl = document.getElementById('file-actions')!;
const docStatusEl = document.getElementById('doc-status')!;
const leftPanelEl = document.getElementById('sidebar-left')!;
const rightPanelEl = document.getElementById('sidebar-right')!;

let getBounds: (() => { min: { x: number; z: number }; max: { x: number; z: number } }) | undefined;
const { engine, scene, camera } = createBoardScene(canvas, {
  getBounds: () => getBounds?.() ?? { min: { x: -20, z: -20 }, max: { x: 20, z: 20 } },
});

const onResize = () => engine.resize();
window.addEventListener('resize', onResize);
engine.runRenderLoop(() => scene.render());

const modes: EditorMode[] = [createMapEditorMode()];
let activeMode: EditorMode | undefined;
let unmountMode: (() => void) | undefined;

async function selectMode(mode: EditorMode): Promise<void> {
  if (activeMode === mode) return;
  unmountMode?.();
  unmountMode = undefined;
  activeMode = mode;
  renderTabs();
  unmountMode = await mode.mount({
    scene,
    canvas,
    camera,
    leftPanel: leftPanelEl,
    rightPanel: rightPanelEl,
    fileActions: fileActionsEl,
    docStatus: docStatusEl,
    setBoundsProvider: (fn) => {
      getBounds = fn;
    },
  });
}

function renderTabs(): void {
  modeTabsEl.replaceChildren();
  for (const mode of modes) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = mode.label;
    if (mode === activeMode) btn.className = 'active';
    btn.addEventListener('click', () => selectMode(mode));
    modeTabsEl.append(btn);
  }
}

initManifest()
  .then(() => selectMode(modes[0]!))
  .catch((err) => {
    docStatusEl.textContent = 'Boot error';
    console.error('Failed to mount editor mode:', err);
  });

window.addEventListener('beforeunload', () => {
  unmountMode?.();
  window.removeEventListener('resize', onResize);
  scene.dispose();
  engine.dispose();
});
