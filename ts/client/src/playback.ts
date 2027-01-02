import type { Engine } from '@babylonjs/core/Engines/engine';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh';
import { CreateCapsule } from '@babylonjs/core/Meshes/Builders/capsuleBuilder';
import { CreateGround } from '@babylonjs/core/Meshes/Builders/groundBuilder';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { Scene } from '@babylonjs/core/scene';
import type { MovePace, TurnOwner } from 'lib/encounter.ts';
import type { MapDef, PropCatalog } from 'lib/map.ts';
import type { Vec3 } from 'lib/math.ts';
import type { PlaybackStep } from 'lib/protocol.ts';
import type { UnitAppearance, UnitId, UnitState } from 'lib/unit.ts';
import type { TacticalWorld } from 'lib/world.ts';
import { createBoardScene } from './camera.ts';
import { createBoardMaterial, MapRenderer } from './mapRenderer.ts';

const CAPSULE_HEIGHT = 1.8;
const BOARD_SIZE = 40;
const PACE_SPEED_MPS: Record<MovePace, number> = {
  sneak: 3.32,
  sprint: 5.64,
};
const TURN_SPEED_RAD_S = Math.PI * 5;
const ABILITY_DURATION_MS = 205;
const ENV_PLAYBACK_SCALE = 0.6;
const UNIT_COLORS = [
  new Color3(0.35, 0.72, 0.85),
  new Color3(0.86, 0.56, 0.32),
  new Color3(0.54, 0.78, 0.44),
  new Color3(0.76, 0.48, 0.78),
];

export interface UnitActor {
  readonly root: TransformNode;
  setMoving(moving: boolean, pace?: MovePace, speedMps?: number): void;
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
  play(steps: PlaybackStep[], onStep?: (step: PlaybackStep) => void, turn?: TurnOwner): Promise<boolean>;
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
  private readonly resizeObs: ResizeObserver;
  private mapRenderer?: MapRenderer;
  private world?: TacticalWorld;
  private playbackSpeed = 1;
  private readonly activeTweens = new Set<() => void>();

