import type { MissionState, PlannedAction, PlayerId, SafehouseState, TavernPosting } from 'lib/gameJunk';
import type { ClientMessage, SafehouseCommand, ShardMessage, TavernCommand } from 'lib/protocol';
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
  mission?: MissionState;
  safehouse?: SafehouseState;
  postings: TavernPosting[];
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

  startMission(jobId?: string): void {
    this.link.send({ type: 'mission.start', jobId });
  }

  queueAction(action: PlannedAction, commit = false): void {
    const mission = this.state.mission;
    if (!mission || mission.phase !== 'planning' || mission.turn !== 'player') return;
    this.link.send({ type: 'mission.updatePlan', missionId: mission.id, plan: [...mission.plan, action] });
    if (commit) this.link.send({ type: 'mission.commitPlan', missionId: mission.id });
  }

  setPlan(plan: PlannedAction[], commit = false): void {
    const mission = this.state.mission;
    if (!mission || mission.phase !== 'planning' || mission.turn !== 'player') return;
    this.link.send({ type: 'mission.updatePlan', missionId: mission.id, plan });
    if (commit) this.link.send({ type: 'mission.commitPlan', missionId: mission.id });
  }

  clearPlan(): void {
    const mission = this.state.mission;
    if (!mission || mission.phase !== 'planning' || mission.turn !== 'player') return;
    this.link.send({ type: 'mission.updatePlan', missionId: mission.id, plan: [] });
  }

  commitPlan(): void {
    const mission = this.state.mission;
    if (!mission || mission.phase !== 'planning' || mission.turn !== 'player' || mission.plan.length === 0) {
      return;
    }
    this.link.send({ type: 'mission.commitPlan', missionId: mission.id });
  }

  endTurn(): void {
    const mission = this.state.mission;
    if (!mission || mission.phase !== 'planning' || mission.turn !== 'player') return;
    this.link.send({ type: 'mission.endTurn', missionId: mission.id });
  }

  resolveInterrupt(actions: PlannedAction[]): void {
    const mission = this.state.mission;
    if (!mission || mission.phase !== 'interrupt' || !mission.activeInterrupt) return;
    this.link.send({
      type: 'mission.resolveInterrupt',
      missionId: mission.id,
      promptId: mission.activeInterrupt.promptId,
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

      case 'mission.state':
        this.playback.syncUnits(msg.state.units);
        this.emit(
          { mission: msg.state },
          `Mission ${msg.state.id}: ${msg.state.phase} (${msg.state.plan.length} queued)`,
        );
        break;

      case 'mission.playback': {
        const current = this.state.mission;
        if (current) {
          this.emit(
            { mission: { ...current, phase: 'playback', turn: msg.turn ?? current.turn, plan: [] } },
            `Playing ${msg.steps.length} step(s)`,
          );
        }
        this.playback
          .play(msg.steps, step => this.emit({}, `Step: ${step.kind} (${step.unitId})`))
          .then(completed => {
            if (!completed) return;
            this.playback.syncUnits(msg.state.units);
            this.emit(
              { mission: msg.state },
              msg.state.phase === 'interrupt'
                ? `Interrupt: ${msg.state.activeInterrupt?.reason ?? 'action required'}`
                : `Playback complete → ${msg.state.phase}`,
            );
          });
        break;
      }

      case 'safehouse.state':
        this.emit({ safehouse: msg.state }, `Safehouse loaded (${msg.state.jobs.length} job)`);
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
