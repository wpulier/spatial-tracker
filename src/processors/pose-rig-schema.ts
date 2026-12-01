import type { PoseRigFormat, SpatialLandmark, SpatialPose } from "../protocol";

/**
 * Canonical single source of truth for every supported `PoseRigFormat`.
 *
 * Keeps 2D overlays, 3D avatar retargeting, biomechanics goniometers, kinematic
 * bone-length constraints, foot-skate meters, and subject wrist/shoulder extractors
 * 100% synchronized so rig index tables can never drift apart.
 */
export interface PoseRigJointIndices {
  readonly head: number;
  readonly topHead?: number;
  readonly neck?: number;
  readonly chest?: number;
  readonly spine?: number;
  readonly root?: number;
  readonly leftShoulder: number;
  readonly rightShoulder: number;
  readonly leftElbow: number;
  readonly rightElbow: number;
  readonly leftWrist: number;
  readonly rightWrist: number;
  readonly leftHip: number;
  readonly rightHip: number;
  readonly leftKnee: number;
  readonly rightKnee: number;
  readonly leftAnkle: number;
  readonly rightAnkle: number;
  readonly leftToes?: number;
  readonly rightToes?: number;
  readonly footIndices: readonly number[];
  readonly links: ReadonlyArray<readonly [number, number]>;
  readonly kinematicChains: ReadonlyArray<readonly [number, number]>;
}

const MEDIAPIPE_33_LINKS: ReadonlyArray<readonly [number, number]> = [
  [11, 12], [11, 13], [13, 15], [12, 14], [14, 16],
  [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28],
  [27, 29], [27, 31], [29, 31], [28, 30], [28, 32], [30, 32],
];

// Exact 17-joint order emitted by services/spatial-tracker/native/apple-vision-worker/main.swift
// and services/spatial-tracker/router/vmc_bridge.py (_PROJECTED_ORDER):
// 0:topHead/head 1:centerHead/neck 2:lSh 3:rSh 4:lElb 5:rElb 6:lWri 7:rWri
// 8:lHip 9:rHip 10:root 11:spine 12:centerSh 13:lKnee 14:rKnee 15:lAnk 16:rAnk
const APPLE_VISION_17_LINKS: ReadonlyArray<readonly [number, number]> = [
  [0, 1], [1, 12], [12, 2], [12, 3], [12, 11], [11, 10],
  [10, 8], [10, 9], [2, 4], [4, 6], [3, 5], [5, 7],
  [8, 13], [13, 15], [9, 14], [14, 16],
];

// Exact 19-joint order emitted by services/spatial-tracker/native/apple-vision-worker/main.swift (body2d):
// 0:nose 1:neck 2:rSh 3:rElb 4:rWri 5:lSh 6:lElb 7:lWri 8:rHip 9:rKnee 10:rAnk
// 11:lHip 12:lKnee 13:lAnk 14:rEye 15:lEye 16:rEar 17:lEar 18:root
const APPLE_VISION_19_LINKS: ReadonlyArray<readonly [number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 4], [1, 5], [5, 6], [6, 7],
  [2, 8], [5, 11], [8, 11], [8, 9], [9, 10], [11, 12], [12, 13],
];

const RTMW_133_LINKS: ReadonlyArray<readonly [number, number]> = [
  [0, 1], [0, 2], [1, 3], [2, 4],
  [5, 6], [5, 7], [7, 9], [6, 8], [8, 10],
  [5, 11], [6, 12], [11, 12], [11, 13], [13, 15], [12, 14], [14, 16],
  [15, 17], [15, 18], [15, 19], [17, 18], [16, 20], [16, 21], [16, 22], [20, 21],
];

const HALPE_26_LINKS: ReadonlyArray<readonly [number, number]> = [
  [0, 1], [0, 2], [1, 3], [2, 4],
  [0, 18], [18, 17], [18, 5], [18, 6], [18, 19], [19, 11], [19, 12],
  [5, 6], [5, 7], [7, 9], [6, 8], [8, 10],
  [5, 11], [6, 12], [11, 12], [11, 13], [13, 15], [12, 14], [14, 16],
  [15, 20], [15, 22], [15, 24], [16, 21], [16, 23], [16, 25],
];

