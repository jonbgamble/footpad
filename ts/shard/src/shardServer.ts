import { applyEncounterToMap, createEncounterContext, type EncounterContext, type EncounterDef,
  type EncounterOutcome } from 'lib/encounter';
import { ENV_OWNER_ID, type MissionId, type MissionState, type PlannedAction, type PlayerId,
  type SafehouseState, type TavernPosting, type UnitState } from 'lib/gameJunk';
import { simulateManeuver } from 'lib/maneuver';
import type { MapDef, PropCatalog } from 'lib/map';
import type { ClientMessage, PlaybackStep, SafehouseCommand, ShardMessage,
  TavernCommand } from 'lib/protocol';
import { createTacticalWorld } from 'lib/tacticalWorld';
import type { TacticalWorld } from 'lib/world';

export type ResolvedEncounter = { encounter: EncounterDef; map: MapDef; catalog: PropCatalog };
export type EncounterResolver = (
  jobId?: string,
) => ResolvedEncounter | undefined | Promise<ResolvedEncounter | undefined>;

type InterruptStep = Extract<PlaybackStep, { kind: 'interrupt' }>;
export type InterruptPayload = Omit<InterruptStep, 'kind' | 'promptId'>;

export interface ShardConfig {
  resolveEncounter?: EncounterResolver;
  createUnits?: (ownerId: PlayerId, encounter?: EncounterContext) => UnitState[];
  createSafehouse?: (ownerId: PlayerId) => SafehouseState;
  planEnvTurn?: (session: MissionSession) => PlannedAction[];
  evaluateInterrupt?: (
    session: MissionSession,
    unit: UnitState,
    action: PlannedAction,
  ) => InterruptPayload | undefined;
  evaluateOutcome?: (session: MissionSession) => EncounterOutcome;
}

export interface ShardPeer {
  readonly playerId: PlayerId;
  send(msg: ShardMessage): void;
}

