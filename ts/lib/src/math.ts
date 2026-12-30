export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface Aabb {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

// Row-major 3x3 rotation matrix R = Ry(rotY) * Rx(rotX) * Rz(rotZ).
export type Mat3 = readonly [number, number, number, number, number, number, number, number, number];

export function dist3(a: Vec3, b: Vec3): number {
  return Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
}

export function roundVec3(v: Vec3): Vec3 {
  return {
    x: Math.round(v.x * 100) / 100,
    y: Math.round(v.y * 100) / 100,
    z: Math.round(v.z * 100) / 100,
  };
}

export function rotationMatrix(rx: number, ry: number, rz: number): Mat3 {
  const cx = Math.cos(rx),
    sx = Math.sin(rx);
  const cy = Math.cos(ry),
    sy = Math.sin(ry);
  const cz = Math.cos(rz),
    sz = Math.sin(rz);
  // R = Ry * Rx * Rz (matches Babylon TransformNode.rotation)
  return [
    cy * cz + sy * sx * sz,
    -cy * sz + sy * sx * cz,
    sy * cx,
    cx * sz,
    cx * cz,
    -sx,
    -sy * cz + cy * sx * sz,
    sy * sz + cy * sx * cz,
    cy * cx,
  ];
}

export function rotateVec(v: Vec3, m: Mat3): Vec3 {
  return {
    x: m[0] * v.x + m[1] * v.y + m[2] * v.z,
    y: m[3] * v.x + m[4] * v.y + m[5] * v.z,
    z: m[6] * v.x + m[7] * v.y + m[8] * v.z,
  };
}

export function invRotateVec(v: Vec3, m: Mat3): Vec3 {
  return {
    x: m[0] * v.x + m[3] * v.y + m[6] * v.z,
    y: m[1] * v.x + m[4] * v.y + m[7] * v.z,
    z: m[2] * v.x + m[5] * v.y + m[8] * v.z,
  };
}

export function transformPoint(local: Vec3, pos: Vec3, mat: Mat3, scale: Vec3): Vec3 {
  const r = rotateVec({ x: local.x * scale.x, y: local.y * scale.y, z: local.z * scale.z }, mat);
  return { x: pos.x + r.x, y: pos.y + r.y, z: pos.z + r.z };
}

export function clipPolyY(poly: readonly Vec3[], planeY: number, keepAbove: boolean): Vec3[] {
  const out: Vec3[] = [];
  for (let i = 0; i < poly.length; i++) {
    const cur = poly[i]!;
    const prev = poly[(i + poly.length - 1) % poly.length]!;
    const curIn = keepAbove ? cur.y >= planeY : cur.y <= planeY;
    const prevIn = keepAbove ? prev.y >= planeY : prev.y <= planeY;
    if (curIn !== prevIn) {
      const t = (planeY - prev.y) / (cur.y - prev.y);
      out.push({
        x: prev.x + (cur.x - prev.x) * t,
        y: planeY,
        z: prev.z + (cur.z - prev.z) * t,
      });
    }
    if (curIn) out.push(cur);
  }
  return out;
}
