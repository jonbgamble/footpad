import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { CreateCylinder } from '@babylonjs/core/Meshes/Builders/cylinderBuilder';
import { CreateLines } from '@babylonjs/core/Meshes/Builders/linesBuilder';
import type { LinesMesh } from '@babylonjs/core/Meshes/linesMesh';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { Scene } from '@babylonjs/core/scene';
import { buildColliderMesh } from 'client/mapRenderer';
import { type MapDef, type PropCatalog, TacticalLayer, type TerrainDef } from 'lib/map';
import type { Vec3 } from 'lib/math';
import { sampleTerrain } from 'lib/terrain';
import type { LosResult, PathResult } from 'lib/world';
import type { EditorSelection, StoreChange } from './mapStore.ts';

export interface OverlayOptions {
  showColliders: boolean;
}

/**
 * Renders editor-only overlays: selection highlights, placement ghosts,
 * collider wireframes, and TacticalWorld test results.
 */
export class MapOverlay {
  private collidersRoot?: TransformNode;
  private selectionNode?: TransformNode;
  private ghostNode?: TransformNode;
  private ghostArchetypeId?: string;
  private brushRing?: LinesMesh;
  private testRoot?: TransformNode;
  private readonly ownedMats: StandardMaterial[] = [];

  constructor(private readonly scene: Scene) {}

  sync(
    map: MapDef,
    catalog: PropCatalog,
    selection: EditorSelection,
    opts: OverlayOptions,
    change: StoreChange = 'overlay',
  ): void {
    if (change !== 'gesture' && change !== 'selection') {
      this.syncColliders(map, catalog, opts.showColliders);
    }
    this.syncSelection(map, catalog, selection);
  }

  setGhost(archetypeId: string | undefined, catalog: PropCatalog, pos?: Vec3): void {
    const arch = archetypeId ? catalog[archetypeId] : undefined;
    if (!archetypeId || !pos || !arch || arch.colliders.length === 0) {
      this.ghostNode?.dispose(false, true);
      this.ghostNode = undefined;
      this.ghostArchetypeId = undefined;
      return;
    }

    if (this.ghostNode && this.ghostArchetypeId === archetypeId) {
      this.ghostNode.position.set(pos.x, pos.y, pos.z);
      return;
    }

    this.ghostNode?.dispose(false, true);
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
    this.ghostNode = root;
    this.ghostArchetypeId = archetypeId;
  }

