import '@babylonjs/core/Culling/ray';
import { initManifest, refreshManifest } from 'lib/asset.ts';
import { createEncounterMode } from './encounter/encounterMode.ts';
import { createMapEditorMode } from './map/mapMode.ts';
import type { EditorMode, EditorModeInstance, EditorShellContext } from './mode.ts';
import { createSandboxMode } from './sandbox/sandboxMode.ts';
import { createUnitMode } from './unit/unitMode.ts';

const topbarEl = document.getElementById('topbar')!;
const modeTabsEl = document.getElementById('mode-tabs')!;
const refreshBtnEl = document.getElementById('refresh-assets') as HTMLButtonElement;
const fileActionsEl = document.getElementById('file-actions')!;
const docStatusEl = document.getElementById('doc-status')!;
const leftPanelEl = document.getElementById('sidebar-left')!;
const stageEl = document.getElementById('stage')!;
const rightPanelEl = document.getElementById('sidebar-right')!;
const bottomPanelEl = document.getElementById('panel-bottom')!;

const modes: readonly EditorMode[] = [
  createSandboxMode(),
  createMapEditorMode(),
  createEncounterMode(),
  createUnitMode(),
];
let activeMode: EditorMode | undefined;
let activeInstance: EditorModeInstance | undefined;
let switchSeq = 0;

function modeForLocation(): EditorMode {
  const path = location.pathname === '/editor.html' ? '/editor' : location.pathname;
  return modes.find(mode => mode.route === path) ?? modes[0]!;
}

const shellCtx: EditorShellContext = {
  topbar: topbarEl,
  stage: stageEl,
  leftPanel: leftPanelEl,
  rightPanel: rightPanelEl,
  bottomPanel: bottomPanelEl,
  fileActions: fileActionsEl,
  docStatus: docStatusEl,
  modes,
  selectMode(id) {
    const next = modes.find(m => m.id === id);
    if (next) activateMode(next, true);
  },
};

async function activateMode(mode: EditorMode, pushRoute: boolean): Promise<void> {
  if (activeMode === mode) return;
  if (activeInstance?.canUnmount && !activeInstance.canUnmount()) return;

  const seq = ++switchSeq;
  activeInstance?.dispose();
  activeInstance = undefined;
  activeMode = mode;

  document.body.dataset.mode = mode.id;
  document.title = `Footpad · ${mode.label}`;
  if (pushRoute && location.pathname !== mode.route) {
    history.pushState(null, '', mode.route);
  }
  renderTopbarTabs();

  const mounted = await mode.mount(shellCtx);
  if (seq !== switchSeq) {
    mounted.dispose();
    return;
  }
  activeInstance = mounted;
}

function renderTopbarTabs(): void {
  modeTabsEl.replaceChildren();
  for (const mode of modes) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = mode.label;
    if (mode === activeMode) btn.className = 'active';
    btn.addEventListener('click', () => activateMode(mode, true));
    modeTabsEl.append(btn);
  }
}

window.addEventListener('popstate', () => {
  activateMode(modeForLocation(), false);
});
refreshBtnEl.addEventListener('click', async () => {
  refreshBtnEl.disabled = true;
  try {
    const previousUrls = await refreshManifest();
    await activeInstance?.onAssetsRefreshed?.(previousUrls);
  } catch (err) {
    docStatusEl.textContent = 'Refresh error';
    console.error('Failed to refresh assets:', err);
  } finally {
    refreshBtnEl.disabled = false;
  }
});

initManifest()
  .then(() => activateMode(modeForLocation(), false))
  .catch(err => {
    topbarEl.hidden = false;
    docStatusEl.textContent = 'Boot error';
    console.error('Failed to mount editor workspace:', err);
  });

window.addEventListener('beforeunload', () => {
  activeInstance?.dispose();
});
