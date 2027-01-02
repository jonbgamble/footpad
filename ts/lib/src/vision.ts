/**
 * Vision beam model ("eye flashlight"):
 *
 * Instead of a flat 2D cone, each unit casts an elliptical beam from its eyes
 * toward an aim point—usually a spot on the ground ahead of where it faces.
 * The beam is wider horizontally than vertically (`halfAngleH` > `halfAngleV`)
 * and stops at `range`.
 *
 * - Focus boundaries: any point is measured in the beam's local right/up/forward
 *   basis and converted to normalized ellipse coords `(u, v)`. Inside the
 *   ellipse (`u² + v² <= 1`) focus peaks at the center and falls off smoothly
 *   to zero at the rim, further attenuated by distance and given a small bonus
 *   when angled downward toward nearby ground.
 * - Raycasting & occlusion: both shard detection and client visuals raycast
 *   from the eye through `TacticalLayer.LOS`. On the shard, `checkLos()`
 *   multiplies beam focus by ray visibility and target movement pace
 *   (`sneak` / `walk` / `sprint`) to produce a detection percentage. On the
 *   client, `sampleVisionGrid()` traces a grid of rays across the beam; rays
 *   blocked by props drop to zero alpha so walls punch real holes and
 *   truncations into the ground overlay with soft transition edges.
 */
import type { MovePace } from './encounter.ts';
import { TacticalLayer } from './map.ts';
import type { Vec3 } from './math.ts';
import { DEFAULT_UNIT_EYE_HEIGHT } from './tacticalWorld.ts';
import type { TacticalWorld, UnitVolume } from './world.ts';

export const DEFAULT_VISION_RANGE = 16;
export const DEFAULT_VISION_LOOK_AHEAD = 12;
export const DEFAULT_VISION_HALF_H = Math.PI / 5; // ±36° horizontal
export const DEFAULT_VISION_HALF_V = Math.PI / 9; // ±20° vertical
export const DEFAULT_VISION_TARGET_OFFSET_Y = 1.0;
export const DEFAULT_DETECT_THRESHOLD = 0.18;

export const VISION_PACE_MULT: Readonly<Record<MovePace, number>> = {
  sneak: 0.7,
  sprint: 1.4,
};

/**
 * Elliptical "flashlight" vision beam originating at `eye` and aimed at `aim`
 * (typically a ground point ahead of the unit).
 */
export interface VisionBeam {
  eye: Vec3;
  aim: Vec3;
  halfAngleH: number;
  halfAngleV: number;
  range: number;
}

export interface VisionBasis {
  forward: Vec3;
  right: Vec3;
  up: Vec3;
}

export interface VisionFocus {
  inside: boolean;
  // Normalized elliptical radius squared (0 at center, 1 at rim).
  r2: number;
  // Soft focus weight in [0, 1] combining ellipse falloff, distance, and pitch bonus.
  focus: number;
  dist: number;
}

export interface VisionEvaluation {
  detected: boolean;
  score: number;
  focus: number;
  visibility: number;
  dist: number;
}

export function buildVisionBeam(
  pos: Vec3,
  facing = 0,
  options?: {
    eyeHeight?: number;
    lookAhead?: number;
    aim?: Vec3;
    targetOffsetY?: number;
    halfAngleH?: number;
    halfAngleV?: number;
    range?: number;
    world?: TacticalWorld;
  },
): VisionBeam {
  const eyeHeight = options?.eyeHeight ?? DEFAULT_UNIT_EYE_HEIGHT;
  const lookAhead = options?.lookAhead ?? DEFAULT_VISION_LOOK_AHEAD;
  const targetOffsetY = options?.targetOffsetY ?? DEFAULT_VISION_TARGET_OFFSET_Y;
  const eye: Vec3 = { x: pos.x, y: pos.y + eyeHeight, z: pos.z };
  let aim: Vec3;
  if (options?.aim) {
    aim = { ...options.aim };
  } else {
    const ax = pos.x + Math.sin(facing) * lookAhead;
    const az = pos.z + Math.cos(facing) * lookAhead;
    const groundY = options?.world?.sampleGround(ax, az)?.y;
    aim = { x: ax, y: (groundY ?? pos.y) + targetOffsetY, z: az };
  }
  return {
    eye,
    aim,
    halfAngleH: options?.halfAngleH ?? DEFAULT_VISION_HALF_H,
    halfAngleV: options?.halfAngleV ?? DEFAULT_VISION_HALF_V,
    range: options?.range ?? DEFAULT_VISION_RANGE,
  };
}

