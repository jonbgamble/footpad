import { pointInZone } from './geometry.ts';
import type { MapDef, PropInstance } from './map.ts';
import { dist3, type Vec3 } from './math.ts';
import type { UnitAppearance, UnitId, UnitState } from './unit.ts';
import type { TacticalWorld } from './world.ts';

export type EncounterId = string;
export type EncounterPhase = 'planning' | 'playback' | 'interrupt' | 'complete';
export type TurnOwner = 'player' | 'env';
export type MovePace = 'sneak' | 'sprint';
export type EncounterType = 'assault';

export type PlannedAction =
  | { unitId: UnitId; kind: 'move'; to: Vec3; pace?: MovePace }
  | {
    unitId: UnitId;
    kind: 'ability';
    abilityId: string;
    target?: Vec3;
    targetUnitId?: UnitId;
  };

export interface EncounterState {
  id: EncounterId;
  encounterId?: string;
  mapId?: string;
  round: number;
  phase: EncounterPhase;
  outcome?: EncounterOutcome;
  turn: TurnOwner;
  units: UnitState[];
  plan: PlannedAction[];
  activeInterrupt?: {
    promptId: string;
    unitId: UnitId;
    reason: string;
    bonusAp: number;
  };
}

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

export interface WaypointEdge {
  from: string;
  to: string;
  // Traversal weight relative to sibling outgoing edges from `from`; defaults to 1.
  weight?: number;
}

export interface WaypointGraph {
  nodes: Record<string, Vec3>;
  edges: WaypointEdge[];
}

export interface EncounterSpawn {
  id: string;
  name: string;
  position: Vec3;
  // Yaw in radians (+Z forward = 0).
  facing?: number;
  hp?: number;
  maxHp?: number;
  ap: number;
  maxAp: number;
  moveRate: number;
  appearance?: UnitAppearance;
}

/**
 * A patrol/activation group of 1..N enemy units (a solo enemy is a pod of size 1).
 * Owns its own unique ID, optional waypoint graph, and starting patrol node.
 */
export interface EncounterPod {
  id: string;
  units: EncounterSpawn[];
  waypointGraph?: WaypointGraph;
  startNodeId?: string;
}

export type EncounterObjective =
  | { id: string; kind: 'extract'; zoneId: string }
  | { id: string; kind: 'defeat'; targetIds?: string[] }
  | { id: string; kind: 'interact'; targetId: string };

export type EncounterOutcome = 'victory' | 'defeat' | undefined;

/**
 * Immutable, serializable encounter definition layered on top of a `MapDef`.
 * Owns gameplay context (zones, extra props, enemy pods & patrol graphs, objectives)
 * so physical maps remain reusable across multiple encounters.
 */
export interface EncounterDef {
  id: string;
  mapId: string;
  encounterType: EncounterType;
  title?: string;
  contactId?: string;
  // Additional props layered onto the base map for this encounter (barricades, crates, objective objects).
  props?: PropInstance[];
  zones: ZoneDef[];
  pods: EncounterPod[];
  objectives: EncounterObjective[];
}

/**
 * Returns a view of `map` with any encounter-specific props appended.
 * Keeps base maps immutable and reusable while giving `TacticalWorld` and `MapRenderer` one unified `MapDef`.
 */
export function applyEncounterToMap(map: MapDef, encounter: EncounterDef): MapDef {
  if (!encounter.props || encounter.props.length === 0) return map;
  return { ...map, props: [...map.props, ...encounter.props] };
}

/**
 * Runtime accessor bundle pairing an `EncounterDef` with its compiled `TacticalWorld`.
 */
export interface EncounterContext {
  readonly def: EncounterDef;
  readonly world: TacticalWorld;
  zonesOfKind(kind: ZoneKind): ZoneDef[];
  zonesAt(point: Vec3): ZoneDef[];
  isPointInZone(point: Vec3, kind: ZoneKind): boolean;
  podById(podId: string): EncounterPod | undefined;
  outgoingEdges(pod: EncounterPod, nodeId: string): WaypointEdge[];
  nearestWaypointNode(pod: EncounterPod, point: Vec3): string | undefined;
  deployAnchor(): Vec3;
}

