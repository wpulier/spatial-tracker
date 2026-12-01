import type { GymScenarioPlugin } from "../../../core/plugin-types";
import { fillRoundRect, strokeRoundRect } from "../../helpers";

interface SayPointTrackState {
  groundedCount: number;
  trackLocked: boolean;
  lastPrompt: string;
}

export const stackSayPointTrackScenario: GymScenarioPlugin<SayPointTrackState> = {
  id: "stack-say-point-track",
  kind: "stacked",
  title: "Say → Point → Track Anything",
  shortTitle: "Say->Track",
  tagline: "Ground any object by phrase or voice, then immediately lock a persistent sticky AR tracker onto it",
  coachingText: "Type a phrase in Ground above (or click any object directly) to pinpoint and track it continuously",
  categories: ["acoustic", "grounding", "pointTrack", "hands"],
  defaultStackId: "say-point-track",
  defaultBackdrop: "ar-camera",
  recommendedClip: "workspace-objects-tags",
  relevantActions: ["aim", "select"],
  stageTools: ["grounding-prompt", "point-track-seed", "mic-vad"],
  badge: "STACK",
  stageLayerOverrides: { grounding: true, pointTrack: true, hands: true },
  createState: () => ({
    groundedCount: 0,
    trackLocked: false,
    lastPrompt: "",
  }),
  step: (state, frame) => {
    const gr = frame.grounding;
    const pt = frame.pointTrack;
    state.groundedCount = (gr?.points.length ?? 0) + (gr?.boxes.length ?? 0);
    state.trackLocked = Boolean(pt?.active);
    if (gr?.prompt) state.lastPrompt = gr.prompt;
    return {
      statusLine: `Grounded: ${state.groundedCount} · Sticky Track: ${state.trackLocked ? `Locked (${Math.round((pt?.confidence ?? 0) * 100)}%)` : "Click object or run Ground"}`,
    };
  },
  render: (ctx, state, frame, viewport) => {
    const { height: h } = viewport;
    ctx.save();
    ctx.fillStyle = "rgba(8, 12, 20, 0.88)";
    ctx.strokeStyle = "rgba(56, 189, 248, 0.4)";
    ctx.lineWidth = 1;
    fillRoundRect(ctx, 16, h - 88, 344, 72, 12);
    strokeRoundRect(ctx, 16, h - 88, 344, 72, 12);
    ctx.fillStyle = "#7dd3fc";
    ctx.font = "600 10.5px ui-monospace, monospace";
    ctx.fillText(
      `SAY → POINT → TRACK · PINS: ${state.groundedCount} · LOCK: ${state.trackLocked ? "YES" : "NO"}`,
      28,
      h - 66,
    );
    ctx.fillStyle = "#e2e8f0";
    ctx.font = "10px ui-monospace, monospace";
    ctx.fillText(
      (state.lastPrompt
        ? `Prompt: "${state.lastPrompt}" · Trail: ${frame.pointTrack?.trail.length ?? 0} pts`
        : "Type a phrase above or click any object to lock a sticky pin").slice(0, 48),
      28,
      h - 44,
    );
    ctx.restore();
  },
};
