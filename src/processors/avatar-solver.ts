import type {
  HumanoidBoneName,
  PoseRigFormat,
  ProjectorStageCalibration,
  Quat4,
  SpatialAvatarFootLock,
  SpatialAvatarPose,
  SpatialFace,
  SpatialHand,
  SpatialLandmark,
  SpatialPose,
  Vec3,
} from "../protocol";
import {
  OneEuroFilter3D,
  QUAT_IDENTITY,
  QuaternionOneEuroFilter,
  axisAngleToQuat,
  mirrorPosX,
  mirrorQuatX,
  quatConjugate,
  quatFromBasis,
  quatFromEulerXYZ,
  quatFromUnitVectors,
  quatMul,
  quatNormalize,
  rotateVecByQuat,
  solveTwoBoneIK,
  vec3Add,
  vec3Cross,
  vec3Dist,
  vec3Lerp,
  vec3Normalize,
  vec3Scale,
  vec3Sub,
} from "./kinematics-3d";
import {
  getPoseRigSchema,
  isLandmarkInViewport,
  isLandmarkVisible,
} from "./pose-rig-schema";
import { classifyStageZone3D, createDefaultProjectorCalibration } from "./projector-calibration";

/**
 * Canonical 55-bone Humanoid / VRM left<->right mirror map.
 * Used when mirrorX=true so anatomical left/right swap cleanly with `mirrorQuatX`.
 */
export const HUMANOID_MIRROR_BONE_MAP: Readonly<Record<HumanoidBoneName, HumanoidBoneName>> = {
  hips: "hips",
  spine: "spine",
  chest: "chest",
  upperChest: "upperChest",
  neck: "neck",
  head: "head",
  leftShoulder: "rightShoulder",
  leftUpperArm: "rightUpperArm",
  leftLowerArm: "rightLowerArm",
  leftHand: "rightHand",
  rightShoulder: "leftShoulder",
  rightUpperArm: "leftUpperArm",
  rightLowerArm: "leftLowerArm",
  rightHand: "leftHand",
  leftUpperLeg: "rightUpperLeg",
  leftLowerLeg: "rightLowerLeg",
  leftFoot: "rightFoot",
  leftToes: "rightToes",
  rightUpperLeg: "leftUpperLeg",
  rightLowerLeg: "leftLowerLeg",
  rightFoot: "leftFoot",
  rightToes: "leftToes",
  leftThumbMetacarpal: "rightThumbMetacarpal",
  leftThumbProximal: "rightThumbProximal",
  leftThumbDistal: "rightThumbDistal",
  leftIndexProximal: "rightIndexProximal",
  leftIndexIntermediate: "rightIndexIntermediate",
  leftIndexDistal: "rightIndexDistal",
  leftMiddleProximal: "rightMiddleProximal",
  leftMiddleIntermediate: "rightMiddleIntermediate",
  leftMiddleDistal: "rightMiddleDistal",
  leftRingProximal: "rightRingProximal",
  leftRingIntermediate: "rightRingIntermediate",
  leftRingDistal: "rightRingDistal",
  leftLittleProximal: "rightLittleProximal",
  leftLittleIntermediate: "rightLittleIntermediate",
  leftLittleDistal: "rightLittleDistal",
  rightThumbMetacarpal: "leftThumbMetacarpal",
  rightThumbProximal: "leftThumbProximal",
  rightThumbDistal: "leftThumbDistal",
  rightIndexProximal: "leftIndexProximal",
  rightIndexIntermediate: "leftIndexIntermediate",
  rightIndexDistal: "leftIndexDistal",
  rightMiddleProximal: "leftMiddleProximal",
  rightMiddleIntermediate: "leftMiddleIntermediate",
  rightMiddleDistal: "leftMiddleDistal",
  rightRingProximal: "leftRingProximal",
  rightRingIntermediate: "leftRingIntermediate",
  rightRingDistal: "leftRingDistal",
  rightLittleProximal: "leftLittleProximal",
  rightLittleIntermediate: "leftLittleIntermediate",
  rightLittleDistal: "leftLittleDistal",
};

/**
 * Mirror an entire canonical bone-quaternion map across the YZ plane (X-mirror)
 * for projector-mirror mode: swaps Left<->Right bone keys AND transforms every
 * quaternion with `mirrorQuatX(q) = [qx, -qy, -qz, qw]`.
 */
export function mirrorBoneQuatMap(
  bones: Partial<Record<HumanoidBoneName, Quat4>>,
): Partial<Record<HumanoidBoneName, Quat4>> {
  const out: Partial<Record<HumanoidBoneName, Quat4>> = {};
  for (const [k, q] of Object.entries(bones) as Array<[HumanoidBoneName, Quat4 | undefined]>) {
    if (!q) continue;
    const swapped = HUMANOID_MIRROR_BONE_MAP[k] ?? k;
    out[swapped] = mirrorQuatX(q);
  }
  return out;
}

/**
 * Rest-pose (T-pose, facing +Z, +Y up, +X viewer-right / anatomical-left) bone directions.
 * Notice VRM 1.0 convention: character faces +Z in world space, so:
 *   character's anatomical LEFT arm extends toward +X (viewer's right)
 *   character's anatomical RIGHT arm extends toward -X (viewer's left)
 */
const REST_DIR: Record<string, Vec3> = {
  spine: { x: 0, y: 1, z: 0 },
  chest: { x: 0, y: 1, z: 0 },
  neck: { x: 0, y: 1, z: 0 },
  head: { x: 0, y: 1, z: 0 },
  leftUpperArm: { x: 1, y: 0, z: 0 },
  leftLowerArm: { x: 1, y: 0, z: 0 },
  rightUpperArm: { x: -1, y: 0, z: 0 },
  rightLowerArm: { x: -1, y: 0, z: 0 },
  leftUpperLeg: { x: 0, y: -1, z: 0 },
  leftLowerLeg: { x: 0, y: -1, z: 0 },
  leftFoot: { x: 0, y: 0, z: 1 },
  rightUpperLeg: { x: 0, y: -1, z: 0 },
  rightLowerLeg: { x: 0, y: -1, z: 0 },
  rightFoot: { x: 0, y: 0, z: 1 },
};

// Exact 17-joint order emitted by services/spatial-tracker/native/apple-vision-worker/main.swift
const APPLE_VISION_17_BONES: readonly HumanoidBoneName[] = [
  "head",
  "neck",
  "leftUpperArm",
  "rightUpperArm",
  "leftLowerArm",
  "rightLowerArm",
  "leftHand",
  "rightHand",
  "leftUpperLeg",
  "rightUpperLeg",
  "hips",
  "spine",
  "chest",
  "leftLowerLeg",
  "rightLowerLeg",
  "leftFoot",
  "rightFoot",
];

// SMPL-X 21 body joints order (indices 0..20 correspond to bodyPoseAxisAngle[0..62])
const SMPLX_21_BONES: readonly HumanoidBoneName[] = [
  "leftUpperLeg",
  "rightUpperLeg",
  "spine",
  "leftLowerLeg",
  "rightLowerLeg",
  "chest",
  "leftFoot",
  "rightFoot",
  "upperChest",
  "leftToes",
  "rightToes",
  "neck",
  "leftShoulder",
  "rightShoulder",
  "head",
  "leftUpperArm",
  "rightUpperArm",
  "leftLowerArm",
  "rightLowerArm",
  "leftHand",
  "rightHand",
];

const CORE_RENDER_JOINTS: readonly HumanoidBoneName[] = [
  "hips",
  "spine",
  "chest",
  "neck",
  "head",
  "leftShoulder",
  "leftUpperArm",
  "leftLowerArm",
  "leftHand",
  "rightShoulder",
  "rightUpperArm",
  "rightLowerArm",
  "rightHand",
  "leftUpperLeg",
  "leftLowerLeg",
  "leftFoot",
  "rightUpperLeg",
  "rightLowerLeg",
  "rightFoot",
];

