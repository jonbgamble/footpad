import type { MapDef, PropCatalog } from 'lib/map';
import type {
  ClientMessage,
  MissionId,
  MissionState,
  PlannedAction,
  PlaybackStep,
  PlayerId,
  SafehouseCommand,
  SafehouseState,
  ShardMessage,
  TavernCommand,
  TavernPosting,
  UnitState,
} from 'lib/protocol';
import {
  createTacticalWorld,
  DEFAULT_UNIT_HEIGHT,
  DEFAULT_UNIT_RADIUS,
  unitToVolume,
} from 'lib/tacticalWorld';
import type { TacticalWorld } from 'lib/world';

export type ResolvedMap = { map: MapDef; catalog: PropCatalog };
export type MapResolver = (jobId?: string) => ResolvedMap | undefined | Promise<ResolvedMap | undefined>;

export interface ShardPeer {
  readonly playerId: PlayerId;
  send(msg: ShardMessage): void;
}

export interface MissionSession {
  state: MissionState;
  world?: TacticalWorld;
  participants: Set<PlayerId>;
  deferredActions: PlannedAction[];
}

type InterruptStep = Extract<PlaybackStep, { kind: 'interrupt' }>;

/**
 * Transport-agnostic shard server core.
 * Runs inside a browser Web Worker for single-player or a Node WebSocket server for multiplayer.
 */
export class ShardServer {
  private readonly peers = new Map<PlayerId, ShardPeer>();
  private readonly missions = new Map<MissionId, MissionSession>();
  private readonly safehouses = new Map<PlayerId, SafehouseState>();
  private readonly tavernPostings = new Map<string, TavernPosting>();
  private nextId = 1;

  constructor(private readonly resolveMap?: MapResolver) {}

  connect(peer: ShardPeer): void {
    this.peers.set(peer.playerId, peer);
    if (!this.safehouses.has(peer.playerId)) {
      this.safehouses.set(peer.playerId, this.createInitialSafehouse());
    }
    peer.send({ type: 'ready', playerId: peer.playerId });
  }

  disconnect(playerId: PlayerId): void {
    this.peers.delete(playerId);
    for (const [missionId, session] of this.missions) {
      session.participants.delete(playerId);
      if (session.participants.size === 0) this.missions.delete(missionId);
    }
  }

  receive(playerId: PlayerId, msg: ClientMessage): void {
    switch (msg.type) {
      case 'mission.start':
        this.handleMissionStart(playerId, msg.jobId).catch((err) => {
          this.send(playerId, {
            type: 'error',
            message: err instanceof Error ? err.message : String(err),
          });
        });
        break;
      case 'mission.updatePlan':
        this.handleMissionUpdatePlan(playerId, msg.missionId, msg.plan);
        break;
      case 'mission.commitPlan':
        this.handleMissionCommitPlan(playerId, msg.missionId);
        break;
      case 'mission.resolveInterrupt':
        this.handleMissionResolveInterrupt(playerId, msg.missionId, msg.promptId, msg.actions);
        break;
      case 'safehouse.command':
        this.handleSafehouse(playerId, msg.command);
        break;
      case 'tavern.command':
        this.handleTavern(playerId, msg.command);
        break;
    }
  }

  protected send(playerId: PlayerId, msg: ShardMessage): void {
    this.peers.get(playerId)?.send(msg);
  }

  protected broadcast(msg: ShardMessage, recipients: Iterable<PlayerId> = this.peers.keys()): void {
    for (const id of recipients) this.send(id, msg);
  }

  // --- Responsibility 1: Mission state & outcomes ---

  protected async handleMissionStart(playerId: PlayerId, jobId?: string): Promise<void> {
    const id = `m${this.nextId++}`;
    const resolved = await this.resolveMap?.(jobId);
    if (!this.peers.has(playerId)) return;
    const world = resolved ? createTacticalWorld(resolved.map, resolved.catalog) : undefined;
    const units = this.createStarterSquad(playerId);
    if (world) {
      for (const u of units) {
        const g = world.sampleGround(u.position.x, u.position.z, u.position.y);
        if (g) u.position.y = g.y;
      }
    }
    const state: MissionState = {
      id,
      mapId: resolved?.map.id,
      phase: 'planning',
      units,
      plan: [],
    };
    this.missions.set(id, { state, world, participants: new Set([playerId]), deferredActions: [] });
    this.send(playerId, { type: 'mission.state', state });
  }

