import type { GymScenarioPlugin } from "../../../core/plugin-types";
import type { SpatialLandmark } from "../../../protocol";
import { getPoseRigSchema, isLandmarkInViewport, isLandmarkVisible } from "../../../processors/pose-rig-schema";
import { drawPoseSkeletons, fillRoundRect, strokeRoundRect } from "../../helpers";

function angle3Deg(a: SpatialLandmark | undefined, b: SpatialLandmark | undefined, c: SpatialLandmark | undefined): number | null {
  if (!isLandmarkVisible(a, 0.25) || !isLandmarkVisible(b, 0.25) || !isLandmarkVisible(c, 0.25)) return null;
  const v1x = a.x - b.x;
  const v1y = a.y - b.y;
  const v2x = c.x - b.x;
  const v2y = c.y - b.y;
  const l1 = Math.hypot(v1x, v1y);
  const l2 = Math.hypot(v2x, v2y);
  if (l1 < 1e-4 || l2 < 1e-4) return null;
  const cos = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (l1 * l2)));
  return Math.round((Math.acos(cos) * 180) / Math.PI);
}

interface PoseBiomechanicsState {
  rigFormat: string;
  bodyHeightM: number | null;
  lElbowDeg: number | null;
  rElbowDeg: number | null;
  lKneeDeg: number | null;
  rKneeDeg: number | null;
  shoulderTiltDeg: number;
  postureStatus: "GOOD" | "SLOUCH" | "TILTED";
  slouchSec: number;
  feetGrounded: boolean;
  airTimeMs: number;
  peakAirMs: number;
  floorPos: { x: number; z: number } | null;
  poseChallengeIdx: number;
  poseMatchPct: number;
  poseStreak: number;
}

const POSE_TARGETS = [
  { name: "T-Pose", cue: "Extend both arms straight out horizontally" },
  { name: "Hands Up", cue: "Raise both wrists above head level" },
  { name: "Left Salute", cue: "Bend left elbow < 95° while right arm rests" },
] as const;

