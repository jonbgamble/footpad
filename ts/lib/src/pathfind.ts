import { MinHeap } from './algo.ts';
import type { UnitId } from './gameJunk.ts';
import { dist3, roundVec3, type Vec3 } from './math.ts';
import type { GroundSample, PathOptions, PathResult, TacticalWorld, UnitVolume } from './world.ts';

export const STEP_HEIGHT = 0.6;
const PATH_GRID_STEP = 0.5;
const MAX_PATH_EXPANDED = 24_000;

interface HeapNode {
  key: string;
  gx: number;
  gz: number;
  pos: Vec3;
  g: number;
  f: number;
}

export interface WalkabilityQuery {
  sampleGround(x: number, z: number, yHint?: number): GroundSample | undefined;
  canStandAt(
    pos: Vec3,
    radius: number,
    height: number,
    units?: readonly UnitVolume[],
    ignoreUnitId?: UnitId,
  ): boolean;
}

export function segmentWalkable(
  query: WalkabilityQuery,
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
    const g = query.sampleGround(x, z, prevY);
    if (!g || Math.abs(g.y - prevY) > STEP_HEIGHT) return false;
    if (!query.canStandAt({ x, y: g.y, z }, radius, height, units, ignoreUnitId)) return false;
    prevY = g.y;
  }
  return true;
}

