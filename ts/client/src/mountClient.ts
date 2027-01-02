import { jsUrl } from 'lib/asset';
import { applyEncounterToMap } from 'lib/encounter';
import type { MapDef, PropCatalog } from 'lib/map';
import { DEFAULT_SANDBOX_ENCOUNTER, loadEncounterBundle } from 'lib/mapLoader';
import { createTacticalWorld } from 'lib/tacticalWorld';
import type { TacticalWorld } from 'lib/world';
import { createAppearanceActorFactory, loadAppearanceCatalog } from './appearance.ts';
import { Planner } from './planner.ts';
import { Playback, type UnitActorFactory } from './playback.ts';
import { createWorkerShardLink, Player, type ShardLink } from './player.ts';
import { mountTacticalHud, type TacticalHud } from './tacticalHud.ts';

export interface ClientOptions {
  initialEncounterId?: string;
  link?: ShardLink;
  actorFactory?: UnitActorFactory;
  onWorldLoaded?: (world: TacticalWorld, catalog: PropCatalog, map: MapDef, encounterId: string) => void;
}

export interface ClientApp {
  readonly root: HTMLElement;
  readonly canvas: HTMLCanvasElement;
  readonly playback: Playback;
  readonly player: Player;
  readonly planner: Planner;
  readonly hud: TacticalHud;
  readonly activeEncounterId: string | undefined;
  readonly activeMapId: string | undefined;
  startMission(encounterId?: string): void;
  dispose(): void;
}

/**
 * Mounts a self-contained Footpad game client inside `container`.
 * Owns its viewport canvas, Babylon scene, shard link, planner, and tactical HUD DOM,
 * with zero knowledge of any surrounding editor/dev chrome.
 *
 * Currently tactical-only. When safehouse/base rooms land (Dovecote, Tavern, Quarters, Study),
 * keep shared runtime modules at the root and split layer UI into subfolders (e.g. `tactical/`, `base/`).
 */
export function mountClient(container: HTMLElement, options: ClientOptions = {}): ClientApp {
  const root = document.createElement('div');
  root.className = 'client-area';

  const canvas = document.createElement('canvas');
  canvas.className = 'client-viewport';
  root.append(canvas);
  container.append(root);

  const actorFactory = options.actorFactory ?? createAppearanceActorFactory(loadAppearanceCatalog());
  const playback = new Playback(canvas, actorFactory);
  const link = options.link ?? createWorkerShardLink(jsUrl('shard.worker'));
  const player = new Player(link, playback);
  const planner = new Planner(player, playback);

  let activeWorld: TacticalWorld | undefined;
  let loadedEncounterId: string | undefined;
  let loadingEncounterId: string | undefined;
  let loadedMapId: string | undefined;
  let disposed = false;

  const hud = mountTacticalHud(root, player, () => activeWorld);
  const unsubHud = hud.subscribe(s => {
    planner.selectUnit(s.selectedUnitId);
    planner.setPace(s.pace);
  });
  const unsubPlanner = planner.subscribe(unitId => hud.selectUnit(unitId));

  const ensureEncounterLoaded = (encounterId: string) => {
    if (disposed || encounterId === loadedEncounterId || encounterId === loadingEncounterId) return;
    loadingEncounterId = encounterId;
    loadEncounterBundle(encounterId)
      .then(({ encounter, map, catalog }) => {
        if (disposed || loadingEncounterId !== encounterId) return;
        const merged = applyEncounterToMap(map, encounter);
        loadedEncounterId = encounterId;
        loadedMapId = map.id;
        loadingEncounterId = undefined;
        activeWorld = createTacticalWorld(merged, catalog);
        playback.loadMap(merged, catalog, activeWorld);
        planner.setWorld(activeWorld);
        options.onWorldLoaded?.(activeWorld, catalog, merged, encounter.id);
        hud.refresh();
      })
      .catch(err => {
        if (disposed) return;
        loadingEncounterId = undefined;
        hud.setBanner('Load Error');
        console.error(`Failed to load encounter "${encounterId}":`, err);
      });
  };

  const unsubMapSync = player.subscribe(snap => {
    if (snap.mission?.encounterId) ensureEncounterLoaded(snap.mission.encounterId);
  });

  const initialEncounter = options.initialEncounterId ?? DEFAULT_SANDBOX_ENCOUNTER;
  ensureEncounterLoaded(initialEncounter);
  player.startMission(initialEncounter);

  return {
    root,
    canvas,
    playback,
    player,
    planner,
    hud,
    get activeEncounterId() {
      return loadedEncounterId;
    },
    get activeMapId() {
      return loadedMapId;
    },
    startMission(encounterId = loadedEncounterId ?? DEFAULT_SANDBOX_ENCOUNTER) {
      ensureEncounterLoaded(encounterId);
      player.startMission(encounterId);
    },
    dispose() {
      disposed = true;
      unsubMapSync();
      unsubHud();
      unsubPlanner();
      hud.dispose();
      planner.dispose();
      player.dispose();
      root.remove();
    },
  };
}
