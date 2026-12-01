import type { GymScenarioPlugin } from "../../../core/plugin-types";
import { fillRoundRect, strokeRoundRect } from "../../helpers";

interface PointTrackRulerState {
  anchorPt: { x: number; y: number } | null;
  lastPt: { x: number; y: number } | null;
  speedNormPerSec: number;
  peakSpeed: number;
  distanceFromAnchorNorm: number | null;
  wasOccluded: boolean;
  occlusionRecoveries: number;
  occlusionStartedMs: number | null;
  lastRecoveryMs: number | null;
  lastClickSeq: number;
}

export const soloPointTrackRulerScenario: GymScenarioPlugin<PointTrackRulerState> = {
  id: "solo-pointTrack-ruler",
  kind: "solo",
  dimensionId: "pointTrack:ruler-speed",
  title: "Sticky Pin Speedometer, AR Distance Ruler & Occlusion Recovery Timer",
  shortTitle: "Ruler & Speed",
  tagline: "Click to lock a sticky pin, measure live displacement & velocity from anchor point, and time occlusion re-acquisition recoveries",
  coachingText: "Click anywhere on the camera to plant a sticky tracker pin, move the object to measure speed & distance, then briefly cover & uncover it",
  categories: ["pointTrack"],
  defaultBackdrop: "ar-camera",
  recommendedClip: "workspace-objects-tags",
  badge: "RULER",
  hideGlobalReticle: true,
  stageTools: ["point-track-seed"],
  stageLayerOverrides: { pointTrack: true },
  createState: () => ({
    anchorPt: null,
    lastPt: null,
    speedNormPerSec: 0,
    peakSpeed: 0,
    distanceFromAnchorNorm: null,
    wasOccluded: false,
    occlusionRecoveries: 0,
    occlusionStartedMs: null,
    lastRecoveryMs: null,
    lastClickSeq: 0,
  }),
  step: (state, frame, { dtSec, nowMs, stageClickPt, stageClickSeq }) => {
    const dt = Math.max(0.01, Math.min(0.1, dtSec));
    if (stageClickSeq && stageClickSeq !== state.lastClickSeq && stageClickPt) {
      state.lastClickSeq = stageClickSeq;
      state.anchorPt = { x: stageClickPt.x, y: stageClickPt.y };
      state.peakSpeed = 0;
    }

    const pt = frame.pointTrack;
    if (pt?.active && pt.bbox) {
      const cur = { x: pt.bbox.x + pt.bbox.w * 0.5, y: pt.bbox.y + pt.bbox.h * 0.5 };
      if (!state.anchorPt) state.anchorPt = pt.seedPoint ?? { ...cur };
      if (state.lastPt) {
        const inst = Math.hypot(cur.x - state.lastPt.x, cur.y - state.lastPt.y) / dt;
        state.speedNormPerSec = state.speedNormPerSec * 0.72 + inst * 0.28;
        if (state.speedNormPerSec > state.peakSpeed) state.peakSpeed = state.speedNormPerSec;
      }
      state.lastPt = cur;
      state.distanceFromAnchorNorm = Math.hypot(cur.x - state.anchorPt.x, cur.y - state.anchorPt.y);

      const occludedNow = pt.confidence < 0.35;
      if (occludedNow && !state.wasOccluded) {
        state.occlusionStartedMs = nowMs;
      } else if (!occludedNow && state.wasOccluded && state.occlusionStartedMs != null) {
        state.occlusionRecoveries += 1;
        state.lastRecoveryMs = Math.round(nowMs - state.occlusionStartedMs);
        state.occlusionStartedMs = null;
      }
      state.wasOccluded = occludedNow;
    } else {
      state.speedNormPerSec *= 0.8;
    }

    return {
      statusLine: pt?.active
        ? `Speed ${state.speedNormPerSec.toFixed(2)}/s (Peak ${state.peakSpeed.toFixed(2)}) · ΔAnchor ${((state.distanceFromAnchorNorm ?? 0) * 100).toFixed(1)}% · Conf ${Math.round((pt.confidence ?? 0) * 100)}% · Recoveries ${state.occlusionRecoveries}`
        : "Click any object on stage to plant a Sticky Pin and start the Ruler & Speedometer",
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: (ctx, state, frame, viewport) => {
    const { height: h } = viewport;
    const pt = frame.pointTrack;

    ctx.save();
    // 1. Distance Ruler line from Anchor Point -> Live Tracked Pin
    if (state.anchorPt && state.lastPt && pt?.active) {
      const a = viewport.toPt(state.anchorPt.x, state.anchorPt.y);
      const b = viewport.toPt(state.lastPt.x, state.lastPt.y);
      ctx.strokeStyle = "#facc15";
      ctx.lineWidth = 2.4;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = "#38bdf8";
      ctx.beginPath();
      ctx.arc(a.x, a.y, 5.5, 0, Math.PI * 2);
      ctx.fill();

      const mx = (a.x + b.x) * 0.5;
      const my = (a.y + b.y) * 0.5;
      const distPct = ((state.distanceFromAnchorNorm ?? 0) * 100).toFixed(1);
      ctx.fillStyle = "rgba(8, 12, 20, 0.9)";
      fillRoundRect(ctx, mx - 44, my - 13, 88, 22, 8);
      ctx.fillStyle = "#fde047";
      ctx.font = "700 10px ui-monospace, monospace";
      ctx.textAlign = "center";
      ctx.fillText(`Δ ${distPct}%`, mx, my + 2);
      ctx.textAlign = "left";
    }

    // 2. Motion Trail Ribbon
    if (pt?.trail && pt.trail.length > 1) {
      ctx.strokeStyle = "#34d399";
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      pt.trail.forEach((tp, idx) => {
        const s = viewport.toPt(tp.x, tp.y);
        if (idx === 0) ctx.moveTo(s.x, s.y);
        else ctx.lineTo(s.x, s.y);
      });
      ctx.stroke();
    }

    // 3. Tracked Pin Box
    if (pt?.active && pt.bbox) {
      const tl = viewport.toPt(pt.bbox.x, pt.bbox.y);
      const br = viewport.toPt(pt.bbox.x + pt.bbox.w, pt.bbox.y + pt.bbox.h);
      ctx.strokeStyle = state.wasOccluded ? "#f43f5e" : "#34d399";
      ctx.lineWidth = 2.6;
      strokeRoundRect(ctx, tl.x, tl.y, Math.max(20, br.x - tl.x), Math.max(20, br.y - tl.y), 10);
    }

    // 4. Bottom-Left Speedometer & Occlusion Recovery HUD
    ctx.fillStyle = "rgba(8, 12, 20, 0.9)";
    ctx.strokeStyle = "rgba(52, 211, 153, 0.4)";
    fillRoundRect(ctx, 16, h - 102, 294, 86, 12);
    strokeRoundRect(ctx, 16, h - 102, 294, 86, 12);
    ctx.fillStyle = "#6ee7b7";
    ctx.font = "700 10px ui-monospace, monospace";
    ctx.fillText(
      `PIN SPEED ${state.speedNormPerSec.toFixed(2)}/s · PEAK ${state.peakSpeed.toFixed(2)}/s`,
      26,
      h - 80,
    );
    ctx.fillStyle = "#e2e8f0";
    ctx.font = "600 9.5px ui-monospace, monospace";
    ctx.fillText(
      `ANCHOR DISPLACEMENT: ${state.distanceFromAnchorNorm != null ? `${(state.distanceFromAnchorNorm * 100).toFixed(1)}% frame` : "click stage to seed"}`,
      26,
      h - 60,
    );
    ctx.fillStyle = state.wasOccluded ? "#fda4af" : "#94a3b8";
    ctx.fillText(
      `OCCLUSION RECOVERIES: ${state.occlusionRecoveries}${state.lastRecoveryMs != null ? ` (last ${state.lastRecoveryMs}ms)` : ""}`,
      26,
      h - 40,
    );
    ctx.restore();
  },
};