// Exact 22-joint order emitted by services/spatial-tracker/router/runners/hmr_smplx_runner.py:
// 0:hips 1:lHip 2:rHip 3:spine 4:lKnee 5:rKnee 6:chest 7:lAnk 8:rAnk 9:upperChest
// 10:lToes 11:rToes 12:neck 13:lCollar 14:rCollar 15:head 16:lSh 17:rSh 18:lElb 19:rElb 20:lWri 21:rWri
const SMPLX_22_LINKS: ReadonlyArray<readonly [number, number]> = [
  [0, 3], [3, 6], [6, 9], [9, 12], [12, 15],
  [9, 13], [13, 16], [16, 18], [18, 20],
  [9, 14], [14, 17], [17, 19], [19, 21],
  [0, 1], [1, 4], [4, 7], [7, 10],
  [0, 2], [2, 5], [5, 8], [8, 11],
];

export const POSE_RIG_SCHEMAS: Readonly<Record<string, PoseRigJointIndices>> = {
  "mediapipe-33": {
    head: 0,
    leftShoulder: 11,
    rightShoulder: 12,
    leftElbow: 13,
    rightElbow: 14,
    leftWrist: 15,
    rightWrist: 16,
    leftHip: 23,
    rightHip: 24,
    leftKnee: 25,
    rightKnee: 26,
    leftAnkle: 27,
    rightAnkle: 28,
    leftToes: 31,
    rightToes: 32,
    footIndices: [27, 28, 29, 30, 31, 32],
    links: MEDIAPIPE_33_LINKS,
    kinematicChains: [
      [11, 13], [13, 15], [12, 14], [14, 16],
      [11, 23], [12, 24], [23, 25], [25, 27], [24, 26], [26, 28],
      [27, 29], [27, 31], [28, 30], [28, 32],
    ],
  },
  "apple-vision-17": {
    topHead: 0,
    head: 1,
    chest: 12,
    spine: 11,
    root: 10,
    leftShoulder: 2,
    rightShoulder: 3,
    leftElbow: 4,
    rightElbow: 5,
    leftWrist: 6,
    rightWrist: 7,
    leftHip: 8,
    rightHip: 9,
    leftKnee: 13,
    rightKnee: 14,
    leftAnkle: 15,
    rightAnkle: 16,
    footIndices: [15, 16],
    links: APPLE_VISION_17_LINKS,
    kinematicChains: [
      [12, 2], [12, 3], [2, 4], [4, 6], [3, 5], [5, 7],
      [12, 11], [11, 10], [10, 8], [10, 9],
      [8, 13], [13, 15], [9, 14], [14, 16],
    ],
  },
  "arkit-91": {
    head: 0,
    neck: 1,
    chest: 12,
    spine: 11,
    root: 10,
    leftShoulder: 2,
    rightShoulder: 3,
    leftElbow: 4,
    rightElbow: 5,
    leftWrist: 6,
    rightWrist: 7,
    leftHip: 8,
    rightHip: 9,
    leftKnee: 13,
    rightKnee: 14,
    leftAnkle: 15,
    rightAnkle: 16,
    footIndices: [15, 16],
    links: APPLE_VISION_17_LINKS,
    kinematicChains: [
      [12, 2], [12, 3], [2, 4], [4, 6], [3, 5], [5, 7],
      [12, 11], [11, 10], [10, 8], [10, 9],
      [8, 13], [13, 15], [9, 14], [14, 16],
    ],
  },
  "apple-vision-19": {
    head: 0,
    neck: 1,
    root: 18,
    rightShoulder: 2,
    rightElbow: 3,
    rightWrist: 4,
    leftShoulder: 5,
    leftElbow: 6,
    leftWrist: 7,
    rightHip: 8,
    rightKnee: 9,
    rightAnkle: 10,
    leftHip: 11,
    leftKnee: 12,
    leftAnkle: 13,
    footIndices: [10, 13],
    links: APPLE_VISION_19_LINKS,
    kinematicChains: [
      [1, 2], [2, 3], [3, 4], [1, 5], [5, 6], [6, 7],
      [2, 8], [5, 11], [8, 9], [9, 10], [11, 12], [12, 13],
    ],
  },
  "rtmw-133": {
    head: 0,
    leftShoulder: 5,
    rightShoulder: 6,
    leftElbow: 7,
    rightElbow: 8,
    leftWrist: 9,
    rightWrist: 10,
    leftHip: 11,
    rightHip: 12,
    leftKnee: 13,
    rightKnee: 14,
    leftAnkle: 15,
    rightAnkle: 16,
    leftToes: 17,
    rightToes: 20,
    footIndices: [15, 16, 17, 18, 20, 21],
    links: RTMW_133_LINKS,
    kinematicChains: [
      [5, 7], [7, 9], [6, 8], [8, 10],
      [5, 11], [6, 12], [11, 13], [13, 15], [12, 14], [14, 16],
      [15, 17], [15, 18], [15, 19], [16, 20], [16, 21], [16, 22],
    ],
  },
  "halpe-26": {
    head: 0,
    neck: 18,
    root: 19,
    leftShoulder: 5,
    rightShoulder: 6,
    leftElbow: 7,
    rightElbow: 8,
    leftWrist: 9,
    rightWrist: 10,
    leftHip: 11,
    rightHip: 12,
    leftKnee: 13,
    rightKnee: 14,
    leftAnkle: 15,
    rightAnkle: 16,
    leftToes: 20,
    rightToes: 21,
    footIndices: [15, 16, 20, 21, 22, 23],
    links: HALPE_26_LINKS,
    kinematicChains: [
      [5, 7], [7, 9], [6, 8], [8, 10],
      [5, 11], [6, 12], [11, 13], [13, 15], [12, 14], [14, 16],
      [15, 20], [15, 22], [16, 21], [16, 23],
    ],
  },
  smplx: {
    root: 0,
    leftHip: 1,
    rightHip: 2,
    spine: 3,
    leftKnee: 4,
    rightKnee: 5,
    chest: 6,
    leftAnkle: 7,
    rightAnkle: 8,
    leftToes: 10,
    rightToes: 11,
    neck: 12,
    head: 15,
    leftShoulder: 16,
    rightShoulder: 17,
    leftElbow: 18,
    rightElbow: 19,
    leftWrist: 20,
    rightWrist: 21,
    footIndices: [7, 8, 10, 11],
    links: SMPLX_22_LINKS,
    kinematicChains: [
      [0, 3], [3, 6], [6, 12], [12, 15],
      [16, 18], [18, 20], [17, 19], [19, 21],
      [1, 4], [4, 7], [2, 5], [5, 8],
    ],
  },
};