export function beamBasis(beam: VisionBeam): VisionBasis {
  const dx = beam.aim.x - beam.eye.x;
  const dy = beam.aim.y - beam.eye.y;
  const dz = beam.aim.z - beam.eye.z;
  const len = Math.hypot(dx, dy, dz) || 1;
  const forward: Vec3 = { x: dx / len, y: dy / len, z: dz / len };

  // World up × forward = right (fallback to +X if looking straight down/up).
  let rx = forward.z;
  let rz = -forward.x;
  const rLen = Math.hypot(rx, rz);
  if (rLen < 1e-4) {
    rx = 1;
    rz = 0;
  } else {
    rx /= rLen;
    rz /= rLen;
  }
  const right: Vec3 = { x: rx, y: 0, z: rz };
  // forward × right = up
  const up: Vec3 = {
    x: forward.y * right.z - forward.z * right.y,
    y: forward.z * right.x - forward.x * right.z,
    z: forward.x * right.y - forward.y * right.x,
  };
  return { forward, right, up };
}

/**
 * Evaluates normalized elliptical focus for a world point inside `beam`.
 * Applies a mild bonus when the beam pitches down toward close terrain (closer to the Y axis).
 */
export function visionFocus(beam: VisionBeam, point: Vec3): VisionFocus {
  const vx = point.x - beam.eye.x;
  const vy = point.y - beam.eye.y;
  const vz = point.z - beam.eye.z;
  const dist = Math.hypot(vx, vy, vz);
  if (dist < 1e-4 || dist > beam.range) {
    return { inside: false, r2: Infinity, focus: 0, dist };
  }

  const { forward, right, up } = beamBasis(beam);
  const lz = vx * forward.x + vy * forward.y + vz * forward.z;
  if (lz <= 1e-4) return { inside: false, r2: Infinity, focus: 0, dist };

  const lx = vx * right.x + vy * right.y + vz * right.z;
  const ly = vx * up.x + vy * up.y + vz * up.z;
  const u = Math.atan2(lx, lz) / beam.halfAngleH;
  const v = Math.atan2(ly, lz) / beam.halfAngleV;
  const r2 = u * u + v * v;
  if (r2 > 1) return { inside: false, r2, focus: 0, dist };

  const angularFalloff = 1 - r2;
  // Peak distance focus around `beam.aim` and taper toward both the observer and `beam.range`.
  const aimDist = Math.hypot(
    beam.aim.x - beam.eye.x,
    beam.aim.y - beam.eye.y,
    beam.aim.z - beam.eye.z,
  );
  const distFalloff = dist <= aimDist
    ? (aimDist > 1e-4 ? (dist / aimDist) ** 2 : 1)
    : (beam.range > aimDist ? ((beam.range - dist) / (beam.range - aimDist)) ** 2 : 0);
  // Reward steeper downward gaze with slightly stronger focus on nearby ground.
  const pitchBonus = 1 + Math.max(0, -forward.y) * 0.35;
  const focus = Math.min(1, angularFalloff * distFalloff * pitchBonus);
  return { inside: true, r2, focus, dist };
}

/**
 * Computes ray-attenuated detection percentage combining elliptical beam focus,
 * `TacticalWorld.checkLos()` visibility, and target movement pace.
 */
export function evaluateVision(
  beam: VisionBeam,
  observer: UnitVolume,
  target: UnitVolume,
  world: TacticalWorld,
  blockers?: readonly UnitVolume[],
  pace: MovePace = 'sneak',
  threshold = DEFAULT_DETECT_THRESHOLD,
): VisionEvaluation {
  const samplePt: Vec3 = { x: target.pos.x, y: target.pos.y + target.height * 0.55, z: target.pos.z };
  const f = visionFocus(beam, samplePt);
  if (!f.inside) {
    return { detected: false, score: 0, focus: 0, visibility: 0, dist: f.dist };
  }
  const los = world.checkLos(observer, target, blockers, TacticalLayer.LOS);
  if (!los.clear || los.visibility <= 0) {
    return { detected: false, score: 0, focus: f.focus, visibility: 0, dist: f.dist };
  }
  const score = Math.min(1, f.focus * los.visibility * VISION_PACE_MULT[pace]);
  return {
    detected: score >= threshold,
    score,
    focus: f.focus,
    visibility: los.visibility,
    dist: f.dist,
  };
}

/**
 * Returns a unit ray direction for normalized elliptical beam coords (u, v) in [-1, 1].
 */
export function beamRayDirection(basis: VisionBasis, beam: VisionBeam, u: number, v: number): Vec3 {
  const tx = Math.tan(u * beam.halfAngleH);
  const ty = Math.tan(v * beam.halfAngleV);
  const x = basis.forward.x + basis.right.x * tx + basis.up.x * ty;
  const y = basis.forward.y + basis.right.y * tx + basis.up.y * ty;
  const z = basis.forward.z + basis.right.z * tx + basis.up.z * ty;
  const len = Math.hypot(x, y, z) || 1;
  return { x: x / len, y: y / len, z: z / len };
}

export interface VisionGridSample {
  // Normalized beam coords in [-1, 1].
  u: number;
  v: number;
  // Hit point on ground/prop or max range endpoint.
  point: Vec3;
  // Alpha in [0, 1]; 0 when outside the ellipse or occluded by a non-ground prop.
  alpha: number;
  occluded: boolean;
}