export interface MissionSession {
  state: MissionState;
  world?: TacticalWorld;
  encounter?: EncounterContext;
  // Target waypoint node ID keyed by `EncounterPod.id`.
  patrolTargets?: Map<string, string>;
  participants: Set<PlayerId>;
  deferredActions: PlannedAction[];
}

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

  constructor(private readonly config: ShardConfig = {}) {}

  connect(peer: ShardPeer): void {
    this.peers.set(peer.playerId, peer);
    if (!this.safehouses.has(peer.playerId)) {
      this.safehouses.set(peer.playerId, this.createInitialSafehouse(peer.playerId));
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
        this.handleMissionStart(playerId, msg.jobId).catch(err => {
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
      case 'mission.endTurn':
        this.handleMissionEndTurn(playerId, msg.missionId);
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

  protected async handleMissionStart(playerId: PlayerId, jobId?: string): Promise<void> {
    const id = `m${this.nextId++}`;
    const resolved = await this.config.resolveEncounter?.(jobId);
    if (!this.peers.has(playerId)) return;
    const map = resolved ? applyEncounterToMap(resolved.map, resolved.encounter) : undefined;
    const world = map && resolved ? createTacticalWorld(map, resolved.catalog) : undefined;
    const encounter = resolved && world ? createEncounterContext(resolved.encounter, world) : undefined;
    const units = this.config.createUnits ? this.config.createUnits(playerId, encounter) : [];
    if (world) {
      for (const u of units) {
        const g = world.sampleGround(u.position.x, u.position.z, u.position.y);
        if (g) u.position.y = g.y;
      }
    }
    const state: MissionState = {
      id,
      encounterId: resolved?.encounter.id,
      mapId: resolved?.map.id,
      round: 1,
      phase: 'planning',
      turn: 'player',
      units,
      plan: [],
    };
    this.missions.set(id, {
      state,
      world,
      encounter,
      participants: new Set([playerId]),
      deferredActions: [],
    });
    this.send(playerId, { type: 'mission.state', state });
  }

  /**
   * MULTIPLAYER NOTE: Currently replaces the single-player plan wholesale.
   * When multiplayer lands, merge per-owner sub-plans (`plan` entries keyed by `unit.ownerId`)
   * and require all `session.participants` to ready-up before `handleMissionCommitPlan` executes.
   */
  protected handleMissionUpdatePlan(playerId: PlayerId, missionId: MissionId, plan: PlannedAction[]): void {
    const session = this.requirePlayerPlanning(playerId, missionId, 'edit plan');
    if (!session) return;
    const err = this.validateActions(session, playerId, plan);
    if (err) {
      this.send(playerId, { type: 'error', message: err });
      return;
    }
    session.state.plan = plan;
    this.broadcast({ type: 'mission.state', state: session.state }, session.participants);
  }

  protected handleMissionCommitPlan(playerId: PlayerId, missionId: MissionId): void {
    const session = this.requirePlayerPlanning(playerId, missionId, 'commit plan');
    if (!session) return;
    const actions = session.state.plan;
    session.state.plan = [];
    this.runPlayback(session, actions);
  }

  // Single-player shortcut: multiplayer will require a party-wide end-turn barrier
  // and interrupt handling if an environment action triggers a player riposte/overwatch.
  protected handleMissionEndTurn(playerId: PlayerId, missionId: MissionId): void {
    const session = this.requirePlayerPlanning(playerId, missionId, 'end turn');
    if (!session) return;
    session.state.plan = [];
    session.state.turn = 'env';
    for (const unit of session.state.units) {
      if (unit.ownerId === ENV_OWNER_ID) unit.ap = unit.maxAp;
    }
    const envActions = this.config.planEnvTurn?.(session) ?? [];
    const { steps } = this.resolveActions(session, envActions);
    for (const unit of session.state.units) {
      if (unit.ownerId !== ENV_OWNER_ID) unit.ap = unit.maxAp;
    }
    session.state.round += 1;
    session.state.turn = 'player';
    session.state.phase = this.config.evaluateOutcome?.(session) ? 'complete' : 'planning';
    this.broadcast(
      { type: 'mission.playback', missionId: session.state.id, steps, state: session.state, turn: 'env' },
      session.participants,
    );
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
   * Resolves planned actions sequentially using shared maneuver simulation,
   * checking for interrupts (patrol LOS, traps, ripostes) after each resolved action.
   */
  protected resolveActions(
    session: MissionSession,
    actions: PlannedAction[],
  ): { steps: PlaybackStep[]; interruptedAt?: { index: number; step: InterruptStep } } {
    const steps: PlaybackStep[] = [];
    const byId = new Map(session.state.units.map(u => [u.id, u]));

    for (let i = 0; i < actions.length; i++) {
      const action = actions[i]!;
      const unit = byId.get(action.unitId);
      if (!unit) continue;

      const sim = simulateManeuver(session.state.units, [action], session.world);
      if (!sim.ok || sim.resolved.length === 0) continue;

      const resolved = sim.resolved[0]!;
      unit.ap -= resolved.apCost;

      if (resolved.kind === 'move') {
        for (let p = 1; p < resolved.points.length; p++) {
          steps.push({
            kind: 'move',
            unitId: unit.id,
            from: { ...resolved.points[p - 1]! },
            to: { ...resolved.points[p]! },
            pace: resolved.pace,
          });
        }
        unit.position = { ...resolved.points[resolved.points.length - 1]! };
        unit.facing = resolved.facing;
      } else {
        steps.push({
          kind: 'ability',
          unitId: unit.id,
          abilityId: resolved.action.abilityId,
          target: resolved.action.target,
          targetUnitId: resolved.action.targetUnitId,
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
   * Interrupt evaluation hook called after each resolved action.
   * Movement pace (`action.pace`: 'sneak' vs 'sprint') will govern detection sensitivity
   * and whether the spotted footpad or spotting guard acts first.
   */
  protected checkInterrupt(
    session: MissionSession,
    unit: UnitState,
    action: PlannedAction,
  ): InterruptStep | undefined {
    const hit = this.config.evaluateInterrupt?.(session, unit, action);
    if (!hit) return undefined;
    return {
      kind: 'interrupt',
      promptId: `int${this.nextId++}`,
      ...hit,
    };
  }

  private validateActions(
    session: MissionSession,
    playerId: PlayerId,
    actions: PlannedAction[],
  ): string | undefined {
    const sim = simulateManeuver(session.state.units, actions, session.world, { ownerId: playerId });
    return sim.ok ? undefined : sim.error;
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
      const unit = session.state.units.find(u => u.id === interruptedAt.step.unitId);
      if (unit) unit.ap += interruptedAt.step.bonusAp;
    } else {
      session.deferredActions = [];
      session.state.phase = this.config.evaluateOutcome?.(session) ? 'complete' : 'planning';
    }

    this.broadcast(
      {
        type: 'mission.playback',
        missionId: session.state.id,
        steps,
        state: session.state,
        turn: session.state.turn,
      },
      session.participants,
    );
  }

  private requirePlayerPlanning(
    playerId: PlayerId,
    missionId: MissionId,
    verb: string,
  ): MissionSession | undefined {
    const session = this.requireMission(playerId, missionId);
    if (!session) return undefined;
    if (session.state.phase !== 'planning' || session.state.turn !== 'player') {
      this.send(playerId, {
        type: 'error',
        message: `Cannot ${verb} during ${session.state.turn} ${session.state.phase}`,
      });
      return undefined;
    }
    return session;
  }

  private requireMission(playerId: PlayerId, missionId: MissionId): MissionSession | undefined {
    const session = this.missions.get(missionId);
    if (!session || !session.participants.has(playerId)) {
      this.send(playerId, { type: 'error', message: `Unknown mission ${missionId}` });
      return undefined;
    }
    return session;
  }

  protected handleSafehouse(playerId: PlayerId, command: SafehouseCommand): void {
    const state = this.safehouses.get(playerId) ?? this.createInitialSafehouse(playerId);
    this.safehouses.set(playerId, state);

    switch (command.kind) {
      case 'getState':
        break;
      case 'acceptJob':
        this.handleMissionStart(playerId, command.jobId).catch(err => {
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

  private createInitialSafehouse(playerId: PlayerId): SafehouseState {
    return this.config.createSafehouse?.(playerId) ?? { jobs: [], reputation: {} };
  }

  protected handleTavern(playerId: PlayerId, command: TavernCommand): void {
    switch (command.kind) {
      case 'listPostings':
        this.send(playerId, { type: 'tavern.postings', postings: [...this.tavernPostings.values()] });
        break;
      case 'postJob': {
        const job = this.safehouses.get(playerId)?.jobs.find(j => j.id === command.jobId);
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
