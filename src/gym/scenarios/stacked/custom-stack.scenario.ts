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
  zoneBadges: string[];
  customBadges: string[];
}

export const stackCustomScenario: GymScenarioPlugin<CustomStackState> = {
  id: "stack-custom",
  kind: "stacked",
  title: "Custom Stack Playground",
  shortTitle: "Custom Stack",
  tagline: "Adapts automatically to your active Sandbox categories, spatial zones, recipes & trained custom models",
  coachingText: "Test your custom categories, zones, and trained models together — swap any backing model or gesture below",
  categories: ["hands"],
  defaultBackdrop: "ar-camera",
  recommendedClip: "viewport-navigation",
  relevantActions: ["aim", "select", "pan", "zoom", "grabThrow", "close"],
  badge: "Stack",
  createState: () => ({
    nav: createNavMasteryState(),
    activeSummary: [],
    zoneBadges: [],
    customBadges: [],
  }),
  step: (state, frame, { dtSec }) => {
    stepNavMastery(state.nav, frame, dtSec);
    const active: string[] = [];
    const zones: string[] = [];
    const custom: string[] = [];
    if (frame.hands.length > 0) active.push(`${frame.hands.length} Hand`);
    if (frame.face) active.push("Face");
    if (frame.pose || (frame.poses?.length ?? 0) > 0) active.push("Pose");
    if ((frame.subjects?.length ?? 0) > 0) active.push(`${frame.subjects!.length} People`);
    if (frame.depth) active.push("Depth");
    if (frame.segmentation) active.push("Cutout");
    if ((frame.objects?.length ?? 0) > 0) active.push(`${frame.objects!.length} Obj`);
    if (frame.lines.length > 0) active.push(`${frame.lines.length} Lines`);
    if (frame.audio?.vadActive) active.push("Voice ●");
    if (frame.zones) {
      for (const z of Object.values(frame.zones)) {
        const lbl = z.label || z.id;
        if (z.kind === "line-2d") {
          zones.push(`${lbl} ×${z.crossCount}`);
          if (z.crossedThisFrame) active.push(`Crossed ${lbl}`);
        } else {
          zones.push(z.inside ? `${lbl} IN` : `${lbl} OUT`);
          if (z.inside) active.push(`In ${lbl}`);
        }
      }
    }
    if (frame.customOutputs) {
      for (const [k, out] of Object.entries(frame.customOutputs)) {
        const label = out?.label
          ? `${out.label}${typeof out.scalar === "number" ? ` ${Math.round(out.scalar * 100)}%` : ""}`
          : k;
        custom.push(label);
        active.push(label);
      }
    }
    if (frame.recipeSignals) {
      const sigEntries = Object.entries(frame.recipeSignals);
      if (sigEntries.length > 0) {
        const [sk, sv] = sigEntries[0];
        active.push(`${sk.split(".").slice(-1)[0]} ${(sv * 100).toFixed(0)}%`);
      }
    }
    state.activeSummary = active;
    state.zoneBadges = zones.slice(0, 3);
    state.customBadges = custom.slice(0, 3);
    return {
      statusLine:
        active.length > 0
          ? `Active: ${active.join(" · ")} · Zoom ${state.nav.zoom.toFixed(2)}×`
          : "Custom Stack live — enable categories, zones, or trained models in Sandbox",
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

    const extraLine = [...state.customBadges, ...state.zoneBadges].join(" · ");
    const hudH = extraLine ? 78 : 62;
    ctx.save();
    ctx.fillStyle = "rgba(24, 24, 24, 0.88)";
    ctx.strokeStyle = "rgba(255, 122, 44, 0.35)";
    ctx.lineWidth = 1;
    fillRoundRect(ctx, 16, h - hudH - 16, 320, hudH, 8);
    strokeRoundRect(ctx, 16, h - hudH - 16, 320, hudH, 8);
    ctx.fillStyle = "#ff7a2c";
    ctx.font = "600 10.5px ui-monospace, monospace";
    ctx.fillText(`CUSTOM STACK · ZOOM ${state.nav.zoom.toFixed(2)}×`, 28, h - hudH + 6);
    ctx.fillStyle = "#e8e8e8";
    ctx.font = "10px ui-monospace, monospace";
    const line = state.activeSummary.join(" · ") || "Waiting for active model frames…";
    ctx.fillText(line.slice(0, 46), 28, h - hudH + 26);
    if (extraLine) {
      ctx.fillStyle = "#7ce2ad";
      ctx.font = "600 10px ui-monospace, monospace";
      ctx.fillText(extraLine.slice(0, 46), 28, h - hudH + 44);
    }
    ctx.restore();
  },
};
