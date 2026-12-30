import {
  TacticalLayer,
  type ColliderPart,
  type MapDef,
  type MapDynamicState,
  type PropCatalog,
  type PropInstance,
  type SurfaceKind,
  type TerrainDef,
  type ZoneDef,
  type ZoneShape,
} from './map';
import type { UnitId, UnitState, Vec3 } from './protocol';
import type { GroundSample, LosResult, PathResult, RaycastHit, TacticalWorld, UnitVolume } from './world';

const EPS = 1e-6;
const STEP_HEIGHT = 0.6;
const TERRAIN_LAYERS =
  TacticalLayer.MOVE | TacticalLayer.LOS | TacticalLayer.PROJECTILE | TacticalLayer.WALKABLE;

export const DEFAULT_UNIT_RADIUS = 0.4;
export const DEFAULT_UNIT_HEIGHT = 1.8;
export const DEFAULT_UNIT_EYE_HEIGHT = 1.6;

export function unitToVolume(unit: Pick<UnitState, 'id' | 'position'>): UnitVolume {
  return {
    id: unit.id,
    pos: unit.position,
    radius: DEFAULT_UNIT_RADIUS,
    height: DEFAULT_UNIT_HEIGHT,
    eyeHeight: DEFAULT_UNIT_EYE_HEIGHT,
  };
}