  protected handleMissionUpdatePlan(playerId: PlayerId, missionId: MissionId, plan: PlannedAction[]): void {
    const session = this.requireMission(playerId, missionId);
    if (!session) return;
    if (session.state.phase !== 'planning') {
      this.send(playerId, { type: 'error', message: `Cannot edit plan during ${session.state.phase}` });
      return;
    }
    const err = this.validateActions(session, playerId, plan);
    if (err) {
      this.send(playerId, { type: 'error', message: err });
      return;
    }
    session.state.plan = plan;
    this.broadcast({ type: 'mission.state', state: session.state }, session.participants);
  }

  protected handleMissionCommitPlan(playerId: PlayerId, missionId: MissionId): void {
    const session = this.requireMission(playerId, missionId);
    if (!session) return;
    if (session.state.phase !== 'planning') {
      this.send(playerId, { type: 'error', message: `Cannot commit plan during ${session.state.phase}` });
      return;
    }
    const actions = session.state.plan;
    session.state.plan = [];
    this.runPlayback(session, actions);
  }

  protected handleMissionResolveInterrupt(
    playerId: PlayerId,
    missionId: MissionId,
    promptId: string,
    actions: PlannedAction[],
  ): void {
    const session = this.requireMission(playerId, missionId);
    if (!session) return;
    if (session.state.phase !== 'interrupt' || session.state.activeInterrupt?.promptId !== promptId) {
      this.send(playerId, { type: 'error', message: 'No matching active interrupt' });
      return;
    }
    const err = this.validateActions(session, playerId, actions);
    if (err) {
      this.send(playerId, { type: 'error', message: err });
      return;
    }
    const resumed = [...actions, ...session.deferredActions];
    session.deferredActions = [];
    delete session.state.activeInterrupt;
    this.runPlayback(session, resumed);
  }

  /**
   * Resolves a list of planned actions into playback steps.
   * Extend incrementally with pathfinding, LOS, fog of war, and AI environment turns.
   */
  protected resolveActions(
    session: MissionSession,
    actions: PlannedAction[],
  ): { steps: PlaybackStep[]; interruptedAt?: { index: number; step: InterruptStep } } {
    const steps: PlaybackStep[] = [];
    const byId = new Map(session.state.units.map((u) => [u.id, u]));

    for (let i = 0; i < actions.length; i++) {
      const action = actions[i]!;
      const unit = byId.get(action.unitId);
      if (!unit || unit.ap < action.apCost) continue;

      if (action.kind === 'move') {
        if (session.world) {
          const path = session.world.findPath(
            unit.position,
            action.to,
            DEFAULT_UNIT_RADIUS,
            DEFAULT_UNIT_HEIGHT,
          );
          if (!path.reachable || path.points.length < 2) continue;
          unit.ap -= action.apCost;
          for (let p = 1; p < path.points.length; p++) {
            steps.push({ kind: 'move', unitId: unit.id, from: { ...path.points[p - 1]! }, to: { ...path.points[p]! } });
          }
          unit.position = { ...path.points[path.points.length - 1]! };
        } else {
          unit.ap -= action.apCost;
          const from = { ...unit.position };
          unit.position = { ...action.to };
          steps.push({ kind: 'move', unitId: unit.id, from, to: { ...action.to } });
        }
      } else {
        unit.ap -= action.apCost;
        steps.push({
          kind: 'ability',
          unitId: unit.id,
          abilityId: action.abilityId,
          target: action.target,
          targetUnitId: action.targetUnitId,
        });
      }

      const interrupt = this.checkInterrupt(session, unit, action);
      if (interrupt) {
        steps.push(interrupt);
        return { steps, interruptedAt: { index: i + 1, step: interrupt } };
      }
    }

    return { steps };
  }

  /**
   * Interrupt evaluation hook called after each resolved step.
   * Replace stub logic with patrol detection, overwatch, traps, etc.
   */
  protected checkInterrupt(_session: MissionSession, unit: UnitState, action: PlannedAction): InterruptStep | undefined {
    if (action.kind === 'ability' && action.abilityId === 'trigger-interrupt') {
      return {
        kind: 'interrupt',
        promptId: `int${this.nextId++}`,
        unitId: unit.id,
        reason: 'Guard patrol spotted squad',
        bonusAp: 2,
      };
    }
    return undefined;
  }

