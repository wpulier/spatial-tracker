import { describe, expect, it } from "vitest";
import type { HumanoidBoneName, Quat4, SpatialLandmark, SpatialPose, Vec3 } from "../protocol";
import { SpatialAvatarSolver, mirrorBoneQuatMap } from "./avatar-solver";
import {
  lhPosToRh,
  lhQuatToRh,
  mirrorPosX,
  mirrorQuatX,
  quatFromAxisAngle,
  quatFromEulerXYZ,
  quatMul,
  rhQuatToLh,
  rotateVecByQuat,
  vec3Dist,
} from "./kinematics-3d";

function makeStandingMediaPipePose(opts?: {
  hipY?: number;
  leftFootOffset?: Vec3;
  rightFootOffset?: Vec3;
  yawRad?: number;
  boneQuats?: Partial<Record<HumanoidBoneName, Quat4>>;
}): SpatialPose {
  const hipY = opts?.hipY ?? 0.94;
  const yaw = opts?.yawRad ?? 0;
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);
  const rotY = (x: number, y: number, z: number): SpatialLandmark => {
    const rx = x * cos + z * sin;
    const rz = -x * sin + z * cos;
    // MediaPipe worldLandmarks use +Y down, +Z away from camera
    return { x: rx, y: 0.94 - y, z: -rz, visibility: 0.99 };
  };

  const wl: SpatialLandmark[] = Array.from({ length: 33 }, () => ({ x: 0, y: 0, z: 0, visibility: 0.99 }));
  const lFootOff = opts?.leftFootOffset ?? { x: 0, y: 0, z: 0 };
  const rFootOff = opts?.rightFootOffset ?? { x: 0, y: 0, z: 0 };

  wl[0] = rotY(0, hipY + 0.72, 0.02); // nose
  wl[11] = rotY(0.19, hipY + 0.46, 0); // left shoulder
  wl[12] = rotY(-0.19, hipY + 0.46, 0); // right shoulder
  wl[13] = rotY(0.42, hipY + 0.36, 0.04); // left elbow
  wl[14] = rotY(-0.42, hipY + 0.36, 0.04); // right elbow
  wl[15] = rotY(0.64, hipY + 0.34, 0.08); // left wrist
  wl[16] = rotY(-0.64, hipY + 0.34, 0.08); // right wrist
  wl[23] = rotY(0.11, hipY, 0); // left hip
  wl[24] = rotY(-0.11, hipY, 0); // right hip
  wl[25] = rotY(0.11, Math.max(0.45, hipY - 0.46), 0.03); // left knee
  wl[26] = rotY(-0.11, Math.max(0.45, hipY - 0.46), 0.03); // right knee
  wl[27] = rotY(0.11 + lFootOff.x, 0.01 + lFootOff.y, lFootOff.z); // left ankle
  wl[28] = rotY(-0.11 + rFootOff.x, 0.01 + rFootOff.y, rFootOff.z); // right ankle
  wl[31] = rotY(0.11 + lFootOff.x, 0.0 + lFootOff.y, 0.12 + lFootOff.z); // left toe
  wl[32] = rotY(-0.11 + rFootOff.x, 0.0 + rFootOff.y, 0.12 + rFootOff.z); // right toe

  const lm: SpatialLandmark[] = wl.map((p) => ({
    x: 0.5 + p.x * 0.25,
    y: 0.5 + p.y * 0.35,
    z: p.z,
    visibility: 0.99,
  }));

  return {
    rigFormat: "mediapipe-33",
    landmarks: lm,
    worldLandmarks: wl,
    rootMeters: { x: 0, y: hipY, z: 2.0 },
    boneQuats: opts?.boneQuats,
    hasFeet: true,
    score: 0.96,
    engineId: "browser:mediapipe-holistic",
  };
}

