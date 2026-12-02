import type { GymScenarioPlugin } from "../../../core/plugin-types";
import { drawPoseSkeletons, fillRoundRect, strokeRoundRect } from "../../helpers";

type ReachPadId = "left" | "overhead" | "right";

interface PoseReachState {
  leanX: number;
  activePad: ReachPadId;
  hits: number;
  holdProgress: number;
  leftRaised: boolean;
  rightRaised: boolean;
  flashPad: ReachPadId | null;
  flashUntilMs: number;
}

const PAD_SEQUENCE: readonly ReachPadId[] = ["left", "overhead", "right"];

function resolvePoseJoints(lms: ReadonlyArray<{ x: number; y: number }>) {
  // MediaPipe/Holistic 33-pt vs COCO/Apple Vision 17-19pt
  if (lms.length >= 25) {
    return { lShoulder: lms[11], rShoulder: lms[12], lWrist: lms[15], rWrist: lms[16] };
  }
  if (lms.length >= 11) {
    return { lShoulder: lms[5], rShoulder: lms[6], lWrist: lms[9], rWrist: lms[10] };
  }
  return null;
}

export const soloPoseReachScenario: GymScenarioPlugin<PoseReachState> = {
  id: "solo-pose-reach",
  kind: "solo",
  dimensionId: "pose:steer-reach",
  title: "Body Lean Steer & Arm-Reach Targets",
  shortTitle: "Body Steer & Reach",
  tagline: "Lean torso left/right to glide a cursor & raise either arm to pop glowing side/overhead pads",
  coachingText:
    "Lean left or right to steer the glide marker, and raise your left, right, or both arms to pop the highlighted pad",
  categories: ["pose"],
  defaultBackdrop: "canvas-pip",
  recommendedClip: "full-body-feet-mocap",
  hideGlobalReticle: true,
  stageLayerOverrides: { pose: true },
  createState: () => ({
    leanX: 0.5,
    activePad: "left",
    hits: 0,
    holdProgress: 0,
    leftRaised: false,
    rightRaised: false,
    flashPad: null,
    flashUntilMs: 0,
  }),
  step: (state, frame, { dtSec, nowMs }) => {
    const safeDt = Math.max(0.004, Math.min(0.06, dtSec));
    const lms = frame.pose?.landmarks;
    const joints = lms ? resolvePoseJoints(lms) : null;

    if (joints && joints.lShoulder && joints.rShoulder && joints.lWrist && joints.rWrist) {
      const shoulderMidX = (joints.lShoulder.x + joints.rShoulder.x) * 0.5;
      const shoulderMidY = (joints.lShoulder.y + joints.rShoulder.y) * 0.5;
      const shoulderSpan = Math.max(0.08, Math.abs(joints.rShoulder.x - joints.lShoulder.x));
      // Smooth body-lean steering normalized across the viewport
      const targetLean = Math.max(0.08, Math.min(0.92, 0.5 + (shoulderMidX - 0.5) * 1.85));
      state.leanX += (targetLean - state.leanX) * Math.min(1, safeDt * 9);

      const raiseThreshold = shoulderMidY - shoulderSpan * 0.22;
      state.leftRaised = joints.lWrist.y < raiseThreshold;
      state.rightRaised = joints.rWrist.y < raiseThreshold;

      const matchesActive =
        (state.activePad === "left" && state.leftRaised && !state.rightRaised) ||
        (state.activePad === "right" && state.rightRaised && !state.leftRaised) ||
        (state.activePad === "overhead" && state.leftRaised && state.rightRaised);

      if (matchesActive) {
        state.holdProgress = Math.min(1, state.holdProgress + safeDt * 2.8);
        if (state.holdProgress >= 1) {
          state.hits += 1;
          state.flashPad = state.activePad;
          state.flashUntilMs = nowMs + 700;
          state.activePad = PAD_SEQUENCE[state.hits % PAD_SEQUENCE.length];
          state.holdProgress = 0;
        }
      } else {
        state.holdProgress = Math.max(0, state.holdProgress - safeDt * 2.2);
      }
    } else {
      state.leftRaised = false;
      state.rightRaised = false;
      state.holdProgress = Math.max(0, state.holdProgress - safeDt * 2);
    }

    const leanPct = Math.round((state.leanX - 0.5) * 200);
    const padLabel =
      state.activePad === "overhead"
        ? "Both Arms Up"
        : state.activePad === "left"
          ? "Raise Left Arm"
          : "Raise Right Arm";
    return {
      statusLine: frame.pose
        ? `Pads Hit: ${state.hits} · Next: ${padLabel} · Lean ${leanPct >= 0 ? `+${leanPct}` : leanPct}%`
        : "Step into view so the body skeleton locks onto your shoulders & arms",
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: (ctx, state, frame, viewport) => {
    const { width: w, height: h } = viewport;
    const now = performance.now();

    drawPoseSkeletons(ctx, frame, viewport);

    const pads: Array<{ id: ReachPadId; label: string; x: number; y: number; color: string }> = [
      { id: "left", label: "LEFT ARM", x: w * 0.22, y: h * 0.34, color: "#34d399" },
      { id: "overhead", label: "BOTH UP", x: w * 0.5, y: h * 0.22, color: "#a78bfa" },
      { id: "right", label: "RIGHT ARM", x: w * 0.78, y: h * 0.34, color: "#38bdf8" },
    ];

    for (const pad of pads) {
      const isTarget = state.activePad === pad.id;
      const isFlashing = state.flashPad === pad.id && state.flashUntilMs > now;
      const r = isTarget ? 44 : 34;

      ctx.save();
      ctx.beginPath();
      ctx.arc(pad.x, pad.y, r, 0, Math.PI * 2);
      ctx.fillStyle = isFlashing
        ? "rgba(52, 211, 153, 0.36)"
        : isTarget
          ? `${pad.color}28`
          : "rgba(255, 255, 255, 0.04)";
      ctx.fill();
      ctx.strokeStyle = isFlashing ? "#34d399" : isTarget ? pad.color : "rgba(255,255,255,0.16)";
      ctx.lineWidth = isTarget || isFlashing ? 2.5 : 1.2;
      ctx.stroke();

      if (isTarget && state.holdProgress > 0.01) {
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 3.5;
        ctx.beginPath();
        ctx.arc(pad.x, pad.y, r + 5, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * state.holdProgress);
        ctx.stroke();
      }

      ctx.textAlign = "center";
      ctx.fillStyle = isTarget || isFlashing ? "#ffffff" : "rgba(255,255,255,0.48)";
      ctx.font = "600 10px ui-monospace, monospace";
      ctx.fillText(isFlashing ? "HIT ✓" : pad.label, pad.x, pad.y + 4);
      ctx.restore();
    }

    // Bottom lean-steering glider track
    const barW = Math.min(340, w - 48);
    const barX = (w - barW) * 0.5;
    const barY = h - 46;
    ctx.save();
    ctx.fillStyle = "rgba(8, 12, 20, 0.86)";
    ctx.strokeStyle = "rgba(167, 139, 250, 0.3)";
    ctx.lineWidth = 1;
    fillRoundRect(ctx, barX, barY, barW, 24, 12);
    strokeRoundRect(ctx, barX, barY, barW, 24, 12);
    ctx.strokeStyle = "rgba(255,255,255,0.16)";
    ctx.beginPath();
    ctx.moveTo(barX + barW * 0.5, barY + 4);
    ctx.lineTo(barX + barW * 0.5, barY + 20);
    ctx.stroke();
    const knobX = barX + 12 + state.leanX * (barW - 24);
    ctx.fillStyle = "#a78bfa";
    ctx.beginPath();
    ctx.arc(knobX, barY + 12, 7.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.textAlign = "center";
    ctx.fillStyle = "#cbd5e1";
    ctx.font = "600 10px ui-monospace, monospace";
    ctx.fillText(`BODY LEAN STEER · PADS HIT: ${state.hits}`, w * 0.5, barY - 8);
    ctx.restore();
    ctx.textAlign = "left";
  },
};
