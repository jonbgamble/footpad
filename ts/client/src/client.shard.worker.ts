import { DEV_PROP_CATALOG, DEV_TEST_MAP } from 'lib/dev-map'; // THROW-AWAY DEV MAP
import type { ClientMessage, ShardMessage } from 'lib/protocol';
import { ShardServer } from 'server/shard';

interface WorkerScope {
  postMessage(msg: ShardMessage): void;
  addEventListener(type: 'message', listener: (ev: MessageEvent<ClientMessage>) => void): void;
}

const scope = globalThis as unknown as WorkerScope;
const shard = new ShardServer(() => ({ map: DEV_TEST_MAP, catalog: DEV_PROP_CATALOG }));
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
