import type { GymScenarioPlugin } from "../../../core/plugin-types";
import { fillRoundRect, strokeRoundRect } from "../../helpers";

interface PointTrackGymState {
  lockedFrames: number;
  lostFrames: number;
  peakConfidence: number;
}

export const soloPointTrackScenario: GymScenarioPlugin<PointTrackGymState> = {
  id: "solo-pointTrack",
  kind: "solo",
  title: "Sticky AR Tag — Click-to-Track Anything",
  shortTitle: "Point Track",
  tagline: "Click anywhere on the camera feed to stick a persistent AR pin & motion ribbon onto any object",
  coachingText: "Click any object (mug, phone, corner, hand) directly on the video feed to lock a sticky AR tag onto it",
  categories: ["pointTrack"],
  defaultBackdrop: "ar-camera",
  recommendedClip: "workspace-objects-tags",
  stageTools: ["point-track-seed"],
  badge: "AR",
  stageLayerOverrides: { pointTrack: true },
  createState: () => ({
    lockedFrames: 0,
    lostFrames: 0,
    peakConfidence: 0,
  }),
  step: (state, frame) => {
    const pt = frame.pointTrack;
    if (pt?.active) {
      state.lockedFrames += 1;
      state.peakConfidence = Math.max(state.peakConfidence, pt.confidence);
    } else if (pt?.seedPoint) {
      state.lostFrames += 1;
    }
    return {
      statusLine: pt?.active
        ? `Locked ✓ · Conf ${Math.round(pt.confidence * 100)}% · Trail ${pt.trail.length} pts · Frames ${state.lockedFrames}`
        : "Click anywhere on the stage to drop a sticky AR tracking pin",
    };
  },
  render: (ctx, state, frame, viewport) => {
    const { height: h } = viewport;
    const pt = frame.pointTrack;

    ctx.save();
    ctx.fillStyle = "rgba(8, 12, 20, 0.88)";
    ctx.strokeStyle = pt?.active ? "rgba(52, 211, 153, 0.45)" : "rgba(148, 163, 184, 0.3)";
    ctx.lineWidth = 1;
    fillRoundRect(ctx, 16, h - 88, 336, 72, 12);
    strokeRoundRect(ctx, 16, h - 88, 336, 72, 12);
    ctx.fillStyle = pt?.active ? "#6ee7b7" : "#e2e8f0";
    ctx.font = "600 10.5px ui-monospace, monospace";
    ctx.fillText(
      pt?.active
        ? `STICKY PIN LOCKED · CONF ${Math.round(pt.confidence * 100)}%`
        : "CLICK ANYWHERE ON VIDEO TO STICK A TAG",
      28,
      h - 66,
    );
    ctx.fillStyle = "#94a3b8";
    ctx.font = "10px ui-monospace, monospace";
    ctx.fillText(
      pt?.bbox
        ? `BOX (${Math.round(pt.bbox.x * 100)}%, ${Math.round(pt.bbox.y * 100)}%) · TRAIL: ${pt.trail.length} · FRAMES: ${state.lockedFrames}`
        : "Supports Browser NCC (<2ms), Apple Vision ANE & OpenCV CSRT",
      28,
      h - 44,
    );
    ctx.restore();
  },
};