interface ExtractedJoints {
  hips: Vec3;
  spine: Vec3;
  chest: Vec3;
  neck: Vec3;
  head: Vec3;
  leftShoulder: Vec3;
  leftUpperArm: Vec3;
  leftLowerArm: Vec3;
  leftHand: Vec3;
  rightShoulder: Vec3;
  rightUpperArm: Vec3;
  rightLowerArm: Vec3;
  rightHand: Vec3;
  leftUpperLeg: Vec3;
  leftLowerLeg: Vec3;
  leftFoot: Vec3;
  leftToes?: Vec3;
  rightUpperLeg: Vec3;
  rightLowerLeg: Vec3;
  rightFoot: Vec3;
  rightToes?: Vec3;
  hasMetricWorld: boolean;
  /** True when hips + at least one knee/ankle are genuinely visible in camera frame */
  lowerBodyTracked: boolean;
  /** True when extracted coordinates & L/R labels are already horizontally mirrored */
  alreadyMirrored: boolean;
}

interface FootLockInternal {
  locked: boolean;
  weight: number;
  anchorM: Vec3;
  filteredRawM: Vec3 | null;
  prevFilteredM: Vec3 | null;
  prevSolvedM: Vec3 | null;
  contactSpeedMs: number;
}

export interface AvatarSolverInput {
  pose: SpatialPose | null;
  hands?: readonly SpatialHand[];
  face?: SpatialFace | null;
  subjectDepthM?: number | null;
  stageCalibration?: ProjectorStageCalibration | null;
  mirrorX?: boolean;
  /** Video viewport width / height (defaults to 16/9) for isotropic 2D->3D lifting */
  aspectRatio?: number;
  leadMs?: number;
  timestampMs: number;
}

function midPt(a: Vec3, b: Vec3): Vec3 {
  return { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5, z: (a.z + b.z) * 0.5 };
}

function finiteVec(v: Vec3 | undefined): boolean {
  return Boolean(v && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z));
}

function isNonIdentityQuat(q: Quat4 | undefined): boolean {
  if (!q || q.length !== 4) return false;
  if (!q.every(Number.isFinite)) return false;
  const qn = quatNormalize(q);
  return Math.abs(1 - Math.abs(qn[3])) > 1e-3;
}

function detectLowerBodyTracked(
  pose: SpatialPose,
  leftHipIdx: number,
  rightHipIdx: number,
  leftKneeIdx: number,
  rightKneeIdx: number,
  leftAnkleIdx: number,
  rightAnkleIdx: number,
): boolean {
  // Dedicated 3D mocap streams (ARKit / SMPL-X) track full body directly in metric 3D
  if (pose.rigFormat === "arkit-91" || pose.rigFormat === "smplx") {
    return true;
  }
  const lm = pose.landmarks;
  if (lm.length === 0) return true;
  const lHipIn = isLandmarkInViewport(lm[leftHipIdx], 0.3, 0.01);
  const rHipIn = isLandmarkInViewport(lm[rightHipIdx], 0.3, 0.01);
  const lKneeIn = isLandmarkInViewport(lm[leftKneeIdx], 0.32, 0.01);
  const rKneeIn = isLandmarkInViewport(lm[rightKneeIdx], 0.32, 0.01);
  const lAnkIn = isLandmarkInViewport(lm[leftAnkleIdx], 0.32, 0.01);
  const rAnkIn = isLandmarkInViewport(lm[rightAnkleIdx], 0.32, 0.01);

  // Full lower-body tracking requires hips plus at least one knee & ankle visibly inside the frame
  return (lHipIn || rHipIn) && ((lKneeIn && lAnkIn) || (rKneeIn && rAnkIn));
}

function lift2dToMetric(
  lm: SpatialLandmark,
  hipRef: { x: number; y: number; z: number },
  pxPerMeterY: number,
  rootWorld: Vec3,
  unmirrorX: boolean,
  aspectRatio: number,
): Vec3 {
  const xNorm = unmirrorX ? 1 - lm.x : lm.x;
  return {
    x: rootWorld.x + ((xNorm - hipRef.x) * aspectRatio) / pxPerMeterY,
    y: rootWorld.y - (lm.y - hipRef.y) / pxPerMeterY,
    z: rootWorld.z - ((lm.z ?? 0) - hipRef.z) / pxPerMeterY,
  };
}

