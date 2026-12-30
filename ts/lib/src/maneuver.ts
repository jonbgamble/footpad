import { getAbilityDef } from './ability.ts';
import type { MovePace, PlannedAction, PlayerId, UnitId, UnitState } from './gameJunk.ts';
import { dist3, type Vec3 } from './math.ts';
import { findClampedPath, type ClampedPath } from './pathfind.ts';
import { DEFAULT_UNIT_EYE_HEIGHT, DEFAULT_UNIT_HEIGHT, DEFAULT_UNIT_RADIUS } from './tacticalWorld.ts';
import type { TacticalWorld, UnitVolume } from './world.ts';

export const DEFAULT_MOVE_RATE = 5;

export const PACE_DISTANCE_MULT: Record<MovePace, number> = {
  sneak: 0.65,
  walk: 1.0,
  sprint: 1.45,
};

export function metersPerAp(unit: Pick<UnitState, 'moveRate'>, pace: MovePace = 'walk'): number {
  const base = unit.moveRate > 0 ? unit.moveRate : DEFAULT_MOVE_RATE;
  return base * PACE_DISTANCE_MULT[pace];
}

export function moveApCost(
  distance: number,
  unit: Pick<UnitState, 'moveRate'>,
  pace: MovePace = 'walk',
): number {
  if (distance <= 0.05) return 0;
  return Math.max(1, Math.ceil((distance - 1e-3) / metersPerAp(unit, pace)));
}

export interface ClampedMove extends ClampedPath {
  apCost: number;
}

/**
 * Resolves a move toward `target`, clamping to the closest reachable destination
 * when `target` is farther than the unit's available AP allows.
 */
export function resolveClampedMove(
  unit: Pick<UnitState, 'id' | 'moveRate'>,
  from: Vec3,
  target: Vec3,
  availableAp: number,
  pace: MovePace,
  world?: TacticalWorld,
  volumes?: readonly UnitVolume[],
): ClampedMove | undefined {
  if (availableAp <= 0) return undefined;
  const maxDist = availableAp * metersPerAp(unit, pace);
  const path = findClampedPath(
    from,
    target,
    maxDist,
    unit.id,
    DEFAULT_UNIT_RADIUS,
    DEFAULT_UNIT_HEIGHT,
    world,
    volumes,
  );
  if (!path) return undefined;
  return {
    ...path,
    apCost: Math.min(availableAp, moveApCost(path.length, unit, pace)),
  };
}

export type ResolvedAction =
  | {
      kind: 'move';
      action: Extract<PlannedAction, { kind: 'move' }>;
      apCost: number;
      pace: MovePace;
      points: Vec3[];
      distance: number;
      facing: number;
    }
  | {
      kind: 'ability';
      action: Extract<PlannedAction, { kind: 'ability' }>;
      apCost: number;
    };

export type ManeuverSimulation =
  | {
      ok: true;
      resolved: ResolvedAction[];
      remainingAp: ReadonlyMap<UnitId, number>;
      finalPositions: ReadonlyMap<UnitId, Vec3>;
      finalFacings: ReadonlyMap<UnitId, number>;
    }
  | {
      ok: false;
      error: string;
      actionIndex: number;
    };

interface SimUnit {
  unit: UnitState;
  pos: Vec3;
  facing: number;
  ap: number;
}

/**
 * Sequentially validates and simulates a planned maneuver batch.
 * Shared by client Planner (instant UI preview & AP readout) and ShardServer (authority).
 */
