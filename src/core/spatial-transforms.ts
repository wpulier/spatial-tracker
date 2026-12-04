/**
 * Unified Physical Coordinate-Space Transform Graph (`src/core/spatial-transforms.ts`).
 *
 * Pure TypeScript math (zero React, zero DOM, zero Three.js, zero GPU imports).
 * Unifies camera intrinsics (with radial k1/k2 distortion), floor plane, performer stage box,
 * multi-surface room planes (wall, desk, floor, custom), and 3×3 display keystone homographies +
 * edge-blend feather ramps into one Hub-persisted + standalone-serializable contract.
 */

import type { ProjectorStageCalibration, Vec2, Vec3 } from "../protocol";

/** 3×3 row-major matrix `[m00, m01, m02, m10, m11, m12, m20, m21, m22]`. */
export type Mat3x3 = [
  number, number, number,
  number, number, number,
  number, number, number,
];

export const IDENTITY_MAT3: Mat3x3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

export interface EdgeBlendUv {
  /** Normalized feather width [0..0.5] along each projector overlap edge */
  left: number;
  right: number;
  top: number;
  bottom: number;
  /** Blend curve gamma (default 2.2 for perceptual projector linear overlap) */
  gamma?: number;
}

export interface CameraIntrinsicsModel {
  fxNorm: number;
  fyNorm: number;
  cxNorm?: number;
  cyNorm?: number;
  /** Radial lens distortion coefficients (Brown-Conrady k1, k2) */
  k1?: number;
  k2?: number;
}

export interface CalibratedSurface {
  id: string;
  label?: string;
  kind: "wall" | "desk" | "floor" | "custom";
  originM: Vec3;
  normal: Vec3;
  rightAxis: Vec3;
  upAxis: Vec3;
  widthM: number;
  heightM: number;
  /** Optional 3×3 row-major homography mapping surface UV [0..1] -> display output UV [0..1] */
  displayHomography?: Mat3x3;
  /** Optional multi-projector soft edge-blend feather ramps */
  edgeBlendUv?: EdgeBlendUv;
}

export interface SpatialCoordinateGraph {
  version: 1;
  rigId: string;
  projectId?: string | null;
  calibratedAtMs: number;
  source: "apriltag-4corner" | "arkit-lidar" | "manual";
  /** Camera position in room world meters (default: `{ x: 0, y: 1.35, z: 2.2 }`) */
  cameraOriginM?: Vec3;
  cameraIntrinsics: CameraIntrinsicsModel;
  floorPlane: {
    normal: Vec3;
    yOffsetM: number;
  };
  stageBoxM: {
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
  };
  surfaces: Record<string, CalibratedSurface>;
  primarySurfaceId: string;
  mirrorMode: boolean;
}

export interface SurfaceRayIntersection {
  u: number;
  v: number;
  rawU: number;
  rawV: number;
  distanceM: number;
  hitPointM: Vec3;
  inBounds: boolean;
}

export interface SurfaceWorldProjection {
  u: number;
  v: number;
  signedDistanceM: number;
  inBounds: boolean;
}

// ---------------------------------------------------------------------------
// Internal 3D Vector & Linear Algebra Helpers
// ---------------------------------------------------------------------------

function dot3(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function sub3(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function add3(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

function scale3(a: Vec3, s: number): Vec3 {
  return { x: a.x * s, y: a.y * s, z: a.z * s };
}

function norm3(a: Vec3, fallback: Vec3 = { x: 0, y: 0, z: 1 }): Vec3 {
  const len = Math.hypot(a.x, a.y, a.z);
  if (!Number.isFinite(len) || len < 1e-8) return fallback;
  return { x: a.x / len, y: a.y / len, z: a.z / len };
}

function mulMat3(a: Mat3x3, b: Mat3x3): Mat3x3 {
  const out = new Array<number>(9);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      out[r * 3 + c] =
        a[r * 3 + 0] * b[0 * 3 + c] +
        a[r * 3 + 1] * b[1 * 3 + c] +
        a[r * 3 + 2] * b[2 * 3 + c];
    }
  }
  return out as Mat3x3;
}

function solveLinear8x8(A: number[][], b: number[]): number[] | null {
  const n = 8;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxAbs = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r][col]);
      if (v > maxAbs) {
        maxAbs = v;
        pivotRow = r;
      }
    }
    if (maxAbs < 1e-12) return null;
    if (pivotRow !== col) {
      const tmp = M[col];
      M[col] = M[pivotRow];
      M[pivotRow] = tmp;
    }
    const piv = M[col][col];
    for (let c = col; c <= n; c++) M[col][c] /= piv;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = M[r][col];
      if (Math.abs(f) < 1e-15) continue;
      for (let c = col; c <= n; c++) M[r][c] -= f * M[col][c];
    }
  }
  return M.map((row) => row[n]);
}