interface Aabb {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

// Row-major 3x3 rotation matrix R = Ry(rotY) * Rx(rotX) * Rz(rotZ).
type Mat3 = readonly [number, number, number, number, number, number, number, number, number];

type CompiledShape =
  | {
      kind: 'box';
      center: Vec3;
      halfExtents: Vec3;
      pos: Vec3;
      mat: Mat3;
      scale: Vec3;
    }
  | {
      kind: 'cylinder';
      base: Vec3;
      radius: number;
      height: number;
      pos?: Vec3;
      mat?: Mat3;
      localBase?: Vec3;
      localRadius?: number;
      localHeight?: number;
      scale?: Vec3;
    }
  | {
      kind: 'mesh';
      positions: Float32Array;
      indices: Uint32Array;
    };

interface CompiledCollider {
  propId: string;
  layers: number;
  surface: SurfaceKind;
  aabb: Aabb;
  shape: CompiledShape;
}

export function createTacticalWorld(map: MapDef, catalog: PropCatalog): TacticalWorld {
  const staticColliders: CompiledCollider[] = [];
  const dynamicProps = new Map<string, PropInstance>();
  const dynamicColliders = new Map<string, CompiledCollider[]>();
  const disabledProps = new Set<string>();

  for (const prop of map.props) {
    if (prop.active === false) disabledProps.add(prop.id);
    if (prop.dynamic) {
      dynamicProps.set(prop.id, { ...prop });
      dynamicColliders.set(prop.id, compileProp(prop, catalog));
    } else {
      staticColliders.push(...compileProp(prop, catalog));
    }
  }

  function* activeColliders(layerMask: number): Generator<CompiledCollider> {
    for (const c of staticColliders) {
      if ((c.layers & layerMask) !== 0 && !disabledProps.has(c.propId)) yield c;
    }
    for (const [id, list] of dynamicColliders) {
      if (disabledProps.has(id)) continue;
      for (const c of list) {
        if ((c.layers & layerMask) !== 0) yield c;
      }
    }
  }

  function sampleGround(x: number, z: number, yHint?: number): GroundSample | undefined {
    const maxY = yHint !== undefined ? yHint + STEP_HEIGHT : map.bounds.max.y + 10;
    let best: GroundSample | undefined;

    const base = sampleTerrain(map.terrain, x, z);
    if (base && base.y <= maxY + EPS) best = base;

    const rayOrigin: Vec3 = { x, y: maxY + 0.05, z };
    const down: Vec3 = { x: 0, y: -1, z: 0 };
    const maxDist = maxY - map.bounds.min.y + 10;

    for (const col of activeColliders(TacticalLayer.WALKABLE)) {
      if (x < col.aabb.minX - EPS || x > col.aabb.maxX + EPS) continue;
      if (z < col.aabb.minZ - EPS || z > col.aabb.maxZ + EPS) continue;
      const hit = raycastCollider(rayOrigin, down, maxDist, col);
      if (hit && hit.normal.y > 0.5 && hit.point.y <= maxY + EPS) {
        if (!best || hit.point.y > best.y) {
          best = { y: hit.point.y, normal: hit.normal, surface: col.surface, propId: col.propId };
        }
      }
    }
    return best;
  }

  function raycast(
    origin: Vec3,
    dir: Vec3,
    maxDist: number,
    layerMask: number,
    options?: { units?: readonly UnitVolume[]; ignoreUnitIds?: ReadonlySet<UnitId> },
  ): RaycastHit | undefined {
    const len = Math.hypot(dir.x, dir.y, dir.z);
    if (len < EPS || maxDist <= 0) return undefined;
    const ndir: Vec3 = { x: dir.x / len, y: dir.y / len, z: dir.z / len };

    let best: RaycastHit | undefined;
    let bestDist = maxDist;

    if ((layerMask & TERRAIN_LAYERS) !== 0) {
      const th = raycastTerrain(map.terrain, origin, ndir, bestDist);
      if (th && th.distance < bestDist) {
        bestDist = th.distance;
        best = th;
      }
    }

    for (const col of activeColliders(layerMask)) {
      if (!rayIntersectsAabb(origin, ndir, bestDist, col.aabb)) continue;
      const hit = raycastCollider(origin, ndir, bestDist, col);
      if (hit && hit.distance < bestDist) {
        bestDist = hit.distance;
        best = hit;
      }
    }

    if (options?.units) {
      for (const u of options.units) {
        if (options.ignoreUnitIds?.has(u.id)) continue;
        const hit = raycastCylinder(origin, ndir, bestDist, u.pos, u.radius, u.height);
        if (hit && hit.distance < bestDist) {
          bestDist = hit.distance;
          best = {
            distance: hit.distance,
            point: hit.point,
            normal: hit.normal,
            layers: TacticalLayer.MOVE | TacticalLayer.LOS | TacticalLayer.PROJECTILE,
            unitId: u.id,
          };
        }
      }
    }

    return best;
  }

  function checkLos(observer: UnitVolume, target: UnitVolume, blockers?: readonly UnitVolume[]): LosResult {
    const eye: Vec3 = { x: observer.pos.x, y: observer.pos.y + observer.eyeHeight, z: observer.pos.z };
    const dx = target.pos.x - observer.pos.x;
    const dz = target.pos.z - observer.pos.z;
    const horiz = Math.hypot(dx, dz) || 1;
    const px = -dz / horiz;
    const pz = dx / horiz;
    const shoulderOffset = target.radius * 0.65;

    const samples: Vec3[] = [
      { x: target.pos.x, y: target.pos.y + target.height * 0.9, z: target.pos.z },
      { x: target.pos.x, y: target.pos.y + target.height * 0.55, z: target.pos.z },
      {
        x: target.pos.x + px * shoulderOffset,
        y: target.pos.y + target.height * 0.72,
        z: target.pos.z + pz * shoulderOffset,
      },
      {
        x: target.pos.x - px * shoulderOffset,
        y: target.pos.y + target.height * 0.72,
        z: target.pos.z - pz * shoulderOffset,
      },
    ];

    const ignore = new Set<UnitId>([observer.id, target.id]);
    let clearCount = 0;
    let firstBlock: RaycastHit | undefined;

    for (const pt of samples) {
      const vx = pt.x - eye.x;
      const vy = pt.y - eye.y;
      const vz = pt.z - eye.z;
      const dist = Math.hypot(vx, vy, vz);
      if (dist < EPS) {
        clearCount++;
        continue;
      }
      const hit = raycast(eye, { x: vx, y: vy, z: vz }, dist - 0.02, TacticalLayer.LOS, {
        units: blockers,
        ignoreUnitIds: ignore,
      });
      if (!hit) clearCount++;
      else if (!firstBlock) firstBlock = hit;
    }

    const visibility = clearCount / samples.length;
    return {
      clear: clearCount > 0,
      visibility,
      blockedBy: clearCount === 0 ? firstBlock : undefined,
    };
  }

  function canStandAt(
    pos: Vec3,
    radius: number,
    height: number,
    units?: readonly UnitVolume[],
    ignoreUnitId?: UnitId,
  ): boolean {
    if (
      pos.x - radius < map.bounds.min.x ||
      pos.x + radius > map.bounds.max.x ||
      pos.z - radius < map.bounds.min.z ||
      pos.z + radius > map.bounds.max.z
    ) {
      return false;
    }

    const ground = sampleGround(pos.x, pos.z, pos.y);
    if (!ground || Math.abs(ground.y - pos.y) > STEP_HEIGHT + 0.05) return false;

    const minY = ground.y + 0.05;
    const maxY = ground.y + height;

    for (const col of activeColliders(TacticalLayer.MOVE)) {
      if (col.aabb.maxY < minY || col.aabb.minY > maxY) continue;
      if (
        col.aabb.maxX < pos.x - radius ||
        col.aabb.minX > pos.x + radius ||
        col.aabb.maxZ < pos.z - radius ||
        col.aabb.minZ > pos.z + radius
      ) {
        continue;
      }
      if (cylinderIntersectsCollider(pos.x, minY, maxY, pos.z, radius, col)) return false;
    }

    if (units) {
      for (const u of units) {
        if (u.id === ignoreUnitId) continue;
        if (u.pos.y + u.height < minY || u.pos.y > maxY) continue;
        const rSum = radius + u.radius;
        const dx = pos.x - u.pos.x;
        const dz = pos.z - u.pos.z;
        if (dx * dx + dz * dz < rSum * rSum) return false;
      }
    }

    return true;
  }

  function segmentWalkable(a: Vec3, b: Vec3, radius: number, height: number): boolean {
    const dist = Math.hypot(b.x - a.x, b.z - a.z);
    const steps = Math.max(1, Math.ceil(dist / 0.45));
    let prevY = a.y;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const x = a.x + (b.x - a.x) * t;
      const z = a.z + (b.z - a.z) * t;
      const g = sampleGround(x, z, prevY);
      if (!g || Math.abs(g.y - prevY) > STEP_HEIGHT) return false;
      if (!canStandAt({ x, y: g.y, z }, radius, height)) return false;
      prevY = g.y;
    }
    return true;
  }