export function getPoseRigSchema(rig: PoseRigFormat): PoseRigJointIndices {
  return POSE_RIG_SCHEMAS[rig] ?? POSE_RIG_SCHEMAS["mediapipe-33"];
}

export function isLandmarkVisible(
  lm: SpatialLandmark | undefined,
  minVis = 0.25,
): lm is SpatialLandmark {
  if (!lm) return false;
  if (!Number.isFinite(lm.x) || !Number.isFinite(lm.y)) return false;
  return (lm.visibility ?? 1) >= minVis;
}

/**
 * Returns true if a normalized 2D landmark is both confident and genuinely inside
 * the camera viewport (not clamped onto the bottom/side frame edge by a cropped webcam).
 */
export function isLandmarkInViewport(
  lm: SpatialLandmark | undefined,
  minVis = 0.3,
  edgeMargin = 0.015,
): lm is SpatialLandmark {
  if (!isLandmarkVisible(lm, minVis)) return false;
  return (
    lm.x >= edgeMargin &&
    lm.x <= 1 - edgeMargin &&
    lm.y >= edgeMargin &&
    lm.y <= 1 - edgeMargin
  );
}

export function getPoseJoint2D(
  pose: SpatialPose | null | undefined,
  key: keyof Pick<
    PoseRigJointIndices,
    | "head"
    | "topHead"
    | "neck"
    | "chest"
    | "spine"
    | "root"
    | "leftShoulder"
    | "rightShoulder"
    | "leftElbow"
    | "rightElbow"
    | "leftWrist"
    | "rightWrist"
    | "leftHip"
    | "rightHip"
    | "leftKnee"
    | "rightKnee"
    | "leftAnkle"
    | "rightAnkle"
  >,
): SpatialLandmark | undefined {
  if (!pose) return undefined;
  const schema = getPoseRigSchema(pose.rigFormat);
  const idx = schema[key];
  if (idx === undefined || idx >= pose.landmarks.length) return undefined;
  return pose.landmarks[idx];
}
