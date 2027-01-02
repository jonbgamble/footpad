import { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera';
import { Engine } from '@babylonjs/core/Engines/engine';
import { DirectionalLight } from '@babylonjs/core/Lights/directionalLight';
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight';
import { Color4 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { Scene } from '@babylonjs/core/scene';
import { type AppearanceCatalog, createAppearanceModel } from 'client/appearance.ts';
import { PORTRAIT_FACE_SCHEDULE, RigLibrary } from 'client/rig.ts';
import type { UnitAppearance } from 'lib/unit.ts';
import { bindEditorCamera, frameBoundsCamera } from '../cameraStore.ts';
import { wrapSelectStepper } from '../selectStepper.ts';

export interface PreviewState {
  clip?: string;
  paused?: boolean;
  frame?: number;
}

const DEFAULT_UNIT_BOUNDS = { min: { x: -0.6, y: 0, z: -0.4 }, max: { x: 0.6, y: 1.85, z: 0.4 } };
const DEFAULT_UNIT_ANGLES = { alpha: Math.PI / 2, beta: Math.PI / 2 };

export function createUnitPreview(canvas: HTMLCanvasElement, controls: HTMLElement, state: PreviewState,
  save: () => void)
{
  const engine = new Engine(canvas, true);
  const scene = new Scene(engine);
  scene.clearColor = new Color4(0.26, 0.28, 0.3, 1);
  const camera = new ArcRotateCamera('preview', Math.PI / 2, Math.PI / 2, 3, new Vector3(0, 0.92, 0), scene);
  camera.minZ = 0.01;
  camera.lowerRadiusLimit = 0.12;
  camera.upperRadiusLimit = 10;
  camera.wheelDeltaPercentage = 0.08;
  camera.panningSensibility = 800;
  camera.attachControl(canvas, true);
  const cameraBinding = bindEditorCamera(camera);
  new HemisphericLight('fill', Vector3.Up(), scene).intensity = 0.85;
  new DirectionalLight('key', new Vector3(0.6, -0.7, -1), scene).intensity = 1.4;
  new DirectionalLight('rim', new Vector3(-1, -0.3, 1), scene).intensity = 0.8;

  const library = new RigLibrary(scene);
  const retired = new Set<string>();
  const model = createAppearanceModel(scene, library, 'preview');
  controls.innerHTML = `
    <div class="section-title">Animation</div>
    <select aria-label="Clip"></select>
    <div class="section-head"><button></button><output></output></div>
    <input aria-label="Frame" type="range" step="any">
    <div class="btn-grid"><button>Reset camera</button><button>Portrait</button></div>`;
  const clips = controls.querySelector('select')!;
  const clipStepper = wrapSelectStepper(clips);
  const play = controls.querySelector<HTMLButtonElement>('.section-head button')!;
  const frame = controls.querySelector('input')!;
  const output = controls.querySelector('output')!;
  const [resetCamera, portrait] = controls.querySelectorAll<HTMLButtonElement>('.btn-grid button');
  const rigBounds = () => {
    const vecs = model.rig?.root.getHierarchyBoundingVectors(true);
    return vecs && vecs.max.y > vecs.min.y
      ? {
        min: { x: vecs.min.x, y: vecs.min.y, z: vecs.min.z },
        max: { x: vecs.max.x, y: vecs.max.y, z: vecs.max.z },
      }
      : DEFAULT_UNIT_BOUNDS;
  };
  resetCamera!.onclick = () => frameBoundsCamera(camera, rigBounds(), DEFAULT_UNIT_ANGLES);
  portrait!.onclick = () => {
    const head = model.rig?.getNode('mixamorig:Head');
    if (!head) return;
    camera.setTarget(head.getAbsolutePosition().add(new Vector3(0, 0.07, 0)));
    camera.alpha = camera.beta = Math.PI / 2;
    camera.radius = 0.53;
  };
  const syncFrame = () => {
    state.frame = model.rig?.getPlaybackState()?.frame ?? 0;
    frame.value = String(state.frame);
    output.value = state.clip ? `${Math.round(state.frame)} / ${Math.round(Number(frame.max))}` : '';
  };
  const animate = () => {
    const rig = model.rig;
    if (!rig) return;
    const clip = rig.clips.get(clips.value);
    state.clip = clips.value;
    frame.disabled = play.disabled = !clip;
    play.textContent = state.paused || !clip ? 'Play' : 'Pause';
    if (clip) {
      frame.min = String(clip.from);
      frame.max = String(clip.to);
      rig.play(clips.value, true, state.frame ?? clip.from);
      if (state.paused) clip.pause();
    }
    syncFrame();
    save();
  };
  const show = async (catalog: AppearanceCatalog, appearance: UnitAppearance, key?: string) => {
    const previous = model.rig;
    const rig = await model.apply(catalog, appearance);
    if (!rig || rig !== model.rig) return;
    library.release(retired);
    retired.clear();
    if (key) cameraBinding.activate(`unit:${key}`, rigBounds(), DEFAULT_UNIT_ANGLES);
    if (rig === previous) return;
    rig.setFaceSchedule(PORTRAIT_FACE_SCHEDULE);
    for (const clip of rig.clips.values()) clip.enableBlending = false;
    clips.replaceChildren(new Option('Rest pose', ''),
      ...Array.from(rig.clips.keys(), name => new Option(name, name)));
    clips.value = state.clip === '' || rig.clips.has(state.clip ?? '')
      ? state.clip!
      : catalog.archetypes[appearance.archetype]!.defaultIdle;
    clipStepper.sync();
    animate();
  };
  clips.onchange = () => {
    state.frame = undefined;
    if (!clips.value) model.rig?.rest();
    animate();
  };
  play.onclick = () => {
    state.paused = !state.paused;
    animate();
  };
  frame.oninput = () => {
    state.paused = true;
    state.frame = frame.valueAsNumber;
    animate();
  };
  const resize = new ResizeObserver(() => engine.resize());
  resize.observe(canvas);
  engine.runRenderLoop(() => {
    scene.render();
    if (state.clip && !state.paused) syncFrame();
  });
  return {
    show,
    retire(urls: Iterable<string>) {
      for (const url of urls) retired.add(url);
    },
    dispose() {
      cameraBinding.dispose();
      resize.disconnect();
      model.dispose();
      scene.dispose();
      engine.dispose();
    },
  };
}
