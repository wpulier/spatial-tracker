import type { GymScenarioPlugin } from "../../../core/plugin-types";
import { fillRoundRect, strokeRoundRect } from "../../helpers";

interface LookSnapState {
  targetX: number;
  targetY: number;
  hits: number;
  dismisses: number;
  lastTapSeq: number;
  lastDismissSeq: number;
  feedbackText: string | null;
  feedbackUntilMs: number;
}

const TARGET_POSITIONS = [
  { x: 0.3, y: 0.36 },
  { x: 0.7, y: 0.36 },
  { x: 0.5, y: 0.62 },
  { x: 0.34, y: 0.58 },
  { x: 0.66, y: 0.54 },
];

export const stackLookAndSnapScenario: GymScenarioPlugin<LookSnapState> = {
  id: "stack-look-and-snap",
  kind: "stacked",
  title: "Look & Snap Hands-Free",
  shortTitle: "Look & Snap",
  tagline: "Aim with head/eyes, select with a finger snap or head nod YES, dismiss with head shake NO",
  coachingText: "Enable Mic above, aim cursor onto the glowing target with your head/eyes, then SNAP or NOD YES!",
  categories: ["face", "acoustic", "affect"],
  defaultStackId: "look-and-snap",
  defaultBackdrop: "ar-camera",
  recommendedClip: "wide-angle-face-gaze",
  relevantActions: ["aim", "select", "close"],
  stageTools: ["mic-vad", "center-head"],
  badge: "STACK",
  stageLayerOverrides: { face: true, gazeTarget: true },
  createState: () => ({
    targetX: 0.5,
    targetY: 0.42,
    hits: 0,
    dismisses: 0,
    lastTapSeq: 0,
    lastDismissSeq: 0,
    feedbackText: null,
    feedbackUntilMs: 0,
  }),
  step: (state, frame, { nowMs }) => {
    const ptr = frame.controls.pointer;
    const dist = ptr ? Math.hypot(ptr.x - state.targetX, ptr.y - state.targetY) : 99;
    const hovering = dist < 0.14;

    if (frame.controls.primaryTapSeq > state.lastTapSeq) {
      state.lastTapSeq = frame.controls.primaryTapSeq;
      if (hovering || !ptr) {
        state.hits += 1;
        const next = TARGET_POSITIONS[state.hits % TARGET_POSITIONS.length];
        state.targetX = next.x;
        state.targetY = next.y;
        state.feedbackText = "SNAP / NOD HIT ✓";
        state.feedbackUntilMs = nowMs + 950;
      } else {
        state.feedbackText = "Aim closer to target ring";
        state.feedbackUntilMs = nowMs + 700;
      }
    }
    if (frame.controls.dismissSeq > state.lastDismissSeq) {
      state.lastDismissSeq = frame.controls.dismissSeq;
      state.dismisses += 1;
      state.feedbackText = "SHAKE DISMISS ✓";
      state.feedbackUntilMs = nowMs + 950;
    }

    return {
      statusLine: `Hits: ${state.hits} · Dismisses: ${state.dismisses} · ${hovering ? "ON TARGET — SNAP or NOD!" : "Look/tilt head onto ring"}`,
      hitContext: { hoveringTarget: hovering },
    };
  },
  render: (ctx, state, frame, viewport) => {
    const { height: h, toPt } = viewport;
    const pt = toPt(state.targetX, state.targetY);
    const ptr = frame.controls.pointer;
    const hovering = ptr ? Math.hypot(ptr.x - state.targetX, ptr.y - state.targetY) < 0.14 : false;

    ctx.save();
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, hovering ? 46 : 38, 0, Math.PI * 2);
    ctx.fillStyle = hovering ? "rgba(52, 211, 153, 0.24)" : "rgba(250, 204, 21, 0.14)";
    ctx.fill();
    ctx.lineWidth = hovering ? 3 : 2;
    ctx.strokeStyle = hovering ? "#34d399" : "#facc15";
    ctx.stroke();

    ctx.textAlign = "center";
    ctx.fillStyle = hovering ? "#a7f3d0" : "#fef08a";
    ctx.font = "700 10.5px ui-monospace, monospace";
    ctx.fillText(hovering ? "SNAP / NOD!" : "LOOK HERE", pt.x, pt.y + 4);

    ctx.textAlign = "left";
    ctx.fillStyle = "rgba(8, 12, 20, 0.88)";
    ctx.strokeStyle = "rgba(52, 211, 153, 0.35)";
    ctx.lineWidth = 1;
    fillRoundRect(ctx, 16, h - 88, 336, 72, 12);
    strokeRoundRect(ctx, 16, h - 88, 336, 72, 12);
    ctx.fillStyle = "#6ee7b7";
    ctx.font = "600 10.5px ui-monospace, monospace";
    ctx.fillText(`LOOK & SNAP · HITS: ${state.hits} · SHAKES: ${state.dismisses}`, 28, h - 66);
    ctx.fillStyle = "#e2e8f0";
    ctx.font = "10px ui-monospace, monospace";
    const line =
      state.feedbackUntilMs > performance.now() && state.feedbackText
        ? state.feedbackText
        : `Last trigger: ${frame.acoustic?.lastTriggerKind ?? "none"} · Mood: ${frame.affect?.dominantEmotion ?? "—"}`;
    ctx.fillText(line.slice(0, 48), 28, h - 44);
    ctx.restore();
  },
};
