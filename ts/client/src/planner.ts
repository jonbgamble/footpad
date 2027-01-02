import '@babylonjs/core/Culling/ray';
import { PointerEventTypes, type PointerInfo } from '@babylonjs/core/Events/pointerEvents';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { CreateCylinder } from '@babylonjs/core/Meshes/Builders/cylinderBuilder';
import { CreateDisc } from '@babylonjs/core/Meshes/Builders/discBuilder';
import { CreateLines } from '@babylonjs/core/Meshes/Builders/linesBuilder';
import { CreateSphere } from '@babylonjs/core/Meshes/Builders/sphereBuilder';
import type { LinesMesh } from '@babylonjs/core/Meshes/linesMesh';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import type { Observer } from '@babylonjs/core/Misc/observable';
import type { Scene } from '@babylonjs/core/scene';
import type { EncounterState, MovePace, PlannedAction } from 'lib/encounter.ts';
import { metersPerAp, resolveClampedMove, simulateManeuver } from 'lib/maneuver.ts';
import { roundVec3, type Vec3 } from 'lib/math.ts';
import { samplePathIntervals } from 'lib/pathfind.ts';
import { unitToVolume } from 'lib/tacticalWorld.ts';
import { ENV_OWNER_ID, type UnitId } from 'lib/unit.ts';
import type { TacticalWorld } from 'lib/world.ts';
import type { Playback } from './playback.ts';
import type { Player } from './player.ts';

const RING_Y = 0.03;
const PATH_Y = 0.09;
const RING_SPIN_RAD_S = 0.55;
const ARROW_HEAD_LEN = 0.42;
const ARROW_HEAD_HALF_W = 0.2;

type SelectionListener = (unitId: UnitId | undefined) => void;

/**
 * Tactical board planning interface:
 * - Click a player unit to select it (animated alpha dashed ring on the ground)
 * - Click the board to preview the clamped path as a thin white arrow with AP boundary pips
 */
export class Planner {
  private readonly listeners = new Set<SelectionListener>();
  private readonly pickProxies = new Map<UnitId, Mesh>();
  private readonly selectRing: Mesh;
  private readonly selectMat: StandardMaterial;
  private readonly pipMat: StandardMaterial;
  private pathLine?: LinesMesh;
  private pathHead?: LinesMesh;
  private pathPips: Mesh[] = [];
  private readonly pointerObs: Observer<PointerInfo>;
  private readonly renderObs: Observer<Scene>;
  private readonly unsubPlayer: () => void;
  private selectedId?: UnitId;
  private currentPace: MovePace = 'sneak';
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

    this.pipMat = new StandardMaterial('path-pip-mat', scene);
    this.pipMat.emissiveColor = Color3.White();
    this.pipMat.disableLighting = true;

    this.unsubPlayer = player.subscribe(snap => this.syncEncounter(snap.encounter));

    this.pointerObs = scene.onPointerObservable.add(info => {
      if (info.type === PointerEventTypes.POINTERTAP && info.event.button === 0) {
        this.handleTap();
      }
    });