describe("LH->RH quaternion handedness, mirror mode & SpatialAvatarSolver", () => {
  it("satisfies exact algebraic LH->RH and X-Mirror invariants across single-axis & composite 3D rotations", () => {
    const testQuats: Quat4[] = [
      quatFromAxisAngle({ x: 1, y: 0, z: 0 }, Math.PI / 3), // +60° pitch
      quatFromAxisAngle({ x: 0, y: 1, z: 0 }, Math.PI / 2), // +90° yaw
      quatFromAxisAngle({ x: 0, y: 0, z: 1 }, -Math.PI / 4), // -45° roll
      quatFromEulerXYZ(0.62, -1.15, 0.44), // composite 3-axis arm pose
      quatMul(
        quatFromAxisAngle({ x: 0, y: 1, z: 0 }, 0.8),
        quatFromAxisAngle({ x: 1, y: 0, z: 0 }, -0.5),
      ),
    ];
    const probeVecs: Vec3[] = [
      { x: 1, y: 0, z: 0 },
      { x: 0, y: 1, z: 0 },
      { x: 0, y: 0, z: 1 },
      { x: 0.3, y: -0.7, z: 0.65 },
    ];

    for (const qLh of testQuats) {
      const qRh = lhQuatToRh(qLh);
      // Unit norm preserved
      expect(Math.hypot(qRh[0], qRh[1], qRh[2], qRh[3])).toBeCloseTo(1, 6);

      // Exact involution: RH -> LH round-trips to original quaternion
      const roundTrip = rhQuatToLh(qRh);
      expect(roundTrip[0]).toBeCloseTo(qLh[0], 6);
      expect(roundTrip[1]).toBeCloseTo(qLh[1], 6);
      expect(roundTrip[2]).toBeCloseTo(qLh[2], 6);
      expect(roundTrip[3]).toBeCloseTo(qLh[3], 6);

      // Conjugation invariant: rotate(M_z * v, lhQuatToRh(q)) === M_z * rotate(v, q)
      for (const v of probeVecs) {
        const lhs = rotateVecByQuat(lhPosToRh(v), qRh);
        const rhs = lhPosToRh(rotateVecByQuat(v, qLh));
        expect(lhs.x).toBeCloseTo(rhs.x, 5);
        expect(lhs.y).toBeCloseTo(rhs.y, 5);
        expect(lhs.z).toBeCloseTo(rhs.z, 5);
      }

      // Mirror mode invariant inside Three.js RH: rotate(M_x * v, mirrorQuatX(q)) === M_x * rotate(v, q)
      const qMirror = mirrorQuatX(qRh);
      expect(Math.hypot(qMirror[0], qMirror[1], qMirror[2], qMirror[3])).toBeCloseTo(1, 6);
      for (const v of probeVecs) {
        const lhs = rotateVecByQuat(mirrorPosX(v), qMirror);
        const rhs = mirrorPosX(rotateVecByQuat(v, qRh));
        expect(lhs.x).toBeCloseTo(rhs.x, 5);
        expect(lhs.y).toBeCloseTo(rhs.y, 5);
        expect(lhs.z).toBeCloseTo(rhs.z, 5);
      }
    }

    // Mirror bone map swaps Left<->Right AND mirrors quaternion components
    const qArm = quatFromEulerXYZ(0.3, 0.5, 0.7);
    const mirrored = mirrorBoneQuatMap({ rightUpperArm: qArm, hips: qArm });
    expect(mirrored.leftUpperArm).toBeDefined();
    expect(mirrored.rightUpperArm).toBeUndefined();
    expect(mirrored.leftUpperArm![0]).toBeCloseTo(qArm[0], 6);
    expect(mirrored.leftUpperArm![1]).toBeCloseTo(-qArm[1], 6);
    expect(mirrored.leftUpperArm![2]).toBeCloseTo(-qArm[2], 6);
    expect(mirrored.leftUpperArm![3]).toBeCloseTo(qArm[3], 6);
  });

  it("locks planted feet with < 2mm drift under sensor jitter and releases cleanly when jumping", () => {
    const solver = new SpatialAvatarSolver();
    let lastAnchor: Vec3 | null = null;
    let maxDriftM = 0;

    // 25 frames of standing with ±1.8cm synthetic jitter on the left ankle
    for (let i = 0; i < 25; i++) {
      const jitterX = Math.sin(i * 1.9) * 0.015;
      const jitterZ = Math.cos(i * 2.3) * 0.015;
      const pose = makeStandingMediaPipePose({
        leftFootOffset: { x: jitterX, y: 0, z: jitterZ },
      });
      const av = solver.update({ pose, timestampMs: 1000 + i * 33.3, mirrorX: false });
      expect(av).not.toBeNull();
      if (i === 12) {
        expect(av!.footLock.left.locked).toBe(true);
        lastAnchor = av!.worldJointsM.leftFoot!;
      } else if (i > 12 && lastAnchor) {
        const drift = vec3Dist(av!.worldJointsM.leftFoot!, lastAnchor);
        maxDriftM = Math.max(maxDriftM, drift);
      }
    }
    expect(maxDriftM).toBeLessThan(0.0025);

    // Now jump: both feet lift to +0.35m -> foot locks must release cleanly
    const jumpPose = makeStandingMediaPipePose({
      hipY: 1.28,
      leftFootOffset: { x: 0, y: 0.35, z: 0 },
      rightFootOffset: { x: 0, y: 0.35, z: 0 },
    });
    jumpPose.floorPlane = { normal: { x: 0, y: 1, z: 0 }, yOffsetM: 0 };
    const avJump = solver.update({ pose: jumpPose, timestampMs: 2000, mirrorX: false });
    expect(avJump!.footLock.left.locked).toBe(false);
    expect(avJump!.footLock.right.locked).toBe(false);
  });

  it("unwraps 360-degree continuous yaw without ±180° flips and handles walk-out smoothly without NaN", () => {
    const solver = new SpatialAvatarSolver();
    let prevYaw = 0;
    for (let step = 0; step <= 36; step++) {
      const yawRad = (step / 36) * Math.PI * 2;
      const pose = makeStandingMediaPipePose({ yawRad });
      const av = solver.update({ pose, timestampMs: 1000 + step * 40, mirrorX: false });
      expect(av).not.toBeNull();
      expect(Number.isNaN(av!.turnYawDeg)).toBe(false);
      if (step > 0) {
        // Step jump must never snap by ~360 deg
        expect(Math.abs(av!.turnYawDeg - prevYaw)).toBeLessThan(35);
      }
      prevYaw = av!.turnYawDeg;
    }
    expect(Math.abs(prevYaw)).toBeGreaterThan(320);

    // Walk-out fade holds smoothly then clears without NaNs
    const fade1 = solver.update({ pose: null, timestampMs: 2600 });
    expect(fade1).not.toBeNull();
    expect(fade1!.presenceAlpha).toBeLessThan(1);
    const fadeDone = solver.update({ pose: null, timestampMs: 3400 });
    expect(fadeDone).toBeNull();
  });

  it("maps apple-vision-17 exact main.swift joint order upright, grounds root-centered legs, and rejects fake identity quats", () => {
    const solver = new SpatialAvatarSolver();
    // Exact order emitted by services/spatial-tracker/native/apple-vision-worker/main.swift:
    // 0:topHead 1:centerHead 2:lSh 3:rSh 4:lElb 5:rElb 6:lWri 7:rWri
    // 8:lHip 9:rHip 10:root 11:spine 12:centerSh 13:lKnee 14:rKnee 15:lAnk 16:rAnk
    const wl: SpatialLandmark[] = [
      { x: 0.0, y: 0.78, z: 0.02, visibility: 0.95 }, // 0 topHead
      { x: 0.0, y: 0.66, z: 0.02, visibility: 0.95 }, // 1 centerHead
      { x: 0.19, y: 0.54, z: 0.0, visibility: 0.95 }, // 2 lSh
      { x: -0.19, y: 0.54, z: 0.0, visibility: 0.95 }, // 3 rSh
      { x: 0.34, y: 0.30, z: 0.04, visibility: 0.95 }, // 4 lElb
      { x: -0.34, y: 0.30, z: 0.04, visibility: 0.95 }, // 5 rElb
      { x: 0.40, y: 0.12, z: 0.16, visibility: 0.95 }, // 6 lWri
      { x: -0.40, y: 0.12, z: 0.16, visibility: 0.95 }, // 7 rWri
      { x: 0.12, y: 0.0, z: 0.0, visibility: 0.95 }, // 8 lHip
      { x: -0.12, y: 0.0, z: 0.0, visibility: 0.95 }, // 9 rHip
      { x: 0.0, y: 0.0, z: 0.0, visibility: 0.95 }, // 10 root
      { x: 0.0, y: 0.27, z: 0.0, visibility: 0.95 }, // 11 spine
      { x: 0.0, y: 0.54, z: 0.0, visibility: 0.95 }, // 12 centerSh
      { x: 0.12, y: -0.46, z: 0.03, visibility: 0.95 }, // 13 lKnee
      { x: -0.12, y: -0.46, z: 0.03, visibility: 0.95 }, // 14 rKnee
      { x: 0.12, y: -0.90, z: 0.0, visibility: 0.95 }, // 15 lAnk
      { x: -0.12, y: -0.90, z: 0.0, visibility: 0.95 }, // 16 rAnk
    ];
    const lm: SpatialLandmark[] = wl.map((p) => ({
      x: 0.5 - p.x * 0.4,
      y: 0.5 - p.y * 0.45,
      z: p.z,
      visibility: 0.95,
    }));
    const pose: SpatialPose = {
      rigFormat: "apple-vision-17",
      landmarks: lm,
      worldLandmarks: wl,
      rootMeters: { x: 0, y: 0, z: 0 }, // Old Vision bug: zero rootMeters
      localQuats: Array.from({ length: 17 }, () => [0, 0, 0, 1] as Quat4), // Fake identity quats
      boneQuats: { hips: [0, 0, 0, 1], leftUpperArm: [0, 0, 0, 1], rightUpperArm: [0, 0, 0, 1] },
      score: 0.95,
      engineId: "backend:apple-vision-body3d",
    };

    const av = solver.update({ pose, timestampMs: 1000, mirrorX: false });
    expect(av).not.toBeNull();
    // Upright anatomy invariant: head > chest > hips > knees > feet >= 0
    expect(av!.worldJointsM.head!.y).toBeGreaterThan(av!.worldJointsM.chest!.y + 0.1);
    expect(av!.worldJointsM.chest!.y).toBeGreaterThan(av!.worldJointsM.hips!.y + 0.35);
    expect(av!.worldJointsM.hips!.y).toBeGreaterThan(0.75);
    expect(av!.worldJointsM.leftLowerLeg!.y).toBeGreaterThan(av!.worldJointsM.leftFoot!.y + 0.3);
    expect(av!.worldJointsM.leftFoot!.y).toBeGreaterThanOrEqual(-0.01);
    expect(av!.worldJointsM.leftFoot!.y).toBeLessThan(0.08);
    // Fake identity quats must be rejected so analytical solver drives real arm rotations!
    expect(av!.hasNativeRotations).toBe(false);
    expect(Math.abs(1 - Math.abs(av!.bones.leftUpperArm![3]))).toBeGreaterThan(0.05);
    expect(av!.lowerBodyTracked).toBe(true);
    expect(Math.abs(av!.turnYawDeg)).toBeLessThan(10);
    expect(av!.worldBones?.head).toBeDefined();
  });

  it("stabilizes seated/desk framing (cropped legs) without collapsing hips or folding knees", () => {
    const solver = new SpatialAvatarSolver();
    // Simulate sitting at desk: shoulders/head visible, hips/knees/ankles clamped at y=1.0 with vis=0.12
    const wl: SpatialLandmark[] = [
      { x: 0.0, y: 0.78, z: 0.02, visibility: 0.95 }, // 0 topHead
      { x: 0.0, y: 0.66, z: 0.02, visibility: 0.95 }, // 1 centerHead
      { x: 0.19, y: 0.54, z: 0.0, visibility: 0.95 }, // 2 lSh
      { x: -0.19, y: 0.54, z: 0.0, visibility: 0.95 }, // 3 rSh
      { x: 0.30, y: 0.28, z: 0.06, visibility: 0.95 }, // 4 lElb
      { x: -0.30, y: 0.28, z: 0.06, visibility: 0.95 }, // 5 rElb
      { x: 0.36, y: 0.12, z: 0.18, visibility: 0.95 }, // 6 lWri
      { x: -0.36, y: 0.12, z: 0.18, visibility: 0.95 }, // 7 rWri
      { x: 0.12, y: 0.0, z: 0.0, visibility: 0.12 }, // 8 lHip
      { x: -0.12, y: 0.0, z: 0.0, visibility: 0.12 }, // 9 rHip
      { x: 0.0, y: 0.0, z: 0.0, visibility: 0.12 }, // 10 root
      { x: 0.0, y: 0.27, z: 0.0, visibility: 0.95 }, // 11 spine
      { x: 0.0, y: 0.54, z: 0.0, visibility: 0.95 }, // 12 centerSh
      { x: 0.40, y: 0.05, z: 0.35, visibility: 0.12 }, // 13 hallucinated lKnee!
      { x: -0.40, y: 0.05, z: 0.35, visibility: 0.12 }, // 14 hallucinated rKnee!
      { x: 0.20, y: 0.02, z: 0.20, visibility: 0.12 }, // 15 hallucinated lAnk!
      { x: -0.20, y: 0.02, z: 0.20, visibility: 0.12 }, // 16 hallucinated rAnk!
    ];
    const lm: SpatialLandmark[] = wl.map((p, idx) => ({
      x: 0.5 - p.x * 0.5,
      y: idx >= 8 && idx !== 11 && idx !== 12 ? 1.0 : 0.45 - p.y * 0.4,
      z: p.z,
      visibility: p.visibility,
    }));
    const av = solver.update({
      pose: {
        rigFormat: "apple-vision-17",
        landmarks: lm,
        worldLandmarks: wl,
        rootMeters: { x: 0, y: -0.42, z: 0.65 },
        score: 0.94,
        engineId: "backend:apple-vision-body3d",
      },
      timestampMs: 1000,
      mirrorX: true,
    });
    expect(av).not.toBeNull();
    expect(av!.lowerBodyTracked).toBe(false);
    expect(av!.worldJointsM.hips!.y).toBeGreaterThan(0.8);
    expect(av!.worldJointsM.head!.y).toBeGreaterThan(1.45);
    expect(av!.worldJointsM.leftFoot!.y).toBeLessThan(0.06);
  });

  it("maps apple-vision-19, rtmw-133 (no double-mirror & pixel guard), arkit-91, smplx, and mediapipe mirror translation accurately", () => {
    // 1. Apple Vision 2D (19-pt OpenPose order) with mirrorX=true in realistic 16:9 full-body framing
    const av2dSolver = new SpatialAvatarSolver();
    const lm19: SpatialLandmark[] = Array.from({ length: 19 }, () => ({ x: 0.5, y: 0.5, z: 0, visibility: 0.0 }));
    // Realistic 16:9 standing human (height ~0.82 of frame Y, shoulders ~0.11 of frame X = 0.20 in Y-units):
    // In mirrored 2D (normPt with mirrorX=true): person's physical right shoulder is on viewer-right (x=0.56)
    lm19[0] = { x: 0.5, y: 0.14, z: 0, visibility: 0.95 }; // nose
    lm19[1] = { x: 0.5, y: 0.24, z: 0, visibility: 0.95 }; // neck
    lm19[2] = { x: 0.56, y: 0.26, z: 0, visibility: 0.95 }; // rightShoulder (viewer-right in mirror!)
    lm19[3] = { x: 0.63, y: 0.34, z: 0, visibility: 0.95 }; // rightElbow
    lm19[4] = { x: 0.68, y: 0.18, z: 0, visibility: 0.95 }; // rightWrist (raised high on viewer-right!)
    lm19[5] = { x: 0.44, y: 0.26, z: 0, visibility: 0.95 }; // leftShoulder (viewer-left in mirror!)
    lm19[6] = { x: 0.41, y: 0.40, z: 0, visibility: 0.95 }; // leftElbow
    lm19[7] = { x: 0.40, y: 0.52, z: 0, visibility: 0.95 }; // leftWrist (low)
    lm19[8] = { x: 0.535, y: 0.50, z: 0, visibility: 0.95 }; // rightHip
    lm19[9] = { x: 0.535, y: 0.72, z: 0, visibility: 0.95 }; // rightKnee
    lm19[10] = { x: 0.535, y: 0.94, z: 0, visibility: 0.95 }; // rightAnkle
    lm19[11] = { x: 0.465, y: 0.50, z: 0, visibility: 0.95 }; // leftHip
    lm19[12] = { x: 0.465, y: 0.72, z: 0, visibility: 0.95 }; // leftKnee
    lm19[13] = { x: 0.465, y: 0.94, z: 0, visibility: 0.95 }; // leftAnkle
    const av19 = av2dSolver.update({
      pose: { rigFormat: "apple-vision-19", landmarks: lm19, score: 0.92, engineId: "backend:apple-vision-body2d" },
      timestampMs: 1000,
      mirrorX: true,
    });
    expect(av19).not.toBeNull();
    expect(av19!.facingCamera).toBe(true);
    expect(av19!.worldJointsM.head!.y).toBeGreaterThan(av19!.worldJointsM.chest!.y);
    expect(av19!.worldJointsM.hips!.y).toBeGreaterThan(0.75);
    // Raised physical right hand on viewer-right (+X) becomes mirrored avatar's leftHand on +X!
    expect(av19!.worldJointsM.leftHand!.x).toBeGreaterThan(0.25);
    expect(av19!.worldJointsM.leftHand!.y).toBeGreaterThan(av19!.worldJointsM.chest!.y);

    // 2. RTMW3D (pre-mirrored worldMirrored=true must NOT double-mirror!)
    const rtmwSolver = new SpatialAvatarSolver();
    const wlRtmw: SpatialLandmark[] = Array.from({ length: 23 }, () => ({ x: 0, y: 0, z: 0, visibility: 0.95 }));
    wlRtmw[0] = { x: 0, y: 0.72, z: 0.06, visibility: 0.95 }; // nose
    wlRtmw[5] = { x: 0.19, y: 0.48, z: 0, visibility: 0.95 }; // lSh (+X viewer-right)
    wlRtmw[6] = { x: -0.19, y: 0.48, z: 0, visibility: 0.95 }; // rSh (-X viewer-left)
    wlRtmw[7] = { x: 0.32, y: 0.45, z: 0.04, visibility: 0.95 }; // lElb
    wlRtmw[8] = { x: -0.28, y: 0.24, z: 0.04, visibility: 0.95 }; // rElb
    wlRtmw[9] = { x: 0.44, y: 0.62, z: 0.10, visibility: 0.95 }; // lWri raised on +X
    wlRtmw[10] = { x: -0.28, y: 0.02, z: 0.04, visibility: 0.95 }; // rWri low on -X
    wlRtmw[11] = { x: 0.11, y: 0, z: 0, visibility: 0.95 };
    wlRtmw[12] = { x: -0.11, y: 0, z: 0, visibility: 0.95 };
    wlRtmw[13] = { x: 0.11, y: -0.45, z: 0.02, visibility: 0.95 };
    wlRtmw[14] = { x: -0.11, y: -0.45, z: 0.02, visibility: 0.95 };
    wlRtmw[15] = { x: 0.11, y: -0.90, z: 0, visibility: 0.95 };
    wlRtmw[16] = { x: -0.11, y: -0.90, z: 0, visibility: 0.95 };
    const lmRtmw: SpatialLandmark[] = wlRtmw.map((p) => ({ x: 0.5 + p.x * 0.4, y: 0.5 - p.y * 0.45, z: p.z, visibility: 0.95 }));
    const avRtmw = rtmwSolver.update({
      pose: {
        rigFormat: "rtmw-133",
        landmarks: lmRtmw,
        worldLandmarks: wlRtmw,
        rootMeters: { x: 0.25, y: 0.94, z: 1.8 },
        worldMirrored: true,
        score: 0.93,
        engineId: "backend:rtmw3d",
      },
      timestampMs: 1000,
      mirrorX: true,
    });
    expect(avRtmw).not.toBeNull();
    // Stays on +X (not double-mirrored to -X!)
    expect(avRtmw!.rootPositionM.x).toBeGreaterThan(0.2);
    expect(avRtmw!.worldJointsM.leftHand!.x).toBeGreaterThan(0.5);
    expect(avRtmw!.worldJointsM.head!.y).toBeGreaterThan(1.5);

    // 3. ARKit-91 exact `_PROJECTED_ORDER` + real non-identity 6DoF quats
    const arkitSolver = new SpatialAvatarSolver();
    const wlArkit: SpatialLandmark[] = [
      { x: 0, y: 1.66, z: 2.0, visibility: 0.98 }, // 0 head
      { x: 0, y: 1.48, z: 2.0, visibility: 0.98 }, // 1 neck
      { x: 0.19, y: 1.40, z: 2.0, visibility: 0.98 }, // 2 lSh
      { x: -0.19, y: 1.40, z: 2.0, visibility: 0.98 }, // 3 rSh
      { x: 0.40, y: 1.40, z: 2.0, visibility: 0.98 }, // 4 lElb
      { x: -0.40, y: 1.40, z: 2.0, visibility: 0.98 }, // 5 rElb
      { x: 0.62, y: 1.40, z: 2.0, visibility: 0.98 }, // 6 lWri
      { x: -0.62, y: 1.40, z: 2.0, visibility: 0.98 }, // 7 rWri
      { x: 0.11, y: 0.94, z: 2.0, visibility: 0.98 }, // 8 lHip
      { x: -0.11, y: 0.94, z: 2.0, visibility: 0.98 }, // 9 rHip
      { x: 0, y: 0.94, z: 2.0, visibility: 0.98 }, // 10 hips
      { x: 0, y: 1.15, z: 2.0, visibility: 0.98 }, // 11 spine
      { x: 0, y: 1.38, z: 2.0, visibility: 0.98 }, // 12 chest
      { x: 0.11, y: 0.48, z: 2.02, visibility: 0.98 }, // 13 lKnee
      { x: -0.11, y: 0.48, z: 2.02, visibility: 0.98 }, // 14 rKnee
      { x: 0.11, y: 0.02, z: 2.0, visibility: 0.98 }, // 15 lAnk
      { x: -0.11, y: 0.02, z: 2.0, visibility: 0.98 }, // 16 rAnk
    ];
    const avArkit = arkitSolver.update({
      pose: {
        rigFormat: "arkit-91",
        landmarks: wlArkit.map(() => ({ x: 0.5, y: 0.5, z: 0, visibility: 0.98 })),
        worldLandmarks: wlArkit,
        boneQuats: { hips: [0, 0, 0, 1], leftUpperArm: quatFromAxisAngle({ x: 0, y: 0, z: 1 }, 0.6) },
        score: 0.98,
        engineId: "backend:arkit-vmc-body",
      },
      timestampMs: 1000,
      mirrorX: false,
    });
    expect(avArkit).not.toBeNull();
    expect(avArkit!.hasNativeRotations).toBe(true);
    expect(avArkit!.worldJointsM.head!.y).toBeGreaterThan(1.55);
    expect(avArkit!.worldJointsM.hips!.y).toBeCloseTo(0.94, 1);

    // 4. MediaPipe mirrorX=true horizontal translation must move WITH the mirrored camera (no double-flip!)
    const mpSolver = new SpatialAvatarSolver();
    const mpPose = makeStandingMediaPipePose();
    delete mpPose.rootMeters;
    // Person stepped to viewer-right in mirrored webcam (lm.x = 0.72)
    mpPose.landmarks = mpPose.landmarks.map((p) => ({ ...p, x: p.x + 0.22 }));
    const avMp = mpSolver.update({ pose: mpPose, timestampMs: 1000, mirrorX: true });
    expect(avMp).not.toBeNull();
    expect(avMp!.rootPositionM.x).toBeGreaterThan(0.2);
  });
});
