/**
 * THROW-AWAY DEV HARNESS: starter squad, placeholder safehouse job, and interrupt test hook
 * for exercising tactical sandbox movement, LOS, and interrupt playback before real jobs/encounters exist.
 *
 * Replace with data-driven job/encounter definitions when real mission & safehouse specs land.
 */
import type { MapDef, PropCatalog } from 'lib/map';
import type { PlannedAction, PlayerId, SafehouseState, UnitState } from 'lib/protocol';
import type { InterruptPayload, MapResolver, MissionSession, ShardConfig } from './shard.ts';

export const DEFAULT_SANDBOX_MAP_ID = 'clearing';

export function createSandboxSquad(ownerId: PlayerId, map?: MapDef): UnitState[] {
  let baseX = 0;
  let baseZ = 0;
  const deploy = map?.zones.find((z) => z.kind === 'deploy');
  if (deploy?.shape.kind === 'box') {
    baseX = (deploy.shape.min.x + deploy.shape.max.x) * 0.5;
    baseZ = (deploy.shape.min.z + deploy.shape.max.z) * 0.5 + 1;
  } else if (deploy?.shape.kind === 'cylinder') {
    baseX = deploy.shape.base.x;
    baseZ = deploy.shape.base.z;
  }

  return [
    {
      id: 'u1',
      name: 'Minstrel',
      ownerId,
      position: { x: baseX - 3, y: 0, z: baseZ },
      facing: 0,
      ap: 6,
      maxAp: 6,
      moveRate: 5.5,
    },
    {
      id: 'u2',
      name: 'Renegade',
      ownerId,
      position: { x: baseX + 3, y: 0, z: baseZ },
      facing: 0,
      ap: 6,
      maxAp: 6,
      moveRate: 4.2,
    },
  ];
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

export function createDevSandboxConfig(
  loadBundle: (mapId: string) => Promise<{ map: MapDef; catalog: PropCatalog }>,
): ShardConfig {
  const cache = new Map<string, Promise<{ map: MapDef; catalog: PropCatalog }>>();
  const resolveMap: MapResolver = (jobId) => {
    const mapId = jobId && jobId !== 'job-convoy' ? jobId : DEFAULT_SANDBOX_MAP_ID;
    let pending = cache.get(mapId);
    if (!pending) {
      pending = loadBundle(mapId).catch((err) => {
        cache.delete(mapId);
        throw err;
      });
      cache.set(mapId, pending);
    }
    return pending;
  };

  return {
    resolveMap,
    createUnits: createSandboxSquad,
    createSafehouse: createSandboxSafehouse,
    evaluateInterrupt: evaluateSandboxInterrupt,
  };
}