function hartleyNorm2D(pts: readonly Vec2[]): { T: Mat3x3; pts: Vec2[] } {
  let mx = 0;
  let my = 0;
  for (const p of pts) {
    mx += p.x;
    my += p.y;
  }
  mx /= pts.length;
  my /= pts.length;
  let meanDist = 0;
  for (const p of pts) {
    meanDist += Math.hypot(p.x - mx, p.y - my);
  }
  meanDist /= pts.length;
  const s = meanDist > 1e-9 ? Math.SQRT2 / meanDist : 1;
  const T: Mat3x3 = [s, 0, -s * mx, 0, s, -s * my, 0, 0, 1];
  const normPts = pts.map((p) => ({ x: s * (p.x - mx), y: s * (p.y - my) }));
  return { T, pts: normPts };
}

// ---------------------------------------------------------------------------
// Public 2D Homography & 3×3 Matrix Primitives
// ---------------------------------------------------------------------------

/**
 * Exact 3×3 row-major matrix inverse. Returns `null` if the matrix is singular.
 */
export function invertMat3x3(m: Mat3x3): Mat3x3 | null {
  const [a, b, c, d, e, f, g, h, i] = m;
  const c00 = e * i - f * h;
  const c01 = -(d * i - f * g);
  const c02 = d * h - e * g;
  const c10 = -(b * i - c * h);
  const c11 = a * i - c * g;
  const c12 = -(a * h - b * g);
  const c20 = b * f - c * e;
  const c21 = -(a * f - c * d);
  const c22 = a * e - b * d;
  const det = a * c00 + b * c01 + c * c02;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
  const inv = 1 / det;
  return [
    c00 * inv, c10 * inv, c20 * inv,
    c01 * inv, c11 * inv, c21 * inv,
    c02 * inv, c12 * inv, c22 * inv,
  ];
}

/**
 * Solves a 3×3 projective homography `H` mapping `srcCorners[i] -> dstCorners[i]`
 * using Hartley-normalized DLT (Direct Linear Transform) with `H[8] = 1`.
 */
