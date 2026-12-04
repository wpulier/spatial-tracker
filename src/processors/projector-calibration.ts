import type { ProjectorStageCalibration, SpatialFiducial, Vec2, Vec3 } from "../protocol";
import {
  vec3Add,
  vec3Cross,
  vec3Dist,
  vec3Dot,
  vec3Normalize,
  vec3Scale,
  vec3Sub,
} from "./kinematics-3d";

/**
 * Sensible default living-room / studio projector stage calibration:
 * - Projector wall is a 2.6m x 1.46m (16:9) plane at Z = 0, centered at Y = 1.35m, facing +Z.
 * - Physical floor is Y = 0 with normal (0, 1, 0).
 * - Active performer stage box extends 0.4m .. 4.0m in front of the wall, ±1.6m wide.
 */
export function createDefaultProjectorCalibration(mirrorMode = true): ProjectorStageCalibration {
  return {
    calibratedAtMs: 0,
    source: "manual",
    wallPlane: {
      originM: { x: 0, y: 1.35, z: 0 },
      normal: { x: 0, y: 0, z: 1 },
      rightAxis: { x: 1, y: 0, z: 0 },
      upAxis: { x: 0, y: 1, z: 0 },
      widthM: 2.6,
      heightM: 1.46,
    },
    floorPlane: {
      normal: { x: 0, y: 1, z: 0 },
      yOffsetM: 0,
    },
    stageBoxM: {
      minX: -1.6,
      maxX: 1.6,
      minZ: 0.4,
      maxZ: 4.0,
    },
    cameraIntrinsics: { fxNorm: 1.05, fyNorm: 1.86 },
    mirrorMode,
  };
}

export interface ProjectorCalibrationSolveOptions {
  /** Tag IDs ordered [topLeft, topRight, bottomRight, bottomLeft]. Defaults to [0, 1, 2, 3]. */
  cornerTagIds?: [number, number, number, number];
  /** Known or assumed physical projector image width (meters) when 3D PnP is absent */
  fallbackWidthM?: number;
  /** Physical distance from bottom of projected wall image to the floor (meters) */
  wallBottomToFloorM?: number;
  /** Stage depth in front of projector wall (meters) */
  stageDepthM?: number;
  /** Mirror mode preference */
  mirrorMode?: boolean;
  /** Timestamp override for deterministic testing */
  nowMs?: number;
}

export interface ProjectorCalibrationSolveResult {
  ok: boolean;
  calibration: ProjectorStageCalibration | null;
  matchedTagIds: number[];
  usedMetricPnP: boolean;
  reason?: string;
}

function orderFourTagsByScreenPosition(tags: readonly SpatialFiducial[]): [SpatialFiducial, SpatialFiducial, SpatialFiducial, SpatialFiducial] {
  const byY = [...tags].sort((a, b) => a.center.y - b.center.y);
  const topPair = byY.slice(0, 2).sort((a, b) => a.center.x - b.center.x);
  const botPair = byY.slice(2, 4).sort((a, b) => a.center.x - b.center.x);
  return [topPair[0], topPair[1], botPair[1], botPair[0]];
}

/**
 * Solves a 3D orthonormal projector wall plane, gravity floor plane, and 3D stage-box
 * from 4 projected corner AprilTags (IDs 0=TL, 1=TR, 2=BR, 3=BL by default).
 * Works with either full metric 6DoF tag poses (`pose6DoF.positionM`) or 2D viewport corners.
 */
