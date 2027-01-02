import { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera';
import { Engine } from '@babylonjs/core/Engines/engine';
import { DirectionalLight } from '@babylonjs/core/Lights/directionalLight';
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight';
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { Scene } from '@babylonjs/core/scene';

const PAN_SPEED_WORLD_UNITS_PER_SECOND = 15;
const ROTATION_SPEED_RAD = 3;
const ROTATION_PIVOT_SCREEN_Y = 0.66;
const DEFAULT_LIMIT = 20;

const CONTROL_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE']);

export interface BoardBounds2D {
  min: { x: number; z: number };
  max: { x: number; z: number };
}

export interface BoardCameraOptions {
  getBounds?: () => BoardBounds2D;
}

export function createBoardScene(
  canvas: HTMLCanvasElement,
  options?: BoardCameraOptions,
): { engine: Engine; scene: Scene; camera: ArcRotateCamera } {
  const engine = new Engine(canvas, true);
  const scene = new Scene(engine);
  scene.clearColor = new Color4(0.09, 0.11, 0.14, 1);

  const camera = createBoardCamera(scene, canvas, options);

  const hemi = new HemisphericLight('hemi', new Vector3(0.2, 1, 0.1), scene);
  hemi.intensity = 0.75;
  hemi.groundColor = new Color3(0.22, 0.24, 0.28);

  const sun = new DirectionalLight('sun', new Vector3(-0.4, -1, 0.5).normalize(), scene);
  sun.intensity = 1.1;

  return { engine, scene, camera };
}

/**
 * Tactical board camera:
 * - W/A/S/D: camera-relative ground panning
 * - Q/E: orbit rotation around target
 * - Mouse wheel: zoom
 * - Right-drag / Middle-drag: orbit & elevation (leaving Left-mouse free for selection/tools)
 */
export function createBoardCamera(
  scene: Scene,
  canvas: HTMLCanvasElement,
  options?: BoardCameraOptions,
): ArcRotateCamera {
  const camera = new ArcRotateCamera('cam', -Math.PI / 2, Math.PI / 3, 18, Vector3.Zero(), scene);
  camera.lowerRadiusLimit = 5;
  camera.upperRadiusLimit = 60;
  camera.lowerBetaLimit = 0.25;
  camera.upperBetaLimit = Math.PI / 2 - 0.1;
  camera.wheelPrecision = 15;
  camera.panningSensibility = 0;
  camera.angularSensibilityX = 650;
  camera.angularSensibilityY = 500;
  camera.inputs.removeByType('ArcRotateCameraKeyboardMoveInput');
  const pointers = camera.inputs.attached.pointers as { buttons?: number[] } | undefined;
  if (pointers) pointers.buttons = [1, 2];
  camera.attachControl(canvas, true);

  const held = new Set<string>();
  const abort = new AbortController();
  let rotationPivot: Vector3 | undefined;
  let boundsKey: string | undefined;

  canvas.addEventListener('contextmenu', ev => ev.preventDefault(), { signal: abort.signal });
  window.addEventListener(
    'keydown',
    ev => {
      if (!CONTROL_KEYS.has(ev.code) || isEditableTarget(ev.target)) return;
      held.add(ev.code);
    },
    { signal: abort.signal },
  );
  window.addEventListener('keyup', ev => {
    held.delete(ev.code);
    if (ev.code === 'KeyQ' || ev.code === 'KeyE') rotationPivot = undefined;
  }, { signal: abort.signal });
  window.addEventListener('blur', () => {
    held.clear();
    rotationPivot = undefined;
  }, { signal: abort.signal });
  canvas.addEventListener('wheel', () => {
    rotationPivot = undefined;
  }, { signal: abort.signal });
  canvas.addEventListener('pointerdown', () => {
    rotationPivot = undefined;
  }, { signal: abort.signal });

  const obs = scene.onBeforeRenderObservable.add(() => {
    const b = options?.getBounds?.();
    const minX = b ? b.min.x : -DEFAULT_LIMIT;
    const maxX = b ? b.max.x : DEFAULT_LIMIT;
    const minZ = b ? b.min.z : -DEFAULT_LIMIT;
    const maxZ = b ? b.max.z : DEFAULT_LIMIT;
    const nextBoundsKey = `${minX},${maxX},${minZ},${maxZ}`;
    if (nextBoundsKey !== boundsKey) {
      boundsKey = nextBoundsKey;
      camera.upperRadiusLimit = Math.max(60, (maxX - minX) * 1.5, (maxZ - minZ) * 1.5);
    }

    if (held.size === 0) return;
    const dt = Math.min(scene.getEngine().getDeltaTime() / 1000, 0.1);

    const rot = (held.has('KeyE') ? 1 : 0) - (held.has('KeyQ') ? 1 : 0);
    if (rot) {
      const delta = rot * ROTATION_SPEED_RAD * dt;
      rotationPivot ??= screenGroundPivot(scene, camera);
      if (rotationPivot) {
        rotateAroundPivot(camera, rotationPivot, delta);
        camera.alpha += delta;
      }
    }

    const fwd = (held.has('KeyW') ? 1 : 0) - (held.has('KeyS') ? 1 : 0);
    const side = (held.has('KeyD') ? 1 : 0) - (held.has('KeyA') ? 1 : 0);
    if (fwd || side) {
      const len = Math.hypot(fwd, side);
      const nf = fwd / len;
      const ns = side / len;
      const cos = Math.cos(camera.alpha);
      const sin = Math.sin(camera.alpha);
      const step = PAN_SPEED_WORLD_UNITS_PER_SECOND * dt;

      // Forward on XZ plane is (-cos, -sin); right is (-sin, cos) in Babylon's left-handed space.
      const tx = camera.target.x + (-cos * nf - sin * ns) * step;
      const tz = camera.target.z + (-sin * nf + cos * ns) * step;
      camera.target.x = Math.max(minX, Math.min(maxX, tx));
      camera.target.z = Math.max(minZ, Math.min(maxZ, tz));
      rotationPivot = undefined;
    }
  });

  scene.onDisposeObservable.addOnce(() => {
    abort.abort();
    scene.onBeforeRenderObservable.remove(obs);
  });

  return camera;
}

function screenGroundPivot(scene: Scene, camera: ArcRotateCamera): Vector3 | undefined {
  const engine = scene.getEngine();
  const ray = scene.createPickingRay(
    engine.getRenderWidth() * 0.5,
    engine.getRenderHeight() * ROTATION_PIVOT_SCREEN_Y,
    null,
    camera,
  );
  const horizontal = ray.direction.y;
  if (Math.abs(horizontal) < 1e-6) return undefined;
  const distance = (0 - ray.origin.y) / horizontal;
  if (distance < 0) return undefined;
  const point = ray.origin.add(ray.direction.scale(distance));
  if (!Number.isFinite(point.x) || !Number.isFinite(point.z)) return undefined;
  return new Vector3(point.x, 0, point.z);
}

function rotateAroundPivot(camera: ArcRotateCamera, pivot: Vector3, delta: number): void {
  const cos = Math.cos(delta);
  const sin = Math.sin(delta);

  const rotate = (point: Vector3): Vector3 => {
    const dx = point.x - pivot.x;
    const dz = point.z - pivot.z;
    return new Vector3(
      pivot.x + dx * cos - dz * sin,
      point.y,
      pivot.z + dx * sin + dz * cos,
    );
  };

  camera.setTarget(rotate(camera.target), false, false, true);
  camera.position.copyFrom(rotate(camera.position));
  camera.update();
}

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable) return true;
  if (target instanceof HTMLInputElement) {
    return !['checkbox', 'radio', 'button', 'range', 'color'].includes(target.type);
  }
  return false;
}