  function findPath(from: Vec3, to: Vec3, radius: number, height: number, maxDist?: number): PathResult {
    const startG = sampleGround(from.x, from.z, from.y);
    const endG = sampleGround(to.x, to.z, to.y);
    if (!startG || !endG) return { reachable: false, points: [], length: 0 };

    const start: Vec3 = { x: from.x, y: startG.y, z: from.z };
    const goal: Vec3 = { x: to.x, y: endG.y, z: to.z };
    if (!canStandAt(goal, radius, height)) return { reachable: false, points: [], length: 0 };

    const straightDist = dist3(start, goal);
    if (straightDist < 0.05) return { reachable: true, points: [start], length: 0 };
    if ((!maxDist || straightDist <= maxDist) && segmentWalkable(start, goal, radius, height)) {
      return { reachable: true, points: [start, goal], length: straightDist };
    }

    // Phase 1 continuous-offset grid A* (1.0m step) + string-pulling.
    const step = 1.0;
    const gxGoal = Math.round((goal.x - start.x) / step);
    const gzGoal = Math.round((goal.z - start.z) / step);
    const keyOf = (gx: number, gz: number) => `${gx},${gz}`;

    const open = new Map<string, { gx: number; gz: number; pos: Vec3; g: number; f: number }>();
    const closed = new Set<string>();
    const cameFrom = new Map<string, string>();
    const posOf = new Map<string, Vec3>();

    const startKey = keyOf(0, 0);
    posOf.set(startKey, start);
    open.set(startKey, { gx: 0, gz: 0, pos: start, g: 0, f: straightDist });

    const dirs: ReadonlyArray<[number, number, number]> = [
      [1, 0, step],
      [-1, 0, step],
      [0, 1, step],
      [0, -1, step],
      [1, 1, step * Math.SQRT2],
      [1, -1, step * Math.SQRT2],
      [-1, 1, step * Math.SQRT2],
      [-1, -1, step * Math.SQRT2],
    ];

    let reachedKey: string | undefined;
    let expanded = 0;

    while (open.size > 0 && expanded < 4096) {
      let curKey = '';
      let cur!: { gx: number; gz: number; pos: Vec3; g: number; f: number };
      for (const [k, node] of open) {
        if (!cur || node.f < cur.f) {
          curKey = k;
          cur = node;
        }
      }
      open.delete(curKey);
      closed.add(curKey);
      expanded++;

      if (Math.abs(cur.gx - gxGoal) <= 1 && Math.abs(cur.gz - gzGoal) <= 1) {
        if (segmentWalkable(cur.pos, goal, radius, height)) {
          reachedKey = curKey;
          break;
        }
      }

      for (const [dx, dz, cost] of dirs) {
        const ngx = cur.gx + dx;
        const ngz = cur.gz + dz;
        const nKey = keyOf(ngx, ngz);
        if (closed.has(nKey)) continue;

        const ng = cur.g + cost;
        if (maxDist !== undefined && ng > maxDist + step) continue;

        const existing = open.get(nKey);
        if (existing && ng >= existing.g) continue;

        const nx = start.x + ngx * step;
        const nz = start.z + ngz * step;
        const ground = sampleGround(nx, nz, cur.pos.y);
        if (!ground || Math.abs(ground.y - cur.pos.y) > STEP_HEIGHT) continue;

        const nPos: Vec3 = { x: nx, y: ground.y, z: nz };
        if (!canStandAt(nPos, radius, height)) continue;
        if (!segmentWalkable(cur.pos, nPos, radius, height)) continue;

        posOf.set(nKey, nPos);
        cameFrom.set(nKey, curKey);
        open.set(nKey, { gx: ngx, gz: ngz, pos: nPos, g: ng, f: ng + dist3(nPos, goal) });
      }
    }

    if (!reachedKey) return { reachable: false, points: [], length: 0 };

    const raw: Vec3[] = [goal];
    let k: string | undefined = reachedKey;
    while (k) {
      raw.push(posOf.get(k)!);
      k = cameFrom.get(k);
    }
    raw.reverse();

    // Greedy string-pulling for smooth continuous waypoints.
    const smooth: Vec3[] = [raw[0]!];
    let anchor = 0;
    while (anchor < raw.length - 1) {
      let far = raw.length - 1;
      while (far > anchor + 1 && !segmentWalkable(raw[anchor]!, raw[far]!, radius, height)) {
        far--;
      }
      smooth.push(raw[far]!);
      anchor = far;
    }

    let length = 0;
    for (let i = 1; i < smooth.length; i++) length += dist3(smooth[i - 1]!, smooth[i]!);
    if (maxDist !== undefined && length > maxDist) return { reachable: false, points: [], length: 0 };

    return { reachable: true, points: smooth, length };
  }

