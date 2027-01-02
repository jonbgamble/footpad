import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { Observer } from '@babylonjs/core/Misc/observable';
import type { Scene } from '@babylonjs/core/scene';
import { ENV_OWNER_ID, type UnitId, type UnitState } from 'lib/unit.ts';
import { buildVisionBeam, DEFAULT_VISION_HALF_H, DEFAULT_VISION_HALF_V, DEFAULT_VISION_LOOK_AHEAD,
  DEFAULT_VISION_RANGE, sampleVisionGroundGrid } from 'lib/vision.ts';
import type { TacticalWorld } from 'lib/world.ts';

export interface VisionBeamTuning {
  lookAhead: number;
  range: number;
  halfAngleH: number;
  halfAngleV: number;
}

// NOTE: 40 * 32 * 30fps per guard, when we hit performance bounds we'll need to reduce and fix visual
// artifacts some other way
const GRID_COLS = 60;
const GRID_ROWS = Math.round(GRID_COLS * 0.8);
const SURFACE_LIFT_Y = 0.06;
const MAX_BEAM_ALPHA = 0.42;
const BEAM_COLOR = new Color3(1, 1, 1);

interface BeamPose {
  x: number;
  y: number;
  z: number;
  facing: number;
}

/**
 * Renders raycasted elliptical vision beams for environment units as vertex-alpha
 * ground overlays with holes/truncations where LOS-blocking props intercept rays.
 */
export class VisionOverlay {
  private readonly mat: StandardMaterial;
  private readonly renderObs: Observer<Scene>;
  private readonly lastPoses = new Map<UnitId, BeamPose>();
  private tuning: VisionBeamTuning = {
    lookAhead: DEFAULT_VISION_LOOK_AHEAD,
    range: DEFAULT_VISION_RANGE,
    halfAngleH: DEFAULT_VISION_HALF_H,
    halfAngleV: DEFAULT_VISION_HALF_V,
  };
  private root?: TransformNode;
  private visible = false;
  private dirty = false;
  private lastUnits: readonly UnitState[] = [];
  private lastWorld?: TacticalWorld;

  constructor(
    private readonly scene: Scene,
    private readonly getActorRoot?: (unitId: UnitId) => TransformNode | undefined,
  ) {
    this.mat = new StandardMaterial('vision-beam-mat', scene);
    this.mat.emissiveColor = BEAM_COLOR;
    this.mat.diffuseColor = BEAM_COLOR;
    this.mat.disableLighting = true;
    this.mat.backFaceCulling = false;
    this.mat.alpha = 1;
    this.mat.useAlphaFromDiffuseTexture = false;
    this.mat.zOffset = -2;

    // While visible, track live actor transforms so enemy turns show evolving sight zones.
    this.renderObs = scene.onBeforeRenderObservable.add(() => {
      if (!this.visible || !this.lastWorld || !this.getActorRoot) return;
      if (this.dirty || this.hasPoseMoved()) {
        this.rebuild();
      }
    });
  }

  getTuning(): VisionBeamTuning {
    return { ...this.tuning };
  }

  setTuning(patch: Partial<VisionBeamTuning>): void {
    this.tuning = { ...this.tuning, ...patch };
    this.dirty = true;
    if (this.visible) {
      this.rebuild();
    }
  }

  setVisible(visible: boolean): void {
    if (this.visible === visible) return;
    this.visible = visible;
    if (visible && (this.dirty || this.hasPoseMoved())) {
      this.rebuild();
    } else {
      this.root?.setEnabled(visible);
    }
  }

  sync(units: readonly UnitState[], world: TacticalWorld | undefined): void {
    this.lastUnits = units;
    this.lastWorld = world;
    this.dirty = true;
    if (this.visible) {
      this.rebuild();
    }
  }

  private getPose(unit: UnitState): BeamPose {
    const root = this.getActorRoot?.(unit.id);
    if (root) {
      return { x: root.position.x, y: root.position.y, z: root.position.z, facing: root.rotation.y };
    }
    return { x: unit.position.x, y: unit.position.y, z: unit.position.z, facing: unit.facing ?? 0 };
  }

  private hasPoseMoved(): boolean {
    let envCount = 0;
    for (const unit of this.lastUnits) {
      if (unit.ownerId !== ENV_OWNER_ID) continue;
      envCount++;
      const prev = this.lastPoses.get(unit.id);
      if (!prev) return true;
      const cur = this.getPose(unit);
      if (
        Math.abs(cur.x - prev.x) > 0.02
        || Math.abs(cur.y - prev.y) > 0.02
        || Math.abs(cur.z - prev.z) > 0.02
        || Math.abs(cur.facing - prev.facing) > 0.01
      ) {
        return true;
      }
    }
    return envCount !== this.lastPoses.size;
  }

  private rebuild(): void {
    this.clear();
    this.dirty = false;
    this.lastPoses.clear();
    const world = this.lastWorld;
    if (!world) return;

    const envUnits = this.lastUnits.filter(u => u.ownerId === ENV_OWNER_ID);
    if (envUnits.length === 0) return;

    const root = new TransformNode('vision-overlay-root', this.scene);
    this.root = root;

    for (const unit of envUnits) {
      const pose = this.getPose(unit);
      this.lastPoses.set(unit.id, pose);
      const beam = buildVisionBeam({ x: pose.x, y: pose.y, z: pose.z }, pose.facing, {
        ...this.tuning,
        world,
      });
      const samples = sampleVisionGroundGrid(beam, world, GRID_COLS, GRID_ROWS);

      const positions: number[] = [];
      const colors: number[] = [];
      const indices: number[] = [];

      for (const s of samples) {
        positions.push(s.point.x, s.point.y + SURFACE_LIFT_Y, s.point.z);
        colors.push(BEAM_COLOR.r, BEAM_COLOR.g, BEAM_COLOR.b, s.alpha * MAX_BEAM_ALPHA);
      }

      const emitTri = (a: number, b: number, c: number) => {
        const sa = samples[a]!;
        const sb = samples[b]!;
        const sc = samples[c]!;
        if (sa.alpha <= 0 && sb.alpha <= 0 && sc.alpha <= 0) return;
        indices.push(a, b, c);
      };

      for (let r = 0; r < GRID_ROWS - 1; r++) {
        for (let c = 0; c < GRID_COLS - 1; c++) {
          const i00 = r * GRID_COLS + c;
          const i10 = i00 + 1;
          const i01 = i00 + GRID_COLS;
          const i11 = i01 + 1;
          emitTri(i00, i10, i11);
          emitTri(i00, i11, i01);
        }
      }

      if (indices.length === 0) continue;

      const mesh = new Mesh(`vision-beam-${unit.id}`, this.scene);
      const vd = new VertexData();
      vd.positions = positions;
      vd.colors = colors;
      vd.indices = indices;
      vd.applyToMesh(mesh);
      mesh.hasVertexAlpha = true;
      mesh.material = this.mat;
      mesh.isPickable = false;
      mesh.parent = root;
    }
  }

  clear(): void {
    this.root?.dispose(false, true);
    this.root = undefined;
  }

  dispose(): void {
    this.scene.onBeforeRenderObservable.remove(this.renderObs);
    this.clear();
    this.mat.dispose();
  }
}
