import type { GymScenarioPlugin } from "../../../core/plugin-types";
import {
  createNavMasteryState,
  stepNavMastery,
  type NavMasteryState,
} from "../../../processors/scenarios-multimodal";
import {
  drawHorizonOverlay,
  drawObjectBoxes,
  drawPoseSkeletons,
  drawSubjectBoxes,
  fillRoundRect,
  strokeRoundRect,
} from "../../helpers";

interface CustomStackState {
  nav: NavMasteryState;
  activeSummary: string[];
}

export const stackCustomScenario: GymScenarioPlugin<CustomStackState> = {
  id: "stack-custom",
  kind: "stacked",
  title: "Custom Stack Playground",
  shortTitle: "Custom Stack",
  tagline: "Adapts automatically to your active Sandbox categories & gesture bindings in one unified arena",
  coachingText: "Test your custom category combination together — swap any backing model or gesture below",
  categories: ["hands"],
  defaultBackdrop: "ar-camera",
  recommendedClip: "viewport-navigation",
  relevantActions: ["aim", "select", "pan", "zoom", "grabThrow", "close"],
  badge: "Stack",
  createState: () => ({
    nav: createNavMasteryState(),
    activeSummary: [],
  }),
  step: (state, frame, { dtSec }) => {
    stepNavMastery(state.nav, frame, dtSec);
    const active: string[] = [];
    if (frame.hands.length > 0) active.push(`${frame.hands.length} Hand`);
    if (frame.face) active.push("Face");
    if (frame.pose || (frame.poses?.length ?? 0) > 0) active.push("Pose");
    if ((frame.subjects?.length ?? 0) > 0) active.push(`${frame.subjects!.length} People`);
    if (frame.depth) active.push("Depth");
    if (frame.segmentation) active.push("Cutout");
    if ((frame.objects?.length ?? 0) > 0) active.push(`${frame.objects!.length} Obj`);
    if (frame.lines.length > 0) active.push(`${frame.lines.length} Lines`);
    if (frame.audio?.vadActive) active.push("Voice ●");
    if (frame.customOutputs) {
      for (const k of Object.keys(frame.customOutputs)) active.push(k);
    }
    state.activeSummary = active;
    return {
      statusLine:
        active.length > 0
          ? `Active Signals: ${active.join(" · ")} · Zoom ${state.nav.zoom.toFixed(2)}×`
          : "Custom Stack live — enable categories in Sandbox or swap models above",
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: (ctx, state, frame, viewport) => {
    const { width: w, height: h } = viewport;
    if (frame.pose || (frame.poses?.length ?? 0) > 0) drawPoseSkeletons(ctx, frame, viewport);
    if ((frame.subjects?.length ?? 0) > 0) drawSubjectBoxes(ctx, frame, viewport);
    if ((frame.objects?.length ?? 0) > 0) drawObjectBoxes(ctx, frame, viewport);
    if (frame.calibration3d) {
      drawHorizonOverlay(
        ctx,
        w,
        h,
        frame.calibration3d.horizonYNorm,
        Number(frame.calibration3d.rollDeg.toFixed(1)),
        Number(frame.calibration3d.pitchDeg.toFixed(1)),
      );
    }

    ctx.save();
    ctx.fillStyle = "rgba(8, 12, 20, 0.86)";
    ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
    ctx.lineWidth = 1;
    fillRoundRect(ctx, 16, h - 78, 290, 62, 12);
    strokeRoundRect(ctx, 16, h - 78, 290, 62, 12);
    ctx.fillStyle = "#34d399";
    ctx.font = "600 10.5px ui-monospace, monospace";
    ctx.fillText(`CUSTOM STACK · ZOOM ${state.nav.zoom.toFixed(2)}×`, 28, h - 56);
    ctx.fillStyle = "#cbd5e1";
    ctx.font = "10px ui-monospace, monospace";
    const line = state.activeSummary.join(" · ") || "Waiting for active model frames…";
    ctx.fillText(line.slice(0, 42), 28, h - 36);
    ctx.restore();
  },
};
