import type { GymScenarioPlugin } from "../../../core/plugin-types";
import { fillRoundRect, strokeRoundRect } from "../../helpers";

interface SemanticsDeskState {
  tags: Array<{ label: string; score: number }>;
  ocrCount: number;
  entities: string[];
  vlmAnswer: string | null;
  vlmGenTps: number | null;
  vlmTtftMs: number | null;
  vlmMemGb: number | null;
  lastExportSeq: number;
  copiedToast: string | null;
}

const ENTITY_RE = /(https?:\/\/\S+|www\.\S+|[\w.+-]+@[\w-]+\.[\w.-]+|\$?\d[\d,.]*%|\b\d{3}[-.\s]\d{3}[-.\s]\d{4}\b)/gi;

export const soloSemanticsLiveDeskScenario: GymScenarioPlugin<SemanticsDeskState> = {
  id: "solo-semantics-live-desk",
  kind: "solo",
  dimensionId: "semantics:scene-desk",
  requestedSignals: ["sceneTags"],
  title: "1,000-Class Scene Tagger, Rotated 4-pt OCR Entities & MLX VLM Tok/s",
  shortTitle: "Scene Tags & Desk",
  tagline: "Stream Apple Vision 1,000-class taxonomy tags, draw perspective 4-pt rotated OCR quads, extract live URLs/emails/numbers & monitor MLX tok/s",
  coachingText: "Hold text, labels, QR codes or screens in view to inspect rotated 4-pt OCR quads, extracted entities & live 1K scene taxonomy tags",
  categories: ["semantics"],
  defaultBackdrop: "ar-camera",
  recommendedClip: "workspace-objects-tags",
  badge: "1K TAGS",
  hideGlobalReticle: true,
  stageTools: ["ask-ai", "copy-export"],
  stageLayerOverrides: { ocr: true, fiducials: true },
  createState: () => ({
    tags: [],
    ocrCount: 0,
    entities: [],
    vlmAnswer: null,
    vlmGenTps: null,
    vlmTtftMs: null,
    vlmMemGb: null,
    lastExportSeq: 0,
    copiedToast: null,
  }),
  step: (state, frame, { vlmAnswer, exportTriggerSeq }) => {
    const sem = frame.semantics;
    const ocr = sem?.ocrBlocks ?? [];
    state.ocrCount = ocr.length;
    state.tags = (sem?.sceneTags ?? []).slice(0, 8);
    const found: string[] = [];
    for (const blk of ocr) {
      const m = blk.text.match(ENTITY_RE);
      if (m) {
        for (const item of m) {
          if (!found.includes(item)) found.push(item);
        }
      }
    }
    state.entities = found.slice(0, 5);
    state.vlmAnswer = vlmAnswer ?? sem?.vlmAnswer ?? sem?.caption ?? null;
    state.vlmGenTps = sem?.vlmStats?.genTps ?? null;
    state.vlmTtftMs = sem?.vlmStats?.ttftMs ?? null;
    state.vlmMemGb = sem?.vlmStats?.peakMemGb ?? null;

    if (exportTriggerSeq && exportTriggerSeq !== state.lastExportSeq) {
      state.lastExportSeq = exportTriggerSeq;
      const lines = ocr.map((b) => b.text).join("\n");
      const outText = lines || state.tags.map((t) => `${t.label} (${Math.round(t.score * 100)}%)`).join(", ");
      if (outText && typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(outText).catch(() => {});
      }
      state.copiedToast = lines ? `Copied ${ocr.length} OCR lines` : `Copied ${state.tags.length} scene tags`;
    }

    const topTag = state.tags[0] ? `${state.tags[0].label} ${Math.round(state.tags[0].score * 100)}%` : "no scene tags";
    return {
      statusLine: `${state.tags.length} scene tags (${topTag}) · ${state.ocrCount} OCR blocks · ${state.entities.length} entities${state.vlmGenTps != null ? ` · ${state.vlmGenTps} tok/s` : ""}`,
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: (ctx, state, frame, viewport) => {
    const { width: w, height: h } = viewport;

    ctx.save();
    // 1. Rotated 4-pt OCR polygons (perspective accurate!)
    for (const blk of frame.semantics?.ocrBlocks ?? []) {
      const hasEntity = ENTITY_RE.test(blk.text);
      ENTITY_RE.lastIndex = 0;
      ctx.strokeStyle = hasEntity ? "#facc15" : "#34d399";
      ctx.fillStyle = hasEntity ? "rgba(250, 204, 21, 0.14)" : "rgba(52, 211, 153, 0.12)";
      ctx.lineWidth = hasEntity ? 2.4 : 1.7;
      if (blk.quad && blk.quad.length >= 4) {
        ctx.beginPath();
        blk.quad.forEach((q, idx) => {
          const p = viewport.toPt(q.x, q.y);
          if (idx === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        });
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      } else {
        const tl = viewport.toPt(blk.bbox.x, blk.bbox.y);
        const br = viewport.toPt(blk.bbox.x + blk.bbox.w, blk.bbox.y + blk.bbox.h);
        strokeRoundRect(ctx, tl.x, tl.y, Math.max(12, br.x - tl.x), Math.max(10, br.y - tl.y), 4);
      }
    }

    // 2. Top-Right 1,000-Class Scene Taxonomy Pill Stack
    const boxW = 216;
    const boxH = Math.max(76, 36 + Math.max(1, state.tags.length) * 19);
    const ox = w - boxW - 16;
    const oy = 48;
    ctx.fillStyle = "rgba(8, 12, 20, 0.9)";
    ctx.strokeStyle = "rgba(56, 189, 248, 0.4)";
    fillRoundRect(ctx, ox, oy, boxW, boxH, 12);
    strokeRoundRect(ctx, ox, oy, boxW, boxH, 12);
    ctx.fillStyle = "#7dd3fc";
    ctx.font = "700 9.5px ui-monospace, monospace";
    ctx.fillText("1,000-CLASS SCENE TAXONOMY", ox + 10, oy + 18);
    if (state.tags.length === 0) {
      ctx.fillStyle = "#94a3b8";
      ctx.font = "500 9px ui-monospace, monospace";
      ctx.fillText("Waiting for Vision Classify ANE...", ox + 10, oy + 42);
    } else {
      state.tags.forEach((tag, idx) => {
        const y = oy + 36 + idx * 19;
        const pct = Math.round(tag.score * 100);
        ctx.fillStyle = "rgba(56, 189, 248, 0.18)";
        fillRoundRect(ctx, ox + 10, y - 11, (boxW - 20) * Math.min(1, tag.score), 14, 4);
        ctx.fillStyle = "#f1f5f9";
        ctx.font = "600 9.5px ui-monospace, monospace";
        ctx.fillText(`${tag.label.replace(/_/g, " ").slice(0, 20)}`, ox + 14, y);
        ctx.fillStyle = "#34d399";
        ctx.textAlign = "right";
        ctx.fillText(`${pct}%`, ox + boxW - 12, y);
        ctx.textAlign = "left";
      });
    }

    // 3. Bottom-Left Entities + MLX VLM Tok/s Telemetry Card
    ctx.fillStyle = "rgba(8, 12, 20, 0.9)";
    ctx.strokeStyle = "rgba(244, 114, 182, 0.38)";
    fillRoundRect(ctx, 16, h - 108, 324, 92, 12);
    strokeRoundRect(ctx, 16, h - 108, 324, 92, 12);
    ctx.fillStyle = "#f9a8d4";
    ctx.font = "700 10px ui-monospace, monospace";
    ctx.fillText(
      `LIVE DESK · ${state.ocrCount} OCR · ${state.vlmGenTps != null ? `${state.vlmGenTps} tok/s` : "VLM READY"}${state.vlmTtftMs != null ? ` · TTFT ${state.vlmTtftMs}ms` : ""}${state.vlmMemGb != null ? ` · ${state.vlmMemGb}GB` : ""}`,
      26,
      h - 86,
    );
    ctx.fillStyle = "#fde047";
    ctx.font = "600 9px ui-monospace, monospace";
    ctx.fillText(
      state.entities.length > 0 ? `ENTITIES: ${state.entities.join(" · ").slice(0, 48)}` : "ENTITIES: point at a URL, email, price or phone #",
      26,
      h - 66,
    );
    ctx.fillStyle = "#e2e8f0";
    ctx.fillText(
      state.vlmAnswer ? `AI: ${state.vlmAnswer.slice(0, 52)}` : "Use 'Ask AI' above for MLX VLM throughput & reasoning",
      26,
      h - 46,
    );
    ctx.fillStyle = "#94a3b8";
    ctx.fillText(state.copiedToast ?? "Click Copy / Export above to copy all OCR text", 26, h - 28);
    ctx.restore();
  },
};