function extractCanonicalJoints(
  pose: SpatialPose,
  scaleHeightM: number,
  subjectDepthM: number | null | undefined,
  mirrorX: boolean,
  aspectRatio: number,
): ExtractedJoints | null {
  const rig: PoseRigFormat = pose.rigFormat;
  const schema = getPoseRigSchema(rig);
  const wl = pose.worldLandmarks;
  const lm = pose.landmarks;
  const alreadyMirrored = Boolean(pose.worldMirrored);

  const lowerBodyTracked = detectLowerBodyTracked(
    pose,
    schema.leftHip,
    schema.rightHip,
    schema.leftKnee,
    schema.rightKnee,
    schema.leftAnkle,
    schema.rightAnkle,
  );

  // -------------------------------------------------------------------------
  // 1. MediaPipe 33-point rig (browser HolisticLandmarker metric worldLandmarks)
  // -------------------------------------------------------------------------
  if (rig === "mediapipe-33" && wl && wl.length >= 29) {
    // MediaPipe landmarks[] were horizontally mirrored when mirrorX=true, whereas
    // worldLandmarks[] are unmirrored (+X viewer-right/anatomical-left, +Y down, +Z away).
    // Undo mirrorX on 2D hip/shoulder center so rootX matches unmirrored worldLandmarks before
    // the single final mirror pass!
    const lHip2 = lm[23];
    const rHip2 = lm[24];
    const lSh2 = lm[11];
    const rSh2 = lm[12];
    const rawCenter2X =
      isLandmarkVisible(lHip2, 0.35) && isLandmarkVisible(rHip2, 0.35)
        ? (lHip2.x + rHip2.x) * 0.5
        : isLandmarkVisible(lSh2, 0.25) && isLandmarkVisible(rSh2, 0.25)
          ? (lSh2.x + rSh2.x) * 0.5
          : 0.5;
    const unmirroredCenterX = mirrorX && !alreadyMirrored ? 1 - rawCenter2X : rawCenter2X;
    const rootZ =
      pose.rootMeters && Number.isFinite(pose.rootMeters.z) && Math.abs(pose.rootMeters.z) > 0.05
        ? Math.abs(pose.rootMeters.z)
        : (subjectDepthM ?? 2.0);
    const rootX =
      pose.rootMeters && Number.isFinite(pose.rootMeters.x)
        ? pose.rootMeters.x
        : (unmirroredCenterX - 0.5) * Math.min(2.6, rootZ * 1.15);

    const toRh = (i: number): Vec3 => ({
      x: rootX + wl[i].x,
      y: 0.94 - wl[i].y,
      z: rootZ - wl[i].z,
    });
    const lHip = toRh(23);
    const rHip = toRh(24);
    const lSh = toRh(11);
    const rSh = toRh(12);
    const hips = midPt(lHip, rHip);
    const chest = midPt(lSh, rSh);
    const spine = midPt(hips, chest);
    const head = toRh(0);
    const neck = vec3Lerp(chest, head, 0.35);

    return {
      hips,
      spine,
      chest,
      neck,
      head,
      leftShoulder: vec3Lerp(chest, lSh, 0.45),
      leftUpperArm: lSh,
      leftLowerArm: toRh(13),
      leftHand: toRh(15),
      rightShoulder: vec3Lerp(chest, rSh, 0.45),
      rightUpperArm: rSh,
      rightLowerArm: toRh(14),
      rightHand: toRh(16),
      leftUpperLeg: lHip,
      leftLowerLeg: toRh(25),
      leftFoot: toRh(27),
      leftToes: wl[31] ? toRh(31) : undefined,
      rightUpperLeg: rHip,
      rightLowerLeg: toRh(26),
      rightFoot: toRh(28),
      rightToes: wl[32] ? toRh(32) : undefined,
      hasMetricWorld: true,
      lowerBodyTracked,
      alreadyMirrored,
    };
  }

  // -------------------------------------------------------------------------
  // 2. Apple Vision 17-joint 3D rig (metric camera-aligned meters, +Y up, +Z toward viewer)
  // Exact order from main.swift:
  //   0:topHead 1:centerHead 2:lSh 3:rSh 4:lElb 5:rElb 6:lWri 7:rWri
  //   8:lHip 9:rHip 10:root 11:spine 12:centerSh 13:lKnee 14:rKnee 15:lAnk 16:rAnk
  // -------------------------------------------------------------------------
  if (rig === "apple-vision-17" && wl && wl.length >= 17) {
    const rawMinAnkleY = Math.min(wl[15].y, wl[16].y);
    // Vision 3D joints are root-centered (root=0, ankles≈-0.90m). Lift hips to true standing height!
    const estRootY =
      rawMinAnkleY < -0.35 && rawMinAnkleY > -1.35
        ? -rawMinAnkleY + 0.03
        : scaleHeightM * 0.53;
    const rootX =
      pose.rootMeters && Number.isFinite(pose.rootMeters.x)
        ? Math.max(-2.5, Math.min(2.5, pose.rootMeters.x))
        : 0;
    const rootZ =
      pose.rootMeters && Number.isFinite(pose.rootMeters.z) && Math.abs(pose.rootMeters.z) > 0.05
        ? Math.max(0.45, Math.min(6.0, Math.abs(pose.rootMeters.z)))
        : (subjectDepthM ?? 2.0);

    const w = (i: number): Vec3 => ({
      x: wl[i].x + rootX,
      y: wl[i].y + estRootY,
      z: wl[i].z + rootZ,
    });

    const hips = w(10);
    const spine = w(11);
    const chest = w(12);
    const topHead = w(0);
    const centerHead = w(1);
    const head = vec3Lerp(centerHead, topHead, 0.35);
    const neck = vec3Lerp(chest, centerHead, 0.45);
    const lSh = w(2);
    const rSh = w(3);

    return {
      hips,
      spine,
      chest,
      neck,
      head,
      leftShoulder: vec3Lerp(chest, lSh, 0.45),
      leftUpperArm: lSh,
      leftLowerArm: w(4),
      leftHand: w(6),
      rightShoulder: vec3Lerp(chest, rSh, 0.45),
      rightUpperArm: rSh,
      rightLowerArm: w(5),
      rightHand: w(7),
      leftUpperLeg: w(8),
      leftLowerLeg: w(13),
      leftFoot: w(15),
      rightUpperLeg: w(9),
      rightLowerLeg: w(14),
      rightFoot: w(16),
      hasMetricWorld: true,
      lowerBodyTracked,
      alreadyMirrored,
    };
  }

  // -------------------------------------------------------------------------
  // 3. ARKit 91-joint / VMC stream (exact `_PROJECTED_ORDER` from vmc_bridge.py)
  //    0:head 1:neck 2:lSh 3:rSh 4:lElb 5:rElb 6:lWri 7:rWri
  //    8:lHip 9:rHip 10:hips 11:spine 12:chest 13:lKnee 14:rKnee 15:lAnk 16:rAnk
  // -------------------------------------------------------------------------
  if (rig === "arkit-91" && wl && wl.length >= 17) {
    const w = (i: number): Vec3 => ({ x: wl[i].x, y: wl[i].y, z: wl[i].z });
    const hips = w(10);
    const spine = w(11);
    const chest = w(12);
    const neck = w(1);
    const head = w(0);
    const lSh = w(2);
    const rSh = w(3);
    return {
      hips,
      spine,
      chest,
      neck,
      head,
      leftShoulder: vec3Lerp(chest, lSh, 0.45),
      leftUpperArm: lSh,
      leftLowerArm: w(4),
      leftHand: w(6),
      rightShoulder: vec3Lerp(chest, rSh, 0.45),
      rightUpperArm: rSh,
      rightLowerArm: w(5),
      rightHand: w(7),
      leftUpperLeg: w(8),
      leftLowerLeg: w(13),
      leftFoot: w(15),
      rightUpperLeg: w(9),
      rightLowerLeg: w(14),
      rightFoot: w(16),
      hasMetricWorld: true,
      lowerBodyTracked: true,
      alreadyMirrored,
    };
  }

  // -------------------------------------------------------------------------
  // 4. SMPL-X 22-joint metric rig (exact `SMPLX_BODY_BONES` from hmr_smplx_runner.py)
  // -------------------------------------------------------------------------
  if (rig === "smplx" && wl && wl.length >= 22) {
    const w = (i: number): Vec3 => ({ x: wl[i].x, y: wl[i].y, z: wl[i].z });
    const hips = w(0);
    const chest = w(6);
    const lSh = w(16);
    const rSh = w(17);
    return {
      hips,
      spine: w(3),
      chest,
      neck: w(12),
      head: w(15),
      leftShoulder: w(13),
      leftUpperArm: lSh,
      leftLowerArm: w(18),
      leftHand: w(20),
      rightShoulder: w(14),
      rightUpperArm: rSh,
      rightLowerArm: w(19),
      rightHand: w(21),
      leftUpperLeg: w(1),
      leftLowerLeg: w(4),
      leftFoot: w(7),
      leftToes: w(10),
      rightUpperLeg: w(2),
      rightLowerLeg: w(5),
      rightFoot: w(8),
      rightToes: w(11),
      hasMetricWorld: true,
      lowerBodyTracked: true,
      alreadyMirrored,
    };
  }

  // -------------------------------------------------------------------------
  // 5. RTMW3D 133-pt Whole-Body 3D (root-relative metric meters from mocap_runner.py)
  // -------------------------------------------------------------------------
  if (rig === "rtmw-133" && wl && wl.length >= 17) {
    // Guard against legacy/external pixel-unit payloads (human shoulder span is ~0.2..0.7m, never >3m!)
    const shDistW = Math.hypot(wl[5].x - wl[6].x, wl[5].y - wl[6].y);
    if (shDistW > 0.08 && shDistW < 2.2) {
      const rootX =
        pose.rootMeters && Number.isFinite(pose.rootMeters.x)
          ? Math.max(-2.5, Math.min(2.5, pose.rootMeters.x))
          : 0;
      const rootZ =
        pose.rootMeters && Number.isFinite(pose.rootMeters.z) && Math.abs(pose.rootMeters.z) > 0.05
          ? Math.max(0.45, Math.min(6.0, Math.abs(pose.rootMeters.z)))
          : (subjectDepthM ?? 2.0);
      const rawMinAnkleY = Math.min(wl[15].y, wl[16].y);
      const rootY =
        lowerBodyTracked && rawMinAnkleY < -0.35 && rawMinAnkleY > -1.35
          ? -rawMinAnkleY + 0.03
          : scaleHeightM * 0.53;
      const w = (i: number): Vec3 => ({
        x: wl[i].x + rootX,
        y: wl[i].y + rootY,
        z: wl[i].z + rootZ,
      });
      const lHip = w(11);
      const rHip = w(12);
      const lSh = w(5);
      const rSh = w(6);
      const hips = midPt(lHip, rHip);
      const chest = midPt(lSh, rSh);
      const head = w(0);
      return {
        hips,
        spine: midPt(hips, chest),
        chest,
        neck: vec3Lerp(chest, head, 0.35),
        head,
        leftShoulder: vec3Lerp(chest, lSh, 0.45),
        leftUpperArm: lSh,
        leftLowerArm: w(7),
        leftHand: w(9),
        rightShoulder: vec3Lerp(chest, rSh, 0.45),
        rightUpperArm: rSh,
        rightLowerArm: w(8),
        rightHand: w(10),
        leftUpperLeg: lHip,
        leftLowerLeg: w(13),
        leftFoot: w(15),
        leftToes: wl[17] ? w(17) : undefined,
        rightUpperLeg: rHip,
        rightLowerLeg: w(14),
        rightFoot: w(16),
        rightToes: wl[20] ? w(20) : undefined,
        hasMetricWorld: true,
        lowerBodyTracked,
        alreadyMirrored,
      };
    }
  }

  // -------------------------------------------------------------------------
  // 6. Unified 2D->3D Metric Lifter (Apple Vision 2D 19pt, RTMO Halpe-26,
  //    MediaPipe/Vision17/RTMW 2D fallback — works seamlessly even when hips are off-frame!)
  // -------------------------------------------------------------------------
  const pts = lm;
  const maxNeeded = Math.max(schema.leftShoulder, schema.rightShoulder);
  if (pts.length <= maxNeeded) return null;

  const lSh2 = pts[schema.leftShoulder];
  const rSh2 = pts[schema.rightShoulder];
  if (!isLandmarkVisible(lSh2, 0.2) || !isLandmarkVisible(rSh2, 0.2)) {
    return null;
  }

  // Undo 2D mirrorX flip when the source flipped X without swapping anatomical L/R labels
  // (e.g. Apple Vision 2D/3D, MediaPipe 2D). Pre-mirrored detectors (RTMO/RTMW3D) have alreadyMirrored=true.
  const unmirror2d = mirrorX && !alreadyMirrored;
  const x2 = (pt: SpatialLandmark) => (unmirror2d ? 1 - pt.x : pt.x);

  const lHip2 = pts[schema.leftHip];
  const rHip2 = pts[schema.rightHip];
  const hipsVisible = isLandmarkVisible(lHip2, 0.25) && isLandmarkVisible(rHip2, 0.25);

  const shMid2 = {
    x: (x2(lSh2) + x2(rSh2)) * 0.5,
    y: (lSh2.y + rSh2.y) * 0.5,
    z: ((lSh2.z ?? 0) + (rSh2.z ?? 0)) * 0.5,
  };
  const shSpanIso = Math.max(
    0.06,
    Math.hypot((x2(lSh2) - x2(rSh2)) * aspectRatio, lSh2.y - rSh2.y),
  );

  let hipMid2: { x: number; y: number; z: number };
  let pxPerM: number;
  if (hipsVisible) {
    hipMid2 = {
      x: (x2(lHip2) + x2(rHip2)) * 0.5,
      y: (lHip2.y + rHip2.y) * 0.5,
      z: ((lHip2.z ?? 0) + (rHip2.z ?? 0)) * 0.5,
    };
    const torsoPx = Math.max(0.07, Math.hypot((hipMid2.x - shMid2.x) * aspectRatio, hipMid2.y - shMid2.y));
    const estTorso = torsoPx / Math.max(0.32, scaleHeightM * 0.285);
    const estSh = shSpanIso / 0.39;
    pxPerM = estTorso * 0.65 + estSh * 0.35;
  } else {
    pxPerM = shSpanIso / 0.39;
    hipMid2 = {
      x: shMid2.x,
      y: shMid2.y + scaleHeightM * 0.285 * pxPerM,
      z: shMid2.z,
    };
  }
  pxPerM = Math.max(0.15, Math.min(3.5, pxPerM));

  const rootZ =
    pose.rootMeters && Number.isFinite(pose.rootMeters.z) && Math.abs(pose.rootMeters.z) > 0.05
      ? Math.abs(pose.rootMeters.z)
      : (subjectDepthM ?? Math.max(0.9, Math.min(4.2, 0.52 / Math.max(0.08, shSpanIso))));
  const rootW: Vec3 = {
    x:
      pose.rootMeters && Number.isFinite(pose.rootMeters.x)
        ? pose.rootMeters.x
        : (hipMid2.x - 0.5) * (rootZ * 1.15),
    y: scaleHeightM * 0.53,
    z: rootZ,
  };

  const p = (idx: number) => lift2dToMetric(pts[idx], hipMid2, pxPerM, rootW, unmirror2d, aspectRatio);

  const lSh = p(schema.leftShoulder);
  const rSh = p(schema.rightShoulder);
  const chest = midPt(lSh, rSh);
  const lHip = hipsVisible ? p(schema.leftHip) : { x: rootW.x + 0.11, y: rootW.y, z: rootW.z };
  const rHip = hipsVisible ? p(schema.rightHip) : { x: rootW.x - 0.11, y: rootW.y, z: rootW.z };
  const hips = midPt(lHip, rHip);
  const head = isLandmarkVisible(pts[schema.head], 0.2)
    ? p(schema.head)
    : vec3Add(chest, { x: 0, y: 0.24, z: 0 });
  const neck =
    schema.neck !== undefined && isLandmarkVisible(pts[schema.neck], 0.2)
      ? p(schema.neck)
      : vec3Lerp(chest, head, 0.35);

  const lElb = isLandmarkVisible(pts[schema.leftElbow], 0.2)
    ? p(schema.leftElbow)
    : vec3Add(lSh, { x: 0.12, y: -0.26, z: 0.02 });
  const rElb = isLandmarkVisible(pts[schema.rightElbow], 0.2)
    ? p(schema.rightElbow)
    : vec3Add(rSh, { x: -0.12, y: -0.26, z: 0.02 });
  const lHand = isLandmarkVisible(pts[schema.leftWrist], 0.2)
    ? p(schema.leftWrist)
    : vec3Add(lElb, { x: 0.06, y: -0.24, z: 0.04 });
  const rHand = isLandmarkVisible(pts[schema.rightWrist], 0.2)
    ? p(schema.rightWrist)
    : vec3Add(rElb, { x: -0.06, y: -0.24, z: 0.04 });

  const lKnee = isLandmarkVisible(pts[schema.leftKnee], 0.25)
    ? p(schema.leftKnee)
    : vec3Add(lHip, { x: 0, y: -0.44, z: 0.02 });
  const rKnee = isLandmarkVisible(pts[schema.rightKnee], 0.25)
    ? p(schema.rightKnee)
    : vec3Add(rHip, { x: 0, y: -0.44, z: 0.02 });
  const lFoot = isLandmarkVisible(pts[schema.leftAnkle], 0.25)
    ? p(schema.leftAnkle)
    : vec3Add(lHip, { x: 0, y: -0.88, z: 0 });
  const rFoot = isLandmarkVisible(pts[schema.rightAnkle], 0.25)
    ? p(schema.rightAnkle)
    : vec3Add(rHip, { x: 0, y: -0.88, z: 0 });

  return {
    hips,
    spine: midPt(hips, chest),
    chest,
    neck,
    head,
    leftShoulder: vec3Lerp(chest, lSh, 0.45),
    leftUpperArm: lSh,
    leftLowerArm: lElb,
    leftHand: lHand,
    rightShoulder: vec3Lerp(chest, rSh, 0.45),
    rightUpperArm: rSh,
    rightLowerArm: rElb,
    rightHand: rHand,
    leftUpperLeg: lHip,
    leftLowerLeg: lKnee,
    leftFoot: lFoot,
    leftToes:
      schema.leftToes !== undefined && isLandmarkVisible(pts[schema.leftToes], 0.25)
        ? p(schema.leftToes)
        : undefined,
    rightUpperLeg: rHip,
    rightLowerLeg: rKnee,
    rightFoot: rFoot,
    rightToes:
      schema.rightToes !== undefined && isLandmarkVisible(pts[schema.rightToes], 0.25)
        ? p(schema.rightToes)
        : undefined,
    hasMetricWorld: false,
    lowerBodyTracked: lowerBodyTracked && hipsVisible,
    alreadyMirrored,
  };
}

