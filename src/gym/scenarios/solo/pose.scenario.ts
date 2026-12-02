import type { GymScenarioPlugin } from "../../../core/plugin-types";
import {
  createMocapFlowState,
  stepMocapFlow,
  type MocapFlowState,
} from "../../../processors/scenarios-multimodal";
import { drawPoseSkeletons, fillRoundRect, strokeRoundRect } from "../../helpers";

export const soloPoseScenario: GymScenarioPlugin<MocapFlowState> = {
  id: "solo-pose",
  kind: "solo",
  title: "3D Full-Body Mocap & Walk Corridor",
  shortTitle: "3D Mocap",
  tagline: "Step or lean forward/back — inspects bone-length stability, foot-skate & multi-person pose",
  coachingText: "Step or lean forward/back through the corridor — inspect bone-length stability & foot-skate",
  categories: ["pose"],
  defaultBackdrop: "canvas-pip",
  recommendedClip: "full-body-feet-mocap",
  relevantActions: ["walkDepth"],
  soloActionBindings: {
    walkDepth: { enabled: true, primitiveId: "body-3d-depth" },
  },
  stageLayerOverrides: { pose: true, subjects: true },
  createState: () => createMocapFlowState(),
  step: (state, frame, { dtSec }) => {
    stepMocapFlow(state, frame, dtSec);
    return {
      statusLine: `Corridor ${state.corridorDepth.toFixed(1)}m · Bone Var ${state.boneLengthVariancePct}% · Foot Skate ${state.footSkatePx}px · People ${state.multiPersonCount}${state.hasFeet ? " · Feet ✓" : ""}`,
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: (ctx, st, frame, viewport) => {
    const { width: w, height: h } = viewport;

    // 1. 3D Perspective Walk-Forward Corridor
    const rings = 7;
    for (let i = 0; i < rings; i++) {
      const zFrac = (i + (st.corridorDepth % 1)) / rings;
      const rw = w * (0.14 + zFrac * 0.86);
      const rh = h * (0.14 + zFrac * 0.86);
      ctx.strokeStyle = `rgba(56, 189, 248, ${0.08 + zFrac * 0.24})`;
      ctx.lineWidth = 1 + zFrac * 1.2;
      strokeRoundRect(ctx, (w - rw) * 0.5, (h - rh) * 0.5, rw, rh, 12 * zFrac);
    }

    // 2. Reactive particles
    for (const p of st.particles) {
      ctx.fillStyle = p.hue;
      ctx.beginPath();
      ctx.arc(p.x * w, p.y * h, 3, 0, Math.PI * 2);
      ctx.fill();
    }

    // 3. Mirrored Full-Body 3D Skeleton Puppet(s) (MediaPipe 33, Apple Vision 17, RTMW3D 133)
    drawPoseSkeletons(ctx, frame, viewport);

    // 4. Proxemic Neutral Deadzone Gauge + Mocap Quality Badge
    const ratio = frame.controls.diagnostics?.proxemicRatio ?? 1.0;
    const barX = w * 0.5 - 145;
    const barY = h - 42;
    ctx.fillStyle = "rgba(8, 12, 20, 0.84)";
    ctx.strokeStyle = "rgba(255,255,255,0.12)";
    ctx.lineWidth = 1;
    fillRoundRect(ctx, barX, barY, 290, 22, 11);
    strokeRoundRect(ctx, barX, barY, 290, 22, 11);
    ctx.fillStyle = "rgba(52,211,153,0.22)";
    fillRoundRect(ctx, barX + 114, barY + 2, 62, 18, 8);
    const markerX = barX + Math.max(6, Math.min(284, ((ratio - 0.65) / 0.7) * 290));
    ctx.fillStyle = "#facc15";
    fillRoundRect(ctx, markerX - 2, barY + 2, 4, 18, 2);
    ctx.fillStyle = "#e2e8f0";
    ctx.font = "600 10px ui-monospace, monospace";
    ctx.textAlign = "center";
    ctx.fillText(
      `CORRIDOR ${st.corridorDepth.toFixed(1)}m · BONE VAR ${st.boneLengthVariancePct}% · SKATE ${st.footSkatePx}px · ${st.multiPersonCount} PPL${st.hasFeet ? " · FEET ✓" : ""}`,
      w * 0.5,
      barY - 8,
    );
    ctx.textAlign = "left";
  },
};