export function solveProjectorCalibrationFromTags(
  fiducials: readonly SpatialFiducial[],
  opts: ProjectorCalibrationSolveOptions = {},
): ProjectorCalibrationSolveResult {
  const cornerIds = opts.cornerTagIds ?? [0, 1, 2, 3];
  const fallbackWidthM = opts.fallbackWidthM ?? 2.4;
  const wallBottomToFloorM = opts.wallBottomToFloorM ?? 0.65;
  const stageDepthM = opts.stageDepthM ?? 3.6;
  const mirrorMode = opts.mirrorMode ?? true;
  const nowMs = opts.nowMs ?? Date.now();

  if (fiducials.length < 4) {
    return {
      ok: false,
      calibration: null,
      matchedTagIds: fiducials.map((f) => f.id),
      usedMetricPnP: false,
      reason: `Need 4 corner AprilTags (found ${fiducials.length}).`,
    };
  }

  const byId = new Map<number, SpatialFiducial>();
  for (const f of fiducials) {
    byId.set(f.id, f);
  }

  let ordered: [SpatialFiducial, SpatialFiducial, SpatialFiducial, SpatialFiducial];
  if (cornerIds.every((id) => byId.has(id))) {
    ordered = [
      byId.get(cornerIds[0])!,
      byId.get(cornerIds[1])!,
      byId.get(cornerIds[2])!,
      byId.get(cornerIds[3])!,
    ];
  } else {
    ordered = orderFourTagsByScreenPosition(fiducials.slice(0, 4));
  }

  const [tl, tr, br, bl] = ordered;
  const hasMetric = ordered.every((t) => Boolean(t.pose6DoF?.positionM));

  let pTL: Vec3;
  let pTR: Vec3;
  let pBR: Vec3;
  let pBL: Vec3;

  if (hasMetric) {
    pTL = tl.pose6DoF!.positionM;
    pTR = tr.pose6DoF!.positionM;
    pBR = br.pose6DoF!.positionM;
    pBL = bl.pose6DoF!.positionM;
  } else {
    // 2D monocular fallback assuming horizontal wall of known physical width at estimated depth
    const pxWidth = Math.max(0.1, Math.hypot(tr.center.x - tl.center.x, tr.center.y - tl.center.y));
    const pxHeight = Math.max(0.08, Math.hypot(bl.center.x - tl.center.x, bl.center.y - tl.center.y));
    const widthM = fallbackWidthM;
    const heightM = Math.max(0.5, widthM * (pxHeight / pxWidth) * (9 / 16));
    const bottomY = wallBottomToFloorM;
    pTL = { x: -widthM * 0.5, y: bottomY + heightM, z: 0 };
    pTR = { x: widthM * 0.5, y: bottomY + heightM, z: 0 };
    pBR = { x: widthM * 0.5, y: bottomY, z: 0 };
    pBL = { x: -widthM * 0.5, y: bottomY, z: 0 };
  }

  const topSpan = vec3Sub(pTR, pTL);
  const botSpan = vec3Sub(pBR, pBL);
  const leftSpan = vec3Sub(pTL, pBL);
  const rightSpan = vec3Sub(pTR, pBR);

  const widthM = Math.max(0.5, (vec3Dist(pTL, pTR) + vec3Dist(pBL, pBR)) * 0.5);
  const heightM = Math.max(0.35, (vec3Dist(pTL, pBL) + vec3Dist(pTR, pBR)) * 0.5);

  const rightAxis = vec3Normalize(vec3Add(topSpan, botSpan), { x: 1, y: 0, z: 0 });
  const rawUp = vec3Normalize(vec3Add(leftSpan, rightSpan), { x: 0, y: 1, z: 0 });
  let normal = vec3Normalize(vec3Cross(rightAxis, rawUp), { x: 0, y: 0, z: 1 });
  // Ensure wall normal faces toward the performer stage (+Z hemisphere when wall sits at Z≈0)
  if (normal.z < 0 && !hasMetric) {
    normal = vec3Scale(normal, -1);
  }
  const upAxis = vec3Normalize(vec3Cross(normal, rightAxis), { x: 0, y: 1, z: 0 });

  const originM: Vec3 = {
    x: (pTL.x + pTR.x + pBR.x + pBL.x) * 0.25,
    y: (pTL.y + pTR.y + pBR.y + pBL.y) * 0.25,
    z: (pTL.z + pTR.z + pBR.z + pBL.z) * 0.25,
  };

  const botCenterY = (pBL.y + pBR.y) * 0.5;
  const floorYOffsetM = hasMetric ? Math.min(0, botCenterY - wallBottomToFloorM) : 0;

  const halfStageW = Math.max(1.2, widthM * 0.65);
  const calibration: ProjectorStageCalibration = {
    calibratedAtMs: nowMs,
    source: "apriltag-4corner",
    wallPlane: {
      originM,
      normal,
      rightAxis,
      upAxis,
      widthM: Number(widthM.toFixed(3)),
      heightM: Number(heightM.toFixed(3)),
    },
    floorPlane: {
      normal: { x: 0, y: 1, z: 0 },
      yOffsetM: Number(floorYOffsetM.toFixed(3)),
    },
    stageBoxM: {
      minX: Number((originM.x - halfStageW).toFixed(2)),
      maxX: Number((originM.x + halfStageW).toFixed(2)),
      minZ: Number((originM.z + 0.35).toFixed(2)),
      maxZ: Number((originM.z + stageDepthM).toFixed(2)),
    },
    mirrorMode,
  };

  return {
    ok: true,
    calibration,
    matchedTagIds: ordered.map((t) => t.id),
    usedMetricPnP: hasMetric,
  };
}