/**
 * Samples a raycasted grid across `beam` so client overlays can render the exact
 * elliptical alpha gradient with holes/truncations where LOS-blocking props intercept rays.
 */
export function sampleVisionGrid(
  beam: VisionBeam,
  world: TacticalWorld,
  cols = 24,
  rows = 16,
): VisionGridSample[] {
  const basis = beamBasis(beam);
  const out: VisionGridSample[] = new Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    const v = rows === 1 ? 0 : (r / (rows - 1)) * 2 - 1;
    for (let c = 0; c < cols; c++) {
      const u = cols === 1 ? 0 : (c / (cols - 1)) * 2 - 1;
      const r2 = u * u + v * v;
      const dir = beamRayDirection(basis, beam, u, v);
      const hit = world.raycast(beam.eye, dir, beam.range, TacticalLayer.LOS);
      const point: Vec3 = hit
        ? hit.point
        : {
          x: beam.eye.x + dir.x * beam.range,
          y: beam.eye.y + dir.y * beam.range,
          z: beam.eye.z + dir.z * beam.range,
        };
      // If a prop (not upward-facing ground/terrain) intercepts the ray, mark occluded -> alpha 0.
      const occluded = Boolean(hit && hit.propId && hit.normal.y < 0.65);
      let alpha = 0;
      if (r2 <= 1 && hit && !occluded) {
        const distFalloff = 1 - (hit.distance / beam.range) * 0.45;
        alpha = Math.max(0, Math.min(1, (1 - r2) * distFalloff));
      }
      out[r * cols + c] = { u, v, point, alpha, occluded };
    }
  }
  return out;
}

/**
 * Samples a ground-hugging polar (angle × distance) grid oriented along `beam`'s horizontal
 * forward/right axes, testing `visionFocus` and LOS from `beam.eye` to `(x, groundY + targetOffsetY, z)`.
 *
 * Polar columns align with radial shadow edges cast by vertical wall corners (avoiding diagonal
 * Cartesian stair-stepping). Testing at `+1m` prevents tiny terrain bumps from hiding standing
 * units and keeps every vertex strictly on the terrain (never stretching onto walls or into air).
 */
export function sampleVisionGroundGrid(
  beam: VisionBeam,
  world: TacticalWorld,
  cols = 48,
  rows = 48,
  targetOffsetY = DEFAULT_VISION_TARGET_OFFSET_Y,
): VisionGridSample[] {
  const { forward, right } = beamBasis(beam);
  const fLen = Math.hypot(forward.x, forward.z) || 1;
  const fx = forward.x / fLen;
  const fz = forward.z / fLen;
  const rx = right.x;
  const rz = right.z;

  const halfAngleH = Math.min(Math.PI / 2, beam.halfAngleH);
  const out: VisionGridSample[] = new Array(cols * rows);

  // Precompute horizontal unit direction per column so radial wall shadows align with grid edges.
  const colDirs: Array<{ dx: number; dz: number; u: number }> = new Array(cols);
  for (let c = 0; c < cols; c++) {
    const u = cols === 1 ? 0 : (c / (cols - 1)) * 2 - 1;
    const angle = u * halfAngleH;
    const ca = Math.cos(angle);
    const sa = Math.sin(angle);
    colDirs[c] = { dx: fx * ca + rx * sa, dz: fz * ca + rz * sa, u };
  }

  for (let r = 0; r < rows; r++) {
    const v = rows === 1 ? 0 : r / (rows - 1);
    const dist = v * beam.range;
    for (let c = 0; c < cols; c++) {
      const { dx, dz, u } = colDirs[c]!;
      const x = beam.eye.x + dx * dist;
      const z = beam.eye.z + dz * dist;
      const ground = world.sampleGround(x, z);
      if (!ground) {
        out[r * cols + c] = { u, v, point: { x, y: beam.eye.y - 1.6, z }, alpha: 0, occluded: true };
        continue;
      }

      const targetPt: Vec3 = { x, y: ground.y + targetOffsetY, z };
      const f = visionFocus(beam, targetPt);
      if (!f.inside) {
        out[r * cols + c] = { u, v, point: { x, y: ground.y, z }, alpha: 0, occluded: false };
        continue;
      }

      const vx = targetPt.x - beam.eye.x;
      const vy = targetPt.y - beam.eye.y;
      const vz = targetPt.z - beam.eye.z;
      const hit = f.dist > 0.05
        ? world.raycast(beam.eye, { x: vx, y: vy, z: vz }, f.dist - 0.05, TacticalLayer.LOS)
        : undefined;
      const occluded = hit !== undefined;
      out[r * cols + c] = {
        u,
        v,
        point: { x, y: ground.y, z },
        alpha: occluded ? 0 : f.focus,
        occluded,
      };
    }
  }
  return out;
}
