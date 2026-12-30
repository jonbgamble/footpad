import {
  type ColliderPart,
  type PropCatalog,
  type PropInstance,
  type SurfaceKind,
  type ZoneShape,
} from './map.ts';
import {
  clipPolyY,
  invRotateVec,
  rotateVec,
  rotationMatrix,
  transformPoint,
  type Aabb,
  type Mat3,
  type Vec3,
} from './math.ts';
import type { RaycastHit } from './world.ts';

export const EPS = 1e-6;

export type CompiledShape =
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

export interface CompiledCollider {
  propId: string;
  layers: number;
  solidity: number;
  surface: SurfaceKind;
  aabb: Aabb;
  shape: CompiledShape;
}

export function compileProp(prop: PropInstance, catalog: PropCatalog): CompiledCollider[] {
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

export function rayIntersectsAabb(o: Vec3, d: Vec3, maxDist: number, b: Aabb): boolean {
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

export function raycastCollider(
  origin: Vec3,
  dir: Vec3,
  maxDist: number,
  col: CompiledCollider,
): RaycastHit | undefined {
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

export function raycastCylinder(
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

export function raycastTriangle(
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

export function cylinderIntersectsCollider(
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

export function pointInZone(p: Vec3, shape: ZoneShape): boolean {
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
