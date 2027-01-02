import { mountClient } from 'client/mountClient.ts';
const DEFAULT_SANDBOX_ENCOUNTER = 'clearing-ambush';
import { fetchServerEncounterList } from '../fileIo.ts';
import type { EditorMode } from '../mode.ts';
import { wrapSelectStepper } from '../selectStepper.ts';
import { createSandboxActorFactory } from './sandboxAppearance.ts';
import { mountWorldDebug } from './worldDebug.ts';

const MAX_LOG_LINES = 30;

export function createSandboxMode(): EditorMode {
  return {
    id: 'sandbox',
    label: 'Sandbox',
    route: '/',
    mount(ctx) {
      ctx.topbar.hidden = false;
      ctx.leftPanel.hidden = false;
      ctx.rightPanel.hidden = false;
      ctx.bottomPanel.hidden = false;
      ctx.stage.replaceChildren();
      ctx.leftPanel.replaceChildren();
      ctx.rightPanel.replaceChildren();
      ctx.bottomPanel.replaceChildren();
      ctx.docStatus.className = '';
      ctx.docStatus.textContent = '';

      // Topbar mode controls: encounter selector + reset button
      const encSelect = document.createElement('select');
      encSelect.setAttribute('aria-label', 'Encounter');
      const encStepper = wrapSelectStepper(encSelect);
      const addEncOption = (id: string) => {
        const opt = document.createElement('option');
        opt.value = id;
        opt.textContent = id;
        encSelect.append(opt);
      };
      addEncOption(DEFAULT_SANDBOX_ENCOUNTER);
      encStepper.sync();

      const resetBtn = document.createElement('button');
      resetBtn.type = 'button';
      resetBtn.textContent = 'Reset';

      const actionsSec = document.createElement('div');
      actionsSec.className = 'section';
      actionsSec.innerHTML = '<div class="section-title">Encounter</div><div id="sandbox-actions"></div>';
      const sandboxActions = actionsSec.querySelector<HTMLElement>('#sandbox-actions')!;
      sandboxActions.className = 'btn-grid';
      sandboxActions.append(encStepper.element, resetBtn);
      ctx.leftPanel.append(actionsSec);

      const worldDebugHost = document.createElement('div');
      ctx.rightPanel.append(worldDebugHost);

      let unmountWorldDebug: (() => void) | undefined;
      const client = mountClient(ctx.stage, {
        actorFactory: createSandboxActorFactory(),
        onWorldLoaded(world, catalog, map, encounterId) {
          if (encSelect.value !== encounterId) {
            if (![...encSelect.options].some(o => o.value === encounterId)) addEncOption(encounterId);
            encSelect.value = encounterId;
            encStepper.sync();
          }
          ctx.docStatus.textContent = `${encounterId} (${map.id})`;
          unmountWorldDebug?.();
          unmountWorldDebug = mountWorldDebug(
            worldDebugHost,
            client.player,
            client.planner,
            client.playback,
            world,
            catalog,
            client.visionOverlay,
          );
        },
      });

      encSelect.addEventListener('change', () => {
        if (encSelect.value) client.startEncounter(encSelect.value);
      });
      resetBtn.addEventListener('click', () => {
        client.startEncounter(encSelect.value || DEFAULT_SANDBOX_ENCOUNTER);
      });

      fetchServerEncounterList().then(list => {
        if (!list) return;
        const cur = client.activeEncounterId ?? encSelect.value ?? DEFAULT_SANDBOX_ENCOUNTER;
        encSelect.replaceChildren();
        for (const id of [...new Set([cur, ...list])].sort()) addEncOption(id);
        encSelect.value = cur;
        encStepper.sync();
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
          ctx.leftPanel.replaceChildren();
          ctx.stage.replaceChildren();
          ctx.rightPanel.replaceChildren();
          ctx.bottomPanel.replaceChildren();
        },
      };
    },
  };
}
