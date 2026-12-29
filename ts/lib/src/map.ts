import type { Vec3 } from './protocol';

// Bitmask controlling how a tactical collider interacts with gameplay queries.
export const TacticalLayer = {
  NONE: 0,
  MOVE: 1 << 0,
  LOS: 1 << 1,
  PROJECTILE: 1 << 2,
  COVER_LOW: 1 << 3,
  COVER_HIGH: 1 << 4,
  WALKABLE: 1 << 5,
} as const;

export type SurfaceKind = 'dirt' | 'grass' | 'stone' | 'wood' | 'mud' | 'water';

export type ColliderShape =
  | { kind: 'box'; center: Vec3; halfExtents: Vec3 }
  | { kind: 'cylinder'; base: Vec3; radius: number; height: number }
  | { kind: 'mesh'; positions: number[]; indices: number[] };

export interface ColliderPart {
  shape: ColliderShape;
  // Bitmask of TacticalLayer flags.
  layers: number;
  surface?: SurfaceKind;
}

// Shared prop definition: visual mesh (client) + tactical colliders (client & server).
export interface PropArchetype {
  id: string;
  // Optional render asset key under www/meshes/ (ignored by server).
  renderMesh?: string;
  colliders: ColliderPart[];
}

export type PropCatalog = Record<string, PropArchetype>;

export interface PropInstance {
  id: string;
  archetype: string;
  pos: Vec3;
  // Yaw rotation in radians around +Y.
  rotY?: number;
  scale?: Vec3;
  // If true, kept outside the static BVH so it can be toggled/moved at runtime.
  dynamic?: boolean;
  // Defaults to true. Set false for opened doors, destroyed crates, etc.
  active?: boolean;
}

export type TerrainDef =
  | {
      kind: 'flat';
      y?: number;
      width: number;
      depth: number;
      surface?: SurfaceKind;
    }
  | {
      kind: 'heightfield';
      originX: number;
      originZ: number;
      cellSize: number;
      cols: number;
      rows: number;
      // Row-major (z * cols + x) elevation samples in meters.
      heights: Float32Array | number[];
      defaultSurface?: SurfaceKind;
    };

export type ZoneKind = 'deploy' | 'extract' | 'restricted' | 'shadow' | 'light' | 'trigger';

export type ZoneShape =
  | { kind: 'box'; min: Vec3; max: Vec3 }
  | { kind: 'cylinder'; base: Vec3; radius: number; height: number }
  | { kind: 'polygon'; points: Array<{ x: number; z: number }>; minY: number; maxY: number };

export interface ZoneDef {
  id: string;
  kind: ZoneKind;
  shape: ZoneShape;
  tags?: string[];
}

// Reusable local-space segment that can be stamped into a MapDef by hand or procedurally.
export interface MapPrefabDef {
  id: string;
  props: PropInstance[];
  zones?: ZoneDef[];
}

// Immutable, serializable map definition shared by client and gameplay server.
export interface MapDef {
  id: string;
  version: number;
  bounds: { min: Vec3; max: Vec3 };
  terrain: TerrainDef;
  props: PropInstance[];
  zones: ZoneDef[];
  // Named patrol or scripted waypoint paths.
  waypoints?: Record<string, Vec3[]>;
}

// Wire delta representing runtime changes to a map's dynamic obstacles.
export interface MapDynamicState {
  disabledProps: string[];
  dynamicProps: PropInstance[];
}