  function zonesAt(point: Vec3): ZoneDef[] {
    return map.zones.filter((z) => pointInZone(point, z.shape));
  }

  function setPropActive(propId: string, active: boolean): void {
    if (active) disabledProps.delete(propId);
    else disabledProps.add(propId);
    const dyn = dynamicProps.get(propId);
    if (dyn) dyn.active = active;
  }

  function upsertDynamicProp(prop: PropInstance): void {
    const copy: PropInstance = { ...prop, dynamic: true };
    dynamicProps.set(prop.id, copy);
    dynamicColliders.set(prop.id, compileProp(copy, catalog));
    if (copy.active === false) disabledProps.add(prop.id);
    else disabledProps.delete(prop.id);
  }

  function removeDynamicProp(propId: string): void {
    dynamicProps.delete(propId);
    dynamicColliders.delete(propId);
    disabledProps.delete(propId);
  }

  function getDynamicState(): MapDynamicState {
    return {
      disabledProps: [...disabledProps],
      dynamicProps: [...dynamicProps.values()].map((p) => ({ ...p })),
    };
  }

  return {
    map,
    sampleGround,
    raycast,
    checkLos,
    canStandAt,
    findPath,
    zonesAt,
    setPropActive,
    upsertDynamicProp,
    removeDynamicProp,
    getDynamicState,
  };
}

// --- Compilation ---

function compileProp(prop: PropInstance, catalog: PropCatalog): CompiledCollider[] {
  const arch = catalog[prop.archetype];
  if (!arch) return [];
  const mat = rotationMatrix(prop.rotX ?? 0, prop.rotY ?? 0, prop.rotZ ?? 0);
  const scale = prop.scale ?? { x: 1, y: 1, z: 1 };
  const tilted = Boolean(prop.rotX || prop.rotZ);
  return arch.colliders.map((part) => compilePart(prop.id, part, prop.pos, mat, scale, tilted));
}

function compilePart(
  propId: string,
  part: ColliderPart,
  pos: Vec3,
  mat: Mat3,
  scale: Vec3,
  tilted: boolean,
): CompiledCollider {
  const surface = part.surface ?? 'stone';
  const s = part.shape;

  if (s.kind === 'box') {
    const hx = Math.abs(s.halfExtents.x * scale.x);
    const hy = Math.abs(s.halfExtents.y * scale.y);
    const hz = Math.abs(s.halfExtents.z * scale.z);
    const wc = transformPoint(s.center, pos, mat, scale);
    const ex = hx * Math.abs(mat[0]) + hy * Math.abs(mat[1]) + hz * Math.abs(mat[2]);
    const ey = hx * Math.abs(mat[3]) + hy * Math.abs(mat[4]) + hz * Math.abs(mat[5]);
    const ez = hx * Math.abs(mat[6]) + hy * Math.abs(mat[7]) + hz * Math.abs(mat[8]);
    return {
      propId,
      layers: part.layers,
      surface,
      aabb: {
        minX: wc.x - ex,
        minY: wc.y - ey,
        minZ: wc.z - ez,
        maxX: wc.x + ex,
        maxY: wc.y + ey,
        maxZ: wc.z + ez,
      },
      shape: { kind: 'box', center: s.center, halfExtents: s.halfExtents, pos, mat, scale },
    };
  }

  if (s.kind === 'cylinder') {
    const wb = transformPoint(s.base, pos, mat, scale);
    const radius = s.radius * Math.max(Math.abs(scale.x), Math.abs(scale.z));
    const height = s.height * Math.abs(scale.y);
    if (!tilted) {
      return {
        propId,
        layers: part.layers,
        surface,
        aabb: {
          minX: wb.x - radius,
          minY: wb.y,
          minZ: wb.z - radius,
          maxX: wb.x + radius,
          maxY: wb.y + height,
          maxZ: wb.z + radius,
        },
        shape: { kind: 'cylinder', base: wb, radius, height },
      };
    }
    const top = transformPoint({ x: s.base.x, y: s.base.y + s.height, z: s.base.z }, pos, mat, scale);
    const ux = mat[1];
    const uy = mat[4];
    const uz = mat[7];
    const rx = radius * Math.sqrt(Math.max(0, 1 - ux * ux));
    const ry = radius * Math.sqrt(Math.max(0, 1 - uy * uy));
    const rz = radius * Math.sqrt(Math.max(0, 1 - uz * uz));
    return {
      propId,
      layers: part.layers,
      surface,
      aabb: {
        minX: Math.min(wb.x, top.x) - rx,
        minY: Math.min(wb.y, top.y) - ry,
        minZ: Math.min(wb.z, top.z) - rz,
        maxX: Math.max(wb.x, top.x) + rx,
        maxY: Math.max(wb.y, top.y) + ry,
        maxZ: Math.max(wb.z, top.z) + rz,
      },
      shape: {
        kind: 'cylinder',
        base: wb,
        radius,
        height,
        pos,
        mat,
        localBase: s.base,
        localRadius: s.radius,
        localHeight: s.height,
        scale,
      },
    };
  }

  const positions = new Float32Array(s.positions.length);
  let minX = Infinity,
    minY = Infinity,
    minZ = Infinity;
  let maxX = -Infinity,
    maxY = -Infinity,
    maxZ = -Infinity;
  for (let i = 0; i < s.positions.length; i += 3) {
    const p = transformPoint(
      { x: s.positions[i]!, y: s.positions[i + 1]!, z: s.positions[i + 2]! },
      pos,
      mat,
      scale,
    );
    positions[i] = p.x;
    positions[i + 1] = p.y;
    positions[i + 2] = p.z;
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.z < minZ) minZ = p.z;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
    if (p.z > maxZ) maxZ = p.z;
  }
  return {
    propId,
    layers: part.layers,
    surface,
    aabb: { minX, minY, minZ, maxX, maxY, maxZ },
    shape: { kind: 'mesh', positions, indices: new Uint32Array(s.indices) },
  };
}