function fuseFingerCurlsIntoBones(
  hands: readonly SpatialHand[] | undefined,
  bones: Partial<Record<HumanoidBoneName, Quat4>>,
): void {
  if (!hands || hands.length === 0) return;
  for (const h of hands) {
    const curls = h.fingerCurls;
    if (!curls) continue;
    const isLeft = h.handedness === "Left";
    const prefix = isLeft ? "left" : "right";
    // Positive curl rotates fingers inward around Z (left: +Z curl, right: -Z curl in T-pose)
    const s = isLeft ? 1 : -1;
    const setFinger = (name: "Index" | "Middle" | "Ring" | "Little", curl: number) => {
      const c = Math.max(0, Math.min(1, curl));
      const prox = quatFromEulerXYZ(0, 0, s * c * 1.15);
      const mid = quatFromEulerXYZ(0, 0, s * c * 1.35);
      const dist = quatFromEulerXYZ(0, 0, s * c * 0.95);
      bones[`${prefix}${name}Proximal` as HumanoidBoneName] = prox;
      bones[`${prefix}${name}Intermediate` as HumanoidBoneName] = mid;
      bones[`${prefix}${name}Distal` as HumanoidBoneName] = dist;
    };
    const tc = Math.max(0, Math.min(1, curls.thumb));
    bones[`${prefix}ThumbMetacarpal` as HumanoidBoneName] = quatFromEulerXYZ(0.2 * tc, s * 0.35 * tc, 0);
    bones[`${prefix}ThumbProximal` as HumanoidBoneName] = quatFromEulerXYZ(0, s * 0.65 * tc, 0);
    bones[`${prefix}ThumbDistal` as HumanoidBoneName] = quatFromEulerXYZ(0, s * 0.8 * tc, 0);
    setFinger("Index", curls.index);
    setFinger("Middle", curls.middle);
    setFinger("Ring", curls.ring);
    setFinger("Little", curls.pinky);
  }
}

