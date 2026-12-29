import '@babylonjs/core/Culling/ray';
import { PointerEventTypes, type PointerInfo } from '@babylonjs/core/Events/pointerEvents';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { CreateCylinder } from '@babylonjs/core/Meshes/Builders/cylinderBuilder';
import { CreateDisc } from '@babylonjs/core/Meshes/Builders/discBuilder';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import type { Observer } from '@babylonjs/core/Misc/observable';
import type { Scene } from '@babylonjs/core/scene';
import type { Playback } from './playback';
import type { Player } from './player';
import type { MissionState, UnitId } from 'lib/protocol';
import { DEFAULT_UNIT_HEIGHT, DEFAULT_UNIT_RADIUS, unitToVolume } from 'lib/tacticalWorld';
import type { TacticalWorld } from 'lib/world';

const RING_Y = 0.03;
const RING_SPIN_RAD_S = 0.55;
const METERS_PER_AP = 5;

type SelectionListener = (unitId: UnitId | undefined) => void;

/**
 * Tactical board planning interface:
 * - Click a unit to select it (animated alpha dashed ring on the ground)
 * - Click the board to turn and walk the selected unit there (Shift+Click queues without committing)
 */
export class Planner {
  private readonly listeners = new Set<SelectionListener>();
  private readonly pickProxies = new Map<UnitId, Mesh>();
  private readonly selectRing: Mesh;
  private readonly selectMat: StandardMaterial;
  private readonly targetRing: Mesh;
  private readonly pointerObs: Observer<PointerInfo>;
  private readonly renderObs: Observer<Scene>;
  private readonly unsubPlayer: () => void;
  private selectedId?: UnitId;
  private elapsedS = 0;
  private world?: TacticalWorld;

  constructor(
    private readonly player: Player,
    private readonly playback: Playback,
    world?: TacticalWorld,
  ) {
    this.world = world;
    const { scene } = playback;

    const select = createDashedRing('unit-select-ring', 0.9, '#6ee7ff', 12, true, scene);
    this.selectRing = select.mesh;
    this.selectMat = select.mat;
    this.selectRing.isVisible = false;

    const target = createDashedRing('move-target-ring', 0.55, '#fbbf24', 8, false, scene);
    this.targetRing = target.mesh;
    this.targetRing.isVisible = false;

    this.unsubPlayer = player.subscribe((snap) => this.syncMission(snap.mission));

    this.pointerObs = scene.onPointerObservable.add((info) => {
      if (info.type === PointerEventTypes.POINTERTAP && info.event.button === 0) {
        this.handleTap(info.event.shiftKey);
      }
    });

    this.renderObs = scene.onBeforeRenderObservable.add(() => {
      const dt = scene.getEngine().getDeltaTime() / 1000;
      this.elapsedS += dt;

      const root = this.selectedId ? this.playback.getActorRoot(this.selectedId) : undefined;
      this.selectRing.isVisible = Boolean(root);
      if (root) {
        this.selectRing.position.set(root.position.x, root.position.y + RING_Y, root.position.z);
        this.selectRing.rotation.y += RING_SPIN_RAD_S * dt;
        this.selectMat.alpha = 0.72 + Math.sin(this.elapsedS * 3.5) * 0.2;
      }

      if (this.targetRing.isVisible) {
        this.targetRing.rotation.y -= RING_SPIN_RAD_S * 1.4 * dt;
      }
    });
  }

  setWorld(world: TacticalWorld | undefined): void {
    this.world = world;
  }

  get selectedUnitId(): UnitId | undefined {
    return this.selectedId;
  }

  subscribe(listener: SelectionListener): () => void {
    this.listeners.add(listener);
    listener(this.selectedId);
    return () => this.listeners.delete(listener);
  }

  selectUnit(unitId: UnitId | undefined): void {
    if (this.selectedId === unitId) return;
    this.selectedId = unitId;
    for (const listener of this.listeners) listener(unitId);
  }

  dispose(): void {
    this.unsubPlayer();
    this.playback.scene.onPointerObservable.remove(this.pointerObs);
    this.playback.scene.onBeforeRenderObservable.remove(this.renderObs);
    for (const proxy of this.pickProxies.values()) proxy.dispose();
    this.pickProxies.clear();
    this.selectRing.dispose(false, true);
    this.targetRing.dispose(false, true);
  }

  private syncMission(mission: MissionState | undefined): void {
    const activeIds = new Set(mission?.units.map((u) => u.id) ?? []);
    for (const [id, proxy] of this.pickProxies) {
      if (!activeIds.has(id)) {
        proxy.dispose();
        this.pickProxies.delete(id);
      }
    }

    if (mission) {
      for (const unit of mission.units) {
        if (this.pickProxies.has(unit.id)) continue;
        const root = this.playback.getActorRoot(unit.id);
        if (!root) continue;
        const proxy = CreateCylinder(
          `pick-${unit.id}`,
          { height: 1.85, diameter: 1.0, tessellation: 12 },
          this.playback.scene,
        );
        proxy.position.y = 0.925;
        proxy.parent = root;
        proxy.visibility = 0;
        proxy.isPickable = true;
        proxy.metadata = { unitId: unit.id };
        this.pickProxies.set(unit.id, proxy);
      }

      if (!this.selectedId || !activeIds.has(this.selectedId)) {
        this.selectUnit(mission.units[0]?.id);
      }

      if (mission.phase === 'planning' && mission.plan.length === 0) {
        this.targetRing.isVisible = false;
      }
    } else {
      this.selectUnit(undefined);
      this.targetRing.isVisible = false;
    }
  }