function rotationMatrix(rx: number, ry: number, rz: number): Mat3 {
  const cx = Math.cos(rx),
    sx = Math.sin(rx);
  const cy = Math.cos(ry),
    sy = Math.sin(ry);
  const cz = Math.cos(rz),
    sz = Math.sin(rz);
  // R = Ry * Rx * Rz (matches Babylon TransformNode.rotation)
  return [
    cy * cz + sy * sx * sz,
    -cy * sz + sy * sx * cz,
    sy * cx,
    cx * sz,
    cx * cz,
    -sx,
    -sy * cz + cy * sx * sz,
    sy * sz + cy * sx * cz,
    cy * cx,
  ];
}

function rotateVec(v: Vec3, m: Mat3): Vec3 {
  return {
    x: m[0] * v.x + m[1] * v.y + m[2] * v.z,
    y: m[3] * v.x + m[4] * v.y + m[5] * v.z,
    z: m[6] * v.x + m[7] * v.y + m[8] * v.z,
  };
}

function invRotateVec(v: Vec3, m: Mat3): Vec3 {
  return {
    x: m[0] * v.x + m[3] * v.y + m[6] * v.z,
    y: m[1] * v.x + m[4] * v.y + m[7] * v.z,
    z: m[2] * v.x + m[5] * v.y + m[8] * v.z,
  };
}

function transformPoint(local: Vec3, pos: Vec3, mat: Mat3, scale: Vec3): Vec3 {
  const r = rotateVec({ x: local.x * scale.x, y: local.y * scale.y, z: local.z * scale.z }, mat);
  return { x: pos.x + r.x, y: pos.y + r.y, z: pos.z + r.z };
}

// --- Terrain Queries ---

export function sampleTerrain(terrain: TerrainDef, x: number, z: number): GroundSample | undefined {
  if (terrain.kind === 'flat') {
    const hw = terrain.width / 2;
    const hd = terrain.depth / 2;
    if (x < -hw || x > hw || z < -hd || z > hd) return undefined;
    return { y: terrain.y ?? 0, normal: { x: 0, y: 1, z: 0 }, surface: terrain.surface ?? 'grass' };
  }

  const fx = (x - terrain.originX) / terrain.cellSize;
  const fz = (z - terrain.originZ) / terrain.cellSize;
  if (fx < 0 || fz < 0 || fx > terrain.cols - 1 || fz > terrain.rows - 1) return undefined;

  const ix = Math.min(terrain.cols - 2, Math.floor(fx));
  const iz = Math.min(terrain.rows - 2, Math.floor(fz));
  const tx = fx - ix;
  const tz = fz - iz;
  const h = (cx: number, cz: number) => terrain.heights[cz * terrain.cols + cx] ?? 0;

  const h00 = h(ix, iz);
  const h10 = h(ix + 1, iz);
  const h01 = h(ix, iz + 1);
  const h11 = h(ix + 1, iz + 1);

  const y = (h00 * (1 - tx) + h10 * tx) * (1 - tz) + (h01 * (1 - tx) + h11 * tx) * tz;
  const dydx = ((h10 - h00) * (1 - tz) + (h11 - h01) * tz) / terrain.cellSize;
  const dydz = ((h01 - h00) * (1 - tx) + (h11 - h10) * tx) / terrain.cellSize;
  const nLen = Math.hypot(-dydx, 1, -dydz);
  return {
    y,
    normal: { x: -dydx / nLen, y: 1 / nLen, z: -dydz / nLen },
    surface: terrain.defaultSurface ?? 'grass',
  };
}

