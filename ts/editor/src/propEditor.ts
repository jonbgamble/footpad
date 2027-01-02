import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { Scene } from '@babylonjs/core/scene';
import { buildColliderMesh, type MapRenderer } from 'client/mapRenderer.ts';
import type { PropCatalog, PropInstance } from 'lib/map.ts';
import type { Vec3 } from 'lib/math.ts';
import type { TacticalWorld } from 'lib/world.ts';

export function snapCoord(v: number, step: number): number {
  return step > 0 ? Math.round(v / step) * step : Math.round(v * 100) / 100;
}

export function pickWalkablePoint(
  scene: Scene,
  renderer: MapRenderer | undefined,
  world: TacticalWorld | undefined,
  x: number,
  y: number,
  opts?: { gridSnap?: number; snapToGround?: boolean; ignorePropId?: string },
): Vec3 | undefined {
  if (!renderer) return undefined;
  const ignorePropId = opts?.ignorePropId;
  const pick = scene.pick(
    x,
    y,
    (m: AbstractMesh) =>
      renderer.isWalkable(m)
      && (!ignorePropId || (m.metadata as { propId?: string } | null)?.propId !== ignorePropId),
  );
  if (!pick?.hit || !pick.pickedPoint) return undefined;
  const px = snapCoord(pick.pickedPoint.x, opts?.gridSnap ?? 0);
  const pz = snapCoord(pick.pickedPoint.z, opts?.gridSnap ?? 0);
  const snapToGround = opts?.snapToGround ?? true;
  const py = snapToGround && world
    ? ((world.sampleGround(px, pz, pick.pickedPoint.y + 0.25, ignorePropId)
      ?? world.sampleGround(px, pz, undefined, ignorePropId))?.y ?? pick.pickedPoint.y)
    : pick.pickedPoint.y;
  return { x: px, y: Math.round(py * 100) / 100, z: pz };
}

export class PropGhostController {
  private node?: TransformNode;
  private archetypeId?: string;

  constructor(private readonly scene: Scene) {}

  set(archetypeId: string | undefined, catalog: PropCatalog, pos?: Vec3): void {
    const arch = archetypeId ? catalog[archetypeId] : undefined;
    if (!archetypeId || !pos || !arch || arch.colliders.length === 0) {
      this.clear();
      return;
    }

    if (this.node && this.archetypeId === archetypeId) {
      this.node.position.set(pos.x, pos.y, pos.z);
      return;
    }

    this.clear();
    const root = new TransformNode('editor-ghost', this.scene);
    root.position.set(pos.x, pos.y, pos.z);
    const mat = new StandardMaterial('editor-ghost-mat', this.scene);
    mat.diffuseColor = new Color3(0.45, 0.92, 1);
    mat.alpha = 0.45;
    mat.specularColor = Color3.Black();

    arch.colliders.forEach((part, idx) => {
      const mesh = buildColliderMesh(`ghost-${idx}`, part, this.scene);
      if (!mesh) return;
      mesh.parent = root;
      mesh.isPickable = false;
      mesh.material = mat;
    });
    this.node = root;
    this.archetypeId = archetypeId;
  }

  clear(): void {
    this.node?.dispose(false, true);
    this.node = undefined;
    this.archetypeId = undefined;
  }

  dispose(): void {
    this.clear();
  }
}

export function createPropSelectionHighlight(
  scene: Scene,
  prop: PropInstance,
  catalog: PropCatalog,
): TransformNode | undefined {
  const arch = catalog[prop.archetype];
  if (!arch || arch.colliders.length === 0) return undefined;

  const root = new TransformNode('editor-selection', scene);
  root.position.set(prop.pos.x, prop.pos.y, prop.pos.z);
  root.rotation.set(prop.rotX ?? 0, prop.rotY ?? 0, prop.rotZ ?? 0);
  if (prop.scale) root.scaling.set(prop.scale.x, prop.scale.y, prop.scale.z);

  const mat = new StandardMaterial('editor-sel-mat', scene);
  mat.emissiveColor = new Color3(0.43, 0.91, 1);
  mat.disableLighting = true;
  mat.wireframe = true;

  arch.colliders.forEach((part, idx) => {
    const mesh = buildColliderMesh(`sel-${idx}`, part, scene);
    if (!mesh) return;
    mesh.parent = root;
    mesh.isPickable = false;
    mesh.scaling.scaleInPlace(1.03);
    mesh.material = mat;
  });
  return root;
}
