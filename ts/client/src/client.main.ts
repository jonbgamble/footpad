import { simulateManeuver } from 'lib/maneuver';
import { createTacticalWorld } from 'lib/tacticalWorld';
import type { TacticalWorld } from 'lib/world';
import { initManifest, jsUrl } from './asset';
import { createDevWardrobe } from './dev-wardrobe';
import { mountDevWorldDebug } from './dev-worldDebug'; // THROW-AWAY DEV HARNESS
import { DEFAULT_SANDBOX_MAP, loadMapBundle } from './mapLoader';
import { Planner } from './planner';
import { Playback } from './playback';
import { createWorkerShardLink, Player } from './player';

const canvas = document.getElementById('viewport') as HTMLCanvasElement;
const hudEl = document.getElementById('hud')!;
const phaseEl = document.getElementById('phase')!;
const rosterEl = document.getElementById('roster')!;
const planBarEl = document.getElementById('plan-bar')!;
const planCountEl = document.getElementById('plan-count')!;
const btnReset = document.getElementById('btn-reset') as HTMLButtonElement;
const btnCommit = document.getElementById('btn-commit') as HTMLButtonElement;
const btnClear = document.getElementById('btn-clear') as HTMLButtonElement;

async function boot(): Promise<void> {
  await initManifest();

  const devWardrobe = createDevWardrobe();
  const playback = new Playback(canvas, devWardrobe.actorFactory);
  const link = createWorkerShardLink(jsUrl('client.shard.worker'));
  const player = new Player(link, playback);
  const planner = new Planner(player, playback);
  const unmountWardrobe = devWardrobe.mount(hudEl, player, planner, playback);
  let unmountWorldDebug: (() => void) | undefined;
  let activeWorld: TacticalWorld | undefined;
  let loadedMapId: string | undefined;
  let loadingMapId: string | undefined;

  const ensureMapLoaded = (mapId: string) => {
    if (mapId === loadedMapId || mapId === loadingMapId) return;
    loadingMapId = mapId;
    loadMapBundle(mapId)
      .then(({ map, catalog }) => {
        if (loadingMapId !== mapId) return;
        loadedMapId = mapId;
        loadingMapId = undefined;
        activeWorld = createTacticalWorld(map, catalog);
        playback.loadMap(map, catalog, activeWorld);
        planner.setWorld(activeWorld);
        unmountWorldDebug?.();
        unmountWorldDebug = mountDevWorldDebug(hudEl, player, planner, playback, activeWorld, catalog);
        renderHud();
      })
      .catch((err) => {
        loadingMapId = undefined;
        phaseEl.textContent = 'load error';
        console.error(`Failed to load map "${mapId}":`, err);
      });
  };

  const renderHud = () => {
    const mission = player.snapshot.mission;
    if (mission?.mapId) ensureMapLoaded(mission.mapId);
    phaseEl.textContent = mission?.phase ?? 'booting';

    const sim = mission ? simulateManeuver(mission.units, mission.plan, activeWorld) : undefined;

    rosterEl.replaceChildren();
    for (const unit of mission?.units ?? []) {
      const remAp = sim?.ok ? (sim.remainingAp.get(unit.id) ?? unit.ap) : unit.ap;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = unit.id === planner.selectedUnitId ? 'unit-chip selected' : 'unit-chip';
      const nameSpan = document.createElement('span');
      nameSpan.textContent = unit.name;
      const apSpan = document.createElement('span');
      apSpan.className = 'unit-ap';
      apSpan.textContent = `${remAp}/${unit.maxAp} AP`;
      btn.append(nameSpan, apSpan);
      btn.addEventListener('click', () => planner.selectUnit(unit.id));
      rosterEl.append(btn);
    }

    const queued = mission?.plan.length ?? 0;
    planBarEl.hidden = queued === 0;
    planCountEl.textContent = `${queued} queued`;
    const canCommit = mission?.phase === 'planning' && queued > 0;
    btnCommit.disabled = !canCommit;
    btnClear.disabled = !canCommit;
  };

  player.subscribe(renderHud);
  planner.subscribe(renderHud);

  btnReset.addEventListener('click', () => player.startMission(loadedMapId ?? DEFAULT_SANDBOX_MAP));
  btnCommit.addEventListener('click', () => player.commitPlan());
  btnClear.addEventListener('click', () => player.clearPlan());

  ensureMapLoaded(DEFAULT_SANDBOX_MAP);
  player.startMission(DEFAULT_SANDBOX_MAP);

  window.addEventListener('beforeunload', () => {
    unmountWorldDebug?.();
    unmountWardrobe();
    planner.dispose();
    player.dispose();
  });
}

boot().catch((err) => {
  phaseEl.textContent = 'boot error';
  console.error('Client boot failed:', err);
});
