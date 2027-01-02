import type { EncounterId, EncounterState, MovePace, PlannedAction, TurnOwner } from './encounter.ts';
import type { Vec3 } from './math.ts';
import type { SafehouseCommand, SafehouseState } from './safehouse.ts';
import type { EncounterPosting, TavernCommand } from './tavern.ts';
import type { PlayerId, UnitId } from './unit.ts';

export type PlaybackStep =
  | { kind: 'move'; unitId: UnitId; from: Vec3; to: Vec3; pace?: MovePace; apCost?: number }
  | {
    kind: 'ability';
    unitId: UnitId;
    abilityId: string;
    target?: Vec3;
    targetUnitId?: UnitId;
    damage?: number;
    defeated?: boolean;
  }
  | { kind: 'interrupt'; promptId: string; unitId: UnitId; reason: string; bonusAp: number };

export type ClientMessage =
  | { type: 'encounter.start'; encounterId?: string }
  | { type: 'encounter.updatePlan'; encounterId: EncounterId; plan: PlannedAction[] }
  | { type: 'encounter.commitPlan'; encounterId: EncounterId }
  | { type: 'encounter.endTurn'; encounterId: EncounterId }
  | {
    type: 'encounter.resolveInterrupt';
    encounterId: EncounterId;
    promptId: string;
    actions: PlannedAction[];
  }
  | { type: 'safehouse.command'; command: SafehouseCommand }
  | { type: 'tavern.command'; command: TavernCommand };

export type ShardMessage =
  | { type: 'ready'; playerId: PlayerId }
  | { type: 'encounter.state'; state: EncounterState }
  | {
    type: 'encounter.playback';
    encounterId: EncounterId;
    steps: PlaybackStep[];
    state: EncounterState;
    turn?: TurnOwner;
  }
  | { type: 'safehouse.state'; state: SafehouseState }
  | { type: 'tavern.postings'; postings: EncounterPosting[] }
  | { type: 'tavern.chat'; from: PlayerId; text: string }
  | { type: 'error'; message: string };
