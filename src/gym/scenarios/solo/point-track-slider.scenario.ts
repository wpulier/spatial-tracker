import type { GymScenarioPlugin } from "../../../core/plugin-types";
import { fillRoundRect, strokeRoundRect } from "../../helpers";

interface PointTrackSliderState {
  valuePct: number;
  smoothPct: number;
  locked: boolean;
  anchorX: number | null;
  minSeenX: number | null;
  maxSeenX: number | null;
  detentHits: number;
  lastDetent: number;
  confidence: number;
}

const TRACK_MIN_X = 0.14;
const TRACK_MAX_X = 0.86;
const DETENTS = [0, 25, 50, 75, 100] as const;

export const soloPointTrackSliderScenario: GymScenarioPlugin<PointTrackSliderState> = {
  id: "solo-pointTrack-slider",
  kind: "solo",
  dimensionId: "pointTrack:object-slider",
  title: "Physical Object Slider (0–100% Desk Fader)",
  shortTitle: "Object Slider",
  tagline:
    "Click any real object on your desk (mug, coaster, pen, phone) and slide it left/right to drive a live 0–100% fader",
  coachingText:
    "Click any object directly on the video feed to lock a pin, then slide it left or right across the track",
  categories: ["pointTrack"],
  defaultBackdrop: "ar-camera",
  recommendedClip: "workspace-objects-tags",
  stageTools: ["point-track-seed"],
  badge: "AR",
  stageLayerOverrides: { pointTrack: true },
  createState: () => ({
    valuePct: 50,
    smoothPct: 50,
    locked: false,
    anchorX: null,
    minSeenX: null,
    maxSeenX: null,
    detentHits: 0,
    lastDetent: 50,
    confidence: 0,
  }),
  step: (state, frame) => {
    const pt = frame.pointTrack;
    if (pt?.active && pt.bbox) {
      const centerX = pt.bbox.x + pt.bbox.w * 0.5;
      // Camera video is mirrored visually in stage; keep natural left->right screen mapping (1 - centerX if mirrored? No, viewport.toPt handles mirror — check seed/bbox convention)
      const norm = Math.max(0, Math.min(1, (1 - centerX - TRACK_MIN_X) / (TRACK_MAX_X - TRACK_MIN_X)));
      const targetPct = Math.round(norm * 100);
      state.locked = true;
      state.confidence = pt.confidence;
      if (state.anchorX === null) state.anchorX = centerX;
      state.minSeenX = state.minSeenX === null ? centerX : Math.min(state.minSeenX, centerX);
      state.maxSeenX = state.maxSeenX === null ? centerX : Math.max(state.maxSeenX, centerX);
      state.smoothPct = state.smoothPct * 0.65 + targetPct * 0.35;
      state.valuePct = Math.round(state.smoothPct);

      for (const d of DETENTS) {
        if (Math.abs(state.valuePct - d) <= 3 && state.lastDetent !== d) {
          state.lastDetent = d;
          state.detentHits += 1;
          break;
        }
      }
    } else {
      state.locked = false;
      state.confidence = 0;
    }

    return {
      statusLine: state.locked
        ? `Fader ${state.valuePct}% · Lock ${Math.round(state.confidence * 100)}% · Detents ${state.detentHits}`
        : "Click any real object on the camera feed to turn it into a 0–100% physical slider",
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: (ctx, state, frame, viewport) => {
    const { width: w, height: h } = viewport;
    const pt = frame.pointTrack;

    const railX = w * TRACK_MIN_X;
    const railW = w * (TRACK_MAX_X - TRACK_MIN_X);
    const railY = h - 78;
    const thumbX = railX + (state.smoothPct / 100) * railW;

    ctx.save();
    // Subtle vertical guide line from tracked object down to the fader rail
    if (pt?.active && pt.bbox) {
      const objPt = viewport.toPt(pt.bbox.x + pt.bbox.w * 0.5, pt.bbox.y + pt.bbox.h * 0.5);
      ctx.strokeStyle = "rgba(52, 211, 153, 0.45)";
      ctx.setLineDash([4, 4]);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(objPt.x, objPt.y);
      ctx.lineTo(thumbX, railY);
      ctx.stroke();
      ctx.setLineDash([]);

      // Object halo
      ctx.beginPath();
      ctx.arc(objPt.x, objPt.y, 18, 0, Math.PI * 2);
      ctx.strokeStyle = "#34d399";
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    // Large live level readout top-center
    const hudW = 220;
    const hudX = (w - hudW) * 0.5;
    ctx.fillStyle = "rgba(8, 12, 20, 0.88)";
    ctx.strokeStyle = state.locked ? "rgba(52, 211, 153, 0.45)" : "rgba(255, 255, 255, 0.14)";
    ctx.lineWidth = 1.2;
    fillRoundRect(ctx, hudX, 20, hudW, 64, 16);
    strokeRoundRect(ctx, hudX, 20, hudW, 64, 16);

    ctx.textAlign = "center";
    ctx.fillStyle = state.locked ? "#6ee7b7" : "#94a3b8";
    ctx.font = "700 10px ui-monospace, monospace";
    ctx.fillText(
      state.locked ? `OBJECT LOCKED · ${Math.round(state.confidence * 100)}%` : "CLICK ANY OBJECT TO LOCK",
      w * 0.5,
      40,
    );
    ctx.fillStyle = "#f8fafc";
    ctx.font = "700 24px ui-monospace, monospace";
    ctx.fillText(`${state.valuePct}%`, w * 0.5, 70);

    // Bottom fader deck
    const deckX = Math.max(16, railX - 24);
    const deckW = Math.min(w - 32, railW + 48);
    ctx.fillStyle = "rgba(8, 12, 20, 0.88)";
    ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
    ctx.lineWidth = 1;
    fillRoundRect(ctx, deckX, railY - 28, deckW, 68, 16);
    strokeRoundRect(ctx, deckX, railY - 28, deckW, 68, 16);

    // Detent tick marks
    for (const d of DETENTS) {
      const tx = railX + (d / 100) * railW;
      ctx.strokeStyle = "rgba(255, 255, 255, 0.22)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(tx, railY - 12);
      ctx.lineTo(tx, railY + 12);
      ctx.stroke();

      ctx.fillStyle = Math.abs(state.valuePct - d) <= 4 ? "#6ee7b7" : "rgba(148, 163, 184, 0.7)";
      ctx.font = "600 9.5px ui-monospace, monospace";
      ctx.fillText(`${d}%`, tx, railY + 28);
    }

    // Fader rail + fill
    ctx.fillStyle = "rgba(255, 255, 255, 0.12)";
    fillRoundRect(ctx, railX, railY - 5, railW, 10, 5);
    ctx.fillStyle = state.locked ? "#34d399" : "#38bdf8";
    fillRoundRect(ctx, railX, railY - 5, Math.max(8, (state.smoothPct / 100) * railW), 10, 5);

    // Fader thumb
    ctx.beginPath();
    ctx.arc(thumbX, railY, 12, 0, Math.PI * 2);
    ctx.fillStyle = "#f8fafc";
    ctx.fill();
    ctx.strokeStyle = state.locked ? "#10b981" : "#38bdf8";
    ctx.lineWidth = 3;
    ctx.stroke();

    ctx.textAlign = "left";
    ctx.restore();
  },
};