export function simulateManeuver(
  units: readonly UnitState[],
  plan: readonly PlannedAction[],
  world?: TacticalWorld,
  options?: { ownerId?: PlayerId },
): ManeuverSimulation {
  const simById = new Map<UnitId, SimUnit>();
  for (const u of units) {
    simById.set(u.id, {
      unit: u,
      pos: { ...u.position },
      facing: u.facing ?? 0,
      ap: u.ap,
    });
  }

  const currentVolumes = (): UnitVolume[] =>
    [...simById.values()].map((s) => ({
      id: s.unit.id,
      pos: s.pos,
      radius: DEFAULT_UNIT_RADIUS,
      height: DEFAULT_UNIT_HEIGHT,
      eyeHeight: DEFAULT_UNIT_EYE_HEIGHT,
    }));

  const resolved: ResolvedAction[] = [];

  for (let i = 0; i < plan.length; i++) {
    const action = plan[i]!;
    const sim = simById.get(action.unitId);
    if (!sim) return { ok: false, error: `Unknown unit ${action.unitId}`, actionIndex: i };
    if (options?.ownerId !== undefined && sim.unit.ownerId !== options.ownerId) {
      return { ok: false, error: `Cannot command unit ${action.unitId}`, actionIndex: i };
    }
    if (sim.ap <= 0) {
      return { ok: false, error: `${sim.unit.name} has no AP remaining`, actionIndex: i };
    }

    if (action.kind === 'move') {
      const pace: MovePace = action.pace ?? 'walk';
      const maxDist = sim.ap * metersPerAp(sim.unit, pace);
      const volumes = currentVolumes();

      if (world) {
        if (!world.canStandAt(action.to, DEFAULT_UNIT_RADIUS, DEFAULT_UNIT_HEIGHT, volumes, sim.unit.id)) {
          return { ok: false, error: `Blocked destination for ${sim.unit.name}`, actionIndex: i };
        }
        const path = world.findPath(sim.pos, action.to, DEFAULT_UNIT_RADIUS, DEFAULT_UNIT_HEIGHT, {
          maxDist,
          units: volumes,
          ignoreUnitId: sim.unit.id,
        });
        if (!path.reachable || path.points.length < 2) {
          return {
            ok: false,
            error: `Unreachable within remaining AP for ${sim.unit.name}`,
            actionIndex: i,
          };
        }
        const apCost = moveApCost(path.length, sim.unit, pace);
        if (apCost > sim.ap) {
          return { ok: false, error: `Insufficient AP for ${sim.unit.name}`, actionIndex: i };
        }
        const last = path.points[path.points.length - 1]!;
        const prev = path.points[path.points.length - 2]!;
        const facing = Math.atan2(last.x - prev.x, last.z - prev.z);
        sim.ap -= apCost;
        sim.pos = { ...last };
        sim.facing = facing;
        resolved.push({
          kind: 'move',
          action,
          apCost,
          pace,
          points: path.points,
          distance: path.length,
          facing,
        });
      } else {
        const dx = action.to.x - sim.pos.x;
        const dy = action.to.y - sim.pos.y;
        const dz = action.to.z - sim.pos.z;
        const distance = Math.hypot(dx, dy, dz);
        if (distance < 0.05) {
          return { ok: false, error: `Zero-length move for ${sim.unit.name}`, actionIndex: i };
        }
        if (distance > maxDist + 1e-3) {
          return { ok: false, error: `Move exceeds AP range for ${sim.unit.name}`, actionIndex: i };
        }
        for (const other of volumes) {
          if (other.id === sim.unit.id) continue;
          const rSum = DEFAULT_UNIT_RADIUS + other.radius;
          const ox = action.to.x - other.pos.x;
          const oz = action.to.z - other.pos.z;
          if (ox * ox + oz * oz < rSum * rSum) {
            return { ok: false, error: `Destination occupied for ${sim.unit.name}`, actionIndex: i };
          }
        }
        const apCost = moveApCost(distance, sim.unit, pace);
        if (apCost > sim.ap) {
          return { ok: false, error: `Insufficient AP for ${sim.unit.name}`, actionIndex: i };
        }
        const from = { ...sim.pos };
        const to = { ...action.to };
        const facing = Math.atan2(dx, dz);
        sim.ap -= apCost;
        sim.pos = to;
        sim.facing = facing;
        resolved.push({
          kind: 'move',
          action,
          apCost,
          pace,
          points: [from, to],
          distance,
          facing,
        });
      }
    } else {
      const def = getAbilityDef(action.abilityId);
      if (def.apCost > sim.ap) {
        return { ok: false, error: `Insufficient AP for ${sim.unit.name}`, actionIndex: i };
      }
      if (def.requiresTarget && !action.targetUnitId) {
        return { ok: false, error: `${action.abilityId} requires a target unit`, actionIndex: i };
      }
      if (action.targetUnitId) {
        const target = simById.get(action.targetUnitId);
        if (!target) {
          return { ok: false, error: `Unknown target ${action.targetUnitId}`, actionIndex: i };
        }
        if (def.range !== undefined && dist3(sim.pos, target.pos) > def.range + 1e-3) {
          return { ok: false, error: `${target.unit.name} is out of range`, actionIndex: i };
        }
      }
      sim.ap -= def.apCost;
      resolved.push({ kind: 'ability', action, apCost: def.apCost });
    }
  }

  const remainingAp = new Map<UnitId, number>();
  const finalPositions = new Map<UnitId, Vec3>();
  const finalFacings = new Map<UnitId, number>();
  for (const [id, s] of simById) {
    remainingAp.set(id, s.ap);
    finalPositions.set(id, s.pos);
    finalFacings.set(id, s.facing);
  }

  return { ok: true, resolved, remainingAp, finalPositions, finalFacings };
}