export const soloPoseBiomechanicsScenario: GymScenarioPlugin<PoseBiomechanicsState> = {
  id: "solo-pose-biomechanics",
  kind: "solo",
  dimensionId: "pose:biomechanics",
  requestedSignals: ["jointRotations"],
  title: "3D Biomechanics Goniometer, Posture Coach & Floor Map",
  shortTitle: "Biomechanics",
  tagline: "Live joint flexion angles, standing height (m), ergonomic desk posture coach, foot contact & camera-floor (X, Z) map",
  coachingText: "Stand back or sit tall — check live elbow/knee angles, shoulder tilt, posture coach & 3D floor-plane tracker",
  categories: ["pose"],
  defaultBackdrop: "ar-camera",
  recommendedClip: "full-body-feet-mocap",
  badge: "AR",
  stageTools: ["center-head"],
  stageLayerOverrides: { pose: true },
  hideGlobalReticle: true,
  createState: () => ({
    rigFormat: "—",
    bodyHeightM: null,
    lElbowDeg: null,
    rElbowDeg: null,
    lKneeDeg: null,
    rKneeDeg: null,
    shoulderTiltDeg: 0,
    postureStatus: "GOOD",
    slouchSec: 0,
    feetGrounded: true,
    airTimeMs: 0,
    peakAirMs: 0,
    floorPos: null,
    poseChallengeIdx: 0,
    poseMatchPct: 0,
    poseStreak: 0,
  }),
  step: (state, frame, { dtSec }) => {
    const pose = frame.pose ?? frame.poses?.[0] ?? null;
    if (pose && pose.landmarks.length >= 14) {
      state.rigFormat = pose.rigFormat;
      state.bodyHeightM = pose.bodyHeightM ?? frame.avatar?.scaleHeightM ?? null;
      const schema = getPoseRigSchema(pose.rigFormat);
      const lms = pose.landmarks;
      state.lElbowDeg = angle3Deg(lms[schema.leftShoulder], lms[schema.leftElbow], lms[schema.leftWrist]);
      state.rElbowDeg = angle3Deg(lms[schema.rightShoulder], lms[schema.rightElbow], lms[schema.rightWrist]);
      state.lKneeDeg =
        isLandmarkInViewport(lms[schema.leftKnee]) && isLandmarkInViewport(lms[schema.leftAnkle])
          ? angle3Deg(lms[schema.leftHip], lms[schema.leftKnee], lms[schema.leftAnkle])
          : null;
      state.rKneeDeg =
        isLandmarkInViewport(lms[schema.rightKnee]) && isLandmarkInViewport(lms[schema.rightAnkle])
          ? angle3Deg(lms[schema.rightHip], lms[schema.rightKnee], lms[schema.rightAnkle])
          : null;

      const lSh = lms[schema.leftShoulder];
      const rSh = lms[schema.rightShoulder];
      const head = lms[schema.head];
      if (isLandmarkVisible(lSh, 0.25) && isLandmarkVisible(rSh, 0.25)) {
        const tilt = (Math.atan2(rSh.y - lSh.y, Math.max(0.02, Math.abs(rSh.x - lSh.x))) * 180) / Math.PI;
        state.shoulderTiltDeg = Number(tilt.toFixed(1));
        const shMidY = (lSh.y + rSh.y) * 0.5;
        const shSpan = Math.max(0.05, Math.hypot(rSh.x - lSh.x, rSh.y - lSh.y));
        const neckRatio = isLandmarkVisible(head, 0.25) ? (shMidY - head.y) / shSpan : 0.6;
        if (Math.abs(tilt) > 8.5) {
          state.postureStatus = "TILTED";
          state.slouchSec += dtSec;
        } else if (neckRatio < 0.36) {
          state.postureStatus = "SLOUCH";
          state.slouchSec += dtSec;
        } else {
          state.postureStatus = "GOOD";
          state.slouchSec = Math.max(0, state.slouchSec - dtSec * 0.5);
        }
      }

      // Floor plane (X, Z) from solved avatar, rootMeters, or cameraOriginMatrix
      if (frame.avatar) {
        state.floorPos = { x: frame.avatar.rootPositionM.x, z: frame.avatar.rootPositionM.z };
      } else if (pose.rootMeters && (Math.abs(pose.rootMeters.z) > 0.05 || Math.abs(pose.rootMeters.x) > 0.01)) {
        state.floorPos = { x: pose.rootMeters.x, z: Math.abs(pose.rootMeters.z) };
      } else if (pose.cameraOriginMatrix && pose.cameraOriginMatrix.length >= 16) {
        state.floorPos = { x: pose.cameraOriginMatrix[12], z: Math.abs(pose.cameraOriginMatrix[14]) };
      }

      // Jump / foot-ground contact (respecting seated/upper-body mode!)
      const lAnk = lms[schema.leftAnkle];
      const rAnk = lms[schema.rightAnkle];
      const legsVisible = isLandmarkInViewport(lAnk, 0.3) || isLandmarkInViewport(rAnk, 0.3);
      const grounded = !legsVisible || !lAnk || !rAnk || Math.max(lAnk.y, rAnk.y) > 0.78;
      state.feetGrounded = grounded;
      if (!grounded) {
        state.airTimeMs += dtSec * 1000;
        if (state.airTimeMs > state.peakAirMs) state.peakAirMs = state.airTimeMs;
      } else {
        state.airTimeMs = 0;
      }

      // Pose challenge match
      const target = POSE_TARGETS[state.poseChallengeIdx % POSE_TARGETS.length];
      let match = 0;
      const lWri = lms[schema.leftWrist];
      const rWri = lms[schema.rightWrist];
      if (target.name === "T-Pose" && isLandmarkVisible(lSh) && isLandmarkVisible(rSh) && isLandmarkVisible(lWri) && isLandmarkVisible(rWri)) {
        const horiz = Math.abs(lWri.y - lSh.y) < 0.14 && Math.abs(rWri.y - rSh.y) < 0.14;
        const spread = Math.abs(lWri.x - rWri.x) > Math.abs(lSh.x - rSh.x) * 1.9;
        match = (horiz ? 0.5 : 0.15) + (spread ? 0.5 : 0.15);
      } else if (target.name === "Hands Up" && isLandmarkVisible(head) && isLandmarkVisible(lWri) && isLandmarkVisible(rWri)) {
        match = (lWri.y < head.y ? 0.5 : 0.1) + (rWri.y < head.y ? 0.5 : 0.1);
      } else if (target.name === "Left Salute" && state.lElbowDeg !== null) {
        match = state.lElbowDeg < 98 ? 1 : Math.max(0, 1 - (state.lElbowDeg - 98) / 70);
      }
      state.poseMatchPct = Math.round(match * 100);
      if (state.poseMatchPct >= 88) {
        state.poseStreak += 1;
        state.poseChallengeIdx = (state.poseChallengeIdx + 1) % POSE_TARGETS.length;
      }
    }

    return {
      statusLine: `${state.rigFormat} · Posture ${state.postureStatus} (Tilt ${state.shoulderTiltDeg}°) · Elbows ${state.lElbowDeg ?? "—"}/${state.rElbowDeg ?? "—"}°${state.bodyHeightM ? ` · Height ${state.bodyHeightM.toFixed(2)}m` : ""}`,
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: (ctx, state, frame, viewport) => {
    const { width: w } = viewport;
    drawPoseSkeletons(ctx, frame, viewport);

    // Top-left Ergonomic Posture & Goniometer Card
    ctx.save();
    ctx.fillStyle = "rgba(8, 12, 20, 0.88)";
    ctx.strokeStyle =
      state.postureStatus === "GOOD" ? "rgba(52, 211, 153, 0.4)" : "rgba(245, 158, 11, 0.55)";
    fillRoundRect(ctx, 16, 48, 246, 134, 12);
    strokeRoundRect(ctx, 16, 48, 246, 134, 12);

    ctx.fillStyle = state.postureStatus === "GOOD" ? "#6ee7b7" : "#fbbf24";
    ctx.font = "700 10.5px ui-monospace, monospace";
    ctx.fillText(
      `POSTURE: ${state.postureStatus} · TILT ${state.shoulderTiltDeg}°`,
      26,
      68,
    );
    ctx.fillStyle = "#cbd5e1";
    ctx.font = "600 9.5px ui-monospace, monospace";
    ctx.fillText(
      `ELBOWS  L ${state.lElbowDeg ?? "—"}°   R ${state.rElbowDeg ?? "—"}°`,
      26,
      90,
    );
    ctx.fillText(
      `KNEES   L ${state.lKneeDeg ?? "—"}°   R ${state.rKneeDeg ?? "—"}°`,
      26,
      108,
    );
    ctx.fillStyle = "#38bdf8";
    ctx.fillText(
      `HEIGHT: ${state.bodyHeightM ? `${state.bodyHeightM.toFixed(2)} m` : "— (Body3D ANE)"}`,
      26,
      128,
    );
    ctx.fillStyle = "#a78bfa";
    ctx.fillText(
      `FEET: ${state.feetGrounded ? "GROUNDED" : "AIRBORNE"} · PEAK AIR ${Math.round(state.peakAirMs)}ms`,
      26,
      146,
    );
    const target = POSE_TARGETS[state.poseChallengeIdx % POSE_TARGETS.length];
    ctx.fillStyle = "#f8fafc";
    ctx.fillText(`CHALLENGE: ${target.name} (${state.poseMatchPct}%) ★${state.poseStreak}`, 26, 168);

    // Top-Right Top-Down Floor-Plane (X, Z) Radar
    const mapSize = 112;
    const mx = w - mapSize - 16;
    const my = 48;
    ctx.fillStyle = "rgba(8, 12, 20, 0.86)";
    ctx.strokeStyle = "rgba(167, 139, 250, 0.35)";
    fillRoundRect(ctx, mx, my, mapSize, mapSize, 12);
    strokeRoundRect(ctx, mx, my, mapSize, mapSize, 12);
    ctx.fillStyle = "#c4b5fd";
    ctx.font = "600 8.5px ui-monospace, monospace";
    ctx.fillText("FLOOR (X, Z)", mx + 10, my + 16);
    // Camera apex at bottom center
    ctx.fillStyle = "#38bdf8";
    ctx.beginPath();
    ctx.arc(mx + mapSize * 0.5, my + mapSize - 12, 4, 0, Math.PI * 2);
    ctx.fill();
    if (state.floorPos) {
      const px = mx + mapSize * 0.5 + Math.max(-1.8, Math.min(1.8, state.floorPos.x)) * 22;
      const py = my + mapSize - 18 - Math.max(0.3, Math.min(4.0, state.floorPos.z)) * 20;
      ctx.fillStyle = "#34d399";
      ctx.beginPath();
      ctx.arc(px, py, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#e2e8f0";
      ctx.fillText(`${state.floorPos.z.toFixed(1)}m`, mx + 10, my + mapSize - 8);
    }
    ctx.restore();
  },
};
