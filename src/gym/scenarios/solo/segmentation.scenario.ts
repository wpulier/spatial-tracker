import type { GymScenarioPlugin } from "../../../core/plugin-types";
import {
  createMattingCutoutState,
  stepMattingCutout,
  type MattingCutoutState,
} from "../../../processors/scenarios-multimodal";
import { fillRoundRect, strokeRoundRect } from "../../helpers";

export const soloSegmentationScenario: GymScenarioPlugin<MattingCutoutState> = {
  id: "solo-segmentation",
  kind: "solo",
  title: "Cinema Body Matting & Cutout",
  shortTitle: "Cutout Studio",
  tagline: "Real-time person segmentation, hair-strand alpha matting & temporal IoU stability",
  coachingText: "Move around or switch the Cutout model above to inspect hair-edge alpha and backdrop stability",
  categories: ["segmentation"],
  defaultBackdrop: "ar-camera",
  recommendedClip: "multi-person-crossing",
  stageTools: ["matting-backdrop"],
  badge: "AR",
  stageLayerOverrides: { segmentation: true },
  createState: () => createMattingCutoutState(),
  step: (state, frame, { mattingBackdrop }) => {
    stepMattingCutout(state, frame);
    state.backdropMode = mattingBackdrop;
    return {
      statusLine: `Cutout: ${state.instanceCount} person(s) · Temporal IoU ${state.maskTemporalIou}% · Edge ${state.alphaEdgeSharpness}% · ${state.isAlphaMatte ? "Soft Hair Alpha" : "Mask"}`,
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: (ctx, st, _frame, { width: w, height: h }) => {
    if (st.backdropMode === "checker") {
      const sq = 24;
      ctx.save();
      ctx.globalAlpha = 0.24;
      for (let gy = 0; gy < h; gy += sq) {
        for (let gx = 0; gx < w; gx += sq) {
          ctx.fillStyle =
            (Math.floor(gx / sq) + Math.floor(gy / sq)) % 2 === 0 ? "#1e293b" : "#0f172a";
          ctx.fillRect(gx, gy, sq, sq);
        }
      }
      ctx.restore();
    } else if (st.backdropMode === "studio-blue") {
      ctx.save();
      const g = ctx.createRadialGradient(
        w * 0.5,
        h * 0.4,
        30,
        w * 0.5,
        h * 0.5,
        Math.max(w, h) * 0.7,
      );
      g.addColorStop(0, "rgba(37, 99, 235, 0.34)");
      g.addColorStop(1, "rgba(15, 23, 42, 0.58)");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
    } else if (st.backdropMode === "neon-grid") {
      ctx.save();
      ctx.strokeStyle = "rgba(232, 121, 249, 0.22)";
      ctx.lineWidth = 1;
      for (let gx = 0; gx < w; gx += 40) {
        ctx.beginPath();
        ctx.moveTo(gx, 0);
        ctx.lineTo(gx, h);
        ctx.stroke();
      }
      for (let gy = 0; gy < h; gy += 40) {
        ctx.beginPath();
        ctx.moveTo(0, gy);
        ctx.lineTo(w, gy);
        ctx.stroke();
      }
      ctx.restore();
    }

    ctx.save();
    ctx.fillStyle = "rgba(8, 12, 20, 0.86)";
    ctx.strokeStyle = "rgba(232, 121, 249, 0.34)";
    ctx.lineWidth = 1;
    fillRoundRect(ctx, 16, h - 98, 258, 82, 12);
    strokeRoundRect(ctx, 16, h - 98, 258, 82, 12);
    ctx.fillStyle = "#f0abfc";
    ctx.font = "600 10.5px ui-monospace, monospace";
    ctx.fillText(`CINEMA MATTING · ${st.instanceCount} INSTANCE(S)`, 28, h - 76);
    ctx.fillStyle = "#e2e8f0";
    ctx.font = "10px ui-monospace, monospace";
    ctx.fillText(`TEMPORAL IoU ${st.maskTemporalIou}% · EDGE ${st.alphaEdgeSharpness}%`, 28, h - 56);
    ctx.fillStyle = st.isAlphaMatte ? "#34d399" : "#38bdf8";
    ctx.fillText(
      `${st.isAlphaMatte ? "● HAIR-STRAND ALPHA" : "○ BINARY MASK"} · COV ${st.coveragePct}%`,
      28,
      h - 36,
    );
    ctx.restore();
  },
};