export function findPathOnWorld(
  query: WalkabilityQuery,
  from: Vec3,
  to: Vec3,
  radius: number,
  height: number,
  options?: PathOptions,
): PathResult {
  const maxDist = options?.maxDist;
  const units = options?.units;
  const ignoreUnitId = options?.ignoreUnitId;

  const startG = query.sampleGround(from.x, from.z, from.y);
  const endG = query.sampleGround(to.x, to.z, to.y);
  if (!startG || !endG) return { reachable: false, points: [], length: 0 };

  const start: Vec3 = { x: from.x, y: startG.y, z: from.z };
  const goal: Vec3 = { x: to.x, y: endG.y, z: to.z };
  if (!query.canStandAt(goal, radius, height, units, ignoreUnitId)) {
    return { reachable: false, points: [], length: 0 };
  }

  const straightDist = dist3(start, goal);
  if (straightDist < 0.05) return { reachable: true, points: [start], length: 0 };
  if (
    (maxDist === undefined || straightDist <= maxDist + 1e-3) &&
    segmentWalkable(query, start, goal, radius, height, units, ignoreUnitId, true)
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
    const g = query.sampleGround(nx, nz, yHint);
    if (!g) {
      groundCache.set(k, null);
      return undefined;
    }
    if (!query.canStandAt({ x: nx, y: g.y, z: nz }, radius, height, units, ignoreUnitId)) {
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
      if (!segmentWalkable(query, start, nPos, radius, height, units, ignoreUnitId, true)) continue;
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
        segmentWalkable(query, cur.pos, goal, radius, height, units, ignoreUnitId, true)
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
      if (!segmentWalkable(query, cur.pos, nPos, radius, height, units, ignoreUnitId, true)) continue;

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
      !segmentWalkable(query, raw[anchor]!, raw[far]!, radius, height, units, ignoreUnitId, true)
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

/**
 * Samples interior points along a polyline every `interval` meters of arc length.
 * Useful for AP boundary pips, footstep cues, and range/interrupt checks along a path.
 */
export function samplePathIntervals(
  points: readonly Vec3[],
  interval: number,
  tailMargin = 0.15,
): Vec3[] {
  if (points.length < 2 || interval <= 0) return [];
  let total = 0;
  for (let i = 1; i < points.length; i++) total += dist3(points[i - 1]!, points[i]!);
  const maxDist = total - tailMargin;
  const out: Vec3[] = [];
  let nextDist = interval;
  let walked = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const d = dist3(a, b);
    while (nextDist <= walked + d && nextDist <= maxDist) {
      const t = d > 1e-4 ? (nextDist - walked) / d : 0;
      out.push({
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
        z: a.z + (b.z - a.z) * t,
      });
      nextDist += interval;
    }
    walked += d;
  }
  return out;
}

export interface ClampedPath {
  to: Vec3;
  points: Vec3[];
  length: number;
}

function truncatePath(
  points: Vec3[],
  maxDist: number,
  world: TacticalWorld,
  unitId: UnitId,
  radius: number,
  height: number,
  volumes: UnitVolume[],
): { points: Vec3[]; length: number } | undefined {
  const out: Vec3[] = [points[0]!];
  let acc = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const segLen = dist3(a, b);
    if (acc + segLen <= maxDist) {
      out.push(b);
      acc += segLen;
      continue;
    }
    const rem = maxDist - acc;
    if (segLen > 1e-4 && rem > 0.05) {
      const tMax = rem / segLen;
      for (let t = tMax; t >= 0; t -= Math.min(t + 1e-4, 0.25 / segLen)) {
        const x = a.x + (b.x - a.x) * t;
        const z = a.z + (b.z - a.z) * t;
        const g = world.sampleGround(x, z, a.y + (b.y - a.y) * t);
        if (!g) continue;
        const pt: Vec3 = { x, y: g.y, z };
        if (world.canStandAt(pt, radius, height, volumes, unitId)) {
          out.push(pt);
          acc += dist3(a, pt);
          break;
        }
      }
    }
    break;
  }
  return out.length >= 2 && acc >= 0.05 ? { points: out, length: acc } : undefined;
}

/**
 * Resolves a path toward `target`, clamping to the closest reachable point
 * within `maxDist` when `target` is farther away or blocked.
 */
export function findClampedPath(
  from: Vec3,
  target: Vec3,
  maxDist: number,
  unitId: UnitId,
  radius: number,
  height: number,
  world?: TacticalWorld,
  volumes?: readonly UnitVolume[],
): ClampedPath | undefined {
  if (maxDist <= 0.05) return undefined;
  const dx = target.x - from.x;
  const dz = target.z - from.z;
  const straight = Math.hypot(dx, dz);
  if (straight < 0.05) return undefined;

  const finish = (points: Vec3[], length: number): ClampedPath => ({
    to: roundVec3(points[points.length - 1]!),
    points,
    length,
  });

  if (!world) {
    const scale = straight > maxDist ? maxDist / straight : 1;
    const to = roundVec3({ x: from.x + dx * scale, y: target.y, z: from.z + dz * scale });
    const dist = dist3(from, to);
    return dist < 0.05 ? undefined : finish([from, to], dist);
  }

  const allVols = volumes ? [...volumes] : [];
  if (world.canStandAt(target, radius, height, allVols, unitId)) {
    const full = world.findPath(from, target, radius, height, {
      units: allVols,
      ignoreUnitId: unitId,
    });
    if (full.reachable && full.points.length >= 2) {
      const clamped =
        full.length <= maxDist
          ? full
          : truncatePath(full.points, maxDist, world, unitId, radius, height, allVols);
      if (clamped) return finish(clamped.points, clamped.length);
    }
  }

  // Fallback: step back along the line from target toward from to find the closest standable reachable point.
  const startDist = Math.min(straight, maxDist);
  const ux = dx / straight;
  const uz = dz / straight;
  for (let d = startDist; d >= 0.4; d -= 0.4) {
    const x = from.x + ux * d;
    const z = from.z + uz * d;
    const g = world.sampleGround(x, z, from.y);
    if (!g) continue;
    const cand: Vec3 = { x, y: g.y, z };
    if (!world.canStandAt(cand, radius, height, allVols, unitId)) continue;
    const path = world.findPath(from, cand, radius, height, {
      maxDist,
      units: allVols,
      ignoreUnitId: unitId,
    });
    if (path.reachable && path.points.length >= 2) {
      return finish(path.points, path.length);
    }
  }
  return undefined;
}