    this.renderObs = scene.onBeforeRenderObservable.add(() => {
      const dt = scene.getEngine().getDeltaTime() / 1000;
      this.elapsedS += dt;

      const encounter = this.player.snapshot.encounter;
      const root = encounter?.turn === 'player' && this.selectedId
        ? this.playback.getActorRoot(this.selectedId)
        : undefined;
      this.selectRing.isVisible = Boolean(root);
      if (root) {
        this.selectRing.position.set(root.position.x, root.position.y + RING_Y, root.position.z);
        this.selectRing.rotation.y += RING_SPIN_RAD_S * dt;
        this.selectMat.alpha = 0.72 + Math.sin(this.elapsedS * 3.5) * 0.2;
      }
    });
  }

  setWorld(world: TacticalWorld | undefined): void {
    this.world = world;
    this.syncPathPreview(this.player.snapshot.encounter);
  }

  get pace(): MovePace {
    return this.currentPace;
  }

  setPace(pace: MovePace): void {
    this.currentPace = pace;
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
    this.clearPathPreview();
    for (const proxy of this.pickProxies.values()) proxy.dispose();
    this.pickProxies.clear();
    this.selectRing.dispose(false, true);
    this.pipMat.dispose();
  }

  private clearPathPreview(): void {
    this.pathLine?.dispose();
    this.pathLine = undefined;
    this.pathHead?.dispose();
    this.pathHead = undefined;
    for (const pip of this.pathPips) pip.dispose();
    this.pathPips = [];
  }

  private syncPathPreview(encounter: EncounterState | undefined): void {
    this.clearPathPreview();
    if (
      !encounter || encounter.phase !== 'planning' || encounter.turn !== 'player'
      || encounter.plan.length === 0
    ) {
      return;
    }
    const sim = simulateManeuver(encounter.units, encounter.plan, this.world);
    if (!sim.ok) return;
    const move = sim.resolved.find(r => r.kind === 'move');
    if (!move || move.points.length < 2) return;
    const unit = encounter.units.find(u => u.id === move.action.unitId);
    if (!unit) return;

    const { scene } = this.playback;
    const liftY = (pt: Vec3) => (this.world?.sampleGround(pt.x, pt.z, pt.y)?.y ?? pt.y) + PATH_Y;

    // Subdivide path slightly so the line hugs heightfield terrain smoothly.
    const linePts: Vector3[] = [];
    for (let i = 1; i < move.points.length; i++) {
      const a = move.points[i - 1]!;
      const b = move.points[i]!;
      const segLen = Math.hypot(b.x - a.x, b.z - a.z);
      const steps = Math.max(1, Math.ceil(segLen / 0.5));
      for (let s = i === 1 ? 0 : 1; s <= steps; s++) {
        const t = s / steps;
        const x = a.x + (b.x - a.x) * t;
        const z = a.z + (b.z - a.z) * t;
        const y = a.y + (b.y - a.y) * t;
        linePts.push(new Vector3(x, liftY({ x, y, z }), z));
      }
    }

    this.pathLine = CreateLines('path-preview-line', { points: linePts }, scene);
    this.pathLine.color = Color3.White();
    this.pathLine.isPickable = false;

    const last = linePts[linePts.length - 1]!;
    const prev = move.points[move.points.length - 2]!;
    const rawLast = move.points[move.points.length - 1]!;
    const dx = rawLast.x - prev.x;
    const dz = rawLast.z - prev.z;
    const segLen = Math.hypot(dx, dz) || 1;
    const fx = dx / segLen;
    const fz = dz / segLen;
    const rx = -fz;
    const rz = fx;
    const headBaseX = last.x - fx * ARROW_HEAD_LEN;
    const headBaseZ = last.z - fz * ARROW_HEAD_LEN;
    const left = new Vector3(
      headBaseX - rx * ARROW_HEAD_HALF_W,
      liftY({ x: headBaseX - rx * ARROW_HEAD_HALF_W, y: rawLast.y, z: headBaseZ - rz * ARROW_HEAD_HALF_W }),
      headBaseZ - rz * ARROW_HEAD_HALF_W,
    );
    const right = new Vector3(
      headBaseX + rx * ARROW_HEAD_HALF_W,
      liftY({ x: headBaseX + rx * ARROW_HEAD_HALF_W, y: rawLast.y, z: headBaseZ + rz * ARROW_HEAD_HALF_W }),
      headBaseZ + rz * ARROW_HEAD_HALF_W,
    );
    this.pathHead = CreateLines('path-preview-head', { points: [left, last, right] }, scene);
    this.pathHead.color = Color3.White();
    this.pathHead.isPickable = false;

    // Place small white pips at each AP boundary along the path.
    for (const pt of samplePathIntervals(move.points, metersPerAp(unit, move.pace))) {
      const pip = CreateSphere(`path-pip-${this.pathPips.length}`, { diameter: 0.16, segments: 8 }, scene);
      pip.position.set(pt.x, liftY(pt), pt.z);
      pip.material = this.pipMat;
      pip.isPickable = false;
      this.pathPips.push(pip);
    }
  }

  private syncEncounter(encounter: EncounterState | undefined): void {
    const activeIds = new Set(encounter?.units.map(u => u.id) ?? []);
    for (const [id, proxy] of this.pickProxies) {
      if (!activeIds.has(id)) {
        proxy.dispose();
        this.pickProxies.delete(id);
      }
    }

    if (encounter) {
      const playerUnits = encounter.units.filter(u => u.ownerId !== ENV_OWNER_ID);
      for (const unit of playerUnits) {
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

      if (!this.selectedId || !playerUnits.some(u => u.id === this.selectedId)) {
        this.selectUnit(playerUnits[0]?.id);
      }
    } else {
      this.selectUnit(undefined);
    }

    this.syncPathPreview(encounter);
  }

  private handleTap(): void {
    const { scene } = this.playback;
    const pick = scene.pick(
      scene.pointerX,
      scene.pointerY,
      mesh =>
        Boolean((mesh.metadata as { unitId?: UnitId } | null)?.unitId) || this.playback.isWalkableMesh(mesh),
    );
    if (!pick?.hit || !pick.pickedMesh) return;

    const hitUnitId = (pick.pickedMesh.metadata as { unitId?: UnitId } | null)?.unitId;
    if (hitUnitId) {
      this.selectUnit(hitUnitId);
      return;
    }

    if (!this.playback.isWalkableMesh(pick.pickedMesh) || !pick.pickedPoint || !this.selectedId) return;

    const encounter = this.player.snapshot.encounter;
    if (!encounter || encounter.phase !== 'planning' || encounter.turn !== 'player') return;
    const unit = encounter.units.find(u => u.id === this.selectedId && u.ownerId !== ENV_OWNER_ID);
    if (!unit || unit.ap <= 0) return;

    const pt = roundVec3(pick.pickedPoint);
    const ground = this.world?.sampleGround(pt.x, pt.z, pt.y);
    const target = ground ? roundVec3({ x: pt.x, y: ground.y, z: pt.z }) : pt;
    const volumes = encounter.units.map(unitToVolume);
    const clamped = resolveClampedMove(
      unit,
      unit.position,
      target,
      unit.ap,
      this.currentPace,
      this.world,
      volumes,
    );
    if (!clamped) return;

    const action: PlannedAction = {
      unitId: unit.id,
      kind: 'move',
      to: clamped.to,
      pace: this.currentPace,
    };

    this.player.setPlan([action], false);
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
