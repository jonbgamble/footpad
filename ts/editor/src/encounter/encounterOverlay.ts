import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder';
import { CreateCylinder } from '@babylonjs/core/Meshes/Builders/cylinderBuilder';
import { CreateLines } from '@babylonjs/core/Meshes/Builders/linesBuilder';
import { CreateSphere } from '@babylonjs/core/Meshes/Builders/sphereBuilder';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { Scene } from '@babylonjs/core/scene';
import type { EncounterDef } from 'lib/encounter.ts';
import type { PropCatalog } from 'lib/map.ts';
import { createPropSelectionHighlight, PropGhostController } from '../propEditor.ts';

export type EncounterSelection =
  | { kind: 'zone'; id: string }
  | { kind: 'spawn'; podId: string; id: string }
  | { kind: 'node'; podId: string; id: string }
  | { kind: 'edge'; podId: string; index: number }
  | { kind: 'prop'; id: string }
  | undefined;

const POD_COLORS = [
  new Color3(0.95, 0.38, 0.35),
  new Color3(0.98, 0.62, 0.25),
  new Color3(0.85, 0.42, 0.92),
  new Color3(0.96, 0.35, 0.64),
];

export class EncounterOverlay {
  private root?: TransformNode;
  private propSelection?: TransformNode;
  private readonly ghost: PropGhostController;
  private readonly mats: StandardMaterial[] = [];

  constructor(private readonly scene: Scene) {
    this.ghost = new PropGhostController(scene);
  }

  setGhost(archetypeId: string | undefined, catalog: PropCatalog,
    pos?: { x: number; y: number; z: number }): void
  {
    this.ghost.set(archetypeId, catalog, pos);
  }

