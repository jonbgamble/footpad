// THROW-AWAY JIG: starter squad, placeholder safehouse job, and interrupt test hook
// for exercising tactical sandbox movement, LOS, and interrupt playback before real jobs/encounters exist.
//
// Replace with data-driven encounter definitions when real safehouse specifications land.
import type { EncounterContext, EncounterDef } from 'lib/encounter.ts';
import type { PlannedAction } from 'lib/encounter.ts';
import { metersPerAp, resolveClampedMove } from 'lib/maneuver.ts';
import type { MapDef, PropCatalog } from 'lib/map.ts';
import type { SafehouseState } from 'lib/safehouse.ts';
import { ENV_OWNER_ID, type PlayerId, type UnitState } from 'lib/unit.ts';
const DEFAULT_SANDBOX_ENCOUNTER = 'clearing-ambush';
import { unitToVolume } from 'lib/tacticalWorld.ts';
import { planAlertedPodActions } from './actor.ts';
import { planPatrolTurn } from './patrol.ts';
import type { EncounterResolver, EncounterSession, InterruptPayload, ShardConfig } from './shardServer.ts';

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
      hp: 10,
      maxHp: 10,
      ap: 6,
      maxAp: 6,
      moveRate: 3,
      appearance: { archetype: 'human-female', outfit: 'base' },
    },
    {
      id: 'u2',
      name: 'Vesper',
      ownerId,
      position: { x: baseX - 2.8, y: 0, z: baseZ + 0.1 },
      facing: Math.PI / 2,
      hp: 10,
      maxHp: 10,
      ap: 5,
      maxAp: 5,
      moveRate: 3,
      appearance: { archetype: 'human-male', outfit: 'base' },
    },
    {
      id: 'u3',
      name: 'Bram',
      ownerId,
      position: { x: baseX - 4.1, y: 0, z: baseZ + 1.5 },
      facing: Math.PI / 2,
      hp: 12,
      maxHp: 12,
      ap: 4,
      maxAp: 4,
      moveRate: 3,
      appearance: { archetype: 'human-male', outfit: 'base' },
    },
  ];

  const envUnits: UnitState[] = (encounter?.def.pods ?? []).flatMap(pod =>
    pod.units.map(spawn => ({
      ...spawn,
      ownerId: ENV_OWNER_ID,
      hp: spawn.hp ?? 8,
      maxHp: spawn.maxHp ?? spawn.hp ?? 8,
      position: { ...spawn.position },
    }))
  );

  return [...playerUnits, ...envUnits];
}

export function planSandboxEnvTurn(session: EncounterSession): PlannedAction[] {
  const actions: PlannedAction[] = [];
  if (session.pods && session.pods.size > 0) {
    actions.push(...planAlertedPodActions(session));
    actions.push(...planPatrolTurn(session));
    return actions;
  }
  const { world } = session;
  const volumes = session.state.units.map(unitToVolume);

  for (const unit of session.state.units) {
    if (unit.ownerId !== ENV_OWNER_ID || unit.ap <= 0) continue;
    const maxDist = Math.min(unit.ap * metersPerAp(unit, 'sneak'), 8);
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
      const move = resolveClampedMove(unit, unit.position, target, unit.ap, 'sneak', world, volumes);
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
    encounters: [{ id: 'job-convoy', contactId: 'peasant-guild', title: "Hijack the Duke's Convoy" }],
    reputation: { 'peasant-guild': 0 },
  };
}

export function evaluateSandboxInterrupt(
  _session: EncounterSession,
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
  loadEncounter: (
    encounterId: string,
  ) => Promise<{ encounter: EncounterDef; map: MapDef; catalog: PropCatalog }>,
): ShardConfig {
  const resolveEncounter: EncounterResolver = async encounterId => {
    const resolvedEncounterId = encounterId && encounterId !== 'job-convoy'
      ? encounterId
      : DEFAULT_SANDBOX_ENCOUNTER;
    return loadEncounter(resolvedEncounterId);
  };

  return {
    resolveEncounter,
    evaluateOutcome(session) {
      if (session.encounter?.def.encounterType === 'assault') {
        const hasPlayers = session.state.units.some(u => u.ownerId !== ENV_OWNER_ID);
        if (!hasPlayers) return 'defeat';
        const hasEnemies = session.state.units.some(u => u.ownerId === ENV_OWNER_ID);
        return hasEnemies ? undefined : 'victory';
      }
      return undefined;
    },
    createUnits: createSandboxSquad,
    createSafehouse: createSandboxSafehouse,
    planEnvTurn: planSandboxEnvTurn,
    evaluateInterrupt: evaluateSandboxInterrupt,
  };
}
