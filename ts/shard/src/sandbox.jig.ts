// THROW-AWAY JIG: starter squad, placeholder safehouse job, and interrupt test hook
// for exercising tactical sandbox movement, LOS, and interrupt playback before real jobs/encounters exist.
//
// Replace with data-driven job/encounter definitions when real mission & safehouse specs land.
import type { EncounterContext, EncounterDef } from 'lib/encounter';
import { ENV_OWNER_ID, type PlannedAction, type PlayerId, type SafehouseState,
  type UnitState } from 'lib/gameJunk';
import { metersPerAp, resolveClampedMove } from 'lib/maneuver';
import type { MapDef, PropCatalog } from 'lib/map';
import { DEFAULT_SANDBOX_MAP } from 'lib/mapLoader';
import { unitToVolume } from 'lib/tacticalWorld';
import { planPatrolTurn } from './patrol.ts';
import type { EncounterResolver, InterruptPayload, MissionSession, ShardConfig } from './shardServer.ts';

export function createSandboxEncounter(map: MapDef): EncounterDef {
  return {
    id: `enc-${map.id}`,
    mapId: map.id,
    missionType: 'assault',
    title: "Hijack the Duke's Convoy",
    contactId: 'peasant-guild',
    // Seed from legacy map.zones until clearing.json migrates off encounter fields.
    zones: map.zones,
    pods: [
      {
        id: 'pod-1',
        units: [
          {
            id: 'g1',
            name: 'Guard',
            position: { x: 3.2, y: 0, z: 0 },
            facing: -Math.PI / 2,
            ap: 3,
            maxAp: 3,
            moveRate: 4.2,
            appearance: { archetype: 'human-male', outfit: 'base' },
          },
        ],
      },
    ],
    objectives: [{ id: 'obj-clear', kind: 'defeat' }],
  };
}

export function createSandboxSquad(ownerId: PlayerId, encounter?: EncounterContext): UnitState[] {
  const anchor = encounter?.deployAnchor() ?? { x: 0, y: 0, z: 0 };
  const baseX = anchor.x;
  const baseZ = anchor.z + (encounter?.zonesOfKind('deploy')[0]?.shape.kind === 'box' ? 1 : 0);

  const playerUnits: UnitState[] = [
    {
      id: 'u1',
      name: 'Rowan',
      ownerId,
      position: { x: baseX - 3.6, y: 0, z: baseZ - 1.4 },
      facing: Math.PI / 2,
      ap: 6,
      maxAp: 6,
      moveRate: 5,
      appearance: { archetype: 'human-female', outfit: 'base' },
    },
    {
      id: 'u2',
      name: 'Vesper',
      ownerId,
      position: { x: baseX - 2.8, y: 0, z: baseZ + 0.1 },
      facing: Math.PI / 2,
      ap: 5,
      maxAp: 5,
      moveRate: 5.4,
      appearance: { archetype: 'human-male', outfit: 'base' },
    },
    {
      id: 'u3',
      name: 'Bram',
      ownerId,
      position: { x: baseX - 4.1, y: 0, z: baseZ + 1.5 },
      facing: Math.PI / 2,
      ap: 4,
      maxAp: 4,
      moveRate: 4.5,
      appearance: { archetype: 'human-male', outfit: 'base' },
    },
  ];

  const envUnits: UnitState[] = (encounter?.def.pods ?? []).flatMap(pod =>
    pod.units.map(spawn => ({
      ...spawn,
      ownerId: ENV_OWNER_ID,
      position: {
        x: baseX + spawn.position.x,
        y: spawn.position.y,
        z: baseZ + spawn.position.z,
      },
    }))
  );

  return [...playerUnits, ...envUnits];
}

export function planSandboxEnvTurn(session: MissionSession): PlannedAction[] {
  const hasPatrol = session.encounter?.def.pods.some(
    p => p.waypointGraph && Object.keys(p.waypointGraph.nodes).length > 0,
  );
  if (hasPatrol) {
    return planPatrolTurn(session);
  }
  const actions: PlannedAction[] = [];
  const { world } = session;
  const volumes = session.state.units.map(unitToVolume);

  for (const unit of session.state.units) {
    if (unit.ownerId !== ENV_OWNER_ID || unit.ap <= 0) continue;
    const maxDist = Math.min(unit.ap * metersPerAp(unit, 'walk'), 8);
    const minDist = Math.min(2, maxDist * 0.5);

    for (let attempt = 0; attempt < 16; attempt++) {
      const angle = Math.random() * Math.PI * 2;
      const dist = minDist + Math.random() * Math.max(0.5, maxDist - minDist);
      let x = unit.position.x + Math.cos(angle) * dist;
      let z = unit.position.z + Math.sin(angle) * dist;
      if (world) {
        const { min, max } = world.map.bounds;
        x = Math.max(min.x + 1, Math.min(max.x - 1, x));
        z = Math.max(min.z + 1, Math.min(max.z - 1, z));
      }
      const g = world?.sampleGround(x, z, unit.position.y);
      const target = { x, y: g?.y ?? unit.position.y, z };
      const move = resolveClampedMove(unit, unit.position, target, unit.ap, 'walk', world, volumes);
      if (move && move.length >= 1.0) {
        actions.push({ unitId: unit.id, kind: 'move', to: move.to });
        break;
      }
    }
  }
  return actions;
}

export function createSandboxSafehouse(): SafehouseState {
  return {
    jobs: [{ id: 'job-convoy', contactId: 'peasant-guild', title: "Hijack the Duke's Convoy" }],
    reputation: { 'peasant-guild': 0 },
  };
}

export function evaluateSandboxInterrupt(
  _session: MissionSession,
  unit: UnitState,
  action: PlannedAction,
): InterruptPayload | undefined {
  if (action.kind === 'ability' && action.abilityId === 'trigger-interrupt') {
    return {
      unitId: unit.id,
      reason: 'Guard patrol spotted squad',
      bonusAp: 2,
    };
  }
  return undefined;
}

export function createSandboxConfig(
  loadBundle: (mapId: string) => Promise<{ map: MapDef; catalog: PropCatalog }>,
): ShardConfig {
  const cache = new Map<string, Promise<{ map: MapDef; catalog: PropCatalog }>>();
  const resolveEncounter: EncounterResolver = async jobId => {
    const mapId = jobId && jobId !== 'job-convoy' ? jobId : DEFAULT_SANDBOX_MAP;
    let pending = cache.get(mapId);
    if (!pending) {
      pending = loadBundle(mapId).catch(err => {
        cache.delete(mapId);
        throw err;
      });
      cache.set(mapId, pending);
    }
    const bundle = await pending;
    return { ...bundle, encounter: createSandboxEncounter(bundle.map) };
  };

  return {
    resolveEncounter,
    evaluateOutcome(session) {
      if (session.encounter?.def.missionType === 'assault') {
        const remaining = session.state.units.some(u => u.ownerId === ENV_OWNER_ID);
        return remaining ? undefined : 'victory';
      }
      return undefined;
    },
    createUnits: createSandboxSquad,
    createSafehouse: createSandboxSafehouse,
    planEnvTurn: planSandboxEnvTurn,
    evaluateInterrupt: evaluateSandboxInterrupt,
  };
}