  sync(
    enc: EncounterDef,
    selection: EncounterSelection,
    activePodId?: string,
    pendingEdgeFrom?: string,
    catalog?: PropCatalog,
  ): void {
    this.clear();
    const root = new TransformNode('encounter-overlay', this.scene);
    this.root = root;

    if (selection?.kind === 'prop' && catalog) {
      const prop = enc.props?.find(p => p.id === selection.id);
      if (prop) this.propSelection = createPropSelectionHighlight(this.scene, prop, catalog);
    }

    // 1. Zones (currently deploy only for 'assault')
    for (const z of enc.zones) {
      if (z.shape.kind !== 'box' && z.shape.kind !== 'cylinder') continue;
      const selected = selection?.kind === 'zone' && selection.id === z.id;
      const mat = this.makeMat(`ez-mat-${z.id}`, new Color3(0.25, 0.78, 0.95), selected ? 0.42 : 0.22);
      const mesh = z.shape.kind === 'box'
        ? CreateBox(
          `ez-${z.id}`,
          {
            width: Math.max(0.4, z.shape.max.x - z.shape.min.x),
            height: Math.max(0.4, z.shape.max.y - z.shape.min.y),
            depth: Math.max(0.4, z.shape.max.z - z.shape.min.z),
          },
          this.scene,
        )
        : CreateCylinder(
          `ez-${z.id}`,
          { diameter: z.shape.radius * 2, height: Math.max(0.4, z.shape.height), tessellation: 24 },
          this.scene,
        );
      if (z.shape.kind === 'box') {
        mesh.position.set(
          (z.shape.min.x + z.shape.max.x) * 0.5,
          (z.shape.min.y + z.shape.max.y) * 0.5,
          (z.shape.min.z + z.shape.max.z) * 0.5,
        );
      } else {
        mesh.position.set(z.shape.base.x, z.shape.base.y + z.shape.height * 0.5, z.shape.base.z);
      }
      mesh.material = mat;
      mesh.isPickable = true;
      mesh.metadata = { encPick: { kind: 'zone', id: z.id } };
      mesh.parent = root;
    }

    // 2. Pods, member spawns & per-pod waypoint graphs
    enc.pods.forEach((pod, podIdx) => {
      const podColor = POD_COLORS[podIdx % POD_COLORS.length]!;
      const isActive = pod.id === activePodId;

      for (const s of pod.units) {
        const selected = selection?.kind === 'spawn' && selection.podId === pod.id
          && selection.id === s.id;
        const mat = this.makeMat(`es-mat-${s.id}`, podColor, selected ? 0.95 : 0.72, selected ? 0.45 : 0.15);
        const cyl = CreateCylinder(
          `es-${s.id}`,
          { diameter: selected ? 0.95 : 0.8, height: 1.7, tessellation: 16 },
          this.scene,
        );
        cyl.position.set(s.position.x, s.position.y + 0.85, s.position.z);
        cyl.material = mat;
        cyl.isPickable = true;
        cyl.metadata = { encPick: { kind: 'spawn', podId: pod.id, id: s.id } };
        cyl.parent = root;
      }

      const graph = pod.waypointGraph;
      if (!graph) return;
      const baseColor = isActive ? new Color3(0.98, 0.82, 0.35) : new Color3(0.55, 0.58, 0.65);

      graph.edges.forEach((edge, index) => {
        const a = graph.nodes[edge.from];
        const b = graph.nodes[edge.to];
        if (!a || !b) return;
        const from = new Vector3(a.x, a.y + 0.35, a.z);
        const to = new Vector3(b.x, b.y + 0.35, b.z);
        const selected = selection?.kind === 'edge' && selection.podId === pod.id
          && selection.index === index;

        const line = CreateLines(`ee-${pod.id}-${index}`, { points: [from, to] }, this.scene);
        line.color = selected ? new Color3(0.45, 0.95, 1) : baseColor;
        line.isPickable = false;
        line.parent = root;

        const dir = to.subtract(from);
        const len = dir.length();
        if (len > 0.6) {
          dir.scaleInPlace(1 / len);
          const side = new Vector3(-dir.z, 0, dir.x).scale(0.18);
          const tip = to.subtract(dir.scale(0.32));
          const back = tip.subtract(dir.scale(0.32));
          const arrow = CreateLines(
            `ee-arr-${pod.id}-${index}`,
            { points: [back.add(side), tip, back.subtract(side)] },
            this.scene,
          );
          arrow.color = line.color;
          arrow.isPickable = false;
          arrow.parent = root;
        }
      });

      for (const [id, pos] of Object.entries(graph.nodes)) {
        const selected = selection?.kind === 'node' && selection.podId === pod.id && selection.id === id;
        const pending = isActive && pendingEdgeFrom === id;
        const color = pending
          ? new Color3(0.35, 0.95, 0.5)
          : selected
          ? new Color3(0.45, 0.95, 1)
          : baseColor;
        const mat = this.makeMat(`en-mat-${pod.id}-${id}`, color, isActive ? 1 : 0.6, isActive ? 0.35 : 0.15);
        const sphere = CreateSphere(
          `en-${pod.id}-${id}`,
          { diameter: selected || pending ? 0.65 : isActive ? 0.48 : 0.36 },
          this.scene,
        );
        sphere.position.set(pos.x, pos.y + 0.35, pos.z);
        sphere.material = mat;
        sphere.isPickable = true;
        sphere.metadata = { encPick: { kind: 'node', podId: pod.id, id } };
        sphere.parent = root;
      }
    });
  }

  private makeMat(name: string, color: Color3, alpha: number, emissiveScale = 0.2): StandardMaterial {
    const mat = new StandardMaterial(name, this.scene);
    mat.diffuseColor = color;
    mat.emissiveColor = color.scale(emissiveScale);
    mat.alpha = alpha;
    mat.specularColor = Color3.Black();
    this.mats.push(mat);
    return mat;
  }

  private clear(): void {
    this.root?.dispose(false, true);
    this.root = undefined;
    this.propSelection?.dispose(false, true);
    this.propSelection = undefined;
    for (const m of this.mats) m.dispose();
    this.mats.length = 0;
  }

  dispose(): void {
    this.clear();
    this.ghost.dispose();
  }
}
