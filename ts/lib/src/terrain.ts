import { EPS, raycastTriangle } from './geometry.ts';
import { TacticalLayer, type TerrainDef } from './map.ts';
import type { Vec3 } from './math.ts';
import type { GroundSample, RaycastHit } from './world.ts';

export const TERRAIN_LAYERS =
  TacticalLayer.MOVE | TacticalLayer.LOS | TacticalLayer.PROJECTILE | TacticalLayer.WALKABLE;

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

export function raycastTerrain(
  terrain: TerrainDef,
  origin: Vec3,
  dir: Vec3,
  maxDist: number,
): RaycastHit | undefined {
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
