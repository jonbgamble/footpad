import type { EncounterState, PlannedAction } from 'lib/encounter.ts';
import type { ClientMessage, ShardMessage } from 'lib/protocol.ts';
import type { SafehouseCommand, SafehouseState } from 'lib/safehouse.ts';
import type { EncounterPosting, TavernCommand } from 'lib/tavern.ts';
import type { PlayerId } from 'lib/unit.ts';
import type { PlaybackHost } from './playback.ts';

export interface ShardLink {
  send(msg: ClientMessage): void;
  onMessage(listener: (msg: ShardMessage) => void): () => void;
  close(): void;
}

export function createWorkerShardLink(workerUrl: string): ShardLink {
  const worker = new Worker(workerUrl, { type: 'module' });
  const abort = new AbortController();
  return {
    send: msg => worker.postMessage(msg),
    onMessage: listener => {
      const handler = (ev: MessageEvent<ShardMessage>) => listener(ev.data);
      worker.addEventListener('message', handler, { signal: abort.signal });
      return () => worker.removeEventListener('message', handler);
    },
    close: () => {
      abort.abort();
      worker.terminate();
    },
  };
}

export interface PlayerSnapshot {
  playerId?: PlayerId;
  encounter?: EncounterState;
  safehouse?: SafehouseState;
  postings: EncounterPosting[];
}

type PlayerListener = (snapshot: PlayerSnapshot, event: string) => void;

/**
 * Client-side player interface skeleton.
 * Coordinates shard messages, planning queue, playback sequencing, safehouse, and tavern commands.
 */
export class Player {
  private readonly listeners = new Set<PlayerListener>();
  private readonly unlisten: () => void;
  private state: PlayerSnapshot = { postings: [] };

  constructor(
    private readonly link: ShardLink,
    private readonly playback: PlaybackHost,
  ) {
    this.unlisten = link.onMessage(msg => this.handleShardMessage(msg));
  }

  subscribe(listener: PlayerListener): () => void {
    this.listeners.add(listener);
    listener(this.state, 'Connected to UI');
    return () => this.listeners.delete(listener);
  }

  get snapshot(): PlayerSnapshot {
    return this.state;
  }

  startEncounter(encounterId?: string): void {
    this.link.send({ type: 'encounter.start', encounterId });
  }

  queueAction(action: PlannedAction, commit = false): void {
    const encounter = this.state.encounter;
    if (!encounter || encounter.phase !== 'planning' || encounter.turn !== 'player') return;
    this.link.send({
      type: 'encounter.updatePlan',
      encounterId: encounter.id,
      plan: [...encounter.plan, action],
    });
    if (commit) this.link.send({ type: 'encounter.commitPlan', encounterId: encounter.id });
  }

  setPlan(plan: PlannedAction[], commit = false): void {
    const encounter = this.state.encounter;
    if (!encounter || encounter.phase !== 'planning' || encounter.turn !== 'player') return;
    this.link.send({ type: 'encounter.updatePlan', encounterId: encounter.id, plan });
    if (commit) this.link.send({ type: 'encounter.commitPlan', encounterId: encounter.id });
  }

  clearPlan(): void {
    const encounter = this.state.encounter;
    if (!encounter || encounter.phase !== 'planning' || encounter.turn !== 'player') return;
    this.link.send({ type: 'encounter.updatePlan', encounterId: encounter.id, plan: [] });
  }

  commitPlan(): void {
    const encounter = this.state.encounter;
    if (
      !encounter || encounter.phase !== 'planning' || encounter.turn !== 'player'
      || encounter.plan.length === 0
    ) {
      return;
    }
    this.link.send({ type: 'encounter.commitPlan', encounterId: encounter.id });
  }

  endTurn(): void {
    const encounter = this.state.encounter;
    if (!encounter || encounter.phase !== 'planning' || encounter.turn !== 'player') return;
    this.link.send({ type: 'encounter.endTurn', encounterId: encounter.id });
  }

  resolveInterrupt(actions: PlannedAction[]): void {
    const encounter = this.state.encounter;
    if (!encounter || encounter.phase !== 'interrupt' || !encounter.activeInterrupt) return;
    this.link.send({
      type: 'encounter.resolveInterrupt',
      encounterId: encounter.id,
      promptId: encounter.activeInterrupt.promptId,
      actions,
    });
  }

  sendSafehouse(command: SafehouseCommand): void {
    this.link.send({ type: 'safehouse.command', command });
  }

  sendTavern(command: TavernCommand): void {
    this.link.send({ type: 'tavern.command', command });
  }

  dispose(): void {
    this.unlisten();
    this.link.close();
    this.playback.dispose();
  }

  private handleShardMessage(msg: ShardMessage): void {
    switch (msg.type) {
      case 'ready':
        this.emit({ playerId: msg.playerId }, `Shard ready (${msg.playerId})`);
        this.sendSafehouse({ kind: 'getState' });
        this.sendTavern({ kind: 'listPostings' });
        break;

      case 'encounter.state':
        this.playback.syncUnits(msg.state.units);
        this.emit(
          { encounter: msg.state },
          `Encounter ${msg.state.id}: ${msg.state.phase} (${msg.state.plan.length} queued)`,
        );
        break;

      case 'encounter.playback': {
        const current = this.state.encounter;
        if (current) {
          this.emit(
            { encounter: { ...current, phase: 'playback', turn: msg.turn ?? current.turn, plan: [] } },
            `Playing ${msg.steps.length} step(s)`,
          );
        }
        this.playback
          .play(
            msg.steps,
            step => this.emit({}, `Step: ${step.kind} (${step.unitId})`),
            msg.turn ?? current?.turn,
          )
          .then(completed => {
            if (!completed) return;
            this.playback.syncUnits(msg.state.units);
            this.emit(
              { encounter: msg.state },
              msg.state.phase === 'interrupt'
                ? `Interrupt: ${msg.state.activeInterrupt?.reason ?? 'action required'}`
                : `Playback complete → ${msg.state.phase}`,
            );
          });
        break;
      }

      case 'safehouse.state':
        this.emit({ safehouse: msg.state }, `Safehouse loaded (${msg.state.encounters.length} encounter)`);
        break;

      case 'tavern.postings':
        this.emit({ postings: msg.postings }, `Tavern postings: ${msg.postings.length}`);
        break;

      case 'tavern.chat':
        this.emit({}, `[Tavern] ${msg.from}: ${msg.text}`);
        break;

      case 'error':
        this.emit({}, `Error: ${msg.message}`);
        break;
    }
  }

  private emit(patch: Partial<PlayerSnapshot>, event: string): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener(this.state, event);
  }
}