function raycastTerrain(terrain: TerrainDef, origin: Vec3, dir: Vec3, maxDist: number): RaycastHit | undefined {
  if (terrain.kind === 'flat') {
    const ty = terrain.y ?? 0;
    if (Math.abs(dir.y) < EPS) return undefined;
    const t = (ty - origin.y) / dir.y;
    if (t < 0 || t > maxDist) return undefined;
    const x = origin.x + dir.x * t;
    const z = origin.z + dir.z * t;
    if (Math.abs(x) > terrain.width / 2 || Math.abs(z) > terrain.depth / 2) return undefined;
    return {
      distance: t,
      point: { x, y: ty, z },
      normal: { x: 0, y: dir.y < 0 ? 1 : -1, z: 0 },
      layers: TERRAIN_LAYERS,
      surface: terrain.surface ?? 'grass',
    };
  }

  const step = Math.max(0.25, terrain.cellSize * 0.5);
  let prevT = 0;
  let prevAbove = true;
  const startSample = sampleTerrain(terrain, origin.x, origin.z);
  if (startSample) prevAbove = origin.y >= startSample.y;

  for (let t = step; t <= maxDist + step; t += step) {
    const ct = Math.min(t, maxDist);
    const px = origin.x + dir.x * ct;
    const py = origin.y + dir.y * ct;
    const pz = origin.z + dir.z * ct;
    const s = sampleTerrain(terrain, px, pz);
    if (s) {
      const above = py >= s.y;
      if (prevAbove && !above) {
        let lo = prevT;
        let hi = ct;
        for (let i = 0; i < 6; i++) {
          const mid = (lo + hi) * 0.5;
          const ms = sampleTerrain(terrain, origin.x + dir.x * mid, origin.z + dir.z * mid);
          if (ms && origin.y + dir.y * mid >= ms.y) lo = mid;
          else hi = mid;
        }
        const hitT = (lo + hi) * 0.5;
        const hx = origin.x + dir.x * hitT;
        const hz = origin.z + dir.z * hitT;
        const hs = sampleTerrain(terrain, hx, hz) ?? s;
        return {
          distance: hitT,
          point: { x: hx, y: hs.y, z: hz },
          normal: hs.normal,
          layers: TERRAIN_LAYERS,
          surface: hs.surface,
        };
      }
      prevAbove = above;
    }
    prevT = ct;
    if (ct >= maxDist) break;
  }
  return undefined;
}

// --- Primitive Intersections ---

function rayIntersectsAabb(o: Vec3, d: Vec3, maxDist: number, b: Aabb): boolean {
  let tMin = 0;
  let tMax = maxDist;

  if (Math.abs(d.x) < EPS) {
    if (o.x < b.minX || o.x > b.maxX) return false;
  } else {
    const inv = 1 / d.x;
    let t1 = (b.minX - o.x) * inv;
    let t2 = (b.maxX - o.x) * inv;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tMin = Math.max(tMin, t1);
    tMax = Math.min(tMax, t2);
    if (tMin > tMax) return false;
  }

  if (Math.abs(d.y) < EPS) {
    if (o.y < b.minY || o.y > b.maxY) return false;
  } else {
    const inv = 1 / d.y;
    let t1 = (b.minY - o.y) * inv;
    let t2 = (b.maxY - o.y) * inv;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tMin = Math.max(tMin, t1);
    tMax = Math.min(tMax, t2);
    if (tMin > tMax) return false;
  }

  if (Math.abs(d.z) < EPS) {
    if (o.z < b.minZ || o.z > b.maxZ) return false;
  } else {
    const inv = 1 / d.z;
    let t1 = (b.minZ - o.z) * inv;
    let t2 = (b.maxZ - o.z) * inv;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tMin = Math.max(tMin, t1);
    tMax = Math.min(tMax, t2);
    if (tMin > tMax) return false;
  }

  return true;
}

function raycastCollider(origin: Vec3, dir: Vec3, maxDist: number, col: CompiledCollider): RaycastHit | undefined {
  const s = col.shape;
  let res: { distance: number; point: Vec3; normal: Vec3 } | undefined;

  if (s.kind === 'box') {
    const r = invRotateVec({ x: origin.x - s.pos.x, y: origin.y - s.pos.y, z: origin.z - s.pos.z }, s.mat);
    const ld0 = invRotateVec(dir, s.mat);
    const lo: Vec3 = {
      x: r.x / s.scale.x - s.center.x,
      y: r.y / s.scale.y - s.center.y,
      z: r.z / s.scale.z - s.center.z,
    };
    const ld: Vec3 = { x: ld0.x / s.scale.x, y: ld0.y / s.scale.y, z: ld0.z / s.scale.z };
    const hit = raycastLocalBox(lo, ld, maxDist, s.halfExtents);
    if (hit) {
      const wn = rotateVec(
        { x: hit.normal.x / s.scale.x, y: hit.normal.y / s.scale.y, z: hit.normal.z / s.scale.z },
        s.mat,
      );
      const nl = Math.hypot(wn.x, wn.y, wn.z) || 1;
      res = {
        distance: hit.distance,
        point: {
          x: origin.x + dir.x * hit.distance,
          y: origin.y + dir.y * hit.distance,
          z: origin.z + dir.z * hit.distance,
        },
        normal: { x: wn.x / nl, y: wn.y / nl, z: wn.z / nl },
      };
    }
  } else if (s.kind === 'cylinder') {
    if (s.mat && s.pos && s.localBase && s.localRadius !== undefined && s.localHeight !== undefined && s.scale) {
      const r = invRotateVec({ x: origin.x - s.pos.x, y: origin.y - s.pos.y, z: origin.z - s.pos.z }, s.mat);
      const ld0 = invRotateVec(dir, s.mat);
      const lo: Vec3 = { x: r.x / s.scale.x, y: r.y / s.scale.y, z: r.z / s.scale.z };
      const ld: Vec3 = { x: ld0.x / s.scale.x, y: ld0.y / s.scale.y, z: ld0.z / s.scale.z };
      const hit = raycastCylinder(lo, ld, maxDist, s.localBase, s.localRadius, s.localHeight);
      if (hit) {
        const wn = rotateVec(
          { x: hit.normal.x / s.scale.x, y: hit.normal.y / s.scale.y, z: hit.normal.z / s.scale.z },
          s.mat,
        );
        const nl = Math.hypot(wn.x, wn.y, wn.z) || 1;
        res = {
          distance: hit.distance,
          point: {
            x: origin.x + dir.x * hit.distance,
            y: origin.y + dir.y * hit.distance,
            z: origin.z + dir.z * hit.distance,
          },
          normal: { x: wn.x / nl, y: wn.y / nl, z: wn.z / nl },
        };
      }
    } else {
      res = raycastCylinder(origin, dir, maxDist, s.base, s.radius, s.height);
    }
  } else {
    res = raycastMesh(origin, dir, maxDist, s.positions, s.indices);
  }

  if (!res) return undefined;
  return {
    ...res,
    layers: col.layers,
    propId: col.propId,
    surface: col.surface,
  };
}

