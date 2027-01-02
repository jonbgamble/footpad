import type { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { Vec3 } from 'lib/math.ts';
import { type ObjectStorage, objectStorage } from './objectStorage.ts';

export interface CameraState {
  alpha: number;
  beta: number;
  radius: number;
  target: [number, number, number];
}

export interface CameraBounds {
  min: Vec3;
  max: Vec3;
}

export interface DefaultCameraAngles {
  alpha?: number;
  beta?: number;
  padding?: number;
}

let storePromise: Promise<ObjectStorage<CameraState, string>> | undefined;

function getCameraStore(): Promise<ObjectStorage<CameraState, string>> {
  storePromise ??= objectStorage<CameraState, string>({
    db: 'footpad-editor-cameras',
    store: 'cameras',
  });
  return storePromise;
}

/**
 * Frames `bounds` inside `camera`'s viewport so the full extent fits onscreen.
 */
export function frameBoundsCamera(
  camera: ArcRotateCamera,
  bounds: CameraBounds,
  angles: DefaultCameraAngles = {},
): void {
  const cx = (bounds.min.x + bounds.max.x) * 0.5;
  const cy = (bounds.min.y + bounds.max.y) * 0.5;
  const cz = (bounds.min.z + bounds.max.z) * 0.5;
  const hx = (bounds.max.x - bounds.min.x) * 0.5;
  const hy = (bounds.max.y - bounds.min.y) * 0.5;
  const hz = (bounds.max.z - bounds.min.z) * 0.5;
  const halfDiag = Math.hypot(hx, hy, hz) || 1;

  const engine = camera.getScene().getEngine();
  const aspect = Math.max(0.1, engine.getRenderWidth() / Math.max(1, engine.getRenderHeight()));
  const vFov = camera.fov;
  const hFov = 2 * Math.atan(Math.tan(vFov * 0.5) * aspect);
  const sinHalf = Math.sin(Math.min(vFov, hFov) * 0.5) || 0.5;
  const radius = Math.max(camera.lowerRadiusLimit ?? 0.1, (halfDiag / sinHalf) * (angles.padding ?? 1.05));

  camera.upperRadiusLimit = Math.max(camera.upperRadiusLimit ?? 0, radius * 1.5);
  camera.setTarget(new Vector3(cx, cy, cz));
  if (angles.alpha !== undefined) camera.alpha = angles.alpha;
  if (angles.beta !== undefined) camera.beta = angles.beta;
  camera.radius = radius;
}

export interface EditorCameraBinding {
  activate(key: string, fallbackBounds: CameraBounds, angles?: DefaultCameraAngles): Promise<void>;
  dispose(): void;
}

/**
 * Persists and restores an `ArcRotateCamera`'s pose in IndexedDB keyed by the active editor item.
 * Falls back to `frameBoundsCamera` when no saved pose exists for `key`.
 */
export function bindEditorCamera(camera: ArcRotateCamera): EditorCameraBinding {
  let activeKey: string | undefined;
  let restoring = false;
  let seq = 0;
  let timer: number | undefined;
  let dirtyState: { key: string; state: CameraState } | undefined;

  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    if (!dirtyState) return;
    const { key, state } = dirtyState;
    dirtyState = undefined;
    getCameraStore()
      .then(store => store.put(key, state))
      .catch(() => {});
  };

  const obs = camera.onViewMatrixChangedObservable.add(() => {
    if (restoring || !activeKey) return;
    const { alpha, beta, radius, target } = camera;
    dirtyState = {
      key: activeKey,
      state: { alpha, beta, radius, target: [target.x, target.y, target.z] },
    };
    clearTimeout(timer);
    timer = window.setTimeout(flush, 150);
  });

  window.addEventListener('pagehide', flush);

  return {
    async activate(key, fallbackBounds, angles) {
      if (activeKey === key) return;
      flush();
      const mySeq = ++seq;
      activeKey = key;
      restoring = true;
      try {
        const saved = await getCameraStore().then(store => store.getOpt(key)).catch(() => undefined);
        if (mySeq !== seq) return;
        if (saved && Array.isArray(saved.target) && saved.target.length === 3) {
          camera.upperRadiusLimit = Math.max(camera.upperRadiusLimit ?? 0, saved.radius * 1.5);
          camera.setTarget(Vector3.FromArray(saved.target));
          camera.alpha = saved.alpha;
          camera.beta = saved.beta;
          camera.radius = saved.radius;
        } else {
          frameBoundsCamera(camera, fallbackBounds, angles);
        }
      } finally {
        if (mySeq === seq) restoring = false;
      }
    },
    dispose() {
      flush();
      window.removeEventListener('pagehide', flush);
      camera.onViewMatrixChangedObservable.remove(obs);
    },
  };
}
