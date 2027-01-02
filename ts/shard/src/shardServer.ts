import { getAbilityDef } from 'lib/ability.ts';
import type { EncounterId, EncounterState, PlannedAction } from 'lib/encounter.ts';
import { applyEncounterToMap, createEncounterContext, type EncounterContext, type EncounterDef,
  type EncounterOutcome } from 'lib/encounter.ts';
import { simulateManeuver } from 'lib/maneuver.ts';
import type { MapDef, PropCatalog } from 'lib/map.ts';
import type { ClientMessage, PlaybackStep, ShardMessage } from 'lib/protocol.ts';
import type { SafehouseState } from 'lib/safehouse.ts';
import type { SafehouseCommand } from 'lib/safehouse.ts';
import { createTacticalWorld } from 'lib/tacticalWorld.ts';
import type { EncounterPosting } from 'lib/tavern.ts';
import type { TavernCommand } from 'lib/tavern.ts';
import { ENV_OWNER_ID, type PlayerId, type UnitState } from 'lib/unit.ts';
import type { TacticalWorld } from 'lib/world.ts';
import { evaluatePodDetection, initPodRuntimes, type PodRuntime, syncPodElimination } from './actor.ts';

export type ResolvedEncounter = { encounter: EncounterDef; map: MapDef; catalog: PropCatalog };
export type EncounterResolver = (
  encounterId?: string,
) => ResolvedEncounter | undefined | Promise<ResolvedEncounter | undefined>;

type InterruptStep = Extract<PlaybackStep, { kind: 'interrupt' }>;
export type InterruptPayload = Omit<InterruptStep, 'kind' | 'promptId'>;

export interface ShardConfig {
  resolveEncounter?: EncounterResolver;
  createUnits?: (ownerId: PlayerId, encounter?: EncounterContext) => UnitState[];
  createSafehouse?: (ownerId: PlayerId) => SafehouseState;
  planEnvTurn?: (session: EncounterSession) => PlannedAction[];
  evaluateInterrupt?: (
    session: EncounterSession,
    unit: UnitState,
    action: PlannedAction,
  ) => InterruptPayload | undefined;
  evaluateOutcome?: (session: EncounterSession) => EncounterOutcome;
}

export interface ShardPeer {
  readonly playerId: PlayerId;
  send(msg: ShardMessage): void;
}

export interface EncounterSession {
  state: EncounterState;
  world?: TacticalWorld;
  encounter?: EncounterContext;
  pods?: Map<string, PodRuntime>;
  participants: Set<PlayerId>;
  deferredActions: PlannedAction[];
}

/**
 * Transport-agnostic shard server core.
 * Runs inside a browser Web Worker for single-player or a Node WebSocket server for multiplayer.
 */
