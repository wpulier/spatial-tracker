import type { GymScenarioPlugin } from "../../../core/plugin-types";
import { fillRoundRect, strokeRoundRect } from "../../helpers";

interface GroundingLoopState {
  lastClickedPt: { x: number; y: number } | null;
  lastClickSeq: number;
  pointCount: number;
  boxCount: number;
  answer: string | null;
  latencyMs: number | null;
}

export const soloGroundingLoopScenario: GymScenarioPlugin<GroundingLoopState> = {
  id: "solo-grounding-loop",
  kind: "solo",
  dimensionId: "grounding:click-ask-loop",
  title: "Click-to-Ask Reverse Grounding & Numbered 1..N Molmo Counting",
  shortTitle: "Click-to-Ask",
  tagline: "Click ANY pixel on the video to reverse-ask the MLX VLM what it is, OR type a phrase above to draw numbered 1..N Molmo counting pins",
  coachingText: "Click directly on any object in the camera view for Click-to-Ask identification, or type a counting phrase like 'count every mug'",
  categories: ["grounding"],
  defaultBackdrop: "ar-camera",
  recommendedClip: "workspace-objects-tags",
  badge: "LOOP",
  hideGlobalReticle: true,
  stageTools: ["grounding-prompt"],
  stageLayerOverrides: { grounding: true },
  createState: () => ({
    lastClickedPt: null,
    lastClickSeq: 0,
    pointCount: 0,
    boxCount: 0,
    answer: null,
    latencyMs: null,
  }),
  step: (state, frame, { stageClickPt, stageClickSeq }) => {
    if (stageClickSeq && stageClickSeq !== state.lastClickSeq && stageClickPt) {
      state.lastClickSeq = stageClickSeq;
      state.lastClickedPt = { x: stageClickPt.x, y: stageClickPt.y };
    }
    const gr = frame.grounding;
    state.pointCount = gr?.points?.length ?? 0;
    state.boxCount = gr?.boxes?.length ?? 0;
    state.answer = gr?.answer ?? null;
    state.latencyMs = gr?.latencyMs ?? null;

    return {
      statusLine: gr
        ? `Count ${Math.max(state.pointCount, state.boxCount)} hits${state.latencyMs != null ? ` (${state.latencyMs}ms)` : ""}${state.answer ? ` · "${state.answer.slice(0, 46)}"` : ""}`
        : "Click any pixel on stage for Click-to-Ask, or run a Molmo/Qwen phrase prompt above",
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: (ctx, state, frame, viewport) => {
    const { height: h } = viewport;
    const gr = frame.grounding;

    ctx.save();
    // 1. Reverse-grounding clicked crosshair ring
    if (state.lastClickedPt) {
      const p = viewport.toPt(state.lastClickedPt.x, state.lastClickedPt.y);
      ctx.strokeStyle = "#22d3ee";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 16, 0, Math.PI * 2);
      ctx.moveTo(p.x - 22, p.y);
      ctx.lineTo(p.x + 22, p.y);
      ctx.moveTo(p.x, p.y - 22);
      ctx.lineTo(p.x, p.y + 22);
      ctx.stroke();
    }

    // 2. Numbered 1..N Counting Badges on every grounded point
    (gr?.points ?? []).forEach((pt, idx) => {
      const s = viewport.toPt(pt.x, pt.y);
      ctx.fillStyle = "#34d399";
      ctx.beginPath();
      ctx.arc(s.x, s.y, 13, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "#04100B";
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = "#04100B";
      ctx.font = "800 10.5px ui-monospace, monospace";
      ctx.textAlign = "center";
      ctx.fillText(String(idx + 1), s.x, s.y + 3.5);
      ctx.textAlign = "left";
      if (pt.label) {
        ctx.fillStyle = "rgba(8, 12, 20, 0.88)";
        const tw = ctx.measureText(pt.label).width + 12;
        fillRoundRect(ctx, s.x + 16, s.y - 10, tw, 18, 6);
        ctx.fillStyle = "#6ee7b7";
        ctx.font = "600 9.5px ui-monospace, monospace";
        ctx.fillText(pt.label, s.x + 22, s.y + 2);
      }
    });

    // 3. Grounding 2D boxes
    for (const b of gr?.boxes ?? []) {
      const tl = viewport.toPt(b.x, b.y);
      const br = viewport.toPt(b.x + b.w, b.y + b.h);
      ctx.strokeStyle = "#c084fc";
      ctx.lineWidth = 2.2;
      strokeRoundRect(ctx, tl.x, tl.y, Math.max(14, br.x - tl.x), Math.max(14, br.y - tl.y), 8);
    }

    // 4. Bottom-Left Reverse Grounding Answer & Count Audit Card
    ctx.fillStyle = "rgba(8, 12, 20, 0.92)";
    ctx.strokeStyle = "rgba(52, 211, 153, 0.4)";
    fillRoundRect(ctx, 16, h - 98, 330, 82, 12);
    strokeRoundRect(ctx, 16, h - 98, 330, 82, 12);
    ctx.fillStyle = "#6ee7b7";
    ctx.font = "700 10px ui-monospace, monospace";
    ctx.fillText(
      `GROUNDING LOOP · ${Math.max(state.pointCount, state.boxCount)} COUNTED${state.latencyMs != null ? ` · ${state.latencyMs}ms` : ""}`,
      26,
      h - 76,
    );
    ctx.fillStyle = "#f1f5f9";
    ctx.font = "600 9.5px ui-monospace, monospace";
    ctx.fillText(
      state.answer ? state.answer.slice(0, 54) : "Click any pixel to identify it with MLX VLM!",
      26,
      h - 54,
    );
    ctx.fillStyle = "#94a3b8";
    ctx.font = "600 8.5px ui-monospace, monospace";
    ctx.fillText("Or enter a phrase in the Grounding bar above for 1..N count pins", 26, h - 34);
    ctx.restore();
  },
};
