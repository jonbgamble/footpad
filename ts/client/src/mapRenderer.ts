import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh';
import { VertexBuffer } from '@babylonjs/core/Meshes/buffer';
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder';
import { CreateCylinder } from '@babylonjs/core/Meshes/Builders/cylinderBuilder';
import { CreateGround } from '@babylonjs/core/Meshes/Builders/groundBuilder';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { Scene } from '@babylonjs/core/scene';
import { type ColliderPart, type MapDef, type PropCatalog, TacticalLayer, type TerrainDef } from 'lib/map';

/**
 * Renders a shared MapDef + PropCatalog into a Babylon.js scene.
 * When a PropArchetype omits renderMesh, falls back to shaded primitives built from its colliders.
 *
 * TODO(scalability): Add granular `upsertProp`, `removeProp`, and `setPropTransform` methods
 * (plus RigLibrary-backed async `renderMesh` instancing) before maps grow large or use .glb props,
 * so editor prop edits don't dispose and rebuild the entire MapRenderer.
 */
export class MapRenderer {
  readonly root: TransformNode;
  readonly ground: Mesh;
  private readonly walkables = new Set<AbstractMesh>();
  private readonly propNodes = new Map<string, TransformNode>();
  private readonly materials = new Map<string, StandardMaterial>();

  constructor(
    private readonly scene: Scene,
    map: MapDef,
    catalog: PropCatalog,
  ) {
    this.root = new TransformNode(`map-${map.id}`, scene);
    this.ground = buildTerrainMesh(map.terrain, scene);
    this.ground.parent = this.root;
    this.walkables.add(this.ground);

    for (const prop of map.props) {
      if (prop.active === false) continue;
      const arch = catalog[prop.archetype];
      if (!arch) continue;

      const node = new TransformNode(`prop-${prop.id}`, scene);
      node.parent = this.root;
      node.position.set(prop.pos.x, prop.pos.y, prop.pos.z);
      node.rotation.set(prop.rotX ?? 0, prop.rotY ?? 0, prop.rotZ ?? 0);
      if (prop.scale) node.scaling.set(prop.scale.x, prop.scale.y, prop.scale.z);
      this.propNodes.set(prop.id, node);

      arch.colliders.forEach((part, idx) => {
        const mesh = buildColliderMesh(`prop-${prop.id}-${idx}`, part, scene);
        if (!mesh) return;
        mesh.parent = node;
        mesh.material = this.materialForPart(part);
        mesh.isPickable = true;
        mesh.metadata = { propId: prop.id };
        if ((part.layers & TacticalLayer.WALKABLE) !== 0) this.walkables.add(mesh);
      });
    }
  }

  getPropNode(propId: string): TransformNode | undefined {
    return this.propNodes.get(propId);
  }

  updateTerrainHeights(terrain: Extract<TerrainDef, { kind: 'heightfield' }>): void {
    const positions = this.ground.getVerticesData(VertexBuffer.PositionKind);
    const indices = this.ground.getIndices();
    if (!positions || !indices) return;
    const count = terrain.cols * terrain.rows;
    for (let i = 0; i < count; i++) {
      positions[i * 3 + 1] = terrain.heights[i] ?? 0;
    }
    const normals = new Float32Array(positions.length);
    VertexData.ComputeNormals(positions, indices, normals);
    this.ground.updateVerticesData(VertexBuffer.PositionKind, positions);
    this.ground.updateVerticesData(VertexBuffer.NormalKind, normals);
    this.ground.refreshBoundingInfo();
  }

  isWalkable(mesh: AbstractMesh): boolean {
    return this.walkables.has(mesh);
  }

  dispose(): void {
    this.walkables.clear();
    this.propNodes.clear();
    this.materials.clear();
    this.root.dispose(false, true);
  }

  private materialForPart(part: ColliderPart): StandardMaterial {
    const surface = part.surface ?? 'stone';
    const blocksLos = (part.layers & TacticalLayer.LOS) !== 0;
    const blocksMove = (part.layers & TacticalLayer.MOVE) !== 0;
    const key = `${surface}-${blocksLos ? 'los' : 'clear'}-${blocksMove ? 'solid' : 'pass'}`;
    let mat = this.materials.get(key);
    if (mat) return mat;

    mat = new StandardMaterial(`map-mat-${key}`, this.scene);
    mat.specularColor = new Color3(0.08, 0.08, 0.08);
    if (surface === 'wood') mat.diffuseColor = new Color3(0.46, 0.33, 0.21);
    else if (surface === 'grass') mat.diffuseColor = new Color3(0.24, 0.42, 0.24);
    else if (surface === 'dirt') mat.diffuseColor = new Color3(0.44, 0.36, 0.26);
    else if (surface === 'water') mat.diffuseColor = new Color3(0.18, 0.36, 0.48);
    else mat.diffuseColor = new Color3(0.46, 0.48, 0.5);

    if (!blocksMove && blocksLos) {
      // Foliage / bush / canopy: slightly translucent so units inside stay legible.
      mat.alpha = 0.72;
    } else if (!blocksLos && blocksMove) {
      // See-through barrier (e.g. iron bars).
      mat.diffuseColor = new Color3(0.28, 0.32, 0.36);
      mat.alpha = 0.52;
    }

    this.materials.set(key, mat);
    return mat;
  }
}