  setBrushRing(pos?: Vec3, radius?: number, terrain?: TerrainDef): void {
    if (!pos || !radius || radius <= 0) {
      this.brushRing?.dispose();
      this.brushRing = undefined;
      return;
    }
    const segs = 36;
    const pts: Vector3[] = [];
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const x = pos.x + Math.cos(a) * radius;
      const z = pos.z + Math.sin(a) * radius;
      const y = (terrain ? sampleTerrain(terrain, x, z)?.y : undefined) ?? pos.y;
      pts.push(new Vector3(x, y + 0.08, z));
    }
    if (this.brushRing) {
      CreateLines('editor-brush-ring', { points: pts, instance: this.brushRing });
      this.brushRing.refreshBoundingInfo();
    } else {
      this.brushRing = CreateLines('editor-brush-ring', { points: pts, updatable: true }, this.scene);
      this.brushRing.color = new Color3(0.43, 0.91, 1);
      this.brushRing.isPickable = false;
    }
  }

  showTestResult(from?: Vec3, to?: Vec3, path?: PathResult, los?: LosResult): void {
    this.testRoot?.dispose(false, true);
    this.testRoot = undefined;
    if (!from) return;

    const root = new TransformNode('editor-test', this.scene);
    const mkPin = (name: string, p: Vec3, color: Color3) => {
      const m = CreateCylinder(name, { diameter: 0.7, height: 1.6, tessellation: 14 }, this.scene);
      m.position.set(p.x, p.y + 0.8, p.z);
      m.isPickable = false;
      const mat = new StandardMaterial(`${name}-mat`, this.scene);
      mat.diffuseColor = color;
      mat.alpha = 0.65;
      m.material = mat;
      m.parent = root;
    };

    mkPin('test-a', from, new Color3(0.35, 0.85, 1));
    if (to) {
      mkPin('test-b', to, new Color3(0.98, 0.72, 0.2));

      if (path?.reachable && path.points.length >= 2) {
        const line = CreateLines(
          'test-path',
          { points: path.points.map(p => new Vector3(p.x, p.y + 0.12, p.z)) },
          this.scene,
        );
        line.color = new Color3(0.35, 0.95, 0.5);
        line.isPickable = false;
        line.parent = root;
      }

      if (los) {
        const eyeA = new Vector3(from.x, from.y + 1.6, from.z);
        const end = los.clear
          ? new Vector3(to.x, to.y + 1.3, to.z)
          : new Vector3(
            los.blockedBy?.point.x ?? to.x,
            los.blockedBy?.point.y ?? to.y + 1.3,
            los.blockedBy?.point.z ?? to.z,
          );
        const losLine: LinesMesh = CreateLines('test-los', { points: [eyeA, end] }, this.scene);
        losLine.color = los.clear ? new Color3(0.45, 0.95, 1) : new Color3(0.98, 0.3, 0.3);
        losLine.isPickable = false;
        losLine.parent = root;
      }
    }
    this.testRoot = root;
  }

  dispose(): void {
    this.collidersRoot?.dispose(false, true);
    this.selectionNode?.dispose(false, true);
    this.ghostNode?.dispose(false, true);
    this.brushRing?.dispose();
    this.testRoot?.dispose(false, true);
    for (const m of this.ownedMats) m.dispose();
    this.ownedMats.length = 0;
  }

  private syncColliders(map: MapDef, catalog: PropCatalog, visible: boolean): void {
    this.collidersRoot?.dispose(false, true);
    this.collidersRoot = undefined;
    for (const m of this.ownedMats) m.dispose();
    this.ownedMats.length = 0;
    if (!visible) return;

    const root = new TransformNode('editor-colliders', this.scene);
    const makeMat = (name: string, color: Color3) => {
      const m = new StandardMaterial(name, this.scene);
      m.emissiveColor = color;
      m.disableLighting = true;
      m.wireframe = true;
      this.ownedMats.push(m);
      return m;
    };
    const matMove = makeMat('ed-col-move', new Color3(0.98, 0.72, 0.2));
    const matLos = makeMat('ed-col-los', new Color3(0.3, 0.9, 0.45));
    const matWalk = makeMat('ed-col-walk', new Color3(0.3, 0.85, 0.98));

    for (const prop of map.props) {
      const arch = catalog[prop.archetype];
      if (!arch) continue;
      const node = new TransformNode(`ed-col-${prop.id}`, this.scene);
      node.parent = root;
      node.position.set(prop.pos.x, prop.pos.y, prop.pos.z);
      node.rotation.set(prop.rotX ?? 0, prop.rotY ?? 0, prop.rotZ ?? 0);
      if (prop.scale) node.scaling.set(prop.scale.x, prop.scale.y, prop.scale.z);

      arch.colliders.forEach((part, idx) => {
        const mesh = buildColliderMesh(`ed-col-${prop.id}-${idx}`, part, this.scene);
        if (!mesh) return;
        mesh.parent = node;
        mesh.isPickable = false;
        mesh.material = (part.layers & TacticalLayer.WALKABLE) !== 0
          ? matWalk
          : (part.layers & TacticalLayer.MOVE) !== 0
          ? matMove
          : matLos;
      });
    }
    this.collidersRoot = root;
  }

  private syncSelection(map: MapDef, catalog: PropCatalog, selection: EditorSelection): void {
    this.selectionNode?.dispose(false, true);
    this.selectionNode = undefined;
    if (!selection || selection.kind !== 'prop') return;
    const prop = map.props.find(p => p.id === selection.id);
    if (!prop) return;
    const arch = catalog[prop.archetype];
    if (!arch || arch.colliders.length === 0) return;

    const root = new TransformNode('editor-selection', this.scene);
    root.position.set(prop.pos.x, prop.pos.y, prop.pos.z);
    root.rotation.set(prop.rotX ?? 0, prop.rotY ?? 0, prop.rotZ ?? 0);
    if (prop.scale) root.scaling.set(prop.scale.x, prop.scale.y, prop.scale.z);

    const mat = new StandardMaterial('editor-sel-mat', this.scene);
    mat.emissiveColor = new Color3(0.43, 0.91, 1);
    mat.disableLighting = true;
    mat.wireframe = true;

    arch.colliders.forEach((part, idx) => {
      const mesh = buildColliderMesh(`sel-${idx}`, part, this.scene);
      if (!mesh) return;
      mesh.parent = root;
      mesh.isPickable = false;
      mesh.scaling.scaleInPlace(1.03);
      mesh.material = mat;
    });
    this.selectionNode = root;
  }
}