export class ShardServer {
  private readonly peers = new Map<PlayerId, ShardPeer>();
  private readonly encounters = new Map<EncounterId, EncounterSession>();
  private readonly safehouses = new Map<PlayerId, SafehouseState>();
  private readonly tavernPostings = new Map<string, EncounterPosting>();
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
    for (const [encounterId, session] of this.encounters) {
      session.participants.delete(playerId);
      if (session.participants.size === 0) this.encounters.delete(encounterId);
    }
  }

  receive(playerId: PlayerId, msg: ClientMessage): void {
    switch (msg.type) {
      case 'encounter.start':
        this.handleEncounterStart(playerId, msg.encounterId).catch(err => {
          this.send(playerId, {
            type: 'error',
            message: err instanceof Error ? err.message : String(err),
          });
        });
        break;
      case 'encounter.updatePlan':
        this.handleEncounterUpdatePlan(playerId, msg.encounterId, msg.plan);
        break;
      case 'encounter.commitPlan':
        this.handleEncounterCommitPlan(playerId, msg.encounterId);
        break;
      case 'encounter.endTurn':
        this.handleEncounterEndTurn(playerId, msg.encounterId);
        break;
      case 'encounter.resolveInterrupt':
        this.handleEncounterResolveInterrupt(playerId, msg.encounterId, msg.promptId, msg.actions);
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

  protected async handleEncounterStart(playerId: PlayerId, encounterId?: string): Promise<void> {
    const id = `e${this.nextId++}`;
    const resolved = await this.config.resolveEncounter?.(encounterId);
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
    const state: EncounterState = {
      id,
      encounterId: resolved?.encounter.id,
      mapId: resolved?.map.id,
      round: 1,
      phase: 'planning',
      turn: 'player',
      units,
      plan: [],
    };
    this.encounters.set(id, {
      state,
      world,
      encounter,
      pods: encounter ? initPodRuntimes(encounter.def.pods) : undefined,
      participants: new Set([playerId]),
      deferredActions: [],
    });
    this.send(playerId, { type: 'encounter.state', state });
  }

  /**
   * MULTIPLAYER NOTE: Currently replaces the single-player plan wholesale.
   * When multiplayer lands, merge per-owner sub-plans (`plan` entries keyed by `unit.ownerId`)
   * and require all `session.participants` to ready-up before `handleEncounterCommitPlan` executes.
   */
  protected handleEncounterUpdatePlan(playerId: PlayerId, encounterId: EncounterId,
    plan: PlannedAction[]): void
  {
    const session = this.requirePlayerPlanning(playerId, encounterId, 'edit plan');
    if (!session) return;
    const err = this.validateActions(session, playerId, plan);
    if (err) {
      this.send(playerId, { type: 'error', message: err });
      return;
    }
    session.state.plan = plan;
    this.broadcast({ type: 'encounter.state', state: session.state }, session.participants);
  }

  protected handleEncounterCommitPlan(playerId: PlayerId, encounterId: EncounterId): void {
    const session = this.requirePlayerPlanning(playerId, encounterId, 'commit plan');
    if (!session) return;
    const actions = session.state.plan;
    session.state.plan = [];
    this.runPlayback(session, actions);
  }

  // Single-player shortcut: multiplayer will require a party-wide end-turn barrier
  // and interrupt handling if an environment action triggers a player riposte/overwatch.
  protected handleEncounterEndTurn(playerId: PlayerId, encounterId: EncounterId): void {
    const session = this.requirePlayerPlanning(playerId, encounterId, 'end turn');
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
    const outcome = this.config.evaluateOutcome?.(session);
    session.state.outcome = outcome;
    session.state.phase = outcome ? 'complete' : 'planning';
    this.broadcast(
      { type: 'encounter.playback', encounterId: session.state.id, steps, state: session.state, turn: 'env' },
      session.participants,
    );
  }

  protected handleEncounterResolveInterrupt(
    playerId: PlayerId,
    encounterId: EncounterId,
    promptId: string,
    actions: PlannedAction[],
  ): void {
    const session = this.requireEncounter(playerId, encounterId);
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
    session: EncounterSession,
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
        const segCount = Math.max(1, resolved.points.length - 1);
        const segApCost = resolved.apCost / segCount;
        for (let p = 1; p < resolved.points.length; p++) {
          const from = resolved.points[p - 1]!;
          const to = resolved.points[p]!;
          steps.push({
            kind: 'move',
            unitId: unit.id,
            from: { ...from },
            to: { ...to },
            pace: resolved.pace,
            apCost: segApCost,
          });
          // Continuously sample vision beams along each move segment (both player and env moves).
          const dx = to.x - from.x;
          const dy = to.y - from.y;
          const dz = to.z - from.z;
          const segLen = Math.hypot(dx, dy, dz);
          if (segLen > 0.01) {
            unit.facing = Math.atan2(dx, dz);
            const samples = Math.max(1, Math.ceil(segLen / 0.75));
            for (let s = 1; s <= samples; s++) {
              const t = s / samples;
              unit.position = { x: from.x + dx * t, y: from.y + dy * t, z: from.z + dz * t };
              evaluatePodDetection(session, resolved.pace);
            }
          }
        }
        unit.position = { ...resolved.points[resolved.points.length - 1]! };
        unit.facing = resolved.facing;
      } else {
        const def = getAbilityDef(resolved.action.abilityId);
        let damage: number | undefined;
        let defeated = false;
        if (resolved.action.targetUnitId && def.damage !== undefined && def.damage > 0) {
          const target = byId.get(resolved.action.targetUnitId);
          if (target) {
            damage = def.damage;
            target.hp = Math.max(0, target.hp - damage);
            if (target.hp <= 0) {
              defeated = true;
              byId.delete(target.id);
              session.state.units = session.state.units.filter(u => u.id !== target.id);
              syncPodElimination(session);
            }
          }
        }
        steps.push({
          kind: 'ability',
          unitId: unit.id,
          abilityId: resolved.action.abilityId,
          target: resolved.action.target,
          targetUnitId: resolved.action.targetUnitId,
          ...(damage !== undefined ? { damage } : {}),
          ...(defeated ? { defeated: true } : {}),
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
    session: EncounterSession,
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
    session: EncounterSession,
    playerId: PlayerId,
    actions: PlannedAction[],
  ): string | undefined {
    const sim = simulateManeuver(session.state.units, actions, session.world, { ownerId: playerId });
    return sim.ok ? undefined : sim.error;
  }

  private runPlayback(session: EncounterSession, actions: PlannedAction[]): void {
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
      const outcome = this.config.evaluateOutcome?.(session);
      session.state.outcome = outcome;
      session.state.phase = outcome ? 'complete' : 'planning';
    }

    this.broadcast(
      {
        type: 'encounter.playback',
        encounterId: session.state.id,
        steps,
        state: session.state,
        turn: session.state.turn,
      },
      session.participants,
    );
  }

  private requirePlayerPlanning(
    playerId: PlayerId,
    encounterId: EncounterId,
    verb: string,
  ): EncounterSession | undefined {
    const session = this.requireEncounter(playerId, encounterId);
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

  private requireEncounter(playerId: PlayerId, encounterId: EncounterId): EncounterSession | undefined {
    const session = this.encounters.get(encounterId);
    if (!session || !session.participants.has(playerId)) {
      this.send(playerId, { type: 'error', message: `Unknown encounter ${encounterId}` });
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
      case 'acceptEncounter':
        this.handleEncounterStart(playerId, command.encounterId).catch(err => {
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
    return this.config.createSafehouse?.(playerId) ?? { encounters: [], reputation: {} };
  }

  protected handleTavern(playerId: PlayerId, command: TavernCommand): void {
    switch (command.kind) {
      case 'listPostings':
        this.send(playerId, { type: 'tavern.postings', postings: [...this.tavernPostings.values()] });
        break;
      case 'postEncounter': {
        const encounter = this.safehouses.get(playerId)?.encounters.find(e => e.id === command.encounterId);
        if (!encounter) {
          this.send(playerId, { type: 'error', message: `Unknown encounter ${command.encounterId}` });
          return;
        }
        const id = `post${this.nextId++}`;
        this.tavernPostings.set(id, {
          id,
          hostId: playerId,
          encounterId: encounter.id,
          title: encounter.title,
        });
        this.broadcast({ type: 'tavern.postings', postings: [...this.tavernPostings.values()] });
        break;
      }
      case 'joinPosting':
        // Stubbed: add player to shared encounter lobby and notify host.
        this.send(playerId, { type: 'tavern.postings', postings: [...this.tavernPostings.values()] });
        break;
      case 'chat':
        this.broadcast({ type: 'tavern.chat', from: playerId, text: command.text });
        break;
    }
  }
}
