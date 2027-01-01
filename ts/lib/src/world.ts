import type { ZoneDef } from './encounter.ts';
import type { UnitId } from './gameJunk.ts';
import type { MapDef, MapDynamicState, PropCatalog, PropInstance, SurfaceKind } from './map.ts';
import type { Vec3 } from './math.ts';

// Cylindrical tactical volume for a unit at a given stance.
export interface UnitVolume {
  id: UnitId;
  pos: Vec3;
  radius: number;
  height: number;
  eyeHeight: number;
}

export interface GroundSample {
  y: number;
  normal: Vec3;
  surface: SurfaceKind;
  // Present when standing on a WALKABLE prop rather than base terrain.
  propId?: string;
}

export interface RaycastHit {
  distance: number;
  point: Vec3;
  normal: Vec3;
  layers: number;
  propId?: string;
  unitId?: UnitId;
  surface?: SurfaceKind;
}

export interface LosResult {
  clear: boolean;
  // Fraction of target sample rays unobstructed, in [0, 1].
  visibility: number;
  blockedBy?: RaycastHit;
}

export interface PathResult {
  reachable: boolean;
  points: Vec3[];
  length: number;
}

export interface PathOptions {
  maxDist?: number;
  units?: readonly UnitVolume[];
  ignoreUnitId?: UnitId;
}

/**
 * Pure-TS spatial and tactical query interface compiled from a MapDef + PropCatalog.
 * Instantiated identically by both the authoritative shard server and the client planner.
 */
export interface TacticalWorld {
  readonly map: MapDef;

  /**
   * Highest walkable surface at (x, z) at or below yHint + stepHeight.
   * Omit yHint to query the top-most surface.
   */
  sampleGround(x: number, z: number, yHint?: number, ignorePropId?: string): GroundSample | undefined;

  // Cast a ray against terrain, static/dynamic colliders, and optionally unit volumes.
  raycast(
    origin: Vec3,
    dir: Vec3,
    maxDist: number,
    layerMask: number,
    options?: {
      units?: readonly UnitVolume[];
      ignoreUnitIds?: ReadonlySet<UnitId>;
    },
  ): RaycastHit | undefined;

  // Multi-point solidity-attenuated visibility/exposure test from observer eye to target volume.
  checkLos(
    observer: UnitVolume,
    target: UnitVolume,
    blockers?: readonly UnitVolume[],
    layerMask?: number,
  ): LosResult;

  // Check whether a unit cylinder can stand at pos without intersecting MOVE geometry or units.
  canStandAt(
    pos: Vec3,
    radius: number,
    height: number,
    units?: readonly UnitVolume[],
    ignoreUnitId?: UnitId,
  ): boolean;

  // Compute a continuous walkable path between two world positions.
  findPath(from: Vec3, to: Vec3, radius: number, height: number, options?: PathOptions): PathResult;

  // Query semantic zones containing a world point.
  zonesAt(point: Vec3): ZoneDef[];

  // Runtime mutation hooks for doors, destructibles, smoke, etc.
  setPropActive(propId: string, active: boolean): void;
  upsertDynamicProp(prop: PropInstance): void;
  removeDynamicProp(propId: string): void;
  getDynamicState(): MapDynamicState;
}

export type TacticalWorldFactory = (map: MapDef, catalog: PropCatalog) => TacticalWorld;
