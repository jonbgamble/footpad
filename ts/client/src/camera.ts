import { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { Scene } from '@babylonjs/core/scene';

const PAN_SPEED_PER_RADIUS = 0.85;
const ROTATE_SPEED_RAD = 1.6;
const BOARD_LIMIT = 20;

const CONTROL_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE']);

/**
 * Tactical board camera:
 * - W/A/S/D: camera-relative ground panning
 * - Q/E: orbit rotation around target
 * - Mouse wheel: zoom
 * - Mouse vertical drag: elevation (beta)
 */
export function createBoardCamera(scene: Scene, canvas: HTMLCanvasElement): ArcRotateCamera {
  const camera = new ArcRotateCamera('cam', -Math.PI / 2, Math.PI / 3, 18, Vector3.Zero(), scene);
  camera.lowerRadiusLimit = 5;
  camera.upperRadiusLimit = 60;
  camera.lowerBetaLimit = 0.25;
  camera.upperBetaLimit = Math.PI / 2 - 0.1;
  camera.wheelPrecision = 15;
  camera.panningSensibility = 0;
  camera.angularSensibilityX = Number.POSITIVE_INFINITY;
  camera.angularSensibilityY = 500;
  camera.inputs.removeByType('ArcRotateCameraKeyboardMoveInput');
  camera.attachControl(canvas, true);

  const held = new Set<string>();
  const abort = new AbortController();

  window.addEventListener(
    'keydown',
    (ev) => {
      if (!CONTROL_KEYS.has(ev.code) || isEditableTarget(ev.target)) return;
      held.add(ev.code);
    },
    { signal: abort.signal },
  );
  window.addEventListener('keyup', (ev) => held.delete(ev.code), { signal: abort.signal });
  window.addEventListener('blur', () => held.clear(), { signal: abort.signal });

  const obs = scene.onBeforeRenderObservable.add(() => {
    if (held.size === 0) return;
    const dt = Math.min(scene.getEngine().getDeltaTime() / 1000, 0.1);

    const rot = (held.has('KeyE') ? 1 : 0) - (held.has('KeyQ') ? 1 : 0);
    if (rot) camera.alpha += rot * ROTATE_SPEED_RAD * dt;

    const fwd = (held.has('KeyW') ? 1 : 0) - (held.has('KeyS') ? 1 : 0);
    const side = (held.has('KeyD') ? 1 : 0) - (held.has('KeyA') ? 1 : 0);
    if (fwd || side) {
      const len = Math.hypot(fwd, side);
      const nf = fwd / len;
      const ns = side / len;
      const cos = Math.cos(camera.alpha);
      const sin = Math.sin(camera.alpha);
      const step = camera.radius * PAN_SPEED_PER_RADIUS * dt;

      // Forward on XZ plane is (-cos, -sin); right is (-sin, cos) in Babylon's left-handed space.
      const tx = camera.target.x + (-cos * nf - sin * ns) * step;
      const tz = camera.target.z + (-sin * nf + cos * ns) * step;
      camera.target.x = Math.max(-BOARD_LIMIT, Math.min(BOARD_LIMIT, tx));
      camera.target.z = Math.max(-BOARD_LIMIT, Math.min(BOARD_LIMIT, tz));
    }
  });

  scene.onDisposeObservable.addOnce(() => {
    abort.abort();
    scene.onBeforeRenderObservable.remove(obs);
  });

  return camera;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.tagName === 'TEXTAREA' || target.isContentEditable) return true;
  if (target instanceof HTMLInputElement) {
    return !['checkbox', 'radio', 'button', 'range', 'color'].includes(target.type);
  }
  return false;
}
