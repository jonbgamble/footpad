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
  // Optional render asset key under www/mesh/ or www/bundles/ (ignored by server).
  renderMesh?: string;
  colliders: ColliderPart[];
}

export type PropCatalog = Record<string, PropArchetype>;

export interface PropInstance {
  id: string;
  archetype: string;
  pos: Vec3;
  // Euler rotations in radians (Babylon YXZ order: yaw rotY, pitch rotX, roll rotZ).
  rotX?: number;
  rotY?: number;
  rotZ?: number;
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

const LAYER_FLAGS: Record<string, number> = {
  move: TacticalLayer.MOVE,
  los: TacticalLayer.LOS,
  projectile: TacticalLayer.PROJECTILE,
  coverLow: TacticalLayer.COVER_LOW,
  coverHigh: TacticalLayer.COVER_HIGH,
  walkable: TacticalLayer.WALKABLE,
};

export function parseLayers(raw: number | readonly string[]): number {
  if (typeof raw === 'number') return raw;
  if (!Array.isArray(raw)) throw new Error(`Invalid collider layers: ${String(raw)}`);
  let mask = 0;
  for (const name of raw) {
    const flag = LAYER_FLAGS[name];
    if (flag === undefined) throw new Error(`Unknown tactical layer "${name}"`);
    mask |= flag;
  }
  return mask;
}

export function parsePropCatalog(raw: unknown): PropCatalog {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Prop catalog JSON must be an object');
  }
  const out: PropCatalog = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!value || typeof value !== 'object') throw new Error(`Invalid prop archetype "${key}"`);
    const entry = value as { id?: string; renderMesh?: string; colliders?: Array<Omit<ColliderPart, 'layers'> & { layers: number | string[] }> };
    if (!Array.isArray(entry.colliders)) throw new Error(`Prop "${key}" missing colliders array`);
    out[key] = {
      id: entry.id ?? key,
      ...(entry.renderMesh ? { renderMesh: entry.renderMesh } : {}),
      colliders: entry.colliders.map((c) => ({ ...c, layers: parseLayers(c.layers) })),
    };
  }
  return out;
}

export function parseMapDef(raw: unknown): MapDef {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Map JSON must be an object');
  }
  const m = raw as Partial<MapDef>;
  if (typeof m.id !== 'string' || !m.bounds || !m.terrain || !Array.isArray(m.props) || !Array.isArray(m.zones)) {
    throw new Error('Invalid MapDef JSON: missing required fields (id, bounds, terrain, props, zones)');
  }
  return m as MapDef;
}