export interface WallRayHit {
  u: number;
  v: number;
  distanceM: number;
  hitPointM: Vec3;
  inBounds: boolean;
}

/**
 * Intersects a 3D pointing ray (e.g. shoulder->wrist or wrist->index ray) against the
 * calibrated projector wall plane, returning normalized projector `(u, v)` in `[0..1]`
 * (`u`: 0 left -> 1 right, `v`: 0 top -> 1 bottom) plus metric hit distance.
 */
export function pointRayToWallUv(
  originM: Vec3,
  rayDirM: Vec3,
  cal: ProjectorStageCalibration,
): WallRayHit | null {
  const dir = vec3Normalize(rayDirM, { x: 0, y: 0, z: -1 });
  const { originM: planeOrigin, normal, rightAxis, upAxis, widthM, heightM } = cal.wallPlane;
  const denom = vec3Dot(dir, normal);
  if (Math.abs(denom) < 1e-5) return null;

  const t = vec3Dot(vec3Sub(planeOrigin, originM), normal) / denom;
  if (!Number.isFinite(t) || t < 0.05 || t > 12.0) return null;

  const hitPointM = vec3Add(originM, vec3Scale(dir, t));
  const local = vec3Sub(hitPointM, planeOrigin);
  const localRight = vec3Dot(local, rightAxis);
  const localUp = vec3Dot(local, upAxis);

  const rawU = 0.5 + localRight / Math.max(0.1, widthM);
  const rawV = 0.5 - localUp / Math.max(0.1, heightM);
  const inBounds = rawU >= -0.05 && rawU <= 1.05 && rawV >= -0.05 && rawV <= 1.05;

  return {
    u: Math.max(0, Math.min(1, rawU)),
    v: Math.max(0, Math.min(1, rawV)),
    distanceM: Number(t.toFixed(3)),
    hitPointM,
    inBounds,
  };
}

export function classifyStageZone3D(
  posM: Vec3,
  cal: ProjectorStageCalibration,
  enteringMarginM = 0.45,
): "inside" | "entering" | "outside" {
  const { minX, maxX, minZ, maxZ } = cal.stageBoxM;
  if (posM.x >= minX && posM.x <= maxX && posM.z >= minZ && posM.z <= maxZ) {
    return "inside";
  }
  if (
    posM.x >= minX - enteringMarginM &&
    posM.x <= maxX + enteringMarginM &&
    posM.z >= minZ - enteringMarginM &&
    posM.z <= maxZ + enteringMarginM
  ) {
    return "entering";
  }
  return "outside";
}

export {
  coordinateGraphFromProjectorCalibration,
  projectorCalibrationFromCoordinateGraph,
} from "../core/spatial-transforms";

/** Generate normalized 0..1 screen positions for the 4 full-screen calibration AprilTags. */
export function getCalibrationCornerLayout(): Array<{ id: number; label: string; norm: Vec2 }> {
  return [
    { id: 0, label: "TL · Tag 0", norm: { x: 0.1, y: 0.12 } },
    { id: 1, label: "TR · Tag 1", norm: { x: 0.9, y: 0.12 } },
    { id: 2, label: "BR · Tag 2", norm: { x: 0.9, y: 0.88 } },
    { id: 3, label: "BL · Tag 3", norm: { x: 0.1, y: 0.88 } },
  ];
}