  private handleTap(queueOnly: boolean): void {
    const { scene } = this.playback;
    const pick = scene.pick(
      scene.pointerX,
      scene.pointerY,
      (mesh) =>
        Boolean((mesh.metadata as { unitId?: UnitId } | null)?.unitId) || this.playback.isWalkableMesh(mesh),
    );
    if (!pick?.hit || !pick.pickedMesh) return;

    const hitUnitId = (pick.pickedMesh.metadata as { unitId?: UnitId } | null)?.unitId;
    if (hitUnitId) {
      this.selectUnit(hitUnitId);
      return;
    }

    if (!this.playback.isWalkableMesh(pick.pickedMesh) || !pick.pickedPoint || !this.selectedId) return;

    const mission = this.player.snapshot.mission;
    if (!mission || mission.phase !== 'planning') return;
    const unit = mission.units.find((u) => u.id === this.selectedId);
    if (!unit) return;

    const spentAp = mission.plan
      .filter((a) => a.unitId === unit.id)
      .reduce((sum, a) => sum + a.apCost, 0);
    const remainingAp = unit.ap - spentAp;
    if (remainingAp <= 0) return;

    let origin = unit.position;
    for (const action of mission.plan) {
      if (action.unitId === unit.id && action.kind === 'move') origin = action.to;
    }

    const x = Math.round(pick.pickedPoint.x * 100) / 100;
    const z = Math.round(pick.pickedPoint.z * 100) / 100;
    const ground = this.world?.sampleGround(x, z, pick.pickedPoint.y);
    const y = Math.round((ground?.y ?? pick.pickedPoint.y) * 100) / 100;
    const to = { x, y, z };

    let dist = Math.hypot(to.x - origin.x, to.z - origin.z);
    if (dist < 0.2) return;

    if (this.world) {
      const volumes = mission.units.map(unitToVolume);
      if (!this.world.canStandAt(to, DEFAULT_UNIT_RADIUS, DEFAULT_UNIT_HEIGHT, volumes, unit.id)) return;
      const path = this.world.findPath(origin, to, DEFAULT_UNIT_RADIUS, DEFAULT_UNIT_HEIGHT);
      if (!path.reachable) return;
      dist = path.length;
    }

    const apCost = Math.min(remainingAp, Math.max(1, Math.ceil(dist / METERS_PER_AP)));
    this.targetRing.position.set(to.x, to.y + RING_Y, to.z);
    this.targetRing.isVisible = true;
    this.player.queueAction({ unitId: unit.id, kind: 'move', apCost, to }, !queueOnly);
  }
}

function createDashedRing(
  name: string,
  radius: number,
  color: string,
  dashes: number,
  softFill: boolean,
  scene: Scene,
): { mesh: Mesh; mat: StandardMaterial } {
  const size = 256;
  const cx = size / 2;
  const tex = new DynamicTexture(`${name}-tex`, { width: size, height: size }, scene, true);
  tex.hasAlpha = true;

  const ctx = tex.getContext();
  ctx.clearRect(0, 0, size, size);

  if (softFill) {
    const grad = ctx.createRadialGradient(cx, cx, cx * 0.25, cx, cx, cx * 0.92);
    grad.addColorStop(0, 'rgba(110, 231, 255, 0.04)');
    grad.addColorStop(0.75, 'rgba(110, 231, 255, 0.14)');
    grad.addColorStop(1, 'rgba(110, 231, 255, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cx, cx * 0.92, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.strokeStyle = color;
  ctx.lineWidth = 12;
  const step = (Math.PI * 2) / dashes;
  for (let i = 0; i < dashes; i++) {
    ctx.beginPath();
    ctx.arc(cx, cx, cx - 18, i * step + step * 0.14, (i + 1) * step - step * 0.14);
    ctx.stroke();
  }
  tex.update();

  const mat = new StandardMaterial(`${name}-mat`, scene);
  mat.diffuseTexture = tex;
  mat.emissiveTexture = tex;
  mat.useAlphaFromDiffuseTexture = true;
  mat.emissiveColor = Color3.White();
  mat.disableLighting = true;
  mat.backFaceCulling = false;

  const mesh = CreateDisc(name, { radius, tessellation: 48 }, scene);
  mesh.rotation.x = Math.PI / 2;
  mesh.material = mat;
  mesh.isPickable = false;
  return { mesh, mat };
}