export function buildColliderMesh(name: string, part: ColliderPart, scene: Scene): Mesh | undefined {
  const s = part.shape;
  if (s.kind === 'box') {
    const mesh = CreateBox(
      name,
      { width: s.halfExtents.x * 2, height: s.halfExtents.y * 2, depth: s.halfExtents.z * 2 },
      scene,
    );
    mesh.position.set(s.center.x, s.center.y, s.center.z);
    return mesh;
  }
  if (s.kind === 'cylinder') {
    const mesh = CreateCylinder(name, { diameter: s.radius * 2, height: s.height, tessellation: 18 }, scene);
    mesh.position.set(s.base.x, s.base.y + s.height / 2, s.base.z);
    return mesh;
  }
  const mesh = new Mesh(name, scene);
  const vd = new VertexData();
  vd.positions = s.positions;
  vd.indices = s.indices;
  const normals: number[] = [];
  VertexData.ComputeNormals(s.positions, s.indices, normals);
  vd.normals = normals;
  vd.applyToMesh(mesh);
  return mesh;
}

function buildTerrainMesh(terrain: TerrainDef, scene: Scene): Mesh {
  if (terrain.kind === 'flat') {
    const mesh = CreateGround('ground', { width: terrain.width, height: terrain.depth }, scene);
    mesh.position.y = terrain.y ?? 0;
    mesh.material = createBoardMaterial(scene, terrain.width, terrain.depth);
    return mesh;
  }

  const { cols, rows, cellSize, originX, originZ, heights } = terrain;
  const positions = new Float32Array(cols * rows * 3);
  const uvs = new Float32Array(cols * rows * 2);
  const indices: number[] = [];

  for (let rz = 0; rz < rows; rz++) {
    for (let cx = 0; cx < cols; cx++) {
      const i = rz * cols + cx;
      positions[i * 3] = originX + cx * cellSize;
      positions[i * 3 + 1] = heights[i] ?? 0;
      positions[i * 3 + 2] = originZ + rz * cellSize;
      uvs[i * 2] = cx / (cols - 1);
      uvs[i * 2 + 1] = rz / (rows - 1);
    }
  }

  for (let rz = 0; rz < rows - 1; rz++) {
    for (let cx = 0; cx < cols - 1; cx++) {
      const a = rz * cols + cx;
      const b = a + 1;
      const c = a + cols;
      const d = c + 1;
      indices.push(a, b, c, b, d, c);
    }
  }

  const normals: number[] = [];
  VertexData.ComputeNormals(positions, indices, normals);

  const vd = new VertexData();
  vd.positions = positions;
  vd.indices = indices;
  vd.normals = normals;
  vd.uvs = uvs;

  const mesh = new Mesh('ground', scene);
  vd.applyToMesh(mesh, true);
  mesh.material = createBoardMaterial(scene, (cols - 1) * cellSize, (rows - 1) * cellSize);
  return mesh;
}

export function createBoardMaterial(scene: Scene, width: number, depth: number): StandardMaterial {
  const size = 256;
  const tex = new DynamicTexture('boardGrid', { width: size, height: size }, scene, true);
  const ctx = tex.getContext();
  ctx.fillStyle = '#2d3733';
  ctx.fillRect(0, 0, size, size);

  // Subtle 1m subdivisions inside each 5m tactical cell.
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.05)';
  ctx.lineWidth = 1;
  for (let i = 1; i < 5; i++) {
    const p = (size / 5) * i;
    ctx.beginPath();
    ctx.moveTo(p, 0);
    ctx.lineTo(p, size);
    ctx.moveTo(0, p);
    ctx.lineTo(size, p);
    ctx.stroke();
  }

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.lineWidth = 2;
  ctx.strokeRect(0, 0, size, size);
  tex.update();
  tex.uScale = width / 5;
  tex.vScale = depth / 5;

  const mat = new StandardMaterial('boardMat', scene);
  mat.diffuseTexture = tex;
  mat.specularColor = new Color3(0.08, 0.08, 0.08);
  return mat;
}