function raycastLocalBox(
  o: Vec3,
  d: Vec3,
  maxDist: number,
  he: Vec3,
): { distance: number; normal: Vec3 } | undefined {
  let tMin = 0;
  let tMax = maxDist;
  let nx = 0,
    ny = 0,
    nz = 0;

  const axes: ReadonlyArray<[number, number, number, number, number, number]> = [
    [o.x, d.x, he.x, 1, 0, 0],
    [o.y, d.y, he.y, 0, 1, 0],
    [o.z, d.z, he.z, 0, 0, 1],
  ];

  for (const [ov, dv, h, ax, ay, az] of axes) {
    if (Math.abs(dv) < EPS) {
      if (ov < -h || ov > h) return undefined;
    } else {
      const inv = 1 / dv;
      let t1 = (-h - ov) * inv;
      let t2 = (h - ov) * inv;
      let sign = -1;
      if (t1 > t2) {
        [t1, t2] = [t2, t1];
        sign = 1;
      }
      if (t1 > tMin) {
        tMin = t1;
        nx = ax * sign;
        ny = ay * sign;
        nz = az * sign;
      }
      tMax = Math.min(tMax, t2);
      if (tMin > tMax) return undefined;
    }
  }

  if (tMin <= 0 || tMin > maxDist) return undefined;
  return { distance: tMin, normal: { x: nx, y: ny, z: nz } };
}

function raycastCylinder(
  o: Vec3,
  d: Vec3,
  maxDist: number,
  base: Vec3,
  radius: number,
  height: number,
): { distance: number; point: Vec3; normal: Vec3 } | undefined {
  const ox = o.x - base.x;
  const oz = o.z - base.z;
  const minY = base.y;
  const maxY = base.y + height;

  let bestT = maxDist + 1;
  let bestNormal: Vec3 | undefined;

  // Curved side wall
  const a = d.x * d.x + d.z * d.z;
  if (a > EPS) {
    const b = 2 * (ox * d.x + oz * d.z);
    const c = ox * ox + oz * oz - radius * radius;
    const disc = b * b - 4 * a * c;
    if (disc >= 0) {
      const sqrtD = Math.sqrt(disc);
      for (const t of [(-b - sqrtD) / (2 * a), (-b + sqrtD) / (2 * a)]) {
        if (t > 0 && t < bestT) {
          const hy = o.y + d.y * t;
          if (hy >= minY && hy <= maxY) {
            bestT = t;
            const hx = ox + d.x * t;
            const hz = oz + d.z * t;
            const invR = 1 / (radius || 1);
            bestNormal = { x: hx * invR, y: 0, z: hz * invR };
          }
        }
      }
    }
  }

  // Bottom and top caps
  if (Math.abs(d.y) > EPS) {
    for (const [capY, ny] of [
      [minY, -1],
      [maxY, 1],
    ] as const) {
      const t = (capY - o.y) / d.y;
      if (t > 0 && t < bestT) {
        const hx = ox + d.x * t;
        const hz = oz + d.z * t;
        if (hx * hx + hz * hz <= radius * radius) {
          bestT = t;
          bestNormal = { x: 0, y: ny, z: 0 };
        }
      }
    }
  }

  if (!bestNormal || bestT > maxDist) return undefined;
  return {
    distance: bestT,
    point: { x: o.x + d.x * bestT, y: o.y + d.y * bestT, z: o.z + d.z * bestT },
    normal: bestNormal,
  };
}

