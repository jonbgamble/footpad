import type { PlannedAction } from 'lib/encounter.ts';
import { pickNextWaypointNode } from 'lib/encounter.ts';
import { resolveClampedMove } from 'lib/maneuver.ts';
import { dist3 } from 'lib/math.ts';
import { unitToVolume } from 'lib/tacticalWorld.ts';
import { ENV_OWNER_ID, type UnitState } from 'lib/unit.ts';
import type { EncounterSession } from './shardServer.ts';

const NODE_ARRIVAL_DIST = 0.75;

/**
 * Plans patrol moves for each unalerted `EncounterPod` along its own `waypointGraph`.
 * All surviving members of a pod share one target node ID in `session.pods.get(pod.id)`
 * and navigate the graph together as a single unit while in `'patrolling'` status.
 */
export function planPatrolTurn(
  session: EncounterSession,
  rng: () => number = Math.random,
): PlannedAction[] {
  const encounter = session.encounter;
  if (!encounter) return [];

  const unitsById = new Map<string, UnitState>();
  for (const unit of session.state.units) {
    if (unit.ownerId === ENV_OWNER_ID) unitsById.set(unit.id, unit);
  }

  const volumes = session.state.units.map(unitToVolume);
  const actions: PlannedAction[] = [];

  for (const pod of encounter.def.pods) {
    const runtime = session.pods?.get(pod.id);
    if (runtime && runtime.status !== 'patrolling') continue;

    const graph = pod.waypointGraph;
    if (!graph || Object.keys(graph.nodes).length === 0) continue;

    const memberIds = runtime?.memberIds ?? pod.units.map(s => s.id);
    const members = memberIds
      .map(id => unitsById.get(id))
      .filter((u): u is UnitState => u !== undefined);
    if (members.length === 0) continue;

    const anchor = members[0]!.position;
    let targetId = runtime?.targetNodeId;
    if (!targetId || !Object.hasOwn(graph.nodes, targetId)) {
      const start = pod.startNodeId && Object.hasOwn(graph.nodes, pod.startNodeId)
        ? pod.startNodeId
        : undefined;
      targetId = start ?? encounter.nearestWaypointNode(pod, anchor);
      if (!targetId) continue;
    }

    const currentPos = graph.nodes[targetId]!;
    if (dist3(anchor, currentPos) <= NODE_ARRIVAL_DIST) {
      const nextId = pickNextWaypointNode(graph, targetId, rng);
      if (!nextId) continue;
      targetId = nextId;
    }

    if (runtime) runtime.targetNodeId = targetId;
    const goal = graph.nodes[targetId]!;

    for (const unit of members) {
      if (unit.ap <= 0) continue;
      const move = resolveClampedMove(unit, unit.position, goal, unit.ap, 'sneak', session.world, volumes);
      if (move && move.length >= 0.25) {
        actions.push({ unitId: unit.id, kind: 'move', to: move.to });
      }
    }
  }

  return actions;
}
