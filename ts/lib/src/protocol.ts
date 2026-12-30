import type { MissionId, MissionState, MovePace, PlannedAction, PlayerId, SafehouseState, TavernPosting,
  TurnOwner, UnitId } from './gameJunk.ts';
import type { Vec3 } from './math.ts';

export type PlaybackStep =
  | { kind: 'move'; unitId: UnitId; from: Vec3; to: Vec3; pace?: MovePace }
  | { kind: 'ability'; unitId: UnitId; abilityId: string; target?: Vec3; targetUnitId?: UnitId }
  | { kind: 'interrupt'; promptId: string; unitId: UnitId; reason: string; bonusAp: number };

export type SafehouseCommand =
  | { kind: 'getState' }
  | { kind: 'acceptJob'; jobId: string }
  | { kind: 'craft'; recipeId: string }
  | { kind: 'recruit'; candidateId: string };

export type TavernCommand =
  | { kind: 'listPostings' }
  | { kind: 'postJob'; jobId: string }
  | { kind: 'joinPosting'; postingId: string }
  | { kind: 'chat'; text: string };

export type ClientMessage =
  | { type: 'mission.start'; jobId?: string }
  | { type: 'mission.updatePlan'; missionId: MissionId; plan: PlannedAction[] }
  | { type: 'mission.commitPlan'; missionId: MissionId }
  | { type: 'mission.endTurn'; missionId: MissionId }
  | { type: 'mission.resolveInterrupt'; missionId: MissionId; promptId: string; actions: PlannedAction[] }
  | { type: 'safehouse.command'; command: SafehouseCommand }
  | { type: 'tavern.command'; command: TavernCommand };

export type ShardMessage =
  | { type: 'ready'; playerId: PlayerId }
  | { type: 'mission.state'; state: MissionState }
  | {
    type: 'mission.playback';
    missionId: MissionId;
    steps: PlaybackStep[];
    state: MissionState;
    turn?: TurnOwner;
  }
  | { type: 'safehouse.state'; state: SafehouseState }
  | { type: 'tavern.postings'; postings: TavernPosting[] }
  | { type: 'tavern.chat'; from: PlayerId; text: string }
  | { type: 'error'; message: string };