/**
 * Full-Body 3D Avatar Retargeting & Contact-Aware Two-Bone IK Solver.
 *
 * Converts ANY pose rig (`arkit-91`, `smplx`, `apple-vision-17`, `rtmw-133`, `mediapipe-33`,
 * `halpe-26`, `apple-vision-19`) + hands + face into a smooth, gravity-grounded, zero-skate,
 * 360°-continuous 55-bone VRM/Three.js `SpatialAvatarPose` — with automatic upper-body desk
 * stabilization whenever knees/ankles are cropped below the camera frame.
 */
export class SpatialAvatarSolver {
  private rootPosFilter = new OneEuroFilter3D(2.6, 0.05, 1.8);
  private rootRotFilter = new QuaternionOneEuroFilter(3.0, 0.08, 2.0);
  private boneFilters = new Map<HumanoidBoneName, QuaternionOneEuroFilter>();
  private worldBoneFilters = new Map<HumanoidBoneName, QuaternionOneEuroFilter>();
  private jointPosFilters = new Map<HumanoidBoneName, OneEuroFilter3D>();
  private scaleHeightM = 1.72;
  private heightSamples = 0;
  private presenceAlpha = 0;
  private lastSeenMs = 0;
  private lastTsMs = 0;
  private unwrappedYawDeg = 0;
  private hasYawInit = false;
  private lastAvatar: SpatialAvatarPose | null = null;
  private leftFootLock: FootLockInternal = {
    locked: false,
    weight: 0,
    anchorM: { x: 0.1, y: 0, z: 2.0 },
    filteredRawM: null,
    prevFilteredM: null,
    prevSolvedM: null,
    contactSpeedMs: 0,
  };
  private rightFootLock: FootLockInternal = {
    locked: false,
    weight: 0,
    anchorM: { x: -0.1, y: 0, z: 2.0 },
    filteredRawM: null,
    prevFilteredM: null,
    prevSolvedM: null,
    contactSpeedMs: 0,
  };

  reset(): void {
    this.rootPosFilter.reset();
    this.rootRotFilter.reset();
    this.boneFilters.clear();
    this.worldBoneFilters.clear();
    this.jointPosFilters.clear();
    this.scaleHeightM = 1.72;
    this.heightSamples = 0;
    this.presenceAlpha = 0;
    this.lastSeenMs = 0;
    this.lastTsMs = 0;
    this.unwrappedYawDeg = 0;
    this.hasYawInit = false;
    this.lastAvatar = null;
    this.leftFootLock = {
      locked: false,
      weight: 0,
      anchorM: { x: 0.1, y: 0, z: 2.0 },
      filteredRawM: null,
      prevFilteredM: null,
      prevSolvedM: null,
      contactSpeedMs: 0,
    };
    this.rightFootLock = {
      locked: false,
      weight: 0,
      anchorM: { x: -0.1, y: 0, z: 2.0 },
      filteredRawM: null,
      prevFilteredM: null,
      prevSolvedM: null,
      contactSpeedMs: 0,
    };
  }

  private filterBone(bone: HumanoidBoneName, q: Quat4, tsMs: number): Quat4 {
    let f = this.boneFilters.get(bone);
    if (!f) {
      f = new QuaternionOneEuroFilter(3.2, 0.1, 2.0);
      this.boneFilters.set(bone, f);
    }
    return f.filter(q, tsMs);
  }

  private filterWorldBone(bone: HumanoidBoneName, q: Quat4, tsMs: number): Quat4 {
    let f = this.worldBoneFilters.get(bone);
    if (!f) {
      f = new QuaternionOneEuroFilter(3.2, 0.1, 2.0);
      this.worldBoneFilters.set(bone, f);
    }
    return f.filter(q, tsMs);
  }

  private filterJointPos(bone: HumanoidBoneName, pt: Vec3, tsMs: number): Vec3 {
    let f = this.jointPosFilters.get(bone);
    if (!f) {
      f = new OneEuroFilter3D(2.8, 0.06, 1.8);
      this.jointPosFilters.set(bone, f);
    }
    return f.filter(pt, tsMs, 0);
  }

  private updateFootLock(
    state: FootLockInternal,
    rawFoot: Vec3,
    floorY: number,
    hintContact: boolean | undefined,
    dtSec: number,
  ): { target: Vec3; skateMmPerSec: number; publicState: SpatialAvatarFootLock } {
    const emaAlpha = Math.min(1, dtSec * 8);
    if (!state.filteredRawM) {
      state.filteredRawM = { ...rawFoot };
      state.prevFilteredM = { ...rawFoot };
    } else {
      state.prevFilteredM = { ...state.filteredRawM };
      state.filteredRawM = vec3Lerp(state.filteredRawM, rawFoot, emaAlpha);
    }
    const filteredSpeed = state.prevFilteredM
      ? vec3Dist(state.filteredRawM, state.prevFilteredM) / dtSec
      : 0;
    state.contactSpeedMs = filteredSpeed;

    const footHeight = rawFoot.y - floorY;
    const shouldLock =
      (footHeight < 0.085 && filteredSpeed < 0.22) ||
      (hintContact === true && footHeight < 0.14 && filteredSpeed < 0.3);
    const anchorDist = Math.hypot(rawFoot.x - state.anchorM.x, rawFoot.z - state.anchorM.z);
    const shouldRelease =
      footHeight > 0.125 ||
      (filteredSpeed > 0.45 && anchorDist > 0.07) ||
      anchorDist > 0.14 ||
      hintContact === false;

    if (!state.locked && shouldLock) {
      state.locked = true;
      state.anchorM = { x: state.filteredRawM.x, y: floorY, z: state.filteredRawM.z };
    } else if (state.locked && shouldRelease) {
      state.locked = false;
    }

    const rampRate = state.locked ? 18 : 14;
    state.weight = state.locked
      ? Math.min(1, state.weight + dtSec * rampRate)
      : Math.max(0, state.weight - dtSec * rampRate);

    const target = state.weight > 0.01 ? vec3Lerp(rawFoot, state.anchorM, state.weight) : { ...rawFoot };
    target.y = Math.max(floorY, target.y);

    let skateMmPerSec = 0;
    if (state.weight > 0.5 && state.prevSolvedM) {
      const horizDriftM = Math.hypot(target.x - state.prevSolvedM.x, target.z - state.prevSolvedM.z);
      skateMmPerSec = (horizDriftM * 1000) / dtSec;
    }
    state.prevSolvedM = { ...target };

    return {
      target,
      skateMmPerSec,
      publicState: {
        locked: state.locked,
        weight: Number(state.weight.toFixed(3)),
        anchorM: { ...state.anchorM },
        contactSpeedMs: Number(filteredSpeed.toFixed(3)),
      },
    };
  }

