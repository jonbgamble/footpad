// Temporary grab-bag of shared domain types; split into focused modules (unit, mission, safehouse, tavern) as they grow.
import type { Vec3 } from './math.ts';

export type PlayerId = string;
export type MissionId = string;
export type UnitId = string;

export type MissionPhase = 'planning' | 'playback' | 'interrupt' | 'complete';

export type TurnOwner = 'player' | 'env';

export const ENV_OWNER_ID: PlayerId = 'env';

/**
 * Movement pace:
 * - 'sneak': cautious movement (0.65x distance/AP); favors spotting hazards and acting before guard interrupts.
 * - 'walk': standard tactical movement (1.0x distance/AP).
 * - 'sprint': flat-out dash (1.45x distance/AP); noisy and forfeits interrupt priority.
 */
export type MovePace = 'sneak' | 'walk' | 'sprint';

export type GearSlot = 'helm' | 'weapon' | 'offhand';

export interface UnitAppearance {
  archetype: string;
  outfit: string;
  hair?: string;
  baseTint?: string;
  equip?: Partial<Record<GearSlot, string>>;
  tints?: Record<string, string>;
}

export interface UnitState {
  id: UnitId;
  name: string;
  ownerId: PlayerId;
  position: Vec3;
  // Yaw in radians (+Z forward = 0).
  facing?: number;
  ap: number;
  maxAp: number;
  // Base meters per 1 AP at 'walk' pace (varies by armor/class).
  moveRate: number;
  appearance?: UnitAppearance;
}

/**
 * Shared mission snapshot.
 *
 * MULTIPLAYER DIRECTION (not yet wired):
 * - A player turn is 0..N party-wide atomic "maneuvers" (remaining AP persists across maneuvers)
 *   followed by an explicit End Turn that triggers the contiguous environment turn + AP refresh.
 * - Partition `plan` by owner/unit (`mission.setOwnerPlan`), add teammate action suggestions,
 *   and add a party-wide ready barrier (`readyPlayers: PlayerId[]`) before committing a maneuver.
 */
export interface MissionState {
  id: MissionId;
  encounterId?: string;
  mapId?: string;
  round: number;
  phase: MissionPhase;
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

export type PlannedAction =
  | { unitId: UnitId; kind: 'move'; to: Vec3; pace?: MovePace }
  | {
    unitId: UnitId;
    kind: 'ability';
    abilityId: string;
    target?: Vec3;
    targetUnitId?: UnitId;
  };

export interface SafehouseJob {
  id: string;
  contactId: string;
  title: string;
}

export interface SafehouseState {
  jobs: SafehouseJob[];
  reputation: Record<string, number>;
}

export interface TavernPosting {
  id: string;
  hostId: PlayerId;
  jobId: string;
  title: string;
}
