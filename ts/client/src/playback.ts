import { Engine } from '@babylonjs/core/Engines/engine';
import { DirectionalLight } from '@babylonjs/core/Lights/directionalLight';
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh';
import { CreateCapsule } from '@babylonjs/core/Meshes/Builders/capsuleBuilder';
import { CreateGround } from '@babylonjs/core/Meshes/Builders/groundBuilder';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import { Scene } from '@babylonjs/core/scene';
import type { MapDef, PropCatalog } from 'lib/map';
import type { PlaybackStep, UnitAppearance, UnitId, UnitState, Vec3 } from 'lib/protocol';
import type { TacticalWorld } from 'lib/world';
import { createBoardCamera } from './camera';
import { createBoardMaterial, MapRenderer } from './mapRenderer';

const CAPSULE_HEIGHT = 1.8;
const BOARD_SIZE = 40;
const WALK_SPEED_MPS = 2.2;
const TURN_SPEED_RAD_S = Math.PI * 3;
const UNIT_COLORS = [
  new Color3(0.35, 0.72, 0.85),
  new Color3(0.86, 0.56, 0.32),
  new Color3(0.54, 0.78, 0.44),
  new Color3(0.76, 0.48, 0.78),
];

export interface UnitActor {
  readonly root: TransformNode;
  setMoving(moving: boolean): void;
  setAppearance?(appearance: UnitAppearance): void;
  dispose(): void;
}

export type UnitActorFactory = (unit: UnitState, index: number, scene: Scene) => UnitActor;

export function createCapsuleActor(unit: UnitState, index: number, scene: Scene): UnitActor {
  const root = new TransformNode(`actor-${unit.id}`, scene);
  const mesh = CreateCapsule(`unit-${unit.id}`, { height: CAPSULE_HEIGHT, radius: 0.4 }, scene);
  mesh.position.y = CAPSULE_HEIGHT / 2;
  mesh.parent = root;
  const mat = new StandardMaterial(`mat-${unit.id}`, scene);
  mat.diffuseColor = UNIT_COLORS[index % UNIT_COLORS.length]!;
  mesh.material = mat;
  return {
    root,
    setMoving: () => {},
    dispose: () => {
      mesh.dispose(false, true);
      root.dispose();
    },
  };
}

export interface PlaybackHost {
  syncUnits(units: UnitState[]): void;
  play(steps: PlaybackStep[], onStep?: (step: PlaybackStep) => void): Promise<boolean>;
  dispose(): void;
}

/**
 * Minimal Babylon.js tactical viewport & sequential playback driver.
 * Expand step handlers with animation graphs, path splines, VFX, and WebAudio cues.
 */
export class Playback implements PlaybackHost {
  readonly scene: Scene;
  ground: Mesh;
  private readonly engine: Engine;
  private readonly actors = new Map<UnitId, UnitActor>();
  private readonly onResize = () => this.engine.resize();
  private mapRenderer?: MapRenderer;
  private world?: TacticalWorld;
  private cancelTween?: () => void;

  constructor(
    canvas: HTMLCanvasElement,
    private readonly createActor: UnitActorFactory = createCapsuleActor,
  ) {
    this.engine = new Engine(canvas, true);
    this.scene = new Scene(this.engine);
    this.scene.clearColor = new Color4(0.09, 0.11, 0.14, 1);

    createBoardCamera(this.scene, canvas);

    const hemi = new HemisphericLight('hemi', new Vector3(0.2, 1, 0.1), this.scene);
    hemi.intensity = 0.75;
    hemi.groundColor = new Color3(0.22, 0.24, 0.28);

    const sun = new DirectionalLight('sun', new Vector3(-0.4, -1, 0.5).normalize(), this.scene);
    sun.intensity = 1.1;

    this.ground = CreateGround('ground', { width: BOARD_SIZE, height: BOARD_SIZE }, this.scene);
    this.ground.material = createBoardMaterial(this.scene, BOARD_SIZE, BOARD_SIZE);

    this.engine.runRenderLoop(() => this.scene.render());
    window.addEventListener('resize', this.onResize);
  }

  loadMap(map: MapDef, catalog: PropCatalog, world?: TacticalWorld): void {
    if (this.mapRenderer) {
      this.mapRenderer.dispose();
    } else {
      this.ground.dispose(false, true);
    }
    this.world = world;
    this.mapRenderer = new MapRenderer(this.scene, map, catalog);
    this.ground = this.mapRenderer.ground;
  }

