import type { MapDef, PropCatalog } from 'lib/map';
import type { ClientMessage, ShardMessage } from 'lib/protocol';
import { ShardServer } from 'server/shard';
import { DEFAULT_SANDBOX_MAP, loadMapBundle } from './mapLoader';

interface WorkerScope {
  postMessage(msg: ShardMessage): void;
  addEventListener(type: 'message', listener: (ev: MessageEvent<ClientMessage>) => void): void;
}

const mapCache = new Map<string, Promise<{ map: MapDef; catalog: PropCatalog }>>();
const resolveMap = (jobId?: string) => {
  const mapId = jobId && jobId !== 'job-convoy' ? jobId : DEFAULT_SANDBOX_MAP;
  let pending = mapCache.get(mapId);
  if (!pending) {
    pending = loadMapBundle(mapId);
    mapCache.set(mapId, pending);
  }
  return pending;
};

const scope = globalThis as unknown as WorkerScope;
const shard = new ShardServer(resolveMap);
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
