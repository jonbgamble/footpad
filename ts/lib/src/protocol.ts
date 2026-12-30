export type PlayerId = string;
export type MissionId = string;
export type UnitId = string;

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export type MissionPhase = 'planning' | 'playback' | 'interrupt' | 'complete';

/**
 * Movement pace:
 * - 'sneak': cautious movement (0.65x distance/AP); favors spotting hazards and acting before guard interrupts.
 * - 'walk': standard tactical movement (1.0x distance/AP).
 * - 'sprint': flat-out dash (1.45x distance/AP); noisy and forfeits interrupt priority.
 */
export type MovePace = 'sneak' | 'walk' | 'sprint';

export type PlannedAction =
  | { unitId: UnitId; kind: 'move'; to: Vec3; pace?: MovePace }
  | {
      unitId: UnitId;
      kind: 'ability';
      abilityId: string;
      target?: Vec3;
      targetUnitId?: UnitId;
    };

export type PlaybackStep =
  | { kind: 'move'; unitId: UnitId; from: Vec3; to: Vec3; pace?: MovePace }
  | { kind: 'ability'; unitId: UnitId; abilityId: string; target?: Vec3; targetUnitId?: UnitId }
  | { kind: 'interrupt'; promptId: string; unitId: UnitId; reason: string; bonusAp: number };

export type GearSlot = 'helm' | 'weapon' | 'offhand';

export interface UnitAppearance {
  archetype: string;
  outfit: string;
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
  mapId?: string;
  phase: MissionPhase;
  units: UnitState[];
  plan: PlannedAction[];
  activeInterrupt?: {
    promptId: string;
    unitId: UnitId;
    reason: string;
    bonusAp: number;
  };
}

export interface SafehouseJob {
  id: string;
  contactId: string;
  title: string;
}

export interface SafehouseState {
  jobs: SafehouseJob[];
  reputation: Record<string, number>;
}

export type SafehouseCommand =
  | { kind: 'getState' }
  | { kind: 'acceptJob'; jobId: string }
  | { kind: 'craft'; recipeId: string }
  | { kind: 'recruit'; candidateId: string };

export interface TavernPosting {
  id: string;
  hostId: PlayerId;
  jobId: string;
  title: string;
}

export type TavernCommand =
  | { kind: 'listPostings' }
  | { kind: 'postJob'; jobId: string }
  | { kind: 'joinPosting'; postingId: string }
  | { kind: 'chat'; text: string };

export type ClientMessage =
  | { type: 'mission.start'; jobId?: string }
  | { type: 'mission.updatePlan'; missionId: MissionId; plan: PlannedAction[] }
  | { type: 'mission.commitPlan'; missionId: MissionId }
  | { type: 'mission.resolveInterrupt'; missionId: MissionId; promptId: string; actions: PlannedAction[] }
  | { type: 'safehouse.command'; command: SafehouseCommand }
  | { type: 'tavern.command'; command: TavernCommand };

export type ShardMessage =
  | { type: 'ready'; playerId: PlayerId }
  | { type: 'mission.state'; state: MissionState }
  | { type: 'mission.playback'; missionId: MissionId; steps: PlaybackStep[]; state: MissionState }
  | { type: 'safehouse.state'; state: SafehouseState }
  | { type: 'tavern.postings'; postings: TavernPosting[] }
  | { type: 'tavern.chat'; from: PlayerId; text: string }
  | { type: 'error'; message: string };