  isWalkableMesh(mesh: AbstractMesh): boolean {
    return this.mapRenderer ? this.mapRenderer.isWalkable(mesh) : mesh === this.ground;
  }

  getActorRoot(unitId: UnitId): TransformNode | undefined {
    return this.actors.get(unitId)?.root;
  }

  setUnitAppearance(unitId: UnitId, appearance: UnitAppearance): void {
    this.actors.get(unitId)?.setAppearance?.(appearance);
  }

  syncUnits(units: UnitState[]): void {
    const activeIds = new Set(units.map((u) => u.id));
    for (const [id, actor] of this.actors) {
      if (!activeIds.has(id)) {
        actor.dispose();
        this.actors.delete(id);
      }
    }

    units.forEach((unit, idx) => {
      let actor = this.actors.get(unit.id);
      if (!actor) {
        actor = this.createActor(unit, idx, this.scene);
        this.actors.set(unit.id, actor);
      }
      actor.root.position.set(unit.position.x, unit.position.y, unit.position.z);
    });
  }

  async play(steps: PlaybackStep[], onStep?: (step: PlaybackStep) => void): Promise<boolean> {
    this.cancelTween?.();

    for (const step of steps) {
      onStep?.(step);
      switch (step.kind) {
        case 'move':
          if (!(await this.animateMove(step.unitId, step.from, step.to))) return false;
          break;
        case 'ability':
          if (!(await this.animateAbility(step.unitId))) return false;
          break;
        case 'interrupt':
          // Playback halts here; player interface prompts for interrupt actions.
          return true;
      }
    }
    return true;
  }

  dispose(): void {
    this.cancelTween?.();
    this.mapRenderer?.dispose();
    for (const actor of this.actors.values()) actor.dispose();
    this.actors.clear();
    window.removeEventListener('resize', this.onResize);
    this.scene.dispose();
    this.engine.dispose();
  }

  private async animateMove(unitId: UnitId, from: Vec3, to: Vec3): Promise<boolean> {
    const actor = this.actors.get(unitId);
    if (!actor) return true;

    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const dz = to.z - from.z;
    const dist = Math.hypot(dx, dy, dz);
    if (dist < 0.01) return true;

    const startYaw = actor.root.rotation.y;
    const deltaYaw = shortestAngleDelta(startYaw, Math.atan2(dx, dz));
    if (Math.abs(deltaYaw) > 0.02) {
      const turnMs = Math.max(80, (Math.abs(deltaYaw) / TURN_SPEED_RAD_S) * 1000);
      const turned = await this.tween(turnMs, (t) => {
        const ease = t * (2 - t);
        actor.root.rotation.y = startYaw + deltaYaw * ease;
      });
      if (!turned) return false;
    }

    const walkMs = Math.max(200, (dist / WALK_SPEED_MPS) * 1000);
    let curY = from.y;
    actor.setMoving(true);
    try {
      return await this.tween(walkMs, (t) => {
        const x = from.x + dx * t;
        const z = from.z + dz * t;
        curY = this.world?.sampleGround(x, z, curY)?.y ?? from.y + dy * t;
        actor.root.position.set(x, curY, z);
      });
    } finally {
      actor.setMoving(false);
    }
  }

  private async animateAbility(unitId: UnitId, durationMs = 300): Promise<boolean> {
    const actor = this.actors.get(unitId);
    if (!actor) return true;

    try {
      return await this.tween(durationMs, (t) => {
        const s = 1 + Math.sin(t * Math.PI) * 0.25;
        actor.root.scaling.set(s, s, s);
      });
    } finally {
      actor.root.scaling.set(1, 1, 1);
    }
  }

  private tween(durationMs: number, update: (t: number) => void): Promise<boolean> {
    return new Promise((resolve) => {
      let elapsed = 0;
      const obs = this.scene.onBeforeRenderObservable.add(() => {
        elapsed += this.engine.getDeltaTime();
        const t = Math.min(1, elapsed / durationMs);
        update(t);
        if (t >= 1) finish(true);
      });

      const finish = (completed: boolean) => {
        this.scene.onBeforeRenderObservable.remove(obs);
        delete this.cancelTween;
        resolve(completed);
      };

      this.cancelTween = () => finish(false);
    });
  }
}

function shortestAngleDelta(from: number, to: number): number {
  let delta = (to - from) % (Math.PI * 2);
  if (delta > Math.PI) delta -= Math.PI * 2;
  else if (delta < -Math.PI) delta += Math.PI * 2;
  return delta;
}
