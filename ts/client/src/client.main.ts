import { ATTACK_ABILITY_ID, getAbilityDef, isInAbilityRange } from 'lib/ability';
import { ENV_OWNER_ID } from 'lib/gameJunk';
import { simulateManeuver } from 'lib/maneuver';
import { dist3 } from 'lib/math';
import { createTacticalWorld } from 'lib/tacticalWorld';
import type { TacticalWorld } from 'lib/world';
import { initManifest, jsUrl } from './asset';
// Dev harness currently provides the temporary human-f/human-m actorFactory.
import { createDevWardrobe } from './dev-wardrobe';
import { DEFAULT_SANDBOX_MAP, loadMapBundle } from './mapLoader';
import { Planner } from './planner';
import { Playback } from './playback';
import { createWorkerShardLink, Player } from './player';

const canvas = document.getElementById('viewport') as HTMLCanvasElement;
const turnBannerEl = document.getElementById('turn-banner')!;
const apReadoutEl = document.getElementById('ap-readout')!;
const btnReset = document.getElementById('btn-reset') as HTMLButtonElement;
const btnConfirm = document.getElementById('btn-confirm') as HTMLButtonElement;
const btnAttack = document.getElementById('btn-attack') as HTMLButtonElement;
const btnEndTurn = document.getElementById('btn-end-turn') as HTMLButtonElement;

async function boot(): Promise<void> {
  await initManifest();

  const devWardrobe = createDevWardrobe();
  const playback = new Playback(canvas, devWardrobe.actorFactory);
  const link = createWorkerShardLink(jsUrl('client.shard.worker'));
  const player = new Player(link, playback);
  const planner = new Planner(player, playback);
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
        renderHud();
      })
      .catch(err => {
        loadingMapId = undefined;
        turnBannerEl.textContent = 'load error';
        console.error(`Failed to load map "${mapId}":`, err);
      });
  };

  const getAttackTarget = () => {
    const mission = player.snapshot.mission;
    if (!mission) return undefined;
    const unit = mission.units.find(u => u.id === planner.selectedUnitId && u.ownerId !== ENV_OWNER_ID);
    if (!unit) return undefined;
    let best: (typeof mission.units)[number] | undefined;
    let bestDist = Infinity;
    for (const candidate of mission.units) {
      if (candidate.ownerId !== ENV_OWNER_ID) continue;
      if (!isInAbilityRange(ATTACK_ABILITY_ID, unit.position, candidate.position)) continue;
      const d = dist3(unit.position, candidate.position);
      if (d < bestDist) {
        best = candidate;
        bestDist = d;
      }
    }
    return best ? { unit, target: best } : undefined;
  };

  const renderHud = () => {
    const mission = player.snapshot.mission;
    if (mission?.mapId) ensureMapLoaded(mission.mapId);

    const isEnvTurn = mission?.turn === 'env';
    turnBannerEl.textContent = mission ? (isEnvTurn ? 'Environment Turn' : 'Player Turn') : 'Loading...';
    turnBannerEl.className = isEnvTurn ? 'env' : '';

    const canPlan = Boolean(mission && mission.phase === 'planning' && mission.turn === 'player');
    const unit = mission?.units.find(u => u.id === planner.selectedUnitId && u.ownerId !== ENV_OWNER_ID);
    const hasPlan = Boolean(mission && mission.plan.length > 0);
    const sim = mission && hasPlan ? simulateManeuver(mission.units, mission.plan, activeWorld) : undefined;

    if (unit) {
      const remAp = sim?.ok ? (sim.remainingAp.get(unit.id) ?? unit.ap) : unit.ap;
      apReadoutEl.textContent = hasPlan && remAp !== unit.ap
        ? `${unit.ap}→${remAp}/${unit.maxAp} AP`
        : `${unit.ap}/${unit.maxAp} AP`;
    } else {
      apReadoutEl.textContent = '';
    }

    btnConfirm.disabled = !canPlan || !hasPlan;
    const attackPair = getAttackTarget();
    const attackCost = getAbilityDef(ATTACK_ABILITY_ID).apCost;
    btnAttack.disabled = !canPlan || !attackPair || attackPair.unit.ap < attackCost;
    btnEndTurn.disabled = !canPlan;
  };

  const onKeyDown = (ev: KeyboardEvent) => {
    if (ev.code !== 'Space' || ev.repeat) return;
    const target = ev.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
      return;
    }
    const mission = player.snapshot.mission;
    if (mission && mission.phase === 'planning' && mission.turn === 'player' && mission.plan.length > 0) {
      ev.preventDefault();
      player.commitPlan();
    }
  };

  player.subscribe(renderHud);
  planner.subscribe(renderHud);
  window.addEventListener('keydown', onKeyDown);

  btnReset.addEventListener('click', () => player.startMission(loadedMapId ?? DEFAULT_SANDBOX_MAP));
  btnConfirm.addEventListener('click', () => player.commitPlan());
  btnAttack.addEventListener('click', () => {
    const pair = getAttackTarget();
    if (!pair || pair.unit.ap < getAbilityDef(ATTACK_ABILITY_ID).apCost) return;
    player.setPlan(
      [{ unitId: pair.unit.id, kind: 'ability', abilityId: ATTACK_ABILITY_ID, targetUnitId: pair.target.id }],
      true,
    );
  });
  btnEndTurn.addEventListener('click', () => player.endTurn());

  ensureMapLoaded(DEFAULT_SANDBOX_MAP);
  player.startMission(DEFAULT_SANDBOX_MAP);

  window.addEventListener('beforeunload', () => {
    window.removeEventListener('keydown', onKeyDown);
    planner.dispose();
    player.dispose();
  });
}

boot().catch(err => {
  turnBannerEl.textContent = 'boot error';
  console.error('Client boot failed:', err);
});
