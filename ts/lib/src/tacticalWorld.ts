import type { ZoneDef } from './encounter.ts';
import type { UnitId, UnitState } from './gameJunk.ts';
import { type CompiledCollider, compileProp, cylinderIntersectsCollider, EPS, pointInZone, raycastCollider,
  raycastCylinder, rayIntersectsAabb } from './geometry.ts';
import { type MapDef, type MapDynamicState, type PropCatalog, type PropInstance,
  TacticalLayer } from './map.ts';
import type { Vec3 } from './math.ts';
import { findPathOnWorld, STEP_HEIGHT } from './pathfind.ts';
import { raycastTerrain, sampleTerrain, TERRAIN_LAYERS } from './terrain.ts';
import type { GroundSample, LosResult, PathOptions, PathResult, RaycastHit, TacticalWorld,
  UnitVolume } from './world.ts';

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

  function sampleGround(
    x: number,
    z: number,
    yHint?: number,
    ignorePropId?: string,
  ): GroundSample | undefined {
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
      pos.x - radius < map.bounds.min.x
      || pos.x + radius > map.bounds.max.x
      || pos.z - radius < map.bounds.min.z
      || pos.z + radius > map.bounds.max.z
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
        col.aabb.maxX < pos.x - radius
        || col.aabb.minX > pos.x + radius
        || col.aabb.maxZ < pos.z - radius
        || col.aabb.minZ > pos.z + radius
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

  function findPath(
    from: Vec3,
    to: Vec3,
    radius: number,
    height: number,
    options?: PathOptions,
  ): PathResult {
    return findPathOnWorld({ sampleGround, canStandAt }, from, to, radius, height, options);
  }

  function zonesAt(point: Vec3): ZoneDef[] {
    return map.zones.filter(z => pointInZone(point, z.shape));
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
      dynamicProps: [...dynamicProps.values()].map(p => ({ ...p })),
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