  update(input: AvatarSolverInput): SpatialAvatarPose | null {
    const {
      pose,
      hands,
      face,
      subjectDepthM,
      mirrorX = false,
      aspectRatio = 16 / 9,
      leadMs = 16,
      timestampMs,
    } = input;
    const safeAspect = Number.isFinite(aspectRatio) && aspectRatio > 0.3 && aspectRatio < 4 ? aspectRatio : 16 / 9;
    const cal = input.stageCalibration ?? createDefaultProjectorCalibration(mirrorX);
    const dtSec =
      this.lastTsMs > 0 ? Math.max(0.008, Math.min(0.12, (timestampMs - this.lastTsMs) / 1000)) : 1 / 60;
    this.lastTsMs = timestampMs;

    // Graceful walk-out fade without snapping to T-pose
    if (!pose) {
      if (this.lastAvatar && timestampMs - this.lastSeenMs < 480) {
        this.presenceAlpha = Math.max(0, this.presenceAlpha - dtSec * 2.5);
        this.lastAvatar = { ...this.lastAvatar, presenceAlpha: Number(this.presenceAlpha.toFixed(3)) };
        return this.presenceAlpha > 0.01 ? this.lastAvatar : null;
      }
      this.presenceAlpha = 0;
      this.lastAvatar = null;
      return null;
    }

    const rawJoints = extractCanonicalJoints(pose, this.scaleHeightM, subjectDepthM, mirrorX, safeAspect);
    if (!rawJoints || !finiteVec(rawJoints.hips) || !finiteVec(rawJoints.chest)) {
      return this.lastAvatar;
    }

    this.lastSeenMs = timestampMs;
    this.presenceAlpha = Math.min(1, this.presenceAlpha + dtSec * 4.5);

    // Auto-calibrate standing height seamlessly over initial frames (zero T-pose required)
    if (pose.bodyHeightM && pose.bodyHeightM > 1.0 && pose.bodyHeightM < 2.35) {
      this.scaleHeightM = this.scaleHeightM * 0.9 + pose.bodyHeightM * 0.1;
    } else if (rawJoints.hasMetricWorld && rawJoints.lowerBodyTracked) {
      const lowestFootY = Math.min(rawJoints.leftFoot.y, rawJoints.rightFoot.y);
      const estH = (rawJoints.head.y - lowestFootY) * 1.08;
      if (estH > 1.15 && estH < 2.25) {
        const alpha = this.heightSamples < 25 ? 0.15 : 0.02;
        this.scaleHeightM = this.scaleHeightM * (1 - alpha) + estH * alpha;
        this.heightSamples++;
      }
    }

    const floorY = pose.floorPlane?.yOffsetM ?? cal.floorPlane.yOffsetM ?? 0;

    // When lower body is cropped off-frame (e.g. sitting at a desk webcam), synthesize clean
    // neutral standing legs directly beneath hips so hallucinated off-screen ankles never
    // twist into a pretzel or trigger false crouching/squat detections!
    const jointsWork: ExtractedJoints = { ...rawJoints };
    if (!jointsWork.lowerBodyTracked) {
      const standingHipY = floorY + this.scaleHeightM * 0.525;
      const hipShiftY = standingHipY - jointsWork.hips.y;
      const liftY = (v: Vec3): Vec3 => ({ x: v.x, y: v.y + hipShiftY, z: v.z });
      jointsWork.hips = liftY(jointsWork.hips);
      jointsWork.spine = liftY(jointsWork.spine);
      jointsWork.chest = liftY(jointsWork.chest);
      jointsWork.neck = liftY(jointsWork.neck);
      jointsWork.head = liftY(jointsWork.head);
      jointsWork.leftShoulder = liftY(jointsWork.leftShoulder);
      jointsWork.leftUpperArm = liftY(jointsWork.leftUpperArm);
      jointsWork.leftLowerArm = liftY(jointsWork.leftLowerArm);
      jointsWork.leftHand = liftY(jointsWork.leftHand);
      jointsWork.rightShoulder = liftY(jointsWork.rightShoulder);
      jointsWork.rightUpperArm = liftY(jointsWork.rightUpperArm);
      jointsWork.rightLowerArm = liftY(jointsWork.rightLowerArm);
      jointsWork.rightHand = liftY(jointsWork.rightHand);

      // Orient synthesized pelvis/legs along the tracked shoulder horizontal axis
      const shRaw = vec3Sub(jointsWork.leftUpperArm, jointsWork.rightUpperArm);
      const horizRight = vec3Normalize({ x: shRaw.x, y: 0, z: shRaw.z }, { x: 1, y: 0, z: 0 });
      const horizFwd = vec3Normalize(vec3Cross(horizRight, { x: 0, y: 1, z: 0 }), { x: 0, y: 0, z: 1 });
      const hipHalfW = 0.115;
      const thighLen = (standingHipY - floorY) * 0.5;

      jointsWork.leftUpperLeg = vec3Add(jointsWork.hips, vec3Scale(horizRight, hipHalfW));
      jointsWork.rightUpperLeg = vec3Add(jointsWork.hips, vec3Scale(horizRight, -hipHalfW));
      jointsWork.leftLowerLeg = vec3Add(
        vec3Add(jointsWork.leftUpperLeg, { x: 0, y: -thighLen, z: 0 }),
        vec3Scale(horizFwd, 0.03),
      );
      jointsWork.rightLowerLeg = vec3Add(
        vec3Add(jointsWork.rightUpperLeg, { x: 0, y: -thighLen, z: 0 }),
        vec3Scale(horizFwd, 0.03),
      );
      jointsWork.leftFoot = { x: jointsWork.leftUpperLeg.x, y: floorY + 0.02, z: jointsWork.leftUpperLeg.z };
      jointsWork.rightFoot = { x: jointsWork.rightUpperLeg.x, y: floorY + 0.02, z: jointsWork.rightUpperLeg.z };
      jointsWork.leftToes = vec3Add(jointsWork.leftFoot, vec3Scale(horizFwd, 0.12));
      jointsWork.rightToes = vec3Add(jointsWork.rightFoot, vec3Scale(horizFwd, 0.12));
    }

    // Floor grounding:
    // - Always lift feet that fell BELOW floorY (never bury legs underground!).
    // - When feet are above floorY, respect explicit physical floor planes & genuine jumps.
    const rawMinFootY = Math.min(jointsWork.leftFoot.y, jointsWork.rightFoot.y);
    let groundShiftY = 0;
    if (rawMinFootY < floorY) {
      groundShiftY = floorY - rawMinFootY;
    } else if (!(jointsWork.hasMetricWorld && pose.floorPlane)) {
      const aboveFloor = rawMinFootY - floorY;
      const looksLikeJump =
        jointsWork.lowerBodyTracked &&
        aboveFloor >= 0.13 &&
        aboveFloor < 0.75 &&
        jointsWork.hips.y > floorY + this.scaleHeightM * 0.53 + 0.06;
      if (!looksLikeJump && aboveFloor > 0.02) {
        groundShiftY = floorY - rawMinFootY;
      }
    }

    const shiftVec: Vec3 = { x: 0, y: groundShiftY, z: 0 };
    const shift = (v: Vec3): Vec3 => vec3Add(v, shiftVec);

    const joints: ExtractedJoints = {
      ...jointsWork,
      hips: shift(jointsWork.hips),
      spine: shift(jointsWork.spine),
      chest: shift(jointsWork.chest),
      neck: shift(jointsWork.neck),
      head: shift(jointsWork.head),
      leftShoulder: shift(jointsWork.leftShoulder),
      leftUpperArm: shift(jointsWork.leftUpperArm),
      leftLowerArm: shift(jointsWork.leftLowerArm),
      leftHand: shift(jointsWork.leftHand),
      rightShoulder: shift(jointsWork.rightShoulder),
      rightUpperArm: shift(jointsWork.rightUpperArm),
      rightLowerArm: shift(jointsWork.rightLowerArm),
      rightHand: shift(jointsWork.rightHand),
      leftUpperLeg: shift(jointsWork.leftUpperLeg),
      leftLowerLeg: shift(jointsWork.leftLowerLeg),
      leftFoot: shift(jointsWork.leftFoot),
      leftToes: jointsWork.leftToes ? shift(jointsWork.leftToes) : undefined,
      rightUpperLeg: shift(jointsWork.rightUpperLeg),
      rightLowerLeg: shift(jointsWork.rightLowerLeg),
      rightFoot: shift(jointsWork.rightFoot),
      rightToes: jointsWork.rightToes ? shift(jointsWork.rightToes) : undefined,
    };

    // Pelvis orthonormal frame (+X = anatomical left = leftHip - rightHip, +Y = up, +Z = facing viewer)
    const pelvisUp = vec3Normalize(vec3Sub(joints.chest, joints.hips), { x: 0, y: 1, z: 0 });
    const rawHipAxis = vec3Sub(joints.leftUpperLeg, joints.rightUpperLeg);
    const rawShoulderAxis = vec3Sub(joints.leftUpperArm, joints.rightUpperArm);
    const hipAxis = joints.lowerBodyTracked
      ? vec3Normalize(rawHipAxis, vec3Normalize(rawShoulderAxis, { x: 1, y: 0, z: 0 }))
      : vec3Normalize(rawShoulderAxis, { x: 1, y: 0, z: 0 });
    const pelvisForward = vec3Normalize(vec3Cross(hipAxis, pelvisUp), { x: 0, y: 0, z: 1 });
    const pelvisRight = vec3Normalize(vec3Cross(pelvisUp, pelvisForward), { x: 1, y: 0, z: 0 });
    const analyticalRootRot = quatFromBasis(pelvisRight, pelvisUp, pelvisForward);

    // 360° continuous unwrapped pelvis yaw (no ±180° flip)
    const rawYawDeg = (Math.atan2(pelvisForward.x, pelvisForward.z) * 180) / Math.PI;
    if (!this.hasYawInit) {
      this.unwrappedYawDeg = rawYawDeg;
      this.hasYawInit = true;
    } else {
      let delta = rawYawDeg - (((this.unwrappedYawDeg % 360) + 540) % 360 - 180);
      if (delta > 180) delta -= 360;
      if (delta < -180) delta += 360;
      this.unwrappedYawDeg += delta;
    }
    const facingCamera = pelvisForward.z >= -0.15;

    // Velocity-gated Two-Bone IK Foot-Locking
    const leftHint = joints.lowerBodyTracked ? pose.footContact?.left : true;
    const rightHint = joints.lowerBodyTracked ? pose.footContact?.right : true;
    const leftFL = this.updateFootLock(
      this.leftFootLock,
      joints.leftFoot,
      floorY,
      leftHint,
      dtSec,
    );
    const rightFL = this.updateFootLock(
      this.rightFootLock,
      joints.rightFoot,
      floorY,
      rightHint,
      dtSec,
    );

    const kneePole = vec3Normalize(vec3Add(pelvisForward, { x: 0, y: 0.15, z: 0 }), { x: 0, y: 0, z: 1 });
    const leftLegIk = solveTwoBoneIK(
      joints.leftUpperLeg,
      joints.leftLowerLeg,
      joints.leftFoot,
      leftFL.target,
      kneePole,
    );
    const rightLegIk = solveTwoBoneIK(
      joints.rightUpperLeg,
      joints.rightLowerLeg,
      joints.rightFoot,
      rightFL.target,
      kneePole,
    );
    joints.leftLowerLeg = leftLegIk.mid;
    joints.leftFoot = leftLegIk.end;
    joints.rightLowerLeg = rightLegIk.mid;
    joints.rightFoot = rightLegIk.end;

    // Extract native 6DoF rotations ONLY when genuine non-identity rotations exist
    // (Rejects Apple Vision 3D's all-[0,0,0,1] translation-only matrices so analytical IK runs!)
    const nativeBones: Partial<Record<HumanoidBoneName, Quat4>> = {};
    let hasNativeRotations = false;
    if (pose.boneQuats && Object.keys(pose.boneQuats).length > 0) {
      const entries = Object.entries(pose.boneQuats) as Array<[HumanoidBoneName, Quat4 | undefined]>;
      if (entries.some(([, q]) => isNonIdentityQuat(q))) {
        hasNativeRotations = true;
        for (const [k, q] of entries) {
          if (q && q.length === 4) nativeBones[k] = quatNormalize(q);
        }
      }
    } else if (pose.smplx && pose.smplx.bodyPoseAxisAngle.length >= 63) {
      hasNativeRotations = true;
      if (pose.smplx.globalOrient.length >= 3) {
        nativeBones.hips = axisAngleToQuat(
          pose.smplx.globalOrient[0],
          pose.smplx.globalOrient[1],
          pose.smplx.globalOrient[2],
        );
      }
      for (let i = 0; i < SMPLX_21_BONES.length; i++) {
        const b = SMPLX_21_BONES[i];
        nativeBones[b] = axisAngleToQuat(
          pose.smplx.bodyPoseAxisAngle[i * 3],
          pose.smplx.bodyPoseAxisAngle[i * 3 + 1],
          pose.smplx.bodyPoseAxisAngle[i * 3 + 2],
        );
      }
    } else if (pose.localQuats && pose.localQuats.length >= 16) {
      if (pose.localQuats.some((q) => isNonIdentityQuat(q))) {
        hasNativeRotations = true;
        for (let i = 0; i < Math.min(pose.localQuats.length, APPLE_VISION_17_BONES.length); i++) {
          nativeBones[APPLE_VISION_17_BONES[i]] = quatNormalize(pose.localQuats[i]);
        }
      }
    }

    // Solve analytical world->local bone rotations for all core body limbs (also fills any missing native bones)
    const worldRot: Partial<Record<HumanoidBoneName, Quat4>> = {};
    const rawRootRot = nativeBones.hips ?? analyticalRootRot;
    worldRot.hips = rawRootRot;

    const solveSegment = (
      bone: HumanoidBoneName,
      parentBone: HumanoidBoneName,
      fromPt: Vec3,
      toPt: Vec3,
    ): Quat4 => {
      if (nativeBones[bone]) {
        const parentW = worldRot[parentBone] ?? QUAT_IDENTITY;
        worldRot[bone] = quatMul(parentW, nativeBones[bone]!);
        return nativeBones[bone]!;
      }
      const restDir = REST_DIR[bone] ?? { x: 0, y: 1, z: 0 };
      const parentW = worldRot[parentBone] ?? QUAT_IDENTITY;
      const worldDir = vec3Normalize(vec3Sub(toPt, fromPt), rotateVecByQuat(restDir, parentW));
      const localTargetDir = rotateVecByQuat(worldDir, quatConjugate(parentW));
      const localQ = quatFromUnitVectors(restDir, localTargetDir);
      worldRot[bone] = quatMul(parentW, localQ);
      return localQ;
    };

    const bones: Partial<Record<HumanoidBoneName, Quat4>> = {
      hips: rawRootRot,
      spine: solveSegment("spine", "hips", joints.hips, joints.spine),
      chest: solveSegment("chest", "spine", joints.spine, joints.chest),
      neck: solveSegment("neck", "chest", joints.chest, joints.neck),
      head: solveSegment("head", "neck", joints.neck, joints.head),
      leftUpperArm: solveSegment("leftUpperArm", "chest", joints.leftUpperArm, joints.leftLowerArm),
      leftLowerArm: solveSegment("leftLowerArm", "leftUpperArm", joints.leftLowerArm, joints.leftHand),
      rightUpperArm: solveSegment("rightUpperArm", "chest", joints.rightUpperArm, joints.rightLowerArm),
      rightLowerArm: solveSegment("rightLowerArm", "rightUpperArm", joints.rightLowerArm, joints.rightHand),
      leftUpperLeg: solveSegment("leftUpperLeg", "hips", joints.leftUpperLeg, joints.leftLowerLeg),
      leftLowerLeg: solveSegment("leftLowerLeg", "leftUpperLeg", joints.leftLowerLeg, joints.leftFoot),
      rightUpperLeg: solveSegment("rightUpperLeg", "hips", joints.rightUpperLeg, joints.rightLowerLeg),
      rightLowerLeg: solveSegment("rightLowerLeg", "rightUpperLeg", joints.rightLowerLeg, joints.rightFoot),
    };

    // Foot orientation (keep level with floor when locked)
    bones.leftFoot = leftFL.publicState.locked
      ? quatConjugate(worldRot.leftLowerLeg ?? QUAT_IDENTITY)
      : nativeBones.leftFoot ?? QUAT_IDENTITY;
    bones.rightFoot = rightFL.publicState.locked
      ? quatConjugate(worldRot.rightLowerLeg ?? QUAT_IDENTITY)
      : nativeBones.rightFoot ?? QUAT_IDENTITY;

    // Copy any extra native finger / shoulder / toe quats
    for (const [k, q] of Object.entries(nativeBones) as Array<[HumanoidBoneName, Quat4 | undefined]>) {
      if (q && !bones[k]) bones[k] = q;
    }

    // Fuse high-res face head pose (40% neck, 60% head) when face tracking is live
    if (face && Number.isFinite(face.yawDeg) && Number.isFinite(face.pitchDeg)) {
      const deg = Math.PI / 180;
      const yaw = Math.max(-65, Math.min(65, face.yawDeg)) * deg;
      const pitch = Math.max(-45, Math.min(45, face.pitchDeg)) * deg;
      const roll = Math.max(-35, Math.min(35, face.rollDeg ?? 0)) * deg;
      bones.neck = quatFromEulerXYZ(pitch * 0.4, yaw * 0.4, roll * 0.4);
      bones.head = quatFromEulerXYZ(pitch * 0.6, yaw * 0.6, roll * 0.6);
      worldRot.neck = quatMul(worldRot.chest ?? rawRootRot, bones.neck);
      worldRot.head = quatMul(worldRot.neck, bones.head);
    }

    // Fuse 21-pt hand finger curls into 30 phalange bones
    fuseFingerCurlsIntoBones(hands, bones);

    // Smooth root, all local bone quaternions, world head/chest orientations, and ALL 3D world joints!
    let finalRootPos = this.rootPosFilter.filter(joints.hips, timestampMs, leadMs);
    let finalRootRot = this.rootRotFilter.filter(rawRootRot, timestampMs);
    let finalBones: Partial<Record<HumanoidBoneName, Quat4>> = {};
    for (const [k, q] of Object.entries(bones) as Array<[HumanoidBoneName, Quat4 | undefined]>) {
      if (!q) continue;
      finalBones[k] = this.filterBone(k, q, timestampMs);
    }
    let finalWorldBones: Partial<Record<HumanoidBoneName, Quat4>> = {
      hips: finalRootRot,
      chest: this.filterWorldBone("chest", worldRot.chest ?? rawRootRot, timestampMs),
      head: this.filterWorldBone("head", worldRot.head ?? rawRootRot, timestampMs),
    };

    const rawWorldMap: Partial<Record<HumanoidBoneName, Vec3>> = {
      hips: joints.hips,
      spine: joints.spine,
      chest: joints.chest,
      neck: joints.neck,
      head: joints.head,
      leftShoulder: joints.leftShoulder,
      leftUpperArm: joints.leftUpperArm,
      leftLowerArm: joints.leftLowerArm,
      leftHand: joints.leftHand,
      rightShoulder: joints.rightShoulder,
      rightUpperArm: joints.rightUpperArm,
      rightLowerArm: joints.rightLowerArm,
      rightHand: joints.rightHand,
      leftUpperLeg: joints.leftUpperLeg,
      leftLowerLeg: joints.leftLowerLeg,
      leftFoot: joints.leftFoot,
      leftToes: joints.leftToes,
      rightUpperLeg: joints.rightUpperLeg,
      rightLowerLeg: joints.rightLowerLeg,
      rightFoot: joints.rightFoot,
      rightToes: joints.rightToes,
    };

    let worldJointsM: Partial<Record<HumanoidBoneName, Vec3>> = {
      hips: finalRootPos,
    };
    for (const b of CORE_RENDER_JOINTS) {
      if (b === "hips") continue;
      const pt = rawWorldMap[b];
      if (!pt) continue;
      // Keep locked feet anchored with sub-millimeter precision while smoothing all free joints
      if (b === "leftFoot" && leftFL.publicState.weight > 0.5) {
        worldJointsM[b] = joints.leftFoot;
        this.filterJointPos(b, joints.leftFoot, timestampMs);
      } else if (b === "rightFoot" && rightFL.publicState.weight > 0.5) {
        worldJointsM[b] = joints.rightFoot;
        this.filterJointPos(b, joints.rightFoot, timestampMs);
      } else {
        worldJointsM[b] = this.filterJointPos(b, pt, timestampMs);
      }
    }
    if (joints.leftToes) worldJointsM.leftToes = this.filterJointPos("leftToes", joints.leftToes, timestampMs);
    if (joints.rightToes) worldJointsM.rightToes = this.filterJointPos("rightToes", joints.rightToes, timestampMs);

    let finalFootLock = { left: leftFL.publicState, right: rightFL.publicState };

    // Apply true Mirror Mode ONCE (skip if detector already ran on a horizontally mirrored image!)
    const applyMirror = mirrorX && !joints.alreadyMirrored;
    if (applyMirror) {
      finalRootPos = mirrorPosX(finalRootPos);
      finalRootRot = mirrorQuatX(finalRootRot);
      finalBones = mirrorBoneQuatMap(finalBones);
      finalWorldBones = mirrorBoneQuatMap(finalWorldBones);
      const mirroredJoints: Partial<Record<HumanoidBoneName, Vec3>> = {};
      for (const [k, pt] of Object.entries(worldJointsM) as Array<[HumanoidBoneName, Vec3 | undefined]>) {
        if (!pt) continue;
        const swapped = HUMANOID_MIRROR_BONE_MAP[k] ?? k;
        mirroredJoints[swapped] = mirrorPosX(pt);
      }
      worldJointsM = mirroredJoints;
      finalFootLock = {
        left: { ...rightFL.publicState, anchorM: mirrorPosX(rightFL.publicState.anchorM) },
        right: { ...leftFL.publicState, anchorM: mirrorPosX(leftFL.publicState.anchorM) },
      };
    }

    const lockedCount = (leftFL.publicState.weight > 0.5 ? 1 : 0) + (rightFL.publicState.weight > 0.5 ? 1 : 0);
    const footSkateMmPerSec =
      lockedCount > 0 ? (leftFL.skateMmPerSec + rightFL.skateMmPerSec) / lockedCount : 0;

    const stageZone = pose.stageZone ?? classifyStageZone3D(finalRootPos, cal);

    const avatar: SpatialAvatarPose = {
      subjectTrackId: pose.subjectTrackId ?? null,
      sourceRig: pose.rigFormat,
      engineId: pose.engineId ?? "unknown",
      rootPositionM: {
        x: Number(finalRootPos.x.toFixed(4)),
        y: Number(finalRootPos.y.toFixed(4)),
        z: Number(finalRootPos.z.toFixed(4)),
      },
      rootRotationQuat: finalRootRot,
      bones: finalBones,
      worldBones: finalWorldBones,
      worldJointsM,
      lowerBodyTracked: joints.lowerBodyTracked,
      scaleHeightM: Number(this.scaleHeightM.toFixed(3)),
      presenceAlpha: Number(this.presenceAlpha.toFixed(3)),
      facingCamera,
      turnYawDeg: Number((applyMirror ? -this.unwrappedYawDeg : this.unwrappedYawDeg).toFixed(1)),
      hasNativeRotations,
      footLock: finalFootLock,
      footSkateMmPerSec: Number(footSkateMmPerSec.toFixed(2)),
      stageZone,
      blendshapes: face?.blendshapes ? { ...face.blendshapes } : undefined,
    };

    this.lastAvatar = avatar;
    return avatar;
  }
}
