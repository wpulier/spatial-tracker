import type { GymScenarioPlugin } from "../../../core/plugin-types";
import { fillRoundRect, strokeRoundRect } from "../../helpers";

interface SemanticsSoloState {
  ocrCount: number;
  ocrLines: string[];
  vlmAnswer: string | null;
}

export const soloSemanticsScenario: GymScenarioPlugin<SemanticsSoloState> = {
  id: "solo-semantics",
  kind: "solo",
  title: "Live OCR Text & Scene AI (VLM)",
  shortTitle: "Text & Scene AI",
  tagline: "Reads printed text live on-device (Apple Vision OCR) & answers scene questions via VLM",
  coachingText: "Hold text in view for live OCR or tap Ask AI above to test visual scene understanding",
  categories: ["semantics"],
  defaultBackdrop: "ar-camera",
  recommendedClip: "workspace-objects-tags",
  stageTools: ["ask-ai"],
  badge: "AR",
  stageLayerOverrides: { ocr: true },
  createState: () => ({
    ocrCount: 0,
    ocrLines: [],
    vlmAnswer: null,
  }),
  step: (state, frame, { vlmAnswer }) => {
    const blocks = frame.semantics?.ocrBlocks ?? [];
    state.ocrCount = blocks.length;
    if (blocks.length > 0) {
      state.ocrLines = blocks.slice(0, 5).map((b) => b.text);
    }
    state.vlmAnswer = vlmAnswer ?? frame.semantics?.vlmAnswer ?? frame.semantics?.caption ?? state.vlmAnswer;
    return {
      statusLine: `OCR Lines: ${state.ocrCount}${state.ocrLines[0] ? ` · "${state.ocrLines[0].slice(0, 32)}"` : ""}${state.vlmAnswer ? ` · VLM Ready` : ""}`,
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: (ctx, st, frame, viewport) => {
    const { width: w, height: h } = viewport;

    for (const blk of frame.semantics?.ocrBlocks ?? []) {
      const tl = viewport.toPt(blk.bbox.x, blk.bbox.y);
      const br = viewport.toPt(blk.bbox.x + blk.bbox.w, blk.bbox.y + blk.bbox.h);
      const bw = Math.max(24, br.x - tl.x);
      const bh = Math.max(16, br.y - tl.y);
      ctx.save();
      ctx.strokeStyle = "#f472b6";
      ctx.lineWidth = 1.8;
      strokeRoundRect(ctx, tl.x, tl.y, bw, bh, 6);
      ctx.fillStyle = "rgba(8, 12, 20, 0.86)";
      ctx.font = "600 9.5px ui-monospace, monospace";
      const tw = ctx.measureText(blk.text).width + 12;
      fillRoundRect(ctx, tl.x, Math.max(8, tl.y - 19), Math.min(260, tw), 17, 6);
      ctx.fillStyle = "#fbcfe8";
      ctx.fillText(blk.text.slice(0, 36), tl.x + 6, Math.max(20, tl.y - 7));
      ctx.restore();
    }

    ctx.save();
    const cardW = Math.min(w - 32, 360);
    ctx.fillStyle = "rgba(8, 12, 20, 0.88)";
    ctx.strokeStyle = "rgba(244, 114, 182, 0.35)";
    ctx.lineWidth = 1;
    fillRoundRect(ctx, 16, h - 102, cardW, 86, 12);
    strokeRoundRect(ctx, 16, h - 102, cardW, 86, 12);
    ctx.fillStyle = "#f9a8d4";
    ctx.font = "600 10.5px ui-monospace, monospace";
    ctx.fillText(`LIVE OCR: ${st.ocrCount} BLOCK(S)`, 28, h - 80);
    ctx.fillStyle = "#e2e8f0";
    ctx.font = "10px ui-monospace, monospace";
    const ocrPreview = st.ocrLines.join(" · ") || "Hold up text or load Workspace Demo Clip";
    ctx.fillText(ocrPreview.slice(0, 50), 28, h - 58);
    ctx.fillStyle = "#cbd5e1";
    const vlmLine = st.vlmAnswer ?? "Click 'Ask AI' above to query the on-device VLM";
    ctx.fillText(`AI: ${vlmLine.slice(0, 48)}`, 28, h - 36);
    ctx.restore();
  },
};