export function createEncounterContext(def: EncounterDef, world: TacticalWorld): EncounterContext {
  const zonesOfKind = (kind: ZoneKind): ZoneDef[] => def.zones.filter(z => z.kind === kind);
  const zonesAt = (point: Vec3): ZoneDef[] => def.zones.filter(z => pointInZone(point, z.shape));
  const podsById = new Map(def.pods.map(p => [p.id, p]));

  return {
    def,
    world,
    zonesOfKind,
    zonesAt,
    isPointInZone: (point, kind) => def.zones.some(z => z.kind === kind && pointInZone(point, z.shape)),
    podById: podId => podsById.get(podId),
    outgoingEdges: (pod, nodeId) => pod.waypointGraph?.edges.filter(e => e.from === nodeId) ?? [],
    nearestWaypointNode(pod, point) {
      const nodes = pod.waypointGraph?.nodes;
      if (!nodes) return undefined;
      let bestId: string | undefined;
      let bestDist = Infinity;
      for (const [id, pos] of Object.entries(nodes)) {
        const d = dist3(point, pos);
        if (d < bestDist) {
          bestDist = d;
          bestId = id;
        }
      }
      return bestId;
    },
    deployAnchor() {
      const deploy = def.zones.find(z => z.kind === 'deploy');
      if (deploy?.shape.kind === 'box') {
        return {
          x: (deploy.shape.min.x + deploy.shape.max.x) * 0.5,
          y: deploy.shape.min.y,
          z: (deploy.shape.min.z + deploy.shape.max.z) * 0.5,
        };
      }
      if (deploy?.shape.kind === 'cylinder') {
        return { ...deploy.shape.base };
      }
      return { x: 0, y: 0, z: 0 };
    },
  };
}

/**
 * Picks the next waypoint node ID using outgoing edge weights summed at `fromNodeId`.
 * Missing/invalid weights default to `1`. Returns `undefined` when no valid outgoing edge exists.
 */
export function pickNextWaypointNode(
  graph: WaypointGraph,
  fromNodeId: string,
  rng: () => number = Math.random,
): string | undefined {
  const candidates = graph.edges
    .filter(e => e.from === fromNodeId && Object.hasOwn(graph.nodes, e.to))
    .map(e => ({ to: e.to, weight: e.weight !== undefined && e.weight > 0 ? e.weight : 1 }));
  if (candidates.length === 0) return undefined;
  const total = candidates.reduce((sum, c) => sum + c.weight, 0);
  let pick = rng() * total;
  for (const c of candidates) {
    pick -= c.weight;
    if (pick <= 0) return c.to;
  }
  return candidates[candidates.length - 1]!.to;
}

export function parseEncounterDef(raw: unknown): EncounterDef {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Encounter JSON must be an object');
  }
  const e = raw as Partial<EncounterDef>;
  if (typeof e.id !== 'string' || !e.id.trim() || typeof e.mapId !== 'string' || !e.mapId.trim()) {
    throw new Error('Invalid EncounterDef JSON: missing required id or mapId');
  }
  return {
    id: e.id,
    mapId: e.mapId,
    encounterType: e.encounterType ?? 'assault',
    ...(e.title ? { title: e.title } : {}),
    ...(e.contactId ? { contactId: e.contactId } : {}),
    ...(Array.isArray(e.props) && e.props.length > 0 ? { props: e.props } : {}),
    zones: Array.isArray(e.zones) ? e.zones : [],
    pods: Array.isArray(e.pods) ? e.pods : [],
    objectives: Array.isArray(e.objectives) ? e.objectives : [{ id: 'obj-clear', kind: 'defeat' }],
  };
}

/**
 * Returns human-readable validation issues for an `EncounterDef` (empty when valid).
 */
export function validateEncounterDef(enc: EncounterDef): string[] {
  const issues: string[] = [];
  if (!enc.zones.some(z => z.kind === 'deploy')) {
    issues.push('Missing deploy zone');
  }
  if (enc.pods.length === 0) {
    issues.push('No enemy pods placed');
  }
  for (const pod of enc.pods) {
    if (pod.units.length === 0) {
      issues.push(`Pod "${pod.id}" has no units`);
    }
    const g = pod.waypointGraph;
    if (!g) continue;
    if (pod.startNodeId && !Object.hasOwn(g.nodes, pod.startNodeId)) {
      issues.push(`Pod "${pod.id}" start node "${pod.startNodeId}" missing`);
    }
    for (const edge of g.edges) {
      if (!Object.hasOwn(g.nodes, edge.from) || !Object.hasOwn(g.nodes, edge.to)) {
        issues.push(`Pod "${pod.id}" has dangling edge ${edge.from}→${edge.to}`);
      }
    }
  }
  return issues;
}
