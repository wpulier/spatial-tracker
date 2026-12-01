import type { GymScenarioPlugin } from "../../../core/plugin-types";
import type { CategoryId, CustomCategoryOutput } from "../../../protocol";
import { fillRoundRect, strokeRoundRect } from "../../helpers";

interface CustomSoloState {
  categoryId: CategoryId | null;
  latest: CustomCategoryOutput | null;
  framesWithData: number;
  scalarHistory: number[];
}

export const soloCustomScenario: GymScenarioPlugin<CustomSoloState> = {
  id: "solo-custom",
  kind: "solo",
  title: "Custom Category Live Arena",
  shortTitle: "Custom Model",
  tagline: "Auto-renders boxes, keypoints, scalar sparklines & labels from any registered custom category",
  coachingText: "Streaming live outputs from your custom category — push frames via /api/frame or switch models above",
  categories: [],
  defaultBackdrop: "ar-camera",
  recommendedClip: "viewport-navigation",
  badge: "Custom",
  createState: () => ({
    categoryId: null,
    latest: null,
    framesWithData: 0,
    scalarHistory: [],
  }),
  step: (state, frame, { customCategoryId }) => {
    const key =
      customCategoryId ??
      (frame.customOutputs ? Object.keys(frame.customOutputs)[0] : undefined) ??
      null;
    state.categoryId = key;
    const out = key && frame.customOutputs ? (frame.customOutputs[key] ?? null) : null;
    state.latest = out;
    if (out) {
      state.framesWithData += 1;
      if (typeof out.scalar === "number" && Number.isFinite(out.scalar)) {
        state.scalarHistory.push(out.scalar);
        if (state.scalarHistory.length > 48) state.scalarHistory.shift();
      }
    }
    const summaryParts: string[] = [];
    if (key) summaryParts.push(`Category: ${key}`);
    if (out?.label) summaryParts.push(out.label);
    if (typeof out?.scalar === "number") {
      summaryParts.push(`${out.scalar.toFixed(2)}${out.scalarUnit ? ` ${out.scalarUnit}` : ""}`);
    }
    if (out?.boxes?.length) summaryParts.push(`${out.boxes.length} box(es)`);
    if (out?.points?.length) summaryParts.push(`${out.points.length} pt(s)`);
    return {
      statusLine:
        summaryParts.length > 0
          ? summaryParts.join(" · ")
          : "Waiting for custom category output on /api/frame…",
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: (ctx, st, _frame, viewport) => {
    const { height: h } = viewport;
    const out = st.latest;

    // Draw custom boxes
    for (const box of out?.boxes ?? []) {
      const tl = viewport.toPt(box.x, box.y);
      const br = viewport.toPt(box.x + box.w, box.y + box.h);
      const bw = Math.max(16, br.x - tl.x);
      const bh = Math.max(16, br.y - tl.y);
      ctx.save();
      ctx.strokeStyle = "#38bdf8";
      ctx.lineWidth = 2;
      strokeRoundRect(ctx, tl.x, tl.y, bw, bh, 8);
      if (box.label) {
        const text =
          typeof box.score === "number"
            ? `${box.label} ${Math.round(box.score * 100)}%`
            : box.label;
        ctx.font = "600 9.5px ui-monospace, monospace";
        const tw = ctx.measureText(text).width + 12;
        ctx.fillStyle = "rgba(8, 12, 20, 0.88)";
        fillRoundRect(ctx, tl.x, Math.max(8, tl.y - 20), tw, 18, 6);
        ctx.fillStyle = "#7dd3fc";
        ctx.fillText(text, tl.x + 6, Math.max(20, tl.y - 8));
      }
      ctx.restore();
    }

    // Draw custom points
    for (const pt of out?.points ?? []) {
      const p = viewport.toPt(pt.x, pt.y);
      ctx.save();
      ctx.fillStyle = "#34d399";
      ctx.beginPath();
      ctx.arc(p.x, p.y, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Bottom-left Telemetry & Scalar Sparkline HUD
    ctx.save();
    ctx.fillStyle = "rgba(8, 12, 20, 0.88)";
    ctx.strokeStyle = "rgba(56, 189, 248, 0.34)";
    ctx.lineWidth = 1;
    fillRoundRect(ctx, 16, h - 102, 284, 86, 12);
    strokeRoundRect(ctx, 16, h - 102, 284, 86, 12);
    ctx.fillStyle = "#7dd3fc";
    ctx.font = "600 10.5px ui-monospace, monospace";
    ctx.fillText(`CUSTOM · ${(st.categoryId ?? "UNBOUND").toUpperCase()}`, 28, h - 80);
    ctx.fillStyle = "#e2e8f0";
    ctx.font = "10px ui-monospace, monospace";
    const detail = out
      ? `${out.label ?? "Active"}${typeof out.scalar === "number" ? ` · ${out.scalar.toFixed(2)}${out.scalarUnit ?? ""}` : ""}`
      : "Push customOutputs via POST /api/frame";
    ctx.fillText(detail.slice(0, 40), 28, h - 60);

    if (st.scalarHistory.length > 1) {
      const min = Math.min(...st.scalarHistory);
      const max = Math.max(...st.scalarHistory);
      const span = Math.max(1e-4, max - min);
      ctx.strokeStyle = "#34d399";
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      st.scalarHistory.forEach((v, idx) => {
        const sx = 28 + (idx / Math.max(1, st.scalarHistory.length - 1)) * 256;
        const sy = h - 24 - ((v - min) / span) * 24;
        if (idx === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      });
      ctx.stroke();
    }
    ctx.restore();
  },
};
