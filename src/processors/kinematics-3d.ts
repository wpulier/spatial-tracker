import type { Quat4, Vec3 } from "../protocol";

export const QUAT_IDENTITY: Quat4 = [0, 0, 0, 1];

export function vec3(x = 0, y = 0, z = 0): Vec3 {
  return { x, y, z };
}

export function vec3Add(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

export function vec3Sub(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

export function vec3Scale(v: Vec3, s: number): Vec3 {
  return { x: v.x * s, y: v.y * s, z: v.z * s };
}

export function vec3Dot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

export function vec3Cross(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

export function vec3Len(v: Vec3): number {
  return Math.hypot(v.x, v.y, v.z);
}

export function vec3Dist(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

export function vec3Normalize(v: Vec3, fallback: Vec3 = { x: 0, y: 1, z: 0 }): Vec3 {
  const len = Math.hypot(v.x, v.y, v.z);
  if (!Number.isFinite(len) || len < 1e-8) return { ...fallback };
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

export function vec3Lerp(a: Vec3, b: Vec3, t: number): Vec3 {
  const k = Math.max(0, Math.min(1, t));
  return {
    x: a.x + (b.x - a.x) * k,
    y: a.y + (b.y - a.y) * k,
    z: a.z + (b.z - a.z) * k,
  };
}

export function vec3ProjectOnPlane(v: Vec3, planeNormal: Vec3): Vec3 {
  const n = vec3Normalize(planeNormal);
  const d = vec3Dot(v, n);
  return { x: v.x - n.x * d, y: v.y - n.y * d, z: v.z - n.z * d };
}

export function quatNormalize(q: Quat4): Quat4 {
  const len = Math.hypot(q[0], q[1], q[2], q[3]);
  if (!Number.isFinite(len) || len < 1e-8) return [0, 0, 0, 1];
  return [q[0] / len, q[1] / len, q[2] / len, q[3] / len];
}

export function quatConjugate(q: Quat4): Quat4 {
  return [-q[0], -q[1], -q[2], q[3]];
}

export function quatDot(a: Quat4, b: Quat4): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
}

export function quatMul(a: Quat4, b: Quat4): Quat4 {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return quatNormalize([
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ]);
}

export function quatAngleRad(a: Quat4, b: Quat4): number {
  const d = Math.min(1, Math.abs(quatDot(quatNormalize(a), quatNormalize(b))));
  return 2 * Math.acos(d);
}

/** Shortest-arc spherical linear interpolation between unit quaternions. */
export function quatSlerp(a: Quat4, b: Quat4, t: number): Quat4 {
  const k = Math.max(0, Math.min(1, t));
  const qa = quatNormalize(a);
  let qb = quatNormalize(b);
  let dot = quatDot(qa, qb);
  if (dot < 0) {
    dot = -dot;
    qb = [-qb[0], -qb[1], -qb[2], -qb[3]];
  }
  if (dot > 0.9995) {
    return quatNormalize([
      qa[0] + (qb[0] - qa[0]) * k,
      qa[1] + (qb[1] - qa[1]) * k,
      qa[2] + (qb[2] - qa[2]) * k,
      qa[3] + (qb[3] - qa[3]) * k,
    ]);
  }
  const theta0 = Math.acos(Math.min(1, dot));
  const sinTheta0 = Math.sin(theta0);
  const s0 = Math.sin((1 - k) * theta0) / sinTheta0;
  const s1 = Math.sin(k * theta0) / sinTheta0;
  return quatNormalize([
    qa[0] * s0 + qb[0] * s1,
    qa[1] * s0 + qb[1] * s1,
    qa[2] * s0 + qb[2] * s1,
    qa[3] * s0 + qb[3] * s1,
  ]);
}

export function quatFromAxisAngle(axis: Vec3, angleRad: number): Quat4 {
  if (!Number.isFinite(angleRad) || Math.abs(angleRad) < 1e-8) return [0, 0, 0, 1];
  const n = vec3Normalize(axis);
  const half = angleRad * 0.5;
  const s = Math.sin(half);
  return quatNormalize([n.x * s, n.y * s, n.z * s, Math.cos(half)]);
}

/** Convert 3D Rodrigues axis-angle vector (SMPL-X convention) to unit quaternion [x,y,z,w]. */
export function axisAngleToQuat(rx: number, ry: number, rz: number): Quat4 {
  const theta = Math.hypot(rx, ry, rz);
  if (!Number.isFinite(theta) || theta < 1e-8) return [0, 0, 0, 1];
  const s = Math.sin(theta * 0.5) / theta;
  return quatNormalize([rx * s, ry * s, rz * s, Math.cos(theta * 0.5)]);
}

/** Shortest-arc rotation taking unit vector `from` to unit vector `to`. */
export function quatFromUnitVectors(from: Vec3, to: Vec3): Quat4 {
  const u = vec3Normalize(from);
  const v = vec3Normalize(to);
  const dot = vec3Dot(u, v);
  if (dot >= 0.999999) return [0, 0, 0, 1];
  if (dot <= -0.999999) {
    // 180-degree rotation around any orthogonal axis
    let ortho = vec3Cross({ x: 1, y: 0, z: 0 }, u);
    if (vec3Len(ortho) < 1e-4) ortho = vec3Cross({ x: 0, y: 1, z: 0 }, u);
    return quatFromAxisAngle(ortho, Math.PI);
  }
  const c = vec3Cross(u, v);
  return quatNormalize([c.x, c.y, c.z, 1 + dot]);
}

/**
 * Construct right-handed rotation quaternion from orthonormal column basis (right=X, up=Y, forward=Z).
 */
export function quatFromBasis(right: Vec3, up: Vec3, forward: Vec3): Quat4 {
  const m00 = right.x;
  const m01 = up.x;
  const m02 = forward.x;
  const m10 = right.y;
  const m11 = up.y;
  const m12 = forward.y;
  const m20 = right.z;
  const m21 = up.z;
  const m22 = forward.z;

  const trace = m00 + m11 + m22;
  let x = 0;
  let y = 0;
  let z = 0;
  let w = 1;
  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1.0);
    w = 0.25 / s;
    x = (m21 - m12) * s;
    y = (m02 - m20) * s;
    z = (m10 - m01) * s;
  } else if (m00 > m11 && m00 > m22) {
    const s = 2.0 * Math.sqrt(Math.max(1e-8, 1.0 + m00 - m11 - m22));
    w = (m21 - m12) / s;
    x = 0.25 * s;
    y = (m01 + m10) / s;
    z = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = 2.0 * Math.sqrt(Math.max(1e-8, 1.0 + m11 - m00 - m22));
    w = (m02 - m20) / s;
    x = (m01 + m10) / s;
    y = 0.25 * s;
    z = (m12 + m21) / s;
  } else {
    const s = 2.0 * Math.sqrt(Math.max(1e-8, 1.0 + m22 - m00 - m11));
    w = (m10 - m01) / s;
    x = (m02 + m20) / s;
    y = (m12 + m21) / s;
    z = 0.25 * s;
  }
  return quatNormalize([x, y, z, w]);
}

/** Intrinsic YXZ / XYZ Euler (radians) helper for facial head rotation & finger curls. */
export function quatFromEulerXYZ(rx: number, ry: number, rz: number): Quat4 {
  const cx = Math.cos(rx * 0.5);
  const sx = Math.sin(rx * 0.5);
  const cy = Math.cos(ry * 0.5);
  const sy = Math.sin(ry * 0.5);
  const cz = Math.cos(rz * 0.5);
  const sz = Math.sin(rz * 0.5);
  return quatNormalize([
    sx * cy * cz + cx * sy * sz,
    cx * sy * cz - sx * cy * sz,
    cx * cy * sz + sx * sy * cz,
    cx * cy * cz - sx * sy * sz,
  ]);
}

/** Rotate a 3D vector by a unit quaternion using standard Hamilton sandwich product q*v*q^-1. */
export function rotateVecByQuat(v: Vec3, q: Quat4): Vec3 {
  const [qx, qy, qz, qw] = quatNormalize(q);
  const tx = 2 * (qy * v.z - qz * v.y);
  const ty = 2 * (qz * v.x - qx * v.z);
  const tz = 2 * (qx * v.y - qy * v.x);
  return {
    x: v.x + qw * tx + (qy * tz - qz * ty),
    y: v.y + qw * ty + (qz * tx - qx * tz),
    z: v.z + qw * tz + (qx * ty - qy * tx),
  };
}

/** Swing-twist decomposition of rotation `q` around unit `twistAxis` (`q = swing * twist`). */
export function quatSwingTwist(q: Quat4, twistAxis: Vec3): { swing: Quat4; twist: Quat4 } {
  const qn = quatNormalize(q);
  const ax = vec3Normalize(twistAxis);
  const proj = qn[0] * ax.x + qn[1] * ax.y + qn[2] * ax.z;
  const twist = quatNormalize([ax.x * proj, ax.y * proj, ax.z * proj, qn[3]]);
  const swing = quatMul(qn, quatConjugate(twist));
  return { swing, twist };
}

// ---------------------------------------------------------------------------
// Exact Handedness & Mirror Conversions (Unity/VMC LH <-> Three.js RH)
// ---------------------------------------------------------------------------
// Reflection matrix across Z plane M_z = diag(1, 1, -1):
//   rotate(M_z * v, lhQuatToRh(q)) === M_z * rotate(v, q)
// Involution: lhQuatToRh(lhQuatToRh(q)) === q (up to sign).

export function lhPosToRh(v: Vec3): Vec3 {
  return { x: v.x, y: v.y, z: -v.z };
}

export function rhPosToLh(v: Vec3): Vec3 {
  return { x: v.x, y: v.y, z: -v.z };
}

export function lhQuatToRh(q: Quat4): Quat4 {
  return quatNormalize([-q[0], -q[1], q[2], q[3]]);
}

export function rhQuatToLh(q: Quat4): Quat4 {
  return quatNormalize([-q[0], -q[1], q[2], q[3]]);
}

// Mirror reflection across X plane M_x = diag(-1, 1, 1) inside Right-Handed Three.js:
//   rotate(M_x * v, mirrorQuatX(q)) === M_x * rotate(v, q)

export function mirrorPosX(v: Vec3): Vec3 {
  return { x: -v.x, y: v.y, z: v.z };
}

export function mirrorQuatX(q: Quat4): Quat4 {
  return quatNormalize([q[0], -q[1], -q[2], q[3]]);
}

// ---------------------------------------------------------------------------
// Adaptive Low-Latency 3D Position & Quaternion One-Euro Filters
// ---------------------------------------------------------------------------

function smoothingAlpha(cutoffHz: number, dtSec: number): number {
  const tau = 1 / (2 * Math.PI * Math.max(0.05, cutoffHz));
  return 1 / (1 + tau / Math.max(1e-4, dtSec));
}

export class OneEuroFilter3D {
  private prev: Vec3 | null = null;
  private vel: Vec3 = { x: 0, y: 0, z: 0 };
  private lastTsMs: number | null = null;

  constructor(
    private minCutoffHz = 2.4,
    private beta = 0.04,
    private dCutoffHz = 1.5,
  ) {}

  reset(): void {
    this.prev = null;
    this.vel = { x: 0, y: 0, z: 0 };
    this.lastTsMs = null;
  }

  filter(raw: Vec3, timestampMs: number, leadMs = 0): Vec3 {
    if (this.prev === null || this.lastTsMs === null) {
      this.prev = { ...raw };
      this.vel = { x: 0, y: 0, z: 0 };
      this.lastTsMs = timestampMs;
      return { ...raw };
    }
    const dtSec = Math.max(0.004, Math.min(0.15, (timestampMs - this.lastTsMs) / 1000));
    this.lastTsMs = timestampMs;

    const dx = (raw.x - this.prev.x) / dtSec;
    const dy = (raw.y - this.prev.y) / dtSec;
    const dz = (raw.z - this.prev.z) / dtSec;
    const aD = smoothingAlpha(this.dCutoffHz, dtSec);
    this.vel = {
      x: this.vel.x + aD * (dx - this.vel.x),
      y: this.vel.y + aD * (dy - this.vel.y),
      z: this.vel.z + aD * (dz - this.vel.z),
    };

    const speed = vec3Len(this.vel);
    const cutoff = this.minCutoffHz + this.beta * speed * 10;
    const a = smoothingAlpha(cutoff, dtSec);
    const next: Vec3 = {
      x: this.prev.x + a * (raw.x - this.prev.x),
      y: this.prev.y + a * (raw.y - this.prev.y),
      z: this.prev.z + a * (raw.z - this.prev.z),
    };
    this.prev = next;

    if (leadMs > 0) {
      // Velocity-damped predictive lead to cancel projector latency without jitter overshoot
      const damp = Math.min(1, speed / 0.35);
      const leadSec = Math.min(0.035, leadMs / 1000) * damp;
      return {
        x: next.x + Math.max(-0.12, Math.min(0.12, this.vel.x * leadSec)),
        y: next.y + Math.max(-0.12, Math.min(0.12, this.vel.y * leadSec)),
        z: next.z + Math.max(-0.12, Math.min(0.12, this.vel.z * leadSec)),
      };
    }
    return { ...next };
  }
}

export class QuaternionOneEuroFilter {
  private prev: Quat4 | null = null;
  private angVel = 0;
  private lastTsMs: number | null = null;

  constructor(
    private minCutoffHz = 2.8,
    private beta = 0.08,
    private dCutoffHz = 2.0,
  ) {}

  reset(): void {
    this.prev = null;
    this.angVel = 0;
    this.lastTsMs = null;
  }

  filter(raw: Quat4, timestampMs: number): Quat4 {
    const q = quatNormalize(raw);
    if (this.prev === null || this.lastTsMs === null) {
      this.prev = q;
      this.angVel = 0;
      this.lastTsMs = timestampMs;
      return q;
    }
    const dtSec = Math.max(0.004, Math.min(0.15, (timestampMs - this.lastTsMs) / 1000));
    this.lastTsMs = timestampMs;

    const angle = quatAngleRad(this.prev, q);
    const instVel = angle / dtSec;
    const aD = smoothingAlpha(this.dCutoffHz, dtSec);
    this.angVel = this.angVel + aD * (instVel - this.angVel);

    const cutoff = this.minCutoffHz + this.beta * this.angVel;
    const alpha = smoothingAlpha(cutoff, dtSec);
    const next = quatSlerp(this.prev, q, alpha);
    this.prev = next;
    return next;
  }
}

// ---------------------------------------------------------------------------
// Analytical Law-of-Cosines Two-Bone IK Solver (Knees & Elbows)
// ---------------------------------------------------------------------------

export interface TwoBoneIkResult {
  mid: Vec3;
  end: Vec3;
  clamped: boolean;
}

/**
 * Exact analytical 2-bone IK solver placing `end` at `target` (clamped smoothly to
 * `maxReachRatio * (upperLen + lowerLen)` to prevent hyperextension pop) while bending
 * `mid` toward `poleDir` (e.g., forward for knees, backward for elbows).
 */
export function solveTwoBoneIK(
  root: Vec3,
  mid: Vec3,
  end: Vec3,
  target: Vec3,
  poleDir: Vec3,
  maxReachRatio = 0.992,
): TwoBoneIkResult {
  const upperLen = Math.max(0.05, vec3Dist(root, mid));
  const lowerLen = Math.max(0.05, vec3Dist(mid, end));
  const toTarget = vec3Sub(target, root);
  const rawDist = vec3Len(toTarget);

  const minReach = Math.abs(upperLen - lowerLen) + 0.02;
  const maxReach = (upperLen + lowerLen) * Math.max(0.85, Math.min(0.999, maxReachRatio));
  const clampedDist = Math.max(minReach, Math.min(maxReach, rawDist));
  const clamped = rawDist > maxReach || rawDist < minReach;

  const dir = vec3Normalize(toTarget, vec3Normalize(vec3Sub(end, root), { x: 0, y: -1, z: 0 }));
  const solvedEnd = vec3Add(root, vec3Scale(dir, clampedDist));

  // Law of cosines for angle at root between dir and upper bone
  const cosAngle = Math.max(
    -1,
    Math.min(1, (upperLen * upperLen + clampedDist * clampedDist - lowerLen * lowerLen) / (2 * upperLen * clampedDist)),
  );
  const sinAngle = Math.sqrt(Math.max(0, 1 - cosAngle * cosAngle));

  // Bend plane perpendicular to `dir`, oriented along `poleDir`
  let bendAxis = vec3ProjectOnPlane(poleDir, dir);
  if (vec3Len(bendAxis) < 1e-4) {
    bendAxis = vec3ProjectOnPlane(vec3Sub(mid, root), dir);
  }
  if (vec3Len(bendAxis) < 1e-4) {
    bendAxis = vec3Cross(dir, { x: 1, y: 0, z: 0 });
    if (vec3Len(bendAxis) < 1e-4) bendAxis = vec3Cross(dir, { x: 0, y: 0, z: 1 });
  }
  const bendNorm = vec3Normalize(bendAxis);

  const solvedMid = vec3Add(
    root,
    vec3Add(vec3Scale(dir, upperLen * cosAngle), vec3Scale(bendNorm, upperLen * sinAngle)),
  );

  return { mid: solvedMid, end: solvedEnd, clamped };
}