function raycastMesh(
  o: Vec3,
  d: Vec3,
  maxDist: number,
  pos: Float32Array,
  idx: Uint32Array,
): { distance: number; point: Vec3; normal: Vec3 } | undefined {
  let bestT = maxDist + 1;
  let bestNormal: Vec3 | undefined;

  for (let i = 0; i < idx.length; i += 3) {
    const i0 = idx[i]! * 3;
    const i1 = idx[i + 1]! * 3;
    const i2 = idx[i + 2]! * 3;
    const v0x = pos[i0]!,
      v0y = pos[i0 + 1]!,
      v0z = pos[i0 + 2]!;
    const e1x = pos[i1]! - v0x,
      e1y = pos[i1 + 1]! - v0y,
      e1z = pos[i1 + 2]! - v0z;
    const e2x = pos[i2]! - v0x,
      e2y = pos[i2 + 1]! - v0y,
      e2z = pos[i2 + 2]! - v0z;

    const px = d.y * e2z - d.z * e2y;
    const py = d.z * e2x - d.x * e2z;
    const pz = d.x * e2y - d.y * e2x;
    const det = e1x * px + e1y * py + e1z * pz;
    if (Math.abs(det) < EPS) continue;

    const invDet = 1 / det;
    const tx = o.x - v0x,
      ty = o.y - v0y,
      tz = o.z - v0z;
    const u = (tx * px + ty * py + tz * pz) * invDet;
    if (u < 0 || u > 1) continue;

    const qx = ty * e1z - tz * e1y;
    const qy = tz * e1x - tx * e1z;
    const qz = tx * e1y - ty * e1x;
    const v = (d.x * qx + d.y * qy + d.z * qz) * invDet;
    if (v < 0 || u + v > 1) continue;

    const t = (e2x * qx + e2y * qy + e2z * qz) * invDet;
    if (t > 0 && t < bestT) {
      bestT = t;
      let nx = e1y * e2z - e1z * e2y;
      let ny = e1z * e2x - e1x * e2z;
      let nz = e1x * e2y - e1y * e2x;
      if (nx * d.x + ny * d.y + nz * d.z > 0) {
        nx = -nx;
        ny = -ny;
        nz = -nz;
      }
      const nl = Math.hypot(nx, ny, nz) || 1;
      bestNormal = { x: nx / nl, y: ny / nl, z: nz / nl };
    }
  }

  if (!bestNormal || bestT > maxDist) return undefined;
  return {
    distance: bestT,
    point: { x: o.x + d.x * bestT, y: o.y + d.y * bestT, z: o.z + d.z * bestT },
    normal: bestNormal,
  };
}

function cylinderIntersectsCollider(
  cx: number,
  minY: number,
  maxY: number,
  cz: number,
  radius: number,
  col: CompiledCollider,
): boolean {
  // Deferred: assumes upright cylinders and un-tilted boxes (rotX/rotZ).
  // raycastCollider already handles full 3-axis rotation for LOS/projectiles.
  const s = col.shape;
  if (s.kind === 'cylinder') {
    if (s.base.y + s.height < minY || s.base.y > maxY) return false;
    const r = radius + s.radius;
    const dx = cx - s.base.x;
    const dz = cz - s.base.z;
    return dx * dx + dz * dz < r * r;
  }

  if (s.kind === 'box') {
    const midY = (minY + maxY) * 0.5;
    const l = invRotateVec({ x: cx - s.pos.x, y: midY - s.pos.y, z: cz - s.pos.z }, s.mat);
    const lx = l.x - s.center.x * s.scale.x;
    const lz = l.z - s.center.z * s.scale.z;
    const hx = Math.abs(s.halfExtents.x * s.scale.x);
    const hz = Math.abs(s.halfExtents.z * s.scale.z);
    const qx = Math.max(-hx, Math.min(lx, hx));
    const qz = Math.max(-hz, Math.min(lz, hz));
    const ex = lx - qx;
    const ez = lz - qz;
    return ex * ex + ez * ez < radius * radius;
  }

  // Mesh fallback: AABB already passed.
  return true;
}

function pointInZone(p: Vec3, shape: ZoneShape): boolean {
  if (shape.kind === 'box') {
    return (
      p.x >= shape.min.x &&
      p.x <= shape.max.x &&
      p.y >= shape.min.y &&
      p.y <= shape.max.y &&
      p.z >= shape.min.z &&
      p.z <= shape.max.z
    );
  }
  if (shape.kind === 'cylinder') {
    if (p.y < shape.base.y || p.y > shape.base.y + shape.height) return false;
    const dx = p.x - shape.base.x;
    const dz = p.z - shape.base.z;
    return dx * dx + dz * dz <= shape.radius * shape.radius;
  }
  if (p.y < shape.minY || p.y > shape.maxY) return false;
  let inside = false;
  const pts = shape.points;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i]!.x,
      zi = pts[i]!.z;
    const xj = pts[j]!.x,
      zj = pts[j]!.z;
    if (zi > p.z !== zj > p.z && p.x < ((xj - xi) * (p.z - zi)) / (zj - zi + EPS) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function dist3(a: Vec3, b: Vec3): number {
  return Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
}