  constructor(
    canvas: HTMLCanvasElement,
    private readonly createActor: UnitActorFactory = createCapsuleActor,
  ) {
    const board = createBoardScene(canvas, {
      getBounds: () => this.world?.map.bounds ?? { min: { x: -20, z: -20 }, max: { x: 20, z: 20 } },
    });
    this.engine = board.engine;
    this.scene = board.scene;

    this.ground = CreateGround('ground', { width: BOARD_SIZE, height: BOARD_SIZE }, this.scene);
    this.ground.material = createBoardMaterial(this.scene, BOARD_SIZE, BOARD_SIZE);

    this.engine.runRenderLoop(() => this.scene.render());
    this.resizeObs = new ResizeObserver(() => this.engine.resize());
    this.resizeObs.observe(canvas);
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

  getPlaybackSpeed(): number {
    return this.playbackSpeed;
  }

  setPlaybackSpeed(speed: number): void {
    this.playbackSpeed = Math.max(0.5, Math.min(4, speed));
  }

  getActorRoot(unitId: UnitId): TransformNode | undefined {
    return this.actors.get(unitId)?.root;
  }

  setUnitAppearance(unitId: UnitId, appearance: UnitAppearance): void {
    this.actors.get(unitId)?.setAppearance?.(appearance);
  }

  syncUnits(units: UnitState[]): void {
    const activeIds = new Set(units.map(u => u.id));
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
      if (unit.facing !== undefined) actor.root.rotation.y = unit.facing;
    });
  }

  async play(
    steps: PlaybackStep[],
    onStep?: (step: PlaybackStep) => void,
    turn?: TurnOwner,
  ): Promise<boolean> {
    this.cancelAllTweens();
    const speed = turn === 'env' ? ENV_PLAYBACK_SCALE * this.playbackSpeed : this.playbackSpeed;

    let moveRun: Array<Extract<PlaybackStep, { kind: 'move' }>> = [];
    const flushMoves = async (): Promise<boolean> => {
      if (moveRun.length === 0) return true;
      const batch = moveRun;
      moveRun = [];
      return this.playMoveRun(batch, speed, onStep);
    };

    for (const step of steps) {
      if (step.kind === 'move') {
        moveRun.push(step);
        continue;
      }
      if (!(await flushMoves())) return false;
      onStep?.(step);
      switch (step.kind) {
        case 'ability':
          if (!(await this.animateAbility(step.unitId, step.targetUnitId, ABILITY_DURATION_MS / speed))) {
            return false;
          }
          break;
        case 'interrupt':
          // Playback halts here; player interface prompts for interrupt actions.
          return true;
      }
    }
    return flushMoves();
  }

  dispose(): void {
    this.cancelAllTweens();
    this.mapRenderer?.dispose();
    for (const actor of this.actors.values()) actor.dispose();
    this.actors.clear();
    this.resizeObs.disconnect();
    this.scene.dispose();
    this.engine.dispose();
  }

  private cancelAllTweens(): void {
    for (const cancel of [...this.activeTweens]) cancel();
  }

  private async playMoveRun(
    moves: Array<Extract<PlaybackStep, { kind: 'move' }>>,
    speed: number,
    onStep?: (step: PlaybackStep) => void,
  ): Promise<boolean> {
    const lanes = new Map<UnitId, Array<Extract<PlaybackStep, { kind: 'move' }>>>();
    for (const m of moves) {
      const lane = lanes.get(m.unitId);
      if (lane) lane.push(m);
      else lanes.set(m.unitId, [m]);
    }

    const laneMeta = [...lanes.values()].map(lane => {
      let ap = 0;
      let totalDist = 0;
      let naturalMs = 0;
      for (const s of lane) {
        ap += s.apCost ?? 0;
        const d = Math.hypot(s.to.x - s.from.x, s.to.y - s.from.y, s.to.z - s.from.z);
        totalDist += d;
        naturalMs += Math.max(150, (d / PACE_SPEED_MPS[s.pace ?? 'sneak']) * 1000);
      }
      return { lane, ap, totalDist, naturalMs };
    });

    const maxAp = laneMeta.reduce((m, l) => Math.max(m, l.ap), 0);
    const sliceMs = laneMeta.reduce((m, l) => Math.max(m, l.naturalMs), 0);

    const results = await Promise.all(
      laneMeta.map(async ({ lane, ap, totalDist, naturalMs }) => {
        const targetMs = maxAp > 0 && ap > 0 ? Math.max(150, sliceMs * (ap / maxAp)) : naturalMs;
        for (const step of lane) {
          onStep?.(step);
          const d = Math.hypot(step.to.x - step.from.x, step.to.y - step.from.y, step.to.z - step.from.z);
          const segMs = totalDist > 0.01 ? Math.max(120, targetMs * (d / totalDist)) : undefined;
          if (!(await this.animateMove(step.unitId, step.from, step.to, step.pace, segMs, speed))) {
            return false;
          }
        }
        return true;
      }),
    );

    return results.every(Boolean);
  }

  private async animateMove(
    unitId: UnitId,
    from: Vec3,
    to: Vec3,
    pace: MovePace = 'sneak',
    overrideMs?: number,
    speed = 1,
  ): Promise<boolean> {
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
      const turnMs = Math.max(50, ((Math.abs(deltaYaw) / TURN_SPEED_RAD_S) * 1000) / speed);
      const turned = await this.tween(turnMs, t => {
        const ease = t * (2 - t);
        actor.root.rotation.y = startYaw + deltaYaw * ease;
      });
      if (!turned) return false;
    }

    const walkMs = Math.max(80, (overrideMs ?? Math.max(150, (dist / PACE_SPEED_MPS[pace]) * 1000)) / speed);
    const speedMps = dist / (walkMs / 1000);
    let curY = from.y;
    actor.setMoving(true, pace, speedMps);
    try {
      return await this.tween(walkMs, t => {
        const x = from.x + dx * t;
        const z = from.z + dz * t;
        curY = this.world?.sampleGround(x, z, curY)?.y ?? from.y + dy * t;
        actor.root.position.set(x, curY, z);
      });
    } finally {
      actor.setMoving(false, pace, 0);
    }
  }

  // Placeholder melee lunge shared by all abilities until animation metadata dispatches per ability.
  private async animateAbility(unitId: UnitId, targetUnitId?: UnitId, durationMs = 340): Promise<boolean> {
    const actor = this.actors.get(unitId);
    if (!actor) return true;

    const target = targetUnitId ? this.actors.get(targetUnitId) : undefined;
    if (target) {
      const dx = target.root.position.x - actor.root.position.x;
      const dz = target.root.position.z - actor.root.position.z;
      if (dx * dx + dz * dz > 1e-4) actor.root.rotation.y = Math.atan2(dx, dz);
    }

    const startPos = actor.root.position.clone();
    const fwdX = Math.sin(actor.root.rotation.y);
    const fwdZ = Math.cos(actor.root.rotation.y);

    try {
      return await this.tween(durationMs, t => {
        const pulse = Math.sin(t * Math.PI);
        const s = 1 + pulse * 0.12;
        actor.root.scaling.set(s, s, s);
        actor.root.position.set(
          startPos.x + fwdX * pulse * 0.35,
          startPos.y,
          startPos.z + fwdZ * pulse * 0.35,
        );
      });
    } finally {
      actor.root.scaling.set(1, 1, 1);
      actor.root.position.copyFrom(startPos);
    }
  }

  private tween(durationMs: number, update: (t: number) => void): Promise<boolean> {
    return new Promise(resolve => {
      let elapsed = 0;
      const obs = this.scene.onBeforeRenderObservable.add(() => {
        elapsed += this.engine.getDeltaTime();
        const t = Math.min(1, elapsed / durationMs);
        update(t);
        if (t >= 1) finish(true);
      });

      const cancel = () => finish(false);
      const finish = (completed: boolean) => {
        this.scene.onBeforeRenderObservable.remove(obs);
        this.activeTweens.delete(cancel);
        resolve(completed);
      };

      this.activeTweens.add(cancel);
    });
  }
}

function shortestAngleDelta(from: number, to: number): number {
  let delta = (to - from) % (Math.PI * 2);
  if (delta > Math.PI) delta -= Math.PI * 2;
  else if (delta < -Math.PI) delta += Math.PI * 2;
  return delta;
}
