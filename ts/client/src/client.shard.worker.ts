import type { ClientMessage, ShardMessage } from 'lib/protocol';
import { createDevSandboxConfig } from 'server/dev-sandbox';
import { ShardServer } from 'server/shard';
import { initManifest } from './asset';
import { loadMapBundle } from './mapLoader';

interface WorkerScope {
  postMessage(msg: ShardMessage): void;
  addEventListener(type: 'message', listener: (ev: MessageEvent<ClientMessage>) => void): void;
}

const scope = globalThis as unknown as WorkerScope;
const shard = new ShardServer(
  createDevSandboxConfig(async (mapId) => {
    await initManifest();
    return loadMapBundle(mapId);
  }),
);
const localPlayerId = 'local';

shard.connect({
  playerId: localPlayerId,
  send: (msg) => scope.postMessage(msg),
});

scope.addEventListener('message', (ev) => {
  try {
    shard.receive(localPlayerId, ev.data);
  } catch (err) {
    scope.postMessage({
      type: 'error',
      message: err instanceof Error ? err.message : String(err),
    });
  }
});
