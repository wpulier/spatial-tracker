import type { GymScenarioPlugin } from "../../../core/plugin-types";
import {
  createFittsRingState,
  stepFittsRing,
  type FittsRingState,
} from "../../../processors/scenarios-multimodal";

const ISO_RING_ORDER = [0, 4, 1, 5, 2, 6, 3, 7] as const;

export const soloHandsScenario: GymScenarioPlugin<FittsRingState> = {
  id: "solo-hands",
  kind: "solo",
  title: "Precision Rings (ISO 9241-9)",
  shortTitle: "Hand Rings",
  tagline: "Aim onto each highlighted ring and click — measures speed, precision & pinch slip",
  coachingText: "Move your hand over the green ring, then pinch thumb & index to click",
  categories: ["hands"],
  defaultBackdrop: "canvas-pip",
  recommendedClip: "viewport-navigation",
  relevantActions: ["aim", "select"],
  soloActionBindings: {
    aim: { enabled: true, primitiveId: "relaxed-hand" },
    select: { enabled: true, primitiveId: "pinch-down" },
  },
  createState: () => createFittsRingState(),
  step: (state, frame) => {
    stepFittsRing(state, frame);
    const avgSlip =
      state.heisenbergSlipsPx.length > 0
        ? (
            state.heisenbergSlipsPx.reduce((a, b) => a + b, 0) / state.heisenbergSlipsPx.length
          ).toFixed(1)
        : "—";
    return {
      statusLine: `${state.hits} Hits · ${state.misses} Misses${avgSlip !== "—" ? ` · Avg slip ${avgSlip}px` : ""}${state.throughputBitsPerSec > 0 ? ` · ${state.throughputBitsPerSec} bits/s` : ""}`,
      hitContext: {
        hoveringGrabbable: false,
        hoveringTarget: state.hoverSinceMs !== null,
        suppressFreeSpaceDwell: true,
        continuousStrokeMode: false,
      },
    };
  },
  render: (ctx, st, _frame, { width: w, height: h }) => {
    const activeIdx = ISO_RING_ORDER[st.activeOrderIdx % ISO_RING_ORDER.length];
    const minDim = Math.min(w, h);

    ctx.strokeStyle = "rgba(255,255,255,0.08)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.ellipse(w * 0.5, h * 0.5, w * 0.28 * 0.78, h * 0.28, 0, 0, Math.PI * 2);
    ctx.stroke();

    for (const t of st.targets) {
      const tx = t.x * w;
      const ty = t.y * h;
      const tr = t.radius * minDim;
      const isTarget = t.index === activeIdx;

      ctx.beginPath();
      ctx.arc(tx, ty, tr, 0, Math.PI * 2);
      ctx.fillStyle = isTarget
        ? st.hoverLocked
          ? "rgba(52, 211, 153, 0.36)"
          : "rgba(52, 211, 153, 0.16)"
        : "rgba(255, 255, 255, 0.04)";
      ctx.fill();
      ctx.strokeStyle = isTarget ? "#34d399" : "rgba(255,255,255,0.18)";
      ctx.lineWidth = isTarget ? 2.5 : 1.2;
      ctx.stroke();

      ctx.fillStyle = isTarget ? "#ffffff" : "rgba(255,255,255,0.45)";
      ctx.font = "600 11px ui-monospace, monospace";
      ctx.textAlign = "center";
      ctx.fillText(isTarget ? (st.hoverLocked ? "CLICK!" : "AIM") : `${t.index + 1}`, tx, ty + 4);
    }

    ctx.textAlign = "center";
    ctx.fillStyle = "#f1f5f9";
    ctx.font = "600 15px ui-sans-serif, system-ui, sans-serif";
    ctx.fillText(`${st.hits} ${st.hits === 1 ? "Hit" : "Hits"}`, w * 0.5, h * 0.5 - 4);
    ctx.fillStyle = "#94a3b8";
    ctx.font = "11px ui-sans-serif, system-ui, sans-serif";
    ctx.fillText(
      st.misses > 0 ? `${st.misses} missed · aim at the green ring` : "Aim at the green ring & click",
      w * 0.5,
      h * 0.5 + 15,
    );
    ctx.textAlign = "left";
  },
};
