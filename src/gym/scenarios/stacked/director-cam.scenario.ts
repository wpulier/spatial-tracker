import type { GymScenarioPlugin } from "../../../core/plugin-types";
import { drawHorizonOverlay, drawSubjectBoxes, fillRoundRect, strokeRoundRect } from "../../helpers";

interface DirectorCamState {
  cropBox: { x: number; y: number; w: number; h: number };
  rollDeg: number;
  aesthetics: number | null;
  subjectCount: number;
  compositionScore: number;
  framingTip: string;
}

export const stackDirectorCamScenario: GymScenarioPlugin<DirectorCamState> = {
  id: "stack-director-cam",
  kind: "stacked",
  title: "Auto-Framing Director Cam (Rule-of-Thirds + Level Horizon + Aesthetics)",
  shortTitle: "Director Cam",
  tagline: "Smoothly track the Primary Operator inside a Rule-of-Thirds cinema crop box while scoring Gravity Horizon levelness & Vision Aesthetics",
  coachingText: "Walk left/right or tilt the camera — the Director Cam smoothly reframes the Primary Operator and grades composition live",
  categories: ["subjects", "optics", "geometry"],
  defaultStackId: "director-cam",
  defaultBackdrop: "ar-camera",
  recommendedClip: "multi-person-crossing",
  badge: "3-WAY",
  hideGlobalReticle: true,
  stageTools: ["operator-pin"],
  stageLayerOverrides: { subjects: true, horizon3d: true },
  createState: () => ({
    cropBox: { x: 0.2, y: 0.12, w: 0.6, h: 0.76 },
    rollDeg: 0,
    aesthetics: null,
    subjectCount: 0,
    compositionScore: 80,
    framingTip: "Stand in frame for Rule-of-Thirds auto-framing",
  }),
  step: (state, frame) => {
    const subs = frame.subjects ?? [];
    state.subjectCount = subs.length;
    const primary = subs.find((s) => s.isPrimaryOperator) ?? subs[0] ?? null;
    state.rollDeg = frame.calibration3d?.rollDeg ?? 0;
    state.aesthetics = frame.optics?.aestheticsScore ?? null;

    if (primary) {
      // Smoothly lerp cinema 16:9 crop box centered on primary operator with headroom
      const targetW = Math.max(0.36, Math.min(0.82, primary.bbox.w * 2.1));
      const targetH = Math.max(0.42, Math.min(0.88, primary.bbox.h * 1.45));
      const cx = primary.bbox.x + primary.bbox.w * 0.5;
      const cy = primary.bbox.y + primary.bbox.h * 0.42;
      const tx = Math.max(0.02, Math.min(0.98 - targetW, cx - targetW * 0.5));
      const ty = Math.max(0.02, Math.min(0.98 - targetH, cy - targetH * 0.5));
      state.cropBox.x += (tx - state.cropBox.x) * 0.14;
      state.cropBox.y += (ty - state.cropBox.y) * 0.14;
      state.cropBox.w += (targetW - state.cropBox.w) * 0.14;
      state.cropBox.h += (targetH - state.cropBox.h) * 0.14;

      const levelScore = Math.max(0, 100 - Math.abs(state.rollDeg) * 8);
      const centerErr = Math.abs(cx - 0.5) * 80;
      const aesBonus = state.aesthetics != null ? state.aesthetics * 15 : 0;
      state.compositionScore = Math.round(Math.max(10, Math.min(100, levelScore * 0.5 + (100 - centerErr) * 0.5 + aesBonus)));
      state.framingTip =
        Math.abs(state.rollDeg) > 2.5
          ? `Level camera (${state.rollDeg.toFixed(1)}° tilt)`
          : primary.bbox.w < 0.18
            ? "Step closer for tighter cinema medium shot"
            : "Composition locked ✓";
    } else {
      state.framingTip = "Waiting for Primary Operator in frame...";
    }

    return {
      statusLine: `Director Score ${state.compositionScore}/100 · Roll ${state.rollDeg.toFixed(1)}° · ${state.subjectCount} subj · ${state.framingTip}`,
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: (ctx, state, frame, viewport) => {
    const { width: w, height: h } = viewport;

    drawSubjectBoxes(ctx, frame, viewport);

    ctx.save();
    // 1. Cinema Rule-of-Thirds Auto-Crop Frame
    const tl = viewport.toPt(state.cropBox.x, state.cropBox.y);
    const br = viewport.toPt(state.cropBox.x + state.cropBox.w, state.cropBox.y + state.cropBox.h);
    const bw = Math.max(80, br.x - tl.x);
    const bh = Math.max(60, br.y - tl.y);

    // Subtle darkened letterbox outside crop frame
    ctx.fillStyle = "rgba(2, 6, 14, 0.36)";
    ctx.fillRect(0, 0, w, tl.y);
    ctx.fillRect(0, br.y, w, Math.max(0, h - br.y));
    ctx.fillRect(0, tl.y, tl.x, bh);
    ctx.fillRect(br.x, tl.y, Math.max(0, w - br.x), bh);

    // Rule-of-thirds inner gridlines
    ctx.strokeStyle = "rgba(255, 255, 255, 0.22)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(tl.x + bw / 3, tl.y);
    ctx.lineTo(tl.x + bw / 3, br.y);
    ctx.moveTo(tl.x + (bw * 2) / 3, tl.y);
    ctx.lineTo(tl.x + (bw * 2) / 3, br.y);
    ctx.moveTo(tl.x, tl.y + bh / 3);
    ctx.lineTo(br.x, tl.y + bh / 3);
    ctx.moveTo(tl.x, tl.y + (bh * 2) / 3);
    ctx.lineTo(br.x, tl.y + (bh * 2) / 3);
    ctx.stroke();

    // Cinema viewfinder border
    ctx.strokeStyle = state.compositionScore >= 78 ? "#34d399" : "#facc15";
    ctx.lineWidth = 2.6;
    strokeRoundRect(ctx, tl.x, tl.y, bw, bh, 8);
    ctx.fillStyle = state.compositionScore >= 78 ? "#6ee7b7" : "#fde047";
    ctx.font = "700 10px ui-monospace, monospace";
    ctx.fillText(`● DIRECTOR AUTO-CROP · SCORE ${state.compositionScore}`, tl.x + 10, Math.max(18, tl.y - 8));

    // Gravity horizon reference
    if (frame.calibration3d) {
      drawHorizonOverlay(ctx, w, h, frame.calibration3d.horizonYNorm, frame.calibration3d.rollDeg, frame.calibration3d.pitchDeg);
    }

    // Bottom-left Director Coach Card
    ctx.fillStyle = "rgba(8, 12, 20, 0.9)";
    ctx.strokeStyle = "rgba(52, 211, 153, 0.4)";
    fillRoundRect(ctx, 16, h - 78, 326, 62, 12);
    strokeRoundRect(ctx, 16, h - 78, 326, 62, 12);
    ctx.fillStyle = "#6ee7b7";
    ctx.font = "700 10px ui-monospace, monospace";
    ctx.fillText(
      `DIRECTOR CAM · ROLL ${state.rollDeg.toFixed(1)}° · AESTHETICS ${state.aesthetics != null ? state.aesthetics.toFixed(2) : "—"}`,
      26,
      h - 56,
    );
    ctx.fillStyle = "#e2e8f0";
    ctx.font = "600 9.5px ui-monospace, monospace";
    ctx.fillText(state.framingTip, 26, h - 34);
    ctx.restore();
  },
};