  private validateActions(session: MissionSession, playerId: PlayerId, actions: PlannedAction[]): string | undefined {
    const byId = new Map(session.state.units.map((u) => [u.id, u]));
    const volumes = session.world ? session.state.units.map(unitToVolume) : undefined;
    for (const action of actions) {
      const unit = byId.get(action.unitId);
      if (!unit || unit.ownerId !== playerId) return `Invalid unit ${action.unitId}`;
      if (!Number.isFinite(action.apCost) || action.apCost <= 0) return `Invalid AP cost for ${action.unitId}`;
      if (
        action.kind === 'move' &&
        session.world &&
        !session.world.canStandAt(action.to, DEFAULT_UNIT_RADIUS, DEFAULT_UNIT_HEIGHT, volumes, unit.id)
      ) {
        return `Blocked destination for ${action.unitId}`;
      }
    }
    return undefined;
  }

  private runPlayback(session: MissionSession, actions: PlannedAction[]): void {
    session.state.phase = 'playback';
    const { steps, interruptedAt } = this.resolveActions(session, actions);

    if (interruptedAt) {
      session.deferredActions = actions.slice(interruptedAt.index);
      session.state.phase = 'interrupt';
      session.state.activeInterrupt = {
        promptId: interruptedAt.step.promptId,
        unitId: interruptedAt.step.unitId,
        reason: interruptedAt.step.reason,
        bonusAp: interruptedAt.step.bonusAp,
      };
      const unit = session.state.units.find((u) => u.id === interruptedAt.step.unitId);
      if (unit) unit.ap += interruptedAt.step.bonusAp;
    } else {
      session.deferredActions = [];
      for (const unit of session.state.units) unit.ap = unit.maxAp;
      session.state.phase = 'planning';
    }

    this.broadcast(
      { type: 'mission.playback', missionId: session.state.id, steps, state: session.state },
      session.participants,
    );
  }

  private requireMission(playerId: PlayerId, missionId: MissionId): MissionSession | undefined {
    const session = this.missions.get(missionId);
    if (!session || !session.participants.has(playerId)) {
      this.send(playerId, { type: 'error', message: `Unknown mission ${missionId}` });
      return undefined;
    }
    return session;
  }

  private createStarterSquad(ownerId: PlayerId): UnitState[] {
    return [
      { id: 'u1', name: 'Minstrel', ownerId, position: { x: -3, y: 0, z: 0 }, ap: 6, maxAp: 6 },
      { id: 'u2', name: 'Renegade', ownerId, position: { x: 3, y: 0, z: 0 }, ap: 6, maxAp: 6 },
    ];
  }

  // --- Responsibility 2: Safehouse outcomes ---

  protected handleSafehouse(playerId: PlayerId, command: SafehouseCommand): void {
    const state = this.safehouses.get(playerId) ?? this.createInitialSafehouse();
    this.safehouses.set(playerId, state);

    switch (command.kind) {
      case 'getState':
        break;
      case 'acceptJob':
        this.handleMissionStart(playerId, command.jobId).catch((err) => {
          this.send(playerId, {
            type: 'error',
            message: err instanceof Error ? err.message : String(err),
          });
        });
        return;
      case 'craft':
      case 'recruit':
        // Stubbed: wire up crafting recipes, inventory, and recruitment outcomes here.
        break;
    }

    this.send(playerId, { type: 'safehouse.state', state });
  }

  private createInitialSafehouse(): SafehouseState {
    return {
      jobs: [{ id: 'job-convoy', contactId: 'peasant-guild', title: "Hijack the Duke's Convoy" }],
      reputation: { 'peasant-guild': 0 },
    };
  }

  // --- Responsibility 3: Tavern matchmaking & player communication ---

  protected handleTavern(playerId: PlayerId, command: TavernCommand): void {
    switch (command.kind) {
      case 'listPostings':
        this.send(playerId, { type: 'tavern.postings', postings: [...this.tavernPostings.values()] });
        break;
      case 'postJob': {
        const job = this.safehouses.get(playerId)?.jobs.find((j) => j.id === command.jobId);
        if (!job) {
          this.send(playerId, { type: 'error', message: `Unknown job ${command.jobId}` });
          return;
        }
        const id = `post${this.nextId++}`;
        this.tavernPostings.set(id, { id, hostId: playerId, jobId: job.id, title: job.title });
        this.broadcast({ type: 'tavern.postings', postings: [...this.tavernPostings.values()] });
        break;
      }
      case 'joinPosting':
        // Stubbed: add player to shared mission lobby and notify host.
        this.send(playerId, { type: 'tavern.postings', postings: [...this.tavernPostings.values()] });
        break;
      case 'chat':
        this.broadcast({ type: 'tavern.chat', from: playerId, text: command.text });
        break;
    }
  }
}
