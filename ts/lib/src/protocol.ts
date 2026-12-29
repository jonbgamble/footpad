export type PlayerId = string;
export type MissionId = string;
export type UnitId = string;

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export type MissionPhase = 'planning' | 'playback' | 'interrupt' | 'complete';

export type PlannedAction =
  | { unitId: UnitId; kind: 'move'; apCost: number; to: Vec3 }
  | {
      unitId: UnitId;
      kind: 'ability';
      apCost: number;
      abilityId: string;
      target?: Vec3;
      targetUnitId?: UnitId;
    };

export type PlaybackStep =
  | { kind: 'move'; unitId: UnitId; from: Vec3; to: Vec3 }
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
  ap: number;
  maxAp: number;
  appearance?: UnitAppearance;
}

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
