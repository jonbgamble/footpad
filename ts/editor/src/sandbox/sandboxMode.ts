import { mountClient } from 'client/mountClient';
import { DEFAULT_SANDBOX_MAP } from 'lib/mapLoader';
import { fetchServerMapList } from '../maps/fileIo';
import type { EditorMode } from '../mode';
import { mountWardrobe } from './wardrobe.jig';
import { mountWorldDebug } from './worldDebug.jig';

const MAX_LOG_LINES = 30;

export function createSandboxMode(): EditorMode {
  return {
    id: 'sandbox',
    label: 'Sandbox',
    route: '/',
    mount(ctx) {
      ctx.topbar.hidden = true;
      ctx.leftPanel.hidden = true;
      ctx.rightPanel.hidden = false;
      ctx.bottomPanel.hidden = false;
      ctx.stage.replaceChildren();
      ctx.rightPanel.replaceChildren();
      ctx.bottomPanel.replaceChildren();

      const restoreBtn = document.createElement('button');
      restoreBtn.id = 'sandbox-restore';
      restoreBtn.type = 'button';
      restoreBtn.textContent = 'Dev Frame';
      restoreBtn.hidden = true;
      document.body.append(restoreBtn);

      const setFullView = (full: boolean) => {
        document.body.classList.toggle('sandbox-full', full);
        restoreBtn.hidden = !full;
      };
      restoreBtn.addEventListener('click', () => setFullView(false));

      // 1. Workspace mode switcher + standalone client link
      const modeSec = document.createElement('div');
      modeSec.className = 'section';

      const modeHead = document.createElement('div');
      modeHead.className = 'section-head';

      const modeTitle = document.createElement('span');
      modeTitle.className = 'section-title';
      modeTitle.textContent = 'Workspace';

      const playLink = document.createElement('a');
      playLink.className = 'editor-btn';
      playLink.href = '/play';
      playLink.textContent = 'Pure Client';
      playLink.title = 'Open standalone index.html (/play) without editor chrome';
      modeHead.append(modeTitle, playLink);

      const modeGrid = document.createElement('div');
      modeGrid.className = 'btn-grid';
      for (const m of ctx.modes) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = m.label;
        if (m.id === 'sandbox') btn.className = 'active';
        btn.addEventListener('click', () => ctx.selectMode(m.id));
        modeGrid.append(btn);
      }
      modeSec.append(modeHead, modeGrid);
      ctx.rightPanel.append(modeSec);

      // 2. Mission / map controls
      const missionSec = document.createElement('div');
      missionSec.className = 'section';

      const missionTitle = document.createElement('div');
      missionTitle.className = 'section-title';
      missionTitle.textContent = 'Sandbox Mission';

      const mapField = document.createElement('div');
      mapField.className = 'field';
      const mapLabel = document.createElement('span');
      mapLabel.textContent = 'Map';
      const mapSelect = document.createElement('select');
      const addMapOption = (id: string) => {
        const opt = document.createElement('option');
        opt.value = id;
        opt.textContent = `${id}.json`;
        mapSelect.append(opt);
      };
      addMapOption(DEFAULT_SANDBOX_MAP);
      mapField.append(mapLabel, mapSelect);

      const actionGrid = document.createElement('div');
      actionGrid.className = 'btn-grid';

      const resetBtn = document.createElement('button');
      resetBtn.type = 'button';
      resetBtn.textContent = 'Reset Mission';

      const fullBtn = document.createElement('button');
      fullBtn.type = 'button';
      fullBtn.textContent = 'Full View';
      fullBtn.addEventListener('click', () => setFullView(true));

      actionGrid.append(resetBtn, fullBtn);
      missionSec.append(missionTitle, mapField, actionGrid);
      ctx.rightPanel.append(missionSec);

      // 3. Slots for throwaway wardrobe & world debug widgets
      const wardrobeHost = document.createElement('div');
      const worldDebugHost = document.createElement('div');
      ctx.rightPanel.append(wardrobeHost, worldDebugHost);

      let unmountWorldDebug: (() => void) | undefined;
      const client = mountClient(ctx.stage, {
        onWorldLoaded(world, catalog, map) {
          if (mapSelect.value !== map.id) {
            if (![...mapSelect.options].some(o => o.value === map.id)) addMapOption(map.id);
            mapSelect.value = map.id;
          }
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

      const unmountWardrobe = mountWardrobe(
        wardrobeHost,
        client.player,
        client.planner,
        client.playback,
      );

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
      });

      // 4. Bottom strip: shortcut hint + live shard/HUD event log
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
          unmountWardrobe();
          client.dispose();
          restoreBtn.remove();
          document.body.classList.remove('sandbox-full');
          ctx.stage.replaceChildren();
          ctx.rightPanel.replaceChildren();
          ctx.bottomPanel.replaceChildren();
        },
      };
    },
  };
}
