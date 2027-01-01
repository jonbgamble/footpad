import { mountClient } from 'client/mountClient';
import { DEFAULT_SANDBOX_MAP } from 'lib/mapLoader';
import { fetchServerMapList } from '../map/fileIo.ts';
import type { EditorMode } from '../mode.ts';
import { wrapSelectStepper } from '../selectStepper.ts';
import { createSandboxActorFactory } from './appearance.jig.ts';
import { mountWorldDebug } from './worldDebug.jig.ts';

const MAX_LOG_LINES = 30;

export function createSandboxMode(): EditorMode {
  return {
    id: 'sandbox',
    label: 'Sandbox',
    route: '/',
    mount(ctx) {
      ctx.topbar.hidden = false;
      ctx.leftPanel.hidden = true;
      ctx.rightPanel.hidden = false;
      ctx.bottomPanel.hidden = false;
      ctx.stage.replaceChildren();
      ctx.fileActions.replaceChildren();
      ctx.rightPanel.replaceChildren();
      ctx.bottomPanel.replaceChildren();
      ctx.docStatus.className = '';
      ctx.docStatus.textContent = '';

      // Topbar mode controls: encounter/map selector + reset button
      const mapSelect = document.createElement('select');
      mapSelect.setAttribute('aria-label', 'Encounter');
      const mapStepper = wrapSelectStepper(mapSelect);
      const addMapOption = (id: string) => {
        const opt = document.createElement('option');
        opt.value = id;
        opt.textContent = id;
        mapSelect.append(opt);
      };
      addMapOption(DEFAULT_SANDBOX_MAP);
      mapStepper.sync();

      const resetBtn = document.createElement('button');
      resetBtn.type = 'button';
      resetBtn.textContent = 'Reset';

      ctx.fileActions.append(mapStepper.element, resetBtn);

      const worldDebugHost = document.createElement('div');
      ctx.rightPanel.append(worldDebugHost);

      let unmountWorldDebug: (() => void) | undefined;
      const client = mountClient(ctx.stage, {
        actorFactory: createSandboxActorFactory(),
        onWorldLoaded(world, catalog, map) {
          if (mapSelect.value !== map.id) {
            if (![...mapSelect.options].some(o => o.value === map.id)) addMapOption(map.id);
            mapSelect.value = map.id;
            mapStepper.sync();
          }
          ctx.docStatus.textContent = map.id;
          unmountWorldDebug?.();
          unmountWorldDebug = mountWorldDebug(
            worldDebugHost,
            client.player,
            client.planner,
            client.playback,
            world,
            catalog,
          );
        },
      });

      mapSelect.addEventListener('change', () => {
        if (mapSelect.value) client.startMission(mapSelect.value);
      });
      resetBtn.addEventListener('click', () => {
        client.startMission(mapSelect.value || DEFAULT_SANDBOX_MAP);
      });

      fetchServerMapList().then(list => {
        if (!list) return;
        const cur = client.activeMapId ?? mapSelect.value ?? DEFAULT_SANDBOX_MAP;
        mapSelect.replaceChildren();
        for (const id of [...new Set([cur, ...list])].sort()) addMapOption(id);
        mapSelect.value = cur;
        mapStepper.sync();
      });

      // Bottom strip: shortcut hint + live shard/HUD event log
      const hint = document.createElement('div');
      hint.className = 'hint';
      hint.textContent =
        'WASD pan · Q/E rotate · Right-Drag/Wheel orbit & zoom · Tab cycle squad · 1–5 slots · Space execute';

      const logEl = document.createElement('div');
      logEl.className = 'event-log';
      ctx.bottomPanel.append(hint, logEl);

      const appendLog = (source: string, message?: string) => {
        if (!message) return;
        const line = document.createElement('div');
        line.className = 'event-log-line';
        const tag = document.createElement('strong');
        tag.textContent = `[${source}] `;
        line.append(tag, message);
        logEl.append(line);
        while (logEl.children.length > MAX_LOG_LINES) {
          logEl.firstElementChild?.remove();
        }
        logEl.scrollTop = logEl.scrollHeight;
      };

      const unsubPlayer = client.player.subscribe((_snap, event) => appendLog('shard', event));
      const unsubHud = client.hud.subscribe((_state, event) => appendLog('hud', event));

      return {
        dispose() {
          unsubPlayer();
          unsubHud();
          unmountWorldDebug?.();
          client.dispose();
          ctx.docStatus.textContent = '';
          ctx.fileActions.replaceChildren();
          ctx.stage.replaceChildren();
          ctx.rightPanel.replaceChildren();
          ctx.bottomPanel.replaceChildren();
        },
      };
    },
  };
}
