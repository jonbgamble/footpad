import type { Animation } from '@babylonjs/core/Animations/animation';
import { AnimationGroup } from '@babylonjs/core/Animations/animationGroup';
import type { AssetContainer } from '@babylonjs/core/assetContainer';
import { LoadAssetContainerAsync } from '@babylonjs/core/Loading/sceneLoader';
import { Matrix, type Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { Scene } from '@babylonjs/core/scene';
import '@babylonjs/loaders/glTF/2.0';
import { GLTFLoaderAnimationStartMode } from '@babylonjs/loaders/glTF/glTFFileLoader';
import { assetUrl } from 'lib/asset.ts';
import { createSpringBoneSolver, type SpringBoneConfig, type SpringBoneSolver } from './springBones.ts';

const BLEND_SPEED = 0.15;

export interface FaceTargetSchedule {
  periodMs: number;
  centerMs: number;
  halfWidthMs: number;
  peak?: number;
  fadeMs?: number;
}

export interface FaceGazeSchedule extends FaceTargetSchedule {
  horizontalPeak: number;
  downPeak: number;
}

export interface FaceSchedule {
  blink?: FaceTargetSchedule;
  gaze?: FaceGazeSchedule;
  expressions?: Record<string, FaceTargetSchedule>;
  /** Keep eye gaze aimed at `scene.activeCamera` between periodic glances (e.g. Unit Editor / paper doll). */
  trackCamera?: boolean;
  /** Advance schedule even when the body clip is paused (e.g. posed portraits). */
  alwaysAnimate?: boolean;
}

export const DEFAULT_FACE_SCHEDULE: FaceSchedule = {
  blink: { periodMs: 3910, centerMs: 3800, halfWidthMs: 95 },
  gaze: {
    periodMs: 5270,
    centerMs: 2170,
    halfWidthMs: 630,
    fadeMs: 130,
    horizontalPeak: 0.43,
    downPeak: 0.18,
  },
};

/** Schedule for close-up inspection & paper doll views: tracks the camera and only briefly glances away. */
export const PORTRAIT_FACE_SCHEDULE: FaceSchedule = {
  blink: { periodMs: 3910, centerMs: 3800, halfWidthMs: 95 },
  gaze: {
    periodMs: 14000,
    centerMs: 11800,
    halfWidthMs: 700,
    fadeMs: 180,
    horizontalPeak: 0.35,
    downPeak: 0.1,
  },
  trackCamera: true,
};

function evalPulse(elapsed: number, s: FaceTargetSchedule): number {
  const dist = Math.abs((elapsed % s.periodMs) - s.centerMs);
  const fade = s.fadeMs ?? s.halfWidthMs;
  const weight = fade > 0
    ? Math.min(1, Math.max(0, (s.halfWidthMs - dist) / fade))
    : (dist <= s.halfWidthMs ? 1 : 0);
  return weight * (s.peak ?? 1);
}

export interface StaticMeshInstance {
  readonly root: TransformNode;
  readonly meshes: readonly AbstractMesh[];
  dispose(): void;
}

export interface RigInstance {
  readonly root: TransformNode;
  readonly meshes: readonly AbstractMesh[];
  readonly clips: ReadonlyMap<string, AnimationGroup>;
  getNode(boneName: string): TransformNode | undefined;
  getPlaybackState(): { clipName: string; frame: number } | undefined;
  setExpression(name: string, influence: number | undefined): void;
  setFaceSchedule(schedule: FaceSchedule | undefined): void;
  setSpringBones(config: SpringBoneConfig | undefined): void;
  resetSprings(): void;
  play(clipName: string, loop?: boolean, startFrame?: number, speedRatio?: number): boolean;
  setSpeedRatio(speedRatio: number): void;
  pose(clipName: string, frame?: number): void;
  rest(): void;
  dispose(): void;
}

/**
 * Reusable glTF character + shared animation library.
 * Loads character meshes and animation-only clips once per Scene, then instantiates
 * independent unit rigs and retargets shared clips by bone/node name without duplicating keyframes.
 */
export class RigLibrary {
  private readonly containers = new Map<string, Promise<AssetContainer>>();

  constructor(private readonly scene: Scene) {
    scene.onDisposeObservable.addOnce(() => this.dispose());
  }

  private load(url: string): Promise<AssetContainer> {
    let pending = this.containers.get(url);
    if (!pending) {
      pending = LoadAssetContainerAsync(url, this.scene, {
        pluginOptions: {
          gltf: {
            animationStartMode: GLTFLoaderAnimationStartMode.NONE,
            // Note: external textures are normally assigned via AppearanceCatalog / PropCatalog;
            // if a .glb in /assets/hashed/ embeds relative 'tex/*' URIs, normalize against rootUrl.
            preprocessUrlAsync: async (rawUrl, rootUrl) => {
              if (rootUrl && rawUrl.startsWith(rootUrl)) {
                const rel = rawUrl.slice(rootUrl.length);
                if (rel.startsWith('tex/')) return assetUrl(rel);
              }
              return rawUrl;
            },
          },
        },
      });
      pending.catch(() => {
        if (this.containers.get(url) === pending) this.containers.delete(url);
      });
      this.containers.set(url, pending);
    }
    return pending;
  }

  async instantiate(
    unitId: string,
    characterUrl: string,
    clipUrls: Record<string, string>,
    overlayUrls: readonly string[] = [],
  ): Promise<RigInstance> {
    const clipEntries = Object.entries(clipUrls);
    const [charContainer, ...restContainers] = await Promise.all([
      this.load(characterUrl),
      ...clipEntries.map(([, url]) => this.load(url)),
      ...overlayUrls.map(url => this.load(url)),
    ]);
    const animContainers = restContainers.slice(0, clipEntries.length);
    const overlayContainers = restContainers.slice(clipEntries.length);

    const prefix = `${unitId}:`;
    const instantiated = charContainer.instantiateModelsToScene(
      name => `${prefix}${name}`,
      false,
      { doNotInstantiate: true },
    );

    const root = new TransformNode(`actor-${unitId}`, this.scene);
    for (const node of instantiated.rootNodes) node.parent = root;

    const nodesByName = new Map<string, TransformNode>();
    for (const child of root.getChildTransformNodes(false)) {
      const sourceName = child.name.startsWith(prefix) ? child.name.slice(prefix.length) : child.name;
      nodesByName.set(sourceName, child);
    }

    const overlayInstances = overlayContainers.map((container, idx) => {
      const ovPrefix = `${unitId}:ov${idx}:`;
      const ov = container.instantiateModelsToScene(
        name => `${ovPrefix}${name}`,
        false,
        { doNotInstantiate: true },
      );
      for (const node of ov.rootNodes) node.parent = root;
      const ovNodes = new Map<string, TransformNode>();
      for (const node of ov.rootNodes) {
        if (node instanceof TransformNode) {
          const src = node.name.startsWith(ovPrefix) ? node.name.slice(ovPrefix.length) : node.name;
          ovNodes.set(src, node);
          for (const child of node.getChildTransformNodes(false)) {
            const cSrc = child.name.startsWith(ovPrefix) ? child.name.slice(ovPrefix.length) : child.name;
            ovNodes.set(cSrc, child);
          }
        }
      }
      return { ov, ovNodes };
    });

    const clips = new Map<string, AnimationGroup>();
    clipEntries.forEach(([clipName], i) => {
      const container = animContainers[i];
      const source = container?.animationGroups[0];
      if (!source) return;
      const retargeted = retargetClip(source, container, `${prefix}${clipName}`, this.scene, nodesByName);
      for (const { ovNodes } of overlayInstances) {
        retargetClipInto(source, container, retargeted, ovNodes);
      }
      clips.set(clipName, retargeted);
    });

    const meshes = root.getChildMeshes(false);
    const restPose = [
      ...nodesByName.values(),
      ...overlayInstances.flatMap(({ ovNodes }) => [...ovNodes.values()]),
    ]
      .filter(node => node.rotationQuaternion)
      .map(node => ({ node, position: node.position.clone(), rotation: node.rotationQuaternion!.clone() }));
    let active: AnimationGroup | undefined;
    let activeClipName: string | undefined;
    const faceTargets = meshes.flatMap(mesh => {
      const manager = mesh.morphTargetManager;
      if (!manager) return [];
      return Array.from({ length: manager.numTargets }, (_, index) => manager.getTarget(index));
    });
    const overrides = new Map<string, number>();
    let faceSchedule: FaceSchedule | undefined = DEFAULT_FACE_SCHEDULE;
    let springSolver: SpringBoneSolver | undefined;
    let elapsed = Math.random() * 3000;
    const resolveChainBone = (name: string) => {
      for (const { ovNodes } of overlayInstances) {
        const hit = ovNodes.get(name);
        if (hit) return hit;
      }
      return nodesByName.get(name);
    };
    const resolveColliderBone = (name: string) => nodesByName.get(name) ?? resolveChainBone(name);
    const headNode = nodesByName.get('mixamorig:Head');
    const headPos = new Vector3();
    const toCam = new Vector3();
    const localCam = new Vector3();
    const invHead = new Matrix();
    const frameObserver = this.scene.onBeforeRenderObservable.add(() => {
      const dtMs = this.scene.getEngine().getDeltaTime();
      if (faceTargets.length) {
        const animate = !!faceSchedule && (faceSchedule.alwaysAnimate || Boolean(active?.isPlaying));
        if (animate) elapsed += dtMs;
        const gazeSchedule = faceSchedule?.gaze;
        const gaze = animate && gazeSchedule ? evalPulse(elapsed, gazeSchedule) : 0;
        const left = gazeSchedule ? elapsed % (gazeSchedule.periodMs * 2) < gazeSchedule.periodMs : false;
        let camLeft = 0;
        let camRight = 0;
        let camUp = 0;
        let camDown = 0;
        const cam = faceSchedule?.trackCamera ? this.scene.activeCamera : null;
        if (animate && cam && headNode) {
          const headMat = headNode.computeWorldMatrix(true);
          headPos.set(headMat.m[12]!, headMat.m[13]!, headMat.m[14]!);
          cam.globalPosition.subtractToRef(headPos, toCam);
          headMat.invertToRef(invHead);
          Vector3.TransformNormalToRef(toCam, invHead, localCam);
          const len = localCam.length();
          if (len > 1e-4) {
            localCam.scaleInPlace(1 / len);
            // Fade out tracking when orbiting behind the head so eyes stay natural.
            const front = Math.max(0, Math.min(1, (localCam.z - 0.1) / 0.3));
            const yaw = Math.atan2(localCam.x, localCam.z);
            const pitch = Math.atan2(localCam.y, Math.hypot(localCam.x, localCam.z));
            camLeft = Math.max(0, Math.min(1, yaw / 0.26)) * front;
            camRight = Math.max(0, Math.min(1, -yaw / 0.26)) * front;
            camUp = Math.max(0, Math.min(1, pitch / 0.17)) * front;
            camDown = Math.max(0, Math.min(1, -pitch / 0.17)) * front;
          }
        }
        const glanceLeft = gazeSchedule && left ? gazeSchedule.horizontalPeak : 0;
        const glanceRight = gazeSchedule && !left ? gazeSchedule.horizontalPeak : 0;
        const glanceDown = gazeSchedule ? gazeSchedule.downPeak : 0;
        for (const target of faceTargets) {
          const override = overrides.get(target.name);
          if (override !== undefined) {
            target.influence = override;
          } else if (!animate || !faceSchedule) {
            target.influence = 0;
          } else if (target.name === 'blink' && faceSchedule.blink) {
            target.influence = evalPulse(elapsed, faceSchedule.blink);
          } else if (target.name === 'lookLeft') {
            target.influence = camLeft + (glanceLeft - camLeft) * gaze;
          } else if (target.name === 'lookRight') {
            target.influence = camRight + (glanceRight - camRight) * gaze;
          } else if (target.name === 'lookUp') {
            target.influence = camUp * (1 - gaze);
          } else if (target.name === 'lookDown') {
            target.influence = camDown + (glanceDown - camDown) * gaze;
          } else {
            const scheduled = faceSchedule.expressions?.[target.name];
            target.influence = scheduled ? evalPulse(elapsed, scheduled) : 0;
          }
        }
      }
      if (springSolver) {
        springSolver.update(dtMs / 1000);
      }
    });
    const scene = this.scene;

    return {
      root,
      meshes,
      clips,
      getNode(boneName) {
        return nodesByName.get(boneName);
      },
      getPlaybackState() {
        if (!active || !activeClipName) return undefined;
        const runtime = active.animatables[0]?.getAnimations()[0];
        const frame = runtime?.currentFrame ?? active.from;
        return { clipName: activeClipName, frame };
      },
      setExpression(name, influence) {
        if (influence === undefined) overrides.delete(name);
        else overrides.set(name, Math.max(0, Math.min(1, influence)));
      },
      setFaceSchedule(schedule) {
        faceSchedule = schedule;
      },
      setSpringBones(config) {
        springSolver?.reset();
        springSolver = config && config.chains.length > 0
          ? createSpringBoneSolver(config, resolveChainBone, resolveColliderBone)
          : undefined;
      },
      resetSprings() {
        springSolver?.reset();
      },
      play(clipName, loop = true, startFrame, speedRatio = 1) {
        const next = clips.get(clipName);
        if (!next) return false;
        if (active === next && next.isPlaying && startFrame === undefined) {
          next.speedRatio = speedRatio;
          return true;
        }
        const snap = !active || startFrame !== undefined;
        active?.stop();
        next.start(loop, speedRatio, next.from, next.to, false);
        if (snap) {
          const frame = startFrame !== undefined
            ? Math.max(next.from, Math.min(next.to, startFrame))
            : next.from;
          // Evaluate synchronously so newly instantiated rigs never render a frame in T-pose.
          next.goToFrame(frame);
        }
        active = next;
        activeClipName = clipName;
        return true;
      },
      setSpeedRatio(speedRatio) {
        if (active) active.speedRatio = speedRatio;
      },
      pose(clipName, frame) {
        const clip = clips.get(clipName);
        if (!clip) return;
        active?.stop();
        clip.start(false, 1, clip.from, clip.to, false);
        clip.goToFrame(frame ?? clip.from);
        clip.pause();
        active = clip;
        activeClipName = clipName;
        springSolver?.reset();
      },
      rest() {
        active?.stop();
        active = undefined;
        activeClipName = undefined;
        springSolver?.reset();
        for (const { node, position, rotation } of restPose) {
          node.position.copyFrom(position);
          node.rotationQuaternion!.copyFrom(rotation);
        }
      },
      dispose() {
        scene.onBeforeRenderObservable.remove(frameObserver);
        springSolver?.reset();
        springSolver = undefined;
        for (const clip of clips.values()) clip.dispose();
        clips.clear();
        for (const { ov } of overlayInstances) ov.dispose();
        instantiated.dispose();
        root.dispose();
      },
    };
  }

  async instantiateStatic(id: string, url: string): Promise<StaticMeshInstance> {
    const container = await this.load(url);
    const instantiated = container.instantiateModelsToScene(
      name => `${id}:${name}`,
      false,
      { doNotInstantiate: true },
    );
    const root = new TransformNode(`prop-${id}`, this.scene);
    for (const node of instantiated.rootNodes) node.parent = root;
    const meshes = root.getChildMeshes(false);
    return {
      root,
      meshes,
      dispose() {
        instantiated.dispose();
        root.dispose();
      },
    };
  }

  release(urls: Iterable<string>): void {
    for (const url of urls) {
      this.containers.get(url)?.then(container => container.dispose()).catch(() => {});
      this.containers.delete(url);
    }
  }

  dispose(): void {
    this.release(this.containers.keys());
  }
}

function retargetClip(
  source: AnimationGroup,
  sourceContainer: AssetContainer,
  name: string,
  scene: Scene,
  nodesByName: Map<string, TransformNode>,
): AnimationGroup {
  const group = new AnimationGroup(name, scene);
  retargetClipInto(source, sourceContainer, group, nodesByName);
  return group;
}

function retargetClipInto(
  source: AnimationGroup,
  sourceContainer: AssetContainer,
  group: AnimationGroup,
  nodesByName: Map<string, TransformNode>,
): void {
  const targetHips = findHipsNode(nodesByName.values());
  const sourceHips = findHipsNode(sourceContainer.transformNodes);
  const hipsScale = targetHips && sourceHips && Math.abs(sourceHips.position.y) > 1e-4
    ? targetHips.position.y / sourceHips.position.y
    : 1;

  for (const { animation, target } of source.targetedAnimations) {
    const targetName = (target as { name?: string } | null)?.name;
    if (!targetName) continue;

    if (animation.targetProperty === 'rotationQuaternion' || animation.targetProperty === 'rotation') {
      const mapped = nodesByName.get(targetName);
      if (mapped) {
        const track =
          animation.targetProperty === 'rotationQuaternion' && /:(Left|Right)(Foot|ToeBase)$/.test(targetName)
            ? retargetFoot(animation, target, mapped)
            : animation;
        track.enableBlending = true;
        track.blendingSpeed = BLEND_SPEED;
        group.addTargetedAnimation(track, mapped);
      }
    } else if (animation.targetProperty === 'position' && isHipsName(targetName)) {
      const mapped = nodesByName.get(targetName) ?? targetHips;
      if (mapped) {
        const anim = Math.abs(hipsScale - 1) > 1e-3
          ? scalePositionAnimation(animation, hipsScale)
          : animation;
        anim.enableBlending = true;
        anim.blendingSpeed = BLEND_SPEED;
        group.addTargetedAnimation(anim, mapped);
      }
    }
  }
}

function restRotation(node: TransformNode): Quaternion {
  const local = node.rotationQuaternion!;
  return node.parent instanceof TransformNode && node.parent.name.includes('mixamorig:')
    ? restRotation(node.parent).multiply(local)
    : local;
}

function retargetFoot(animation: Animation, source: TransformNode, target: TransformNode): Animation {
  const after = restRotation(source).conjugate().multiply(restRotation(target));
  const before = source.name.endsWith('ToeBase')
    ? restRotation(target.parent as TransformNode).conjugate().multiply(
      restRotation(source.parent as TransformNode),
    )
    : undefined;
  const track = animation.clone();
  track.setKeys(animation.getKeys().map(key => ({
    ...key,
    value: (before ? before.multiply(key.value) : key.value).multiply(after),
  })));
  return track;
}

function isHipsName(name: string): boolean {
  return name === 'Hips' || name.endsWith(':Hips');
}

function findHipsNode(nodes: Iterable<TransformNode>): TransformNode | undefined {
  for (const node of nodes) {
    if (isHipsName(node.name)) return node;
  }
  return undefined;
}

function scalePositionAnimation(source: Animation, factor: number): Animation {
  const cloned = source.clone();
  cloned.setKeys(
    source.getKeys().map(k => ({
      ...k,
      value: (k.value as Vector3).scale(factor),
    })),
  );
  return cloned;
}
