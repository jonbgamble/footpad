import { jsUrl } from 'lib/asset.ts';
import { applyEncounterToMap } from 'lib/encounter.ts';
import type { MapDef, PropCatalog } from 'lib/map.ts';
import { loadEncounterBundle } from 'lib/mapLoader.ts';
import { createTacticalWorld } from 'lib/tacticalWorld.ts';
import type { TacticalWorld } from 'lib/world.ts';
import { createAppearanceActorFactory, loadAppearanceCatalog } from './appearance.ts';
import { isEditableTarget } from './camera.ts';
import { Planner } from './planner.ts';
import { Playback, type UnitActorFactory } from './playback.ts';
import { createWorkerShardLink, Player, type ShardLink } from './player.ts';
import { mountTacticalHud, type TacticalHud } from './tacticalHud.ts';
import { VisionOverlay } from './visionOverlay.ts';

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
  readonly visionOverlay: VisionOverlay;
  readonly hud: TacticalHud;
  readonly activeEncounterId: string | undefined;
  readonly activeMapId: string | undefined;
  startEncounter(encounterId?: string): void;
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
  const visionOverlay = new VisionOverlay(playback.scene, id => playback.getActorRoot(id));

  // Assistive overlay toggle: hold Shift (desktop) or lock CapsLock to show sight cones.
  const assistAbort = new AbortController();
  let shiftHeld = false;
  let capsLockOn = false;
  const syncAssistVisible = () => visionOverlay.setVisible(shiftHeld || capsLockOn);
  const onAssistKey = (ev: KeyboardEvent) => {
    if (isEditableTarget(ev.target)) return;
    shiftHeld = ev.shiftKey;
    capsLockOn = ev.getModifierState('CapsLock');
    syncAssistVisible();
  };
  window.addEventListener('keydown', onAssistKey, { signal: assistAbort.signal });
  window.addEventListener('keyup', onAssistKey, { signal: assistAbort.signal });
  window.addEventListener(
    'blur',
    () => {
      shiftHeld = false;
      syncAssistVisible();
    },
    { signal: assistAbort.signal },
  );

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
        visionOverlay.sync(player.snapshot.encounter?.units ?? [], activeWorld);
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
    if (snap.encounter?.encounterId) ensureEncounterLoaded(snap.encounter.encounterId);
    if (snap.encounter && activeWorld) visionOverlay.sync(snap.encounter.units, activeWorld);
  });

  const initialEncounter = options.initialEncounterId;
  if (initialEncounter) {
    ensureEncounterLoaded(initialEncounter);
    player.startEncounter(initialEncounter);
  }

  return {
    root,
    canvas,
    playback,
    player,
    visionOverlay,
    planner,
    hud,
    get activeEncounterId() {
      return loadedEncounterId;
    },
    get activeMapId() {
      return loadedMapId;
    },
    startEncounter(encounterId = loadedEncounterId) {
      if (!encounterId) return;
      ensureEncounterLoaded(encounterId);
      player.startEncounter(encounterId);
    },
    dispose() {
      disposed = true;
      assistAbort.abort();
      unsubMapSync();
      unsubHud();
      unsubPlanner();
      hud.dispose();
      visionOverlay.dispose();
      planner.dispose();
      player.dispose();
      root.remove();
    },
  };
}
