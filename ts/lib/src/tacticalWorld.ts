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
} from './map.ts';
import type { UnitId, UnitState, Vec3 } from './protocol.ts';
import type {
  GroundSample,
  LosResult,
  PathOptions,
  PathResult,
  RaycastHit,
  TacticalWorld,
  UnitVolume,
} from './world.ts';

const EPS = 1e-6;
const STEP_HEIGHT = 0.6;
const PATH_GRID_STEP = 0.5;
const MAX_PATH_EXPANDED = 24_000;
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
      tilted: boolean;
    }
  | {
      // Cylinders remain upright in world space; use 'mesh' colliders for angled/complex shapes.
      kind: 'cylinder';
      base: Vec3;
      radius: number;
      height: number;
    }
  | {
      kind: 'mesh';
      positions: Float32Array;
      indices: Uint32Array;
    };

interface CompiledCollider {
  propId: string;
  layers: number;
  solidity: number;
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

  function sampleGround(x: number, z: number, yHint?: number, ignorePropId?: string): GroundSample | undefined {
    const maxY = yHint !== undefined ? yHint + STEP_HEIGHT : map.bounds.max.y + 10;
    let best: GroundSample | undefined;

    const base = sampleTerrain(map.terrain, x, z);
    if (base && base.y <= maxY + EPS) best = base;

    const rayOrigin: Vec3 = { x, y: maxY + 0.05, z };
    const down: Vec3 = { x: 0, y: -1, z: 0 };
    const maxDist = maxY - map.bounds.min.y + 10;

    for (const col of activeColliders(TacticalLayer.WALKABLE)) {
      if (ignorePropId && col.propId === ignorePropId) continue;
      if (x < col.aabb.minX - EPS || x > col.aabb.maxX + EPS) continue;
      if (z < col.aabb.minZ - EPS || z > col.aabb.maxZ + EPS) continue;
      const hit = raycastCollider(rayOrigin, down, maxDist, col);
      if (hit && hit.distance > EPS && hit.normal.y > 0.5 && hit.point.y <= maxY + EPS) {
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

  function checkLos(
    observer: UnitVolume,
    target: UnitVolume,
    blockers?: readonly UnitVolume[],
    layerMask: number = TacticalLayer.LOS,
  ): LosResult {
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
    let visibilitySum = 0;
    let firstBlock: RaycastHit | undefined;

    for (const pt of samples) {
      const vx = pt.x - eye.x;
      const vy = pt.y - eye.y;
      const vz = pt.z - eye.z;
      const dist = Math.hypot(vx, vy, vz);
      if (dist <= 0.02) {
        visibilitySum += 1;
        continue;
      }
      const ndir: Vec3 = { x: vx / dist, y: vy / dist, z: vz / dist };
      let opaqueDist = dist - 0.02;
      let trans = 1;
      let rayHit: RaycastHit | undefined;

      if ((layerMask & TERRAIN_LAYERS) !== 0) {
        const th = raycastTerrain(map.terrain, eye, ndir, opaqueDist);
        if (th) {
          trans = 0;
          opaqueDist = th.distance;
          rayHit = th;
        }
      }

      if (blockers) {
        for (const u of blockers) {
          if (ignore.has(u.id)) continue;
          const uh = raycastCylinder(eye, ndir, opaqueDist, u.pos, u.radius, u.height);
          if (uh && uh.distance <= opaqueDist) {
            trans = 0;
            opaqueDist = uh.distance;
            rayHit = {
              distance: uh.distance,
              point: uh.point,
              normal: uh.normal,
              layers: TacticalLayer.MOVE | TacticalLayer.LOS | TacticalLayer.PROJECTILE,
              unitId: u.id,
            };
          }
        }
      }

      let translucentHits: Array<{ dist: number; solidity: number; hit: RaycastHit }> | undefined;
      for (const col of activeColliders(layerMask)) {
        if (col.solidity <= 0) continue;
        if (!rayIntersectsAabb(eye, ndir, opaqueDist, col.aabb)) continue;
        const hit = raycastCollider(eye, ndir, opaqueDist, col);
        if (!hit) continue;
        if (col.solidity >= 1 - EPS) {
          if (hit.distance <= opaqueDist) {
            trans = 0;
            opaqueDist = hit.distance;
            rayHit = hit;
          }
        } else {
          (translucentHits ??= []).push({ dist: hit.distance, solidity: col.solidity, hit });
        }
      }

      if (trans > 0 && translucentHits) {
        translucentHits.sort((a, b) => a.dist - b.dist);
        for (const th of translucentHits) {
          if (th.dist > opaqueDist) break;
          rayHit ??= th.hit;
          trans *= 1 - th.solidity;
          if (trans <= 1e-3) {
            trans = 0;
            rayHit = th.hit;
            break;
          }
        }
      }

      visibilitySum += trans;
      if (trans <= 1e-3 && !firstBlock) firstBlock = rayHit;
    }

    const visibility = Math.round((visibilitySum / samples.length) * 1000) / 1000;
    const clear = visibility > 1e-3;
    return {
      clear,
      visibility: clear ? visibility : 0,
      blockedBy: clear ? undefined : firstBlock,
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

  function segmentWalkable(
    a: Vec3,
    b: Vec3,
    radius: number,
    height: number,
    units?: readonly UnitVolume[],
    ignoreUnitId?: UnitId,
    endpointVerified = false,
  ): boolean {
    const dist = Math.hypot(b.x - a.x, b.z - a.z);
    const steps = Math.max(1, Math.ceil(dist / 0.4));
    let prevY = a.y;
    for (let i = 1; i <= steps; i++) {
      if (endpointVerified && i === steps) {
        return Math.abs(b.y - prevY) <= STEP_HEIGHT;
      }
      const t = i / steps;
      const x = a.x + (b.x - a.x) * t;
      const z = a.z + (b.z - a.z) * t;
      const g = sampleGround(x, z, prevY);
      if (!g || Math.abs(g.y - prevY) > STEP_HEIGHT) return false;
      if (!canStandAt({ x, y: g.y, z }, radius, height, units, ignoreUnitId)) return false;
      prevY = g.y;
    }
    return true;
  }

  function findPath(
    from: Vec3,
    to: Vec3,
    radius: number,
    height: number,
    options?: PathOptions,
  ): PathResult {
    const maxDist = options?.maxDist;
    const units = options?.units;
    const ignoreUnitId = options?.ignoreUnitId;

    const startG = sampleGround(from.x, from.z, from.y);
    const endG = sampleGround(to.x, to.z, to.y);
    if (!startG || !endG) return { reachable: false, points: [], length: 0 };

    const start: Vec3 = { x: from.x, y: startG.y, z: from.z };
    const goal: Vec3 = { x: to.x, y: endG.y, z: to.z };
    if (!canStandAt(goal, radius, height, units, ignoreUnitId)) {
      return { reachable: false, points: [], length: 0 };
    }

    const straightDist = dist3(start, goal);
    if (straightDist < 0.05) return { reachable: true, points: [start], length: 0 };
    if (
      (maxDist === undefined || straightDist <= maxDist + 1e-3) &&
      segmentWalkable(start, goal, radius, height, units, ignoreUnitId, true)
    ) {
      return { reachable: true, points: [start, goal], length: straightDist };
    }
    if (maxDist !== undefined && straightDist > maxDist + 1e-3) {
      return { reachable: false, points: [], length: 0 };
    }

    // World-anchored grid A* (0.5m lattice) + binary min-heap + string-pulling.
    const step = PATH_GRID_STEP;
    const maxGridCost = maxDist !== undefined ? maxDist * 1.15 + step * 2 : undefined;
    const keyOf = (gx: number, gz: number) => `${gx},${gz}`;
    const START_KEY = '__start';
    const GOAL_KEY = '__goal';

    const heap = new MinHeap<HeapNode>();
    const bestG = new Map<string, number>([[START_KEY, 0]]);
    const closed = new Set<string>();
    const cameFrom = new Map<string, string>();
    const posOf = new Map<string, Vec3>([
      [START_KEY, start],
      [GOAL_KEY, goal],
    ]);
    const groundCache = new Map<string, number | null>();

    const standableYAt = (gx: number, gz: number, yHint: number): number | undefined => {
      const k = keyOf(gx, gz);
      const cached = groundCache.get(k);
      if (cached !== undefined) {
        return cached !== null && Math.abs(cached - yHint) <= STEP_HEIGHT ? cached : undefined;
      }
      const nx = gx * step;
      const nz = gz * step;
      const g = sampleGround(nx, nz, yHint);
      if (!g) {
        groundCache.set(k, null);
        return undefined;
      }
      if (!canStandAt({ x: nx, y: g.y, z: nz }, radius, height, units, ignoreUnitId)) {
        groundCache.set(k, null);
        return undefined;
      }
      groundCache.set(k, g.y);
      return Math.abs(g.y - yHint) <= STEP_HEIGHT ? g.y : undefined;
    };

    const baseGx = Math.round(start.x / step);
    const baseGz = Math.round(start.z / step);
    for (let oz = -1; oz <= 1; oz++) {
      for (let ox = -1; ox <= 1; ox++) {
        const gx = baseGx + ox;
        const gz = baseGz + oz;
        const gy = standableYAt(gx, gz, start.y);
        if (gy === undefined) continue;
        const nPos: Vec3 = { x: gx * step, y: gy, z: gz * step };
        if (!segmentWalkable(start, nPos, radius, height, units, ignoreUnitId, true)) continue;
        const k = keyOf(gx, gz);
        const g = dist3(start, nPos);
        bestG.set(k, g);
        posOf.set(k, nPos);
        cameFrom.set(k, START_KEY);
        heap.push({ key: k, gx, gz, pos: nPos, g, f: g + dist3(nPos, goal) });
      }
    }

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

    let reached = false;
    let expanded = 0;

    while (heap.size > 0 && expanded < MAX_PATH_EXPANDED) {
      const cur = heap.pop()!;
      if (closed.has(cur.key)) continue;
      if (cur.key === GOAL_KEY) {
        reached = true;
        break;
      }
      closed.add(cur.key);
      expanded++;

      if (Math.hypot(cur.pos.x - goal.x, cur.pos.z - goal.z) <= step * 1.5) {
        const goalG = cur.g + dist3(cur.pos, goal);
        const prevGoalG = bestG.get(GOAL_KEY);
        if (
          (prevGoalG === undefined || goalG < prevGoalG) &&
          segmentWalkable(cur.pos, goal, radius, height, units, ignoreUnitId, true)
        ) {
          bestG.set(GOAL_KEY, goalG);
          cameFrom.set(GOAL_KEY, cur.key);
          heap.push({ key: GOAL_KEY, gx: 0, gz: 0, pos: goal, g: goalG, f: goalG });
        }
      }

      for (const [dx, dz, edgeHoriz] of dirs) {
        const ngx = cur.gx + dx;
        const ngz = cur.gz + dz;
        const nKey = keyOf(ngx, ngz);
        if (closed.has(nKey)) continue;

        const gy = standableYAt(ngx, ngz, cur.pos.y);
        if (gy === undefined) continue;

        const nPos: Vec3 = { x: ngx * step, y: gy, z: ngz * step };
        const edgeCost = Math.hypot(edgeHoriz, gy - cur.pos.y);
        const ng = cur.g + edgeCost;
        if (maxGridCost !== undefined && ng > maxGridCost) continue;

        const prev = bestG.get(nKey);
        if (prev !== undefined && ng >= prev) continue;
        if (!segmentWalkable(cur.pos, nPos, radius, height, units, ignoreUnitId, true)) continue;

        bestG.set(nKey, ng);
        posOf.set(nKey, nPos);
        cameFrom.set(nKey, cur.key);
        heap.push({ key: nKey, gx: ngx, gz: ngz, pos: nPos, g: ng, f: ng + dist3(nPos, goal) });
      }
    }

    if (!reached) return { reachable: false, points: [], length: 0 };

    const raw: Vec3[] = [];
    let k: string | undefined = GOAL_KEY;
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
      while (
        far > anchor + 1 &&
        !segmentWalkable(raw[anchor]!, raw[far]!, radius, height, units, ignoreUnitId, true)
      ) {
        far--;
      }
      smooth.push(raw[far]!);
      anchor = far;
    }

    let length = 0;
    for (let i = 1; i < smooth.length; i++) length += dist3(smooth[i - 1]!, smooth[i]!);
    if (maxDist !== undefined && length > maxDist + 1e-3) {
      return { reachable: false, points: [], length: 0 };
    }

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
  const solidity = part.solidity ?? 1;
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
      solidity,
      surface,
      aabb: {
        minX: wc.x - ex,
        minY: wc.y - ey,
        minZ: wc.z - ez,
        maxX: wc.x + ex,
        maxY: wc.y + ey,
        maxZ: wc.z + ez,
      },
      shape: { kind: 'box', center: s.center, halfExtents: s.halfExtents, pos, mat, scale, tilted },
    };
  }

  if (s.kind === 'cylinder') {
    const wb = transformPoint(s.base, pos, mat, scale);
    const radius = s.radius * Math.max(Math.abs(scale.x), Math.abs(scale.z));
    const height = s.height * Math.abs(scale.y);
    return {
      propId,
      layers: part.layers,
      solidity,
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
    solidity,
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

  // Matches MapRenderer's exact two-triangle cell split: (a,b,c) for tx+tz<=1 and (b,d,c) for tx+tz>1.
  let y: number;
  let dydx: number;
  let dydz: number;
  if (tx + tz <= 1) {
    y = h00 + (h10 - h00) * tx + (h01 - h00) * tz;
    dydx = (h10 - h00) / terrain.cellSize;
    dydz = (h01 - h00) / terrain.cellSize;
  } else {
    y = h11 - (h11 - h01) * (1 - tx) - (h11 - h10) * (1 - tz);
    dydx = (h11 - h01) / terrain.cellSize;
    dydz = (h11 - h10) / terrain.cellSize;
  }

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

  const surface = terrain.defaultSurface ?? 'grass';
  if (Math.abs(dir.x) < EPS && Math.abs(dir.z) < EPS) {
    if (Math.abs(dir.y) < EPS) return undefined;
    const s = sampleTerrain(terrain, origin.x, origin.z);
    if (!s) return undefined;
    const t = (s.y - origin.y) / dir.y;
    if (t < 0 || t > maxDist) return undefined;
    return {
      distance: t,
      point: { x: origin.x, y: s.y, z: origin.z },
      normal: dir.y < 0 ? s.normal : { x: -s.normal.x, y: -s.normal.y, z: -s.normal.z },
      layers: TERRAIN_LAYERS,
      surface,
    };
  }

  const { originX, originZ, cellSize, cols, rows, heights } = terrain;
  const maxX = originX + (cols - 1) * cellSize;
  const maxZ = originZ + (rows - 1) * cellSize;

  let tEnter = 0;
  let tExit = maxDist;
  if (Math.abs(dir.x) < EPS) {
    if (origin.x < originX || origin.x > maxX) return undefined;
  } else {
    let tx1 = (originX - origin.x) / dir.x;
    let tx2 = (maxX - origin.x) / dir.x;
    if (tx1 > tx2) [tx1, tx2] = [tx2, tx1];
    tEnter = Math.max(tEnter, tx1);
    tExit = Math.min(tExit, tx2);
    if (tEnter > tExit) return undefined;
  }
  if (Math.abs(dir.z) < EPS) {
    if (origin.z < originZ || origin.z > maxZ) return undefined;
  } else {
    let tz1 = (originZ - origin.z) / dir.z;
    let tz2 = (maxZ - origin.z) / dir.z;
    if (tz1 > tz2) [tz1, tz2] = [tz2, tz1];
    tEnter = Math.max(tEnter, tz1);
    tExit = Math.min(tExit, tz2);
    if (tEnter > tExit) return undefined;
  }

  const sx = origin.x + dir.x * tEnter;
  const sz = origin.z + dir.z * tEnter;
  let cx = Math.max(0, Math.min(cols - 2, Math.floor((sx - originX) / cellSize)));
  let cz = Math.max(0, Math.min(rows - 2, Math.floor((sz - originZ) / cellSize)));

  const stepX = dir.x > EPS ? 1 : dir.x < -EPS ? -1 : 0;
  const stepZ = dir.z > EPS ? 1 : dir.z < -EPS ? -1 : 0;
  let tMaxX =
    stepX > 0
      ? (originX + (cx + 1) * cellSize - origin.x) / dir.x
      : stepX < 0
        ? (originX + cx * cellSize - origin.x) / dir.x
        : Infinity;
  let tMaxZ =
    stepZ > 0
      ? (originZ + (cz + 1) * cellSize - origin.z) / dir.z
      : stepZ < 0
        ? (originZ + cz * cellSize - origin.z) / dir.z
        : Infinity;
  const tDeltaX = stepX !== 0 ? Math.abs(cellSize / dir.x) : Infinity;
  const tDeltaZ = stepZ !== 0 ? Math.abs(cellSize / dir.z) : Infinity;

  while (cx >= 0 && cx <= cols - 2 && cz >= 0 && cz <= rows - 2) {
    const x0 = originX + cx * cellSize;
    const x1 = x0 + cellSize;
    const z0 = originZ + cz * cellSize;
    const z1 = z0 + cellSize;
    const h00 = heights[cz * cols + cx] ?? 0;
    const h10 = heights[cz * cols + cx + 1] ?? 0;
    const h01 = heights[(cz + 1) * cols + cx] ?? 0;
    const h11 = heights[(cz + 1) * cols + cx + 1] ?? 0;

    const a: Vec3 = { x: x0, y: h00, z: z0 };
    const b: Vec3 = { x: x1, y: h10, z: z0 };
    const c: Vec3 = { x: x0, y: h01, z: z1 };
    const d: Vec3 = { x: x1, y: h11, z: z1 };

    const hit1 = raycastTriangle(origin, dir, maxDist, a, b, c);
    const hit2 = raycastTriangle(origin, dir, maxDist, b, d, c);
    const best = hit1 && hit2 ? (hit1.distance <= hit2.distance ? hit1 : hit2) : (hit1 ?? hit2);
    if (best) {
      return {
        distance: best.distance,
        point: best.point,
        normal: best.normal,
        layers: TERRAIN_LAYERS,
        surface,
      };
    }

    if (Math.min(tMaxX, tMaxZ) > tExit + EPS) break;
    if (tMaxX < tMaxZ) {
      cx += stepX;
      tMaxX += tDeltaX;
    } else {
      cz += stepZ;
      tMaxZ += tDeltaZ;
    }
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
    res = raycastCylinder(origin, dir, maxDist, s.base, s.radius, s.height);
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
  if (Math.abs(o.x) <= he.x && Math.abs(o.y) <= he.y && Math.abs(o.z) <= he.z) {
    const dl = Math.hypot(d.x, d.y, d.z) || 1;
    return { distance: 0, normal: { x: -d.x / dl, y: -d.y / dl, z: -d.z / dl } };
  }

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

  if (ox * ox + oz * oz <= radius * radius && o.y >= minY && o.y <= maxY) {
    const dl = Math.hypot(d.x, d.y, d.z) || 1;
    return {
      distance: 0,
      point: { x: o.x, y: o.y, z: o.z },
      normal: { x: -d.x / dl, y: -d.y / dl, z: -d.z / dl },
    };
  }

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

function raycastTriangle(
  o: Vec3,
  d: Vec3,
  maxDist: number,
  v0: Vec3,
  v1: Vec3,
  v2: Vec3,
): { distance: number; point: Vec3; normal: Vec3 } | undefined {
  const e1x = v1.x - v0.x,
    e1y = v1.y - v0.y,
    e1z = v1.z - v0.z;
  const e2x = v2.x - v0.x,
    e2y = v2.y - v0.y,
    e2z = v2.z - v0.z;

  const px = d.y * e2z - d.z * e2y;
  const py = d.z * e2x - d.x * e2z;
  const pz = d.x * e2y - d.y * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  if (Math.abs(det) < EPS) return undefined;

  const invDet = 1 / det;
  const tx = o.x - v0.x,
    ty = o.y - v0.y,
    tz = o.z - v0.z;
  const u = (tx * px + ty * py + tz * pz) * invDet;
  if (u < -EPS || u > 1 + EPS) return undefined;

  const qx = ty * e1z - tz * e1y;
  const qy = tz * e1x - tx * e1z;
  const qz = tx * e1y - ty * e1x;
  const v = (d.x * qx + d.y * qy + d.z * qz) * invDet;
  if (v < -EPS || u + v > 1 + EPS) return undefined;

  const t = (e2x * qx + e2y * qy + e2z * qz) * invDet;
  if (t < 0 || t > maxDist) return undefined;

  let nx = e1y * e2z - e1z * e2y;
  let ny = e1z * e2x - e1x * e2z;
  let nz = e1x * e2y - e1y * e2x;
  if (nx * d.x + ny * d.y + nz * d.z > 0) {
    nx = -nx;
    ny = -ny;
    nz = -nz;
  }
  const nl = Math.hypot(nx, ny, nz) || 1;
  return {
    distance: t,
    point: { x: o.x + d.x * t, y: o.y + d.y * t, z: o.z + d.z * t },
    normal: { x: nx / nl, y: ny / nl, z: nz / nl },
  };
}

function raycastMesh(
  o: Vec3,
  d: Vec3,
  maxDist: number,
  pos: Float32Array,
  idx: Uint32Array,
): { distance: number; point: Vec3; normal: Vec3 } | undefined {
  let best: { distance: number; point: Vec3; normal: Vec3 } | undefined;
  let limit = maxDist;

  for (let i = 0; i < idx.length; i += 3) {
    const i0 = idx[i]! * 3;
    const i1 = idx[i + 1]! * 3;
    const i2 = idx[i + 2]! * 3;
    const hit = raycastTriangle(
      o,
      d,
      limit,
      { x: pos[i0]!, y: pos[i0 + 1]!, z: pos[i0 + 2]! },
      { x: pos[i1]!, y: pos[i1 + 1]!, z: pos[i1 + 2]! },
      { x: pos[i2]!, y: pos[i2 + 1]!, z: pos[i2 + 2]! },
    );
    if (hit && hit.distance <= limit) {
      limit = hit.distance;
      best = hit;
    }
  }
  return best;
}

function cylinderIntersectsCollider(
  cx: number,
  minY: number,
  maxY: number,
  cz: number,
  radius: number,
  col: CompiledCollider,
): boolean {
  const s = col.shape;
  if (s.kind === 'cylinder') {
    if (s.base.y + s.height < minY || s.base.y > maxY) return false;
    const r = radius + s.radius;
    const dx = cx - s.base.x;
    const dz = cz - s.base.z;
    return dx * dx + dz * dz < r * r;
  }

  if (s.kind === 'box') {
    const hx = Math.abs(s.halfExtents.x * s.scale.x);
    const hy = Math.abs(s.halfExtents.y * s.scale.y);
    const hz = Math.abs(s.halfExtents.z * s.scale.z);
    const cxLocal = s.center.x * s.scale.x;
    const cyLocal = s.center.y * s.scale.y;
    const czLocal = s.center.z * s.scale.z;

    if (!s.tilted) {
      const boxCenterY = s.pos.y + cyLocal;
      if (boxCenterY + hy < minY || boxCenterY - hy > maxY) return false;
      const l = invRotateVec({ x: cx - s.pos.x, y: 0, z: cz - s.pos.z }, s.mat);
      const lx = l.x - cxLocal;
      const lz = l.z - czLocal;
      const qx = Math.max(-hx, Math.min(lx, hx));
      const qz = Math.max(-hz, Math.min(lz, hz));
      const ex = lx - qx;
      const ez = lz - qz;
      return ex * ex + ez * ez < radius * radius;
    }

    // Tilted OBB: exact minimum distance from vertical axis segment [minY, maxY] to local box.
    const a0 = invRotateVec({ x: cx - s.pos.x, y: minY - s.pos.y, z: cz - s.pos.z }, s.mat);
    const b0 = invRotateVec({ x: cx - s.pos.x, y: maxY - s.pos.y, z: cz - s.pos.z }, s.mat);
    const ax = a0.x - cxLocal,
      ay = a0.y - cyLocal,
      az = a0.z - czLocal;
    const dx = b0.x - a0.x,
      dy = b0.y - a0.y,
      dz = b0.z - a0.z;

    const ts = [0, 1];
    const addBreaks = (a: number, d: number, h: number) => {
      if (Math.abs(d) <= EPS) return;
      const t1 = (-h - a) / d;
      const t2 = (h - a) / d;
      if (t1 > 0 && t1 < 1) ts.push(t1);
      if (t2 > 0 && t2 < 1) ts.push(t2);
    };
    addBreaks(ax, dx, hx);
    addBreaks(ay, dy, hy);
    addBreaks(az, dz, hz);
    ts.sort((p, q) => p - q);

    const r2 = radius * radius;
    const distSqAt = (t: number) => {
      const px = ax + dx * t;
      const py = ay + dy * t;
      const pz = az + dz * t;
      const ex = Math.max(0, Math.abs(px) - hx);
      const ey = Math.max(0, Math.abs(py) - hy);
      const ez = Math.max(0, Math.abs(pz) - hz);
      return ex * ex + ey * ey + ez * ez;
    };

    for (let i = 0; i < ts.length - 1; i++) {
      const t0 = ts[i]!;
      const t1 = ts[i + 1]!;
      if (distSqAt(t0) < r2) return true;
      const mid = (t0 + t1) * 0.5;
      let num = 0;
      let den = 0;
      const mx = ax + dx * mid;
      if (Math.abs(mx) > hx) {
        num += (ax - (mx > 0 ? hx : -hx)) * dx;
        den += dx * dx;
      }
      const my = ay + dy * mid;
      if (Math.abs(my) > hy) {
        num += (ay - (my > 0 ? hy : -hy)) * dy;
        den += dy * dy;
      }
      const mz = az + dz * mid;
      if (Math.abs(mz) > hz) {
        num += (az - (mz > 0 ? hz : -hz)) * dz;
        den += dz * dz;
      }
      if (den > EPS) {
        const tOpt = Math.max(t0, Math.min(t1, -num / den));
        if (distSqAt(tOpt) < r2) return true;
      }
    }
    return distSqAt(1) < r2;
  }

  return cylinderIntersectsMesh(cx, minY, maxY, cz, radius, s.positions, s.indices);
}

function cylinderIntersectsMesh(
  cx: number,
  minY: number,
  maxY: number,
  cz: number,
  radius: number,
  pos: Float32Array,
  idx: Uint32Array,
): boolean {
  const r2 = radius * radius;
  const minX = cx - radius;
  const maxX = cx + radius;
  const minZ = cz - radius;
  const maxZ = cz + radius;

  for (let i = 0; i < idx.length; i += 3) {
    const i0 = idx[i]! * 3;
    const i1 = idx[i + 1]! * 3;
    const i2 = idx[i + 2]! * 3;
    const v0: Vec3 = { x: pos[i0]!, y: pos[i0 + 1]!, z: pos[i0 + 2]! };
    const v1: Vec3 = { x: pos[i1]!, y: pos[i1 + 1]!, z: pos[i1 + 2]! };
    const v2: Vec3 = { x: pos[i2]!, y: pos[i2 + 1]!, z: pos[i2 + 2]! };

    if (Math.max(v0.y, v1.y, v2.y) < minY || Math.min(v0.y, v1.y, v2.y) > maxY) continue;
    if (Math.max(v0.x, v1.x, v2.x) < minX || Math.min(v0.x, v1.x, v2.x) > maxX) continue;
    if (Math.max(v0.z, v1.z, v2.z) < minZ || Math.min(v0.z, v1.z, v2.z) > maxZ) continue;

    // Clip triangle to vertical cylinder slab [minY, maxY], then test 2D circle vs XZ polygon.
    const clippedLow = clipPolyY([v0, v1, v2], minY, true);
    if (clippedLow.length === 0) continue;
    const poly = clipPolyY(clippedLow, maxY, false);
    if (poly.length === 0) continue;

    let hasPos = false;
    let hasNeg = false;
    let area2 = 0;

    for (let k = 0; k < poly.length; k++) {
      const a = poly[k]!;
      const b = poly[(k + 1) % poly.length]!;
      const ex = b.x - a.x;
      const ez = b.z - a.z;
      const lenSq = ex * ex + ez * ez;
      const t = lenSq > EPS ? Math.max(0, Math.min(1, ((cx - a.x) * ex + (cz - a.z) * ez) / lenSq)) : 0;
      const dx = cx - (a.x + ex * t);
      const dz = cz - (a.z + ez * t);
      if (dx * dx + dz * dz < r2) return true;

      const cross = ex * (cz - a.z) - ez * (cx - a.x);
      if (cross > EPS) hasPos = true;
      else if (cross < -EPS) hasNeg = true;
      area2 += a.x * b.z - b.x * a.z;
    }

    if (poly.length >= 3 && Math.abs(area2) > EPS && !(hasPos && hasNeg)) return true;
  }
  return false;
}

function clipPolyY(poly: readonly Vec3[], planeY: number, keepAbove: boolean): Vec3[] {
  const out: Vec3[] = [];
  for (let i = 0; i < poly.length; i++) {
    const cur = poly[i]!;
    const prev = poly[(i + poly.length - 1) % poly.length]!;
    const curIn = keepAbove ? cur.y >= planeY : cur.y <= planeY;
    const prevIn = keepAbove ? prev.y >= planeY : prev.y <= planeY;
    if (curIn !== prevIn) {
      const t = (planeY - prev.y) / (cur.y - prev.y);
      out.push({
        x: prev.x + (cur.x - prev.x) * t,
        y: planeY,
        z: prev.z + (cur.z - prev.z) * t,
      });
    }
    if (curIn) out.push(cur);
  }
  return out;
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

interface HeapNode {
  key: string;
  gx: number;
  gz: number;
  pos: Vec3;
  g: number;
  f: number;
}

class MinHeap<T extends { f: number }> {
  private readonly items: T[] = [];

  get size(): number {
    return this.items.length;
  }

  push(item: T): void {
    const a = this.items;
    a.push(item);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p]!.f <= a[i]!.f) break;
      [a[p], a[i]] = [a[i]!, a[p]!];
      i = p;
    }
  }

  pop(): T | undefined {
    const a = this.items;
    if (a.length === 0) return undefined;
    const top = a[0]!;
    const last = a.pop()!;
    if (a.length > 0) {
      a[0] = last;
      let i = 0;
      const n = a.length;
      while (true) {
        const l = i * 2 + 1;
        const r = l + 1;
        let s = i;
        if (l < n && a[l]!.f < a[s]!.f) s = l;
        if (r < n && a[r]!.f < a[s]!.f) s = r;
        if (s === i) break;
        [a[i], a[s]] = [a[s]!, a[i]!];
        i = s;
      }
    }
    return top;
  }
}
