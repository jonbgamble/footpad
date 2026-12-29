import { DEV_PROP_CATALOG, DEV_TEST_MAP } from 'lib/dev-map'; // THROW-AWAY DEV MAP
import { createTacticalWorld } from 'lib/tacticalWorld';
import { jsUrl } from './asset';
import { createDevWardrobe } from './dev-wardrobe';
import { mountDevWorldDebug } from './dev-worldDebug'; // THROW-AWAY DEV HARNESS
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

const devWardrobe = createDevWardrobe();
const world = createTacticalWorld(DEV_TEST_MAP, DEV_PROP_CATALOG);
const playback = new Playback(canvas, devWardrobe.actorFactory);
playback.loadMap(DEV_TEST_MAP, DEV_PROP_CATALOG, world);
const link = createWorkerShardLink(jsUrl('client.shard.worker'));
const player = new Player(link, playback);
const planner = new Planner(player, playback, world);
const unmountWardrobe = devWardrobe.mount(hudEl, player, planner, playback);
const unmountWorldDebug = mountDevWorldDebug(hudEl, player, planner, playback, world, DEV_PROP_CATALOG);

const renderHud = () => {
  const mission = player.snapshot.mission;
  phaseEl.textContent = mission?.phase ?? 'booting';

  rosterEl.replaceChildren();
  for (const unit of mission?.units ?? []) {
    const queuedAp = mission!.plan
      .filter((a) => a.unitId === unit.id)
      .reduce((sum, a) => sum + a.apCost, 0);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = unit.id === planner.selectedUnitId ? 'unit-chip selected' : 'unit-chip';
    btn.innerHTML = `<span>${unit.name}</span><span class="unit-ap">${unit.ap - queuedAp}/${unit.maxAp} AP</span>`;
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

btnReset.addEventListener('click', () => player.startMission());
btnCommit.addEventListener('click', () => player.commitPlan());
btnClear.addEventListener('click', () => player.clearPlan());

player.startMission();

window.addEventListener('beforeunload', () => {
  unmountWorldDebug();
  unmountWardrobe();
  planner.dispose();
  player.dispose();
});