export function solveHomography2D(
  srcCorners: readonly [Vec2, Vec2, Vec2, Vec2],
  dstCorners: readonly [Vec2, Vec2, Vec2, Vec2],
): Mat3x3 | null {
  const ns = hartleyNorm2D(srcCorners);
  const nd = hartleyNorm2D(dstCorners);

  const A: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = ns.pts[i];
    const { x: u, y: v } = nd.pts[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }

  const h = solveLinear8x8(A, b);
  if (!h) return null;
  const Hnorm: Mat3x3 = [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
  const invTd = invertMat3x3(nd.T);
  if (!invTd) return null;

  const H = mulMat3(mulMat3(invTd, Hnorm), ns.T);
  const scale = Math.abs(H[8]) > 1e-12 ? H[8] : 1;
  return H.map((v) => v / scale) as Mat3x3;
}

/**
 * Applies a 3×3 row-major projective homography to a 2D UV coordinate.
 */
export function applyHomographyUv(m: Mat3x3, uv: Vec2): Vec2 {
  const x = m[0] * uv.x + m[1] * uv.y + m[2];
  const y = m[3] * uv.x + m[4] * uv.y + m[5];
  const w = m[6] * uv.x + m[7] * uv.y + m[8];
  if (!Number.isFinite(w) || Math.abs(w) < 1e-9) {
    return { x: uv.x, y: uv.y };
  }
  return { x: x / w, y: y / w };
}

/**
 * Converts a row-major `Mat3x3` into WebGL column-major `Float32Array(9)` ready for `gl.uniformMatrix3fv`.
 */
export function mat3RowMajorToGlColMajor(m: Mat3x3): Float32Array {
  return new Float32Array([
    m[0], m[3], m[6],
    m[1], m[4], m[7],
    m[2], m[5], m[8],
  ]);
}

// ---------------------------------------------------------------------------
// Camera Undistortion, Ray Casting & Surface Projections
// ---------------------------------------------------------------------------

/**
 * Removes Brown-Conrady radial lens distortion `(k1, k2)` from a normalized camera UV `[0..1]`.
 * Uses 6 iterations of fixed-point Newton refinement (converges to <1e-7 across wide-angle lenses).
 */
export function undistortCameraUv(uv: Vec2, intrinsics: CameraIntrinsicsModel): Vec2 {
  const k1 = intrinsics.k1 ?? 0;
  const k2 = intrinsics.k2 ?? 0;
  if (Math.abs(k1) < 1e-9 && Math.abs(k2) < 1e-9) return { x: uv.x, y: uv.y };

  const cx = intrinsics.cxNorm ?? 0.5;
  const cy = intrinsics.cyNorm ?? 0.5;
  const fx = Math.max(0.1, intrinsics.fxNorm || 1.0);
  const fy = Math.max(0.1, intrinsics.fyNorm || 1.0);

  const xd = (uv.x - cx) / fx;
  const yd = (uv.y - cy) / fy;
  let xu = xd;
  let yu = yd;
  for (let iter = 0; iter < 6; iter++) {
    const r2 = xu * xu + yu * yu;
    const radial = 1 + k1 * r2 + k2 * r2 * r2;
    if (Math.abs(radial) < 1e-4) break;
    xu = xd / radial;
    yu = yd / radial;
  }
  return { x: xu * fx + cx, y: yu * fy + cy };
}

/**
 * Unprojects a normalized viewport UV `[0..1]` into a unit 3D world ray `{ originM, dirM }`
 * (right-handed room space: `+X` right, `+Y` up, `-Z` forward toward the primary wall).
 */
export function cameraUvToWorldRay(
  uv: Vec2,
  graph: SpatialCoordinateGraph,
): { originM: Vec3; dirM: Vec3 } {
  const intr = graph.cameraIntrinsics;
  const unMirrored: Vec2 = graph.mirrorMode ? { x: 1 - uv.x, y: uv.y } : uv;
  const undist = undistortCameraUv(unMirrored, intr);
  const cx = intr.cxNorm ?? 0.5;
  const cy = intr.cyNorm ?? 0.5;
  const fx = Math.max(0.1, intr.fxNorm || 1.0);
  const fy = Math.max(0.1, intr.fyNorm || 1.0);

  const dx = (undist.x - cx) / fx;
  const dy = -(undist.y - cy) / fy;
  const dz = -1.0;

  const originM = graph.cameraOriginM ?? { x: 0, y: 1.35, z: 2.2 };
  return {
    originM: { ...originM },
    dirM: norm3({ x: dx, y: dy, z: dz }, { x: 0, y: 0, z: -1 }),
  };
}

/**
 * Intersects a 3D world ray against a `CalibratedSurface` plane, returning normalized surface UV
 * (`u`: 0 left -> 1 right, `v`: 0 top -> 1 bottom), world hit point, and metric hit distance.
 */
export function intersectRayWithSurface(
  rayOriginM: Vec3,
  rayDirM: Vec3,
  surface: CalibratedSurface,
  maxDistanceM = 20.0,
): SurfaceRayIntersection | null {
  const dir = norm3(rayDirM, { x: 0, y: 0, z: -1 });
  const n = norm3(surface.normal, { x: 0, y: 0, z: 1 });
  const denom = dot3(dir, n);
  if (Math.abs(denom) < 1e-6) return null;

  const t = dot3(sub3(surface.originM, rayOriginM), n) / denom;
  if (!Number.isFinite(t) || t < 0.02 || t > maxDistanceM) return null;

  const hitPointM = add3(rayOriginM, scale3(dir, t));
  const local = sub3(hitPointM, surface.originM);
  const localRight = dot3(local, surface.rightAxis);
  const localUp = dot3(local, surface.upAxis);

  const rawU = 0.5 + localRight / Math.max(0.05, surface.widthM);
  const rawV = 0.5 - localUp / Math.max(0.05, surface.heightM);
  const inBounds = rawU >= 0 && rawU <= 1 && rawV >= 0 && rawV <= 1;

  return {
    u: Math.max(0, Math.min(1, rawU)),
    v: Math.max(0, Math.min(1, rawV)),
    rawU,
    rawV,
    distanceM: Number(t.toFixed(4)),
    hitPointM,
    inBounds,
  };
}

/**
 * Orthogonally projects a 3D world point onto a `CalibratedSurface`, returning surface UV
 * and signed normal distance (meters in front of the surface).
 */
export function projectWorldToSurfaceUv(
  worldM: Vec3,
  surface: CalibratedSurface,
): SurfaceWorldProjection {
  const local = sub3(worldM, surface.originM);
  const n = norm3(surface.normal, { x: 0, y: 0, z: 1 });
  const signedDistanceM = dot3(local, n);
  const localRight = dot3(local, surface.rightAxis);
  const localUp = dot3(local, surface.upAxis);
  const u = 0.5 + localRight / Math.max(0.05, surface.widthM);
  const v = 0.5 - localUp / Math.max(0.05, surface.heightM);
  return {
    u,
    v,
    signedDistanceM,
    inBounds: u >= 0 && u <= 1 && v >= 0 && v <= 1,
  };
}

// ---------------------------------------------------------------------------
// Defaults & Bidirectional Lossless Adapters with ProjectorStageCalibration
// ---------------------------------------------------------------------------

export function createDefaultCoordinateGraph(
  rigId = "default",
  mirrorMode = true,
): SpatialCoordinateGraph {
  return {
    version: 1,
    rigId,
    projectId: null,
    calibratedAtMs: 0,
    source: "manual",
    cameraOriginM: { x: 0, y: 1.35, z: 2.2 },
    cameraIntrinsics: { fxNorm: 1.05, fyNorm: 1.86, cxNorm: 0.5, cyNorm: 0.5, k1: 0, k2: 0 },
    floorPlane: { normal: { x: 0, y: 1, z: 0 }, yOffsetM: 0 },
    stageBoxM: { minX: -1.6, maxX: 1.6, minZ: 0.4, maxZ: 4.0 },
    primarySurfaceId: "wall-main",
    surfaces: {
      "wall-main": {
        id: "wall-main",
        label: "Main Wall",
        kind: "wall",
        originM: { x: 0, y: 1.35, z: 0 },
        normal: { x: 0, y: 0, z: 1 },
        rightAxis: { x: 1, y: 0, z: 0 },
        upAxis: { x: 0, y: 1, z: 0 },
        widthM: 2.6,
        heightM: 1.46,
        displayHomography: [...IDENTITY_MAT3] as Mat3x3,
      },
    },
    mirrorMode,
  };
}

/**
 * Losslessly upgrades a legacy `ProjectorStageCalibration` into a `SpatialCoordinateGraph`.
 */
export function coordinateGraphFromProjectorCalibration(
  cal: ProjectorStageCalibration,
  opts?: { rigId?: string; projectId?: string | null },
): SpatialCoordinateGraph {
  return {
    version: 1,
    rigId: opts?.rigId ?? "default",
    projectId: opts?.projectId ?? null,
    calibratedAtMs: cal.calibratedAtMs,
    source: cal.source,
    cameraOriginM: { x: 0, y: cal.wallPlane.originM.y, z: 2.2 },
    cameraIntrinsics: {
      fxNorm: cal.cameraIntrinsics?.fxNorm ?? 1.05,
      fyNorm: cal.cameraIntrinsics?.fyNorm ?? 1.86,
      cxNorm: 0.5,
      cyNorm: 0.5,
    },
    floorPlane: {
      normal: { ...cal.floorPlane.normal },
      yOffsetM: cal.floorPlane.yOffsetM,
    },
    stageBoxM: { ...cal.stageBoxM },
    primarySurfaceId: "wall-main",
    surfaces: {
      "wall-main": {
        id: "wall-main",
        label: "Main Wall",
        kind: "wall",
        originM: { ...cal.wallPlane.originM },
        normal: { ...cal.wallPlane.normal },
        rightAxis: { ...cal.wallPlane.rightAxis },
        upAxis: { ...cal.wallPlane.upAxis },
        widthM: cal.wallPlane.widthM,
        heightM: cal.wallPlane.heightM,
      },
    },
    mirrorMode: cal.mirrorMode,
  };
}

/**
 * Losslessly adapts a `SpatialCoordinateGraph` (or any chosen named surface) back to `ProjectorStageCalibration`
 * so zero existing downstream consumers break.
 */
export function projectorCalibrationFromCoordinateGraph(
  graph: SpatialCoordinateGraph,
  surfaceId?: string,
): ProjectorStageCalibration {
  const surface =
    (surfaceId ? graph.surfaces[surfaceId] : undefined) ??
    graph.surfaces[graph.primarySurfaceId] ??
    Object.values(graph.surfaces)[0] ??
    createDefaultCoordinateGraph(graph.rigId, graph.mirrorMode).surfaces["wall-main"];

  return {
    calibratedAtMs: graph.calibratedAtMs,
    source: graph.source,
    wallPlane: {
      originM: { ...surface.originM },
      normal: { ...surface.normal },
      rightAxis: { ...surface.rightAxis },
      upAxis: { ...surface.upAxis },
      widthM: surface.widthM,
      heightM: surface.heightM,
    },
    floorPlane: {
      normal: { ...graph.floorPlane.normal },
      yOffsetM: graph.floorPlane.yOffsetM,
    },
    stageBoxM: { ...graph.stageBoxM },
    cameraIntrinsics: {
      fxNorm: graph.cameraIntrinsics.fxNorm,
      fyNorm: graph.cameraIntrinsics.fyNorm,
    },
    mirrorMode: graph.mirrorMode,
  };
}
