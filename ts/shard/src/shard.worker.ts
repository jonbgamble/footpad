import { initManifest } from 'lib/asset';
import { loadEncounterBundle } from 'lib/mapLoader';
import type { ClientMessage, ShardMessage } from 'lib/protocol';
import { createSandboxConfig } from './sandbox.jig.ts';
import { ShardServer } from './shardServer.ts';

interface WorkerScope {
  postMessage(msg: ShardMessage): void;
  addEventListener(type: 'message', listener: (ev: { data: ClientMessage }) => void): void;
}

const scope = globalThis as unknown as WorkerScope;
const shard = new ShardServer(
  createSandboxConfig(async encounterId => {
    await initManifest();
    return loadEncounterBundle(encounterId);
  }),
);
const localPlayerId = 'local';

shard.connect({
  playerId: localPlayerId,
  send: msg => scope.postMessage(msg),
});

scope.addEventListener('message', ev => {
  try {
    shard.receive(localPlayerId, ev.data);
  } catch (err) {
    scope.postMessage({
      type: 'error',
      message: err instanceof Error ? err.message : String(err),
    });
  }
});
