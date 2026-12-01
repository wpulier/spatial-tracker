import type { GymScenarioPlugin } from "../../../core/plugin-types";
import {
  createFittsRingState,
  stepFittsRing,
  type FittsRingState,
} from "../../../processors/scenarios-multimodal";
import { fillRoundRect, strokeRoundRect } from "../../helpers";

const ISO_RING_ORDER = [0, 4, 1, 5, 2, 6, 3, 7] as const;

interface FaceSoloState {
  fitts: FittsRingState;
  yawDeg: number;
  pitchDeg: number;
  rollDeg: number;
  hasIris: boolean;
  gazeConf: number;
  bsCount: number;
}

export const soloFaceScenario: GymScenarioPlugin<FaceSoloState> = {
  id: "solo-face",
  kind: "solo",
  dimensionId: "face:eye-gaze",
  title: "Eye Gaze & Head-Steer Fitts Ring",
  shortTitle: "Eye Gaze",
  tagline: "Aim with head tilt or iris gaze and dwell or wink/brow-raise to hit the ISO-9241 ring",
  coachingText: "Tap Center Eyes first, then look at the glowing ring — or click Try Head Tilt below",
  categories: ["face"],
  defaultBackdrop: "canvas-pip",
  recommendedClip: "wide-angle-face-gaze",
  relevantActions: ["aim", "select"],
  stageTools: ["center-head"],
  stageLayerOverrides: { face: true, gazeTarget: true },
  createState: () => ({
    fitts: createFittsRingState(),
    yawDeg: 0,
    pitchDeg: 0,
    rollDeg: 0,
    hasIris: false,
    gazeConf: 0,
    bsCount: 0,
  }),
  step: (state, frame) => {
    stepFittsRing(state.fitts, frame);
    const face = frame.face ?? frame.faces?.[0] ?? null;
    if (face) {
      state.yawDeg = Number(face.yawDeg.toFixed(1));
      state.pitchDeg = Number(face.pitchDeg.toFixed(1));
      state.rollDeg = Number(face.rollDeg.toFixed(1));
      state.hasIris = Boolean(face.gaze);
      state.gazeConf = face.gaze?.confidence ?? 0;
      state.bsCount = face.blendshapes ? Object.keys(face.blendshapes).length : 0;
    }
    return {
      statusLine: `${state.fitts.hits} Hits · Yaw ${state.yawDeg}° · Pitch ${state.pitchDeg}° · ${state.hasIris ? `Iris Gaze (${Math.round(state.gazeConf * 100)}%)` : "Head Pose"}`,
      hitContext: {
        hoveringGrabbable: false,
        hoveringTarget: state.fitts.hoverSinceMs !== null,
        suppressFreeSpaceDwell: true,
        continuousStrokeMode: false,
      },
    };
  },
  render: (ctx, state, _frame, { width: w, height: h }) => {
    const st = state.fitts;
    const activeIdx = ISO_RING_ORDER[st.activeOrderIdx % ISO_RING_ORDER.length];
    const minDim = Math.min(w, h);

    ctx.strokeStyle = "rgba(56,189,248,0.12)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.ellipse(w * 0.5, h * 0.48, w * 0.27 * 0.78, h * 0.27, 0, 0, Math.PI * 2);
    ctx.stroke();

    for (const t of st.targets) {
      const tx = t.x * w;
      const ty = t.y * h * 0.96;
      const tr = t.radius * minDim * 1.1;
      const isTarget = t.index === activeIdx;

      ctx.beginPath();
      ctx.arc(tx, ty, tr, 0, Math.PI * 2);
      ctx.fillStyle = isTarget
        ? st.hoverLocked
          ? "rgba(56, 189, 248, 0.36)"
          : "rgba(56, 189, 248, 0.16)"
        : "rgba(255, 255, 255, 0.04)";
      ctx.fill();
      ctx.strokeStyle = isTarget ? "#38bdf8" : "rgba(255,255,255,0.16)";
      ctx.lineWidth = isTarget ? 2.5 : 1.2;
      ctx.stroke();

      ctx.fillStyle = isTarget ? "#ffffff" : "rgba(255,255,255,0.42)";
      ctx.font = "600 10.5px ui-monospace, monospace";
      ctx.textAlign = "center";
      ctx.fillText(isTarget ? (st.hoverLocked ? "LOCKED" : "LOOK") : `${t.index + 1}`, tx, ty + 4);
    }

    ctx.textAlign = "center";
    ctx.fillStyle = "#e0f2fe";
    ctx.font = "600 15px ui-sans-serif, system-ui, sans-serif";
    ctx.fillText(`${st.hits} ${st.hits === 1 ? "Hit" : "Hits"}`, w * 0.5, h * 0.48 - 4);
    ctx.fillStyle = "#94a3b8";
    ctx.font = "11px ui-sans-serif, system-ui, sans-serif";
    ctx.fillText(`Yaw ${state.yawDeg}° · Pitch ${state.pitchDeg}° · Roll ${state.rollDeg}°`, w * 0.5, h * 0.48 + 14);
    ctx.textAlign = "left";

    // Focused Gaze & Head Telemetry Pill (bottom-left — expression bars now live in dedicated 52 Expressions Studio!)
    ctx.save();
    ctx.fillStyle = "rgba(8, 12, 20, 0.86)";
    ctx.strokeStyle = "rgba(56, 189, 248, 0.25)";
    ctx.lineWidth = 1;
    fillRoundRect(ctx, 16, h - 72, 248, 56, 12);
    strokeRoundRect(ctx, 16, h - 72, 248, 56, 12);
    ctx.fillStyle = state.hasIris ? "#38bdf8" : "#cbd5e1";
    ctx.font = "600 10px ui-monospace, monospace";
    ctx.fillText(
      state.hasIris
        ? `IRIS GAZE LOCK · ${Math.round(state.gazeConf * 100)}% CONF`
        : "HEAD-POSE STEER (NO IRIS GAZE)",
      28,
      h - 49,
    );
    ctx.fillStyle = "#94a3b8";
    ctx.font = "9.5px ui-monospace, monospace";
    ctx.fillText(
      `YAW ${state.yawDeg}° · PITCH ${state.pitchDeg}° · ${state.bsCount} MUSCLES LIVE`,
      28,
      h - 30,
    );
    ctx.restore();
  },
};
