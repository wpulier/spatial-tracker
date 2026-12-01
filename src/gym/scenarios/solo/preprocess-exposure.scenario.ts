import type { GymScenarioPlugin } from "../../../core/plugin-types";
import { fillRoundRect, strokeRoundRect } from "../../helpers";

interface PreprocessExposureState {
  meanLuma: number;
  enhancedLuma: number;
  appliedGamma: number;
  contrastLift: number;
  shadowClipPct: number;
  highlightClipPct: number;
  sharpness: number;
  kelvin: number;
  boostApplied: boolean;
  histogram: number[];
}

export const soloPreprocessExposureScenario: GymScenarioPlugin<PreprocessExposureState> = {
  id: "solo-preprocess-exposure",
  kind: "solo",
  dimensionId: "preprocess:exposure-scope",
  requestedSignals: ["lumaHistogram"],
  title: "Broadcast Exposure Scopes, 32-Bin Luma Histogram & Gamma Curve",
  shortTitle: "Exposure Scopes",
  tagline: "Inspect live 32-bin luminance histogram, applied adaptive gamma curve, contrast lift multiplier, shadow/highlight clipping % & Kelvin white balance",
  coachingText: "Toggle Low-Light Boost above or dim the room to watch the adaptive gamma curve, contrast lift & 32-bin luma histogram respond live",
  categories: ["preprocess"],
  defaultBackdrop: "ar-camera",
  recommendedClip: "dark-room-lowlight",
  badge: "SCOPE",
  hideGlobalReticle: true,
  stageTools: ["dark-boost"],
  createState: () => ({
    meanLuma: 100,
    enhancedLuma: 100,
    appliedGamma: 1.0,
    contrastLift: 1.0,
    shadowClipPct: 0,
    highlightClipPct: 0,
    sharpness: 0,
    kelvin: 5500,
    boostApplied: false,
    histogram: new Array(32).fill(0),
  }),
  step: (state, frame) => {
    const p = frame.preprocess;
    state.meanLuma = p?.meanLuma ?? 100;
    state.enhancedLuma = p?.enhancedMeanLuma ?? state.meanLuma;
    state.appliedGamma = p?.appliedGamma ?? 1.0;
    state.contrastLift = p?.contrastLift ?? 1.0;
    state.shadowClipPct = p?.shadowClipPct ?? 0;
    state.highlightClipPct = p?.highlightClipPct ?? 0;
    state.sharpness = p?.sharpness ?? 0;
    state.kelvin = p?.kelvin ?? 5500;
    state.boostApplied = Boolean(p?.boostApplied);
    if (p?.lumaHistogram && p.lumaHistogram.length >= 16) {
      state.histogram = p.lumaHistogram;
    }

    return {
      statusLine: `Luma ${state.meanLuma.toFixed(0)}→${state.enhancedLuma.toFixed(0)} · γ ${state.appliedGamma.toFixed(2)} · Contrast ×${state.contrastLift.toFixed(2)} · Shadows ${state.shadowClipPct.toFixed(1)}% · Highlights ${state.highlightClipPct.toFixed(1)}% · ${state.kelvin}K`,
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: (ctx, state, _frame, viewport) => {
    const { width: w, height: h } = viewport;

    ctx.save();
    // 1. Top-Right Adaptive Gamma Transfer Curve Plot
    const cw = 160;
    const ch = 128;
    const cx = w - cw - 16;
    const cy = 48;
    ctx.fillStyle = "rgba(8, 12, 20, 0.9)";
    ctx.strokeStyle = state.boostApplied ? "#34d399" : "rgba(56, 189, 248, 0.35)";
    fillRoundRect(ctx, cx, cy, cw, ch, 12);
    strokeRoundRect(ctx, cx, cy, cw, ch, 12);
    ctx.fillStyle = state.boostApplied ? "#6ee7b7" : "#7dd3fc";
    ctx.font = "700 9px ui-monospace, monospace";
    ctx.fillText(`GAMMA CURVE γ=${state.appliedGamma.toFixed(2)}`, cx + 10, cy + 16);

    const gx = cx + 14;
    const gy = cy + 26;
    const gw = cw - 28;
    const gh = ch - 40;
    // Linear identity diagonal
    ctx.strokeStyle = "rgba(148, 163, 184, 0.32)";
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(gx, gy + gh);
    ctx.lineTo(gx + gw, gy);
    ctx.stroke();
    ctx.setLineDash([]);
    // Applied gamma curve y = x^gamma
    ctx.strokeStyle = "#facc15";
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    for (let i = 0; i <= 24; i++) {
      const xNorm = i / 24;
      const yNorm = Math.pow(xNorm, state.appliedGamma);
      const px = gx + xNorm * gw;
      const py = gy + (1 - yNorm) * gh;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();

    // 2. Bottom-Left 32-Bin Luma Histogram + Broadcast Clip & Sharpness Scope
    const hw = 324;
    const hh = 132;
    const hx = 16;
    const hy = h - hh - 16;
    ctx.fillStyle = "rgba(8, 12, 20, 0.92)";
    ctx.strokeStyle = "rgba(250, 204, 21, 0.38)";
    fillRoundRect(ctx, hx, hy, hw, hh, 12);
    strokeRoundRect(ctx, hx, hy, hw, hh, 12);

    ctx.fillStyle = "#fde047";
    ctx.font = "700 9.5px ui-monospace, monospace";
    ctx.fillText(
      `32-BIN LUMA SCOPE · ${state.boostApplied ? "CLAHE+γ ACTIVE" : "STANDBY"} · ${state.kelvin}K`,
      hx + 12,
      hy + 18,
    );

    const barAreaX = hx + 12;
    const barAreaY = hy + 78;
    const barAreaW = hw - 24;
    const barMaxH = 50;
    const nBins = Math.max(1, state.histogram.length);
    const bw = barAreaW / nBins;
    for (let i = 0; i < nBins; i++) {
      const val = state.histogram[i] ?? 0;
      const bh = Math.max(2, val * barMaxH);
      ctx.fillStyle =
        i <= 1
          ? "#38bdf8" // crushed shadow bins
          : i >= nBins - 2
            ? "#f43f5e" // clipped highlight bins
            : "#34d399";
      ctx.fillRect(barAreaX + i * bw + 1, barAreaY - bh, Math.max(2, bw - 2), bh);
    }

    ctx.fillStyle = "#e2e8f0";
    ctx.font = "600 9px ui-monospace, monospace";
    ctx.fillText(
      `LUMA ${state.meanLuma.toFixed(0)} → ${state.enhancedLuma.toFixed(0)} · CONTRAST ×${state.contrastLift.toFixed(2)} · FOCUS ${Math.round(state.sharpness * 100)}%`,
      hx + 12,
      hy + 100,
    );
    ctx.fillStyle = state.shadowClipPct > 12 || state.highlightClipPct > 8 ? "#fda4af" : "#94a3b8";
    ctx.fillText(
      `SHADOW CLIP (<8): ${state.shadowClipPct.toFixed(1)}%   HIGHLIGHT CLIP (>247): ${state.highlightClipPct.toFixed(1)}%`,
      hx + 12,
      hy + 118,
    );
    ctx.restore();
  },
};
