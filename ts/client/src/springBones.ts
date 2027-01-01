import { Matrix, Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { TransformNode } from '@babylonjs/core/Meshes/transformNode';

export interface SpringColliderSpec {
  /** Bone name on the rig (e.g. "mixamorig:Spine2", "mixamorig:Hips"). */
  bone: string;
  /** Local offset from the bone origin in meters. */
  offset?: [number, number, number];
  /** Optional second local offset to define a capsule segment instead of a sphere. */
  endOffset?: [number, number, number];
  /** Collider radius in meters. */
  radius: number;
}

export interface SpringChainSpec {
  /** Ordered bone names from root to tip. */
  bones: string[];
  /** Pull back toward the animated/rest direction (0..1, default 0.15). */
  stiffness?: number;
  /** Velocity damping / drag per frame (0..1, default 0.35). */
  damping?: number;
  /** World-space downward gravity in m/s² (default -6). */
  gravity?: number;
  /** Optional constant world-space wind acceleration in m/s². */
  wind?: [number, number, number];
  /** Particle collision radius around each bone tip in meters (default 0.02). */
  hitRadius?: number;
  /** Distance from head exceeding segment length that triggers a hard reset (default 0.6). */
  resetDistance?: number;
}

export interface SpringBoneConfig {
  chains: SpringChainSpec[];
  colliders?: SpringColliderSpec[];
}

interface JointState {
  node: TransformNode;
  restRotation: Quaternion;
  restLocalDir: Vector3;
  segmentLength: number;
  currentTip: Vector3;
  prevTip: Vector3;
  initialized: boolean;
}

interface ChainState {
  joints: JointState[];
  stiffness: number;
  damping: number;
  gravity: Vector3;
  hitRadius: number;
  resetDistance: number;
}

interface ColliderState {
  node: TransformNode;
  offset: Vector3;
  endOffset?: Vector3;
  radius: number;
}

export interface SpringBoneSolver {
  update(deltaSeconds: number): void;
  reset(): void;
}

const DEFAULT_STIFFNESS = 0.15;
const DEFAULT_DAMPING = 0.35;
const DEFAULT_GRAVITY = -6;
const DEFAULT_HIT_RADIUS = 0.02;
const DEFAULT_RESET_DISTANCE = 0.6;
const DEFAULT_TIP_LENGTH = 0.1;

export function createSpringBoneSolver(
  config: SpringBoneConfig,
  resolveBone: (name: string) => TransformNode | undefined,
  resolveColliderBone: (name: string) => TransformNode | undefined = resolveBone,
): SpringBoneSolver | undefined {
  const chains: ChainState[] = [];
  for (const spec of config.chains) {
    const nodes = spec.bones.map(resolveBone).filter((n): n is TransformNode => n !== undefined);
    if (nodes.length === 0) continue;

    const joints: JointState[] = nodes.map((node, i) => {
      node.rotationQuaternion ??= Quaternion.FromEulerVector(node.rotation);
      const child = nodes[i + 1];
      let restLocalDir: Vector3;
      let segmentLength: number;
      if (child && child.parent === node) {
        segmentLength = child.position.length();
        restLocalDir = segmentLength > 1e-4 ? child.position.scale(1 / segmentLength) : new Vector3(0, -1, 0);
      } else {
        restLocalDir = new Vector3(0, -1, 0);
        segmentLength = DEFAULT_TIP_LENGTH;
      }
      return {
        node,
        restRotation: node.rotationQuaternion.clone(),
        restLocalDir,
        segmentLength,
        currentTip: new Vector3(),
        prevTip: new Vector3(),
        initialized: false,
      };
    });
    // Leaf bone inherits previous segment length/direction if present.
    if (joints.length >= 2) {
      const leaf = joints[joints.length - 1]!;
      const prev = joints[joints.length - 2]!;
      leaf.restLocalDir.copyFrom(prev.restLocalDir);
      leaf.segmentLength = prev.segmentLength;
    }

    const wind = spec.wind ?? [0, 0, 0];
    chains.push({
      joints,
      stiffness: Math.max(0, Math.min(1, spec.stiffness ?? DEFAULT_STIFFNESS)),
      damping: Math.max(0, Math.min(1, spec.damping ?? DEFAULT_DAMPING)),
      gravity: new Vector3(wind[0], (spec.gravity ?? DEFAULT_GRAVITY) + wind[1], wind[2]),
      hitRadius: spec.hitRadius ?? DEFAULT_HIT_RADIUS,
      resetDistance: spec.resetDistance ?? DEFAULT_RESET_DISTANCE,
    });
  }

  if (chains.length === 0) return undefined;

  const colliders: ColliderState[] = [];
  for (const col of config.colliders ?? []) {
    const node = resolveColliderBone(col.bone);
    if (!node || col.radius <= 0) continue;
    colliders.push({
      node,
      offset: col.offset ? Vector3.FromArray(col.offset) : Vector3.Zero(),
      endOffset: col.endOffset ? Vector3.FromArray(col.endOffset) : undefined,
      radius: col.radius,
    });
  }

  // Reusable scratch math objects to avoid per-frame allocations.
  const worldA = new Vector3();
  const worldB = new Vector3();
  const seg = new Vector3();
  const toTip = new Vector3();
  const head = new Vector3();
  const restWorldDir = new Vector3();
  const velocity = new Vector3();
  const nextTip = new Vector3();
  const dir = new Vector3();
  const invParent = new Matrix();
  const localTargetDir = new Vector3();
  const deltaRot = new Quaternion();

  const resolveCollisions = (tip: Vector3, hitRadius: number) => {
    for (const col of colliders) {
      const mat = col.node.computeWorldMatrix(true);
      Vector3.TransformCoordinatesToRef(col.offset, mat, worldA);
      const minDist = col.radius + hitRadius;
      if (col.endOffset) {
        Vector3.TransformCoordinatesToRef(col.endOffset, mat, worldB);
        worldB.subtractToRef(worldA, seg);
        const lenSq = seg.lengthSquared();
        let t = 0;
        if (lenSq > 1e-8) {
          tip.subtractToRef(worldA, toTip);
          t = Math.max(0, Math.min(1, Vector3.Dot(toTip, seg) / lenSq));
        }
        worldA.addInPlaceFromFloats(seg.x * t, seg.y * t, seg.z * t);
      }
      tip.subtractToRef(worldA, toTip);
      const distSq = toTip.lengthSquared();
      if (distSq < minDist * minDist) {
        if (distSq > 1e-8) {
          const dist = Math.sqrt(distSq);
          const push = (minDist - dist) / dist;
          tip.addInPlaceFromFloats(toTip.x * push, toTip.y * push, toTip.z * push);
        } else {
          tip.y += minDist;
        }
      }
    }
  };

  const reset = () => {
    for (const chain of chains) {
      for (const joint of chain.joints) {
        joint.node.rotationQuaternion!.copyFrom(joint.restRotation);
        joint.initialized = false;
      }
    }
  };

  const update = (deltaSeconds: number) => {
    if (deltaSeconds <= 0) return;
    const dt = Math.min(deltaSeconds, 0.05);
    const dtSq = dt * dt;
    const stiffnessScale = chainStiffnessFactor(dt);

    for (const chain of chains) {
      const drag = 1 - chain.damping;
      for (const joint of chain.joints) {
        const node = joint.node;
        node.rotationQuaternion!.copyFrom(joint.restRotation);
        const worldMat = node.computeWorldMatrix(true);
        head.set(worldMat.m[12]!, worldMat.m[13]!, worldMat.m[14]!);
        Vector3.TransformNormalToRef(joint.restLocalDir, worldMat, restWorldDir);
        const restLen = restWorldDir.length();
        if (restLen > 1e-6) restWorldDir.scaleInPlace(1 / restLen);

        if (
          !joint.initialized
          || Vector3.Distance(joint.currentTip, head) > joint.segmentLength + chain.resetDistance
        ) {
          joint.currentTip.copyFrom(head);
          restWorldDir.scaleAndAddToRef(joint.segmentLength, joint.currentTip);
          joint.prevTip.copyFrom(joint.currentTip);
          joint.initialized = true;
          continue;
        }

        // Verlet integration + pull toward rest direction + gravity/wind.
        joint.currentTip.subtractToRef(joint.prevTip, velocity);
        velocity.scaleInPlace(drag);
        nextTip.copyFrom(joint.currentTip).addInPlace(velocity);
        const pull = chain.stiffness * joint.segmentLength * stiffnessScale;
        nextTip.addInPlaceFromFloats(
          restWorldDir.x * pull + chain.gravity.x * dtSq,
          restWorldDir.y * pull + chain.gravity.y * dtSq,
          restWorldDir.z * pull + chain.gravity.z * dtSq,
        );

        // Enforce segment length.
        nextTip.subtractToRef(head, dir);
        let len = dir.length();
        if (len > 1e-6) {
          dir.scaleInPlace(joint.segmentLength / len);
          head.addToRef(dir, nextTip);
        }

        // Push out of sphere/capsule colliders and re-project to bone length.
        if (colliders.length > 0) {
          resolveCollisions(nextTip, chain.hitRadius);
          nextTip.subtractToRef(head, dir);
          len = dir.length();
          if (len > 1e-6) {
            dir.scaleInPlace(joint.segmentLength / len);
            head.addToRef(dir, nextTip);
          }
        }

        joint.prevTip.copyFrom(joint.currentTip);
        joint.currentTip.copyFrom(nextTip);

        // Rotate bone from restLocalDir to solved tip direction in bone-local space.
        worldMat.invertToRef(invParent);
        Vector3.TransformNormalToRef(dir, invParent, localTargetDir);
        const localLen = localTargetDir.length();
        if (localLen > 1e-6) {
          localTargetDir.scaleInPlace(1 / localLen);
          Quaternion.FromUnitVectorsToRef(joint.restLocalDir, localTargetDir, deltaRot);
          joint.restRotation.multiplyToRef(deltaRot, node.rotationQuaternion!);
          node.computeWorldMatrix(true);
        }
      }
    }
  };

  return { update, reset };
}

function chainStiffnessFactor(dt: number): number {
  return Math.min(1, dt * 60) * 0.25;
}
