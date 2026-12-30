import type { Vec3 } from './protocol.ts';

// Bitmask controlling how a tactical collider interacts with gameplay queries.
export const TacticalLayer = {
  NONE: 0,
  MOVE: 1 << 0,
  LOS: 1 << 1,
  PROJECTILE: 1 << 2,
  WALKABLE: 1 << 3,
} as const;

export type SurfaceKind = 'dirt' | 'grass' | 'stone' | 'wood' | 'mud' | 'water';

// Note: 'box' is primarily for graybox prototyping and volume bounds; realized props
// should prefer upright 'cylinder' or decimated 'mesh' (COL_*) colliders.
export type ColliderShape =
  | { kind: 'box'; center: Vec3; halfExtents: Vec3 }
  | { kind: 'cylinder'; base: Vec3; radius: number; height: number }
  | { kind: 'mesh'; positions: number[]; indices: number[] };

export interface ColliderPart {
  shape: ColliderShape;
  // Bitmask of TacticalLayer flags.
  layers: number;
  // Opacity / projectile-blocking factor in (0, 1]; defaults to 1 (fully solid/opaque).
  solidity?: number;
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

// PARKED FOR ENCOUNTER EDITOR: zones & waypoints are queried by TacticalWorld,
// while interactive authoring will live in a future encounter/mission editor mode.
export type ZoneShape =
  | { kind: 'box'; min: Vec3; max: Vec3 }
  | { kind: 'cylinder'; base: Vec3; radius: number; height: number }
  // 'polygon' is supported by TacticalWorld.zonesAt; editor authoring deferred.
  | { kind: 'polygon'; points: Array<{ x: number; z: number }>; minY: number; maxY: number };

export interface ZoneDef {
  id: string;
  kind: ZoneKind;
  shape: ZoneShape;
  tags?: string[];
}

// PARKED: Reusable local-space segment for future procedural job assembly.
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
    const entry = value as {
      id?: string;
      renderMesh?: string;
      colliders?: Array<Omit<ColliderPart, 'layers'> & { layers: number | string[] }>;
    };
    if (!Array.isArray(entry.colliders)) throw new Error(`Prop "${key}" missing colliders array`);
    out[key] = {
      id: entry.id ?? key,
      ...(entry.renderMesh ? { renderMesh: entry.renderMesh } : {}),
      colliders: entry.colliders.map((c) => ({
        ...c,
        layers: parseLayers(c.layers),
        ...(c.solidity !== undefined ? { solidity: Math.max(0, Math.min(1, Number(c.solidity))) } : {}),
      })),
    };
  }
  return out;
}

function isVec3(v: unknown): v is Vec3 {
  if (!v || typeof v !== 'object') return false;
  const p = v as Record<string, unknown>;
  return Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z);
}

export function parseMapDef(raw: unknown): MapDef {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Map JSON must be an object');
  }
  const m = raw as Partial<MapDef>;
  if (
    typeof m.id !== 'string' ||
    !m.id.trim() ||
    !m.bounds ||
    !isVec3(m.bounds.min) ||
    !isVec3(m.bounds.max) ||
    !m.terrain ||
    !Array.isArray(m.props) ||
    !Array.isArray(m.zones)
  ) {
    throw new Error('Invalid MapDef JSON: missing required fields (id, bounds, terrain, props, zones)');
  }
  if (
    m.bounds.min.x > m.bounds.max.x ||
    m.bounds.min.y > m.bounds.max.y ||
    m.bounds.min.z > m.bounds.max.z
  ) {
    throw new Error(`Invalid MapDef "${m.id}": bounds.min exceeds bounds.max`);
  }

  let terrain: TerrainDef;
  if (m.terrain.kind === 'flat') {
    if (!(m.terrain.width > 0) || !(m.terrain.depth > 0)) {
      throw new Error(`Invalid flat terrain dimensions in "${m.id}"`);
    }
    terrain = { ...m.terrain };
  } else if (m.terrain.kind === 'heightfield') {
    const { cols, rows, cellSize, originX, originZ, heights } = m.terrain;
    if (
      !Number.isInteger(cols) ||
      cols < 2 ||
      !Number.isInteger(rows) ||
      rows < 2 ||
      !(cellSize > 0) ||
      !Number.isFinite(originX) ||
      !Number.isFinite(originZ) ||
      !heights ||
      heights.length !== cols * rows
    ) {
      throw new Error(`Invalid heightfield terrain in "${m.id}"`);
    }
    terrain = { ...m.terrain, heights: new Float32Array(heights) };
  } else {
    throw new Error(`Unknown terrain kind in "${m.id}"`);
  }

  return {
    id: m.id,
    version: typeof m.version === 'number' && Number.isFinite(m.version) ? m.version : 1,
    bounds: { min: { ...m.bounds.min }, max: { ...m.bounds.max } },
    terrain,
    props: m.props,
    zones: m.zones,
    ...(m.waypoints ? { waypoints: m.waypoints } : {}),
  };
}
