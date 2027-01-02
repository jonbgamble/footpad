import { ATTACK_ABILITY_ID, getAbilityDef } from 'lib/ability.ts';
import type { EncounterPod } from 'lib/encounter.ts';
import type { MovePace, PlannedAction } from 'lib/encounter.ts';
import { resolveClampedMove } from 'lib/maneuver.ts';
import { dist3 } from 'lib/math.ts';
import { unitToVolume } from 'lib/tacticalWorld.ts';
import { ENV_OWNER_ID, type UnitState } from 'lib/unit.ts';
import { buildVisionBeam, evaluateVision } from 'lib/vision.ts';
import type { EncounterSession } from './shardServer.ts';

export type PodStatus = 'patrolling' | 'alerted' | 'eliminated';

export interface PodRuntime {
  id: string;
  status: PodStatus;
  memberIds: string[];
  targetNodeId?: string;
}

export function initPodRuntimes(pods: readonly EncounterPod[]): Map<string, PodRuntime> {
  const map = new Map<string, PodRuntime>();
  for (const pod of pods) {
    map.set(pod.id, {
      id: pod.id,
      status: pod.units.length > 0 ? 'patrolling' : 'eliminated',
      memberIds: pod.units.map(u => u.id),
      targetNodeId: pod.startNodeId,
    });
  }
  return map;
}

export function syncPodElimination(session: EncounterSession): void {
  if (!session.pods) return;
  const alive = new Set(session.state.units.map(u => u.id));
  for (const pod of session.pods.values()) {
    pod.memberIds = pod.memberIds.filter(id => alive.has(id));
    if (pod.memberIds.length === 0) pod.status = 'eliminated';
  }
}

/**
 * Checks unalerted pods' elliptical vision beams against player units.
 * Any clear detection flips the entire pod to `'alerted'`.
 * Returns the IDs of pods newly alerted by this check.
 */
export function evaluatePodDetection(session: EncounterSession, pace: MovePace = 'sneak'): string[] {
  const { world, pods } = session;
  if (!world || !pods) return [];

  const unitsById = new Map(session.state.units.map(u => [u.id, u]));
  const playerUnits = session.state.units.filter(u => u.ownerId !== ENV_OWNER_ID);
  if (playerUnits.length === 0) return [];

  const volumes = session.state.units.map(unitToVolume);
  const alerted: string[] = [];

  for (const pod of pods.values()) {
    if (pod.status !== 'patrolling') continue;
    let spotted = false;
    for (const memberId of pod.memberIds) {
      const guard = unitsById.get(memberId);
      if (!guard) continue;
      const beam = buildVisionBeam(guard.position, guard.facing ?? 0, { world });
      const observerVol = unitToVolume(guard);
      for (const target of playerUnits) {
        const res = evaluateVision(beam, observerVol, unitToVolume(target), world, volumes, pace);
        if (res.detected) {
          spotted = true;
          break;
        }
      }
      if (spotted) break;
    }
    if (spotted) {
      pod.status = 'alerted';
      alerted.push(pod.id);
    }
  }

  return alerted;
}

/**
 * Plans combat actions for all `'alerted'` pods: move toward the nearest player unit
 * and attack when within weapon range.
 */
export function planAlertedPodActions(session: EncounterSession): PlannedAction[] {
  const { pods, world } = session;
  if (!pods) return [];

  const unitsById = new Map(session.state.units.map(u => [u.id, u]));
  const players = session.state.units.filter(u => u.ownerId !== ENV_OWNER_ID);
  if (players.length === 0) return [];

  const attackDef = getAbilityDef(ATTACK_ABILITY_ID);
  const attackRange = attackDef.range ?? 2.5;
  const volumes = session.state.units.map(unitToVolume);
  const actions: PlannedAction[] = [];

  for (const pod of pods.values()) {
    if (pod.status !== 'alerted') continue;
    for (const memberId of pod.memberIds) {
      const unit = unitsById.get(memberId);
      if (!unit || unit.ap <= 0) continue;

      let target: UnitState | undefined;
      let bestDist = Infinity;
      for (const p of players) {
        const d = dist3(unit.position, p.position);
        if (d < bestDist) {
          bestDist = d;
          target = p;
        }
      }
      if (!target) continue;

      let apLeft = unit.ap;
      let curPos = unit.position;
      if (bestDist > attackRange) {
        const move = resolveClampedMove(unit, curPos, target.position, apLeft, 'sneak', world, volumes);
        if (move && move.length >= 0.25) {
          actions.push({ unitId: unit.id, kind: 'move', to: move.to });
          apLeft -= move.apCost;
          curPos = move.to;
        }
      }
      if (apLeft >= attackDef.apCost && dist3(curPos, target.position) <= attackRange + 0.1) {
        actions.push({
          unitId: unit.id,
          kind: 'ability',
          abilityId: ATTACK_ABILITY_ID,
          targetUnitId: target.id,
        });
      }
    }
  }

  return actions;
}
