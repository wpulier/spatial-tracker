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
  gazeYawDeg: number;
  gazePitchDeg: number;
  hasIris: boolean;
  gazeConf: number;
  bsCount: number;
}

export const soloFaceScenario: GymScenarioPlugin<FaceSoloState> = {
  id: "solo-face",
  kind: "solo",
  dimensionId: "face:eye-gaze",
  title: "Eye Gaze & Fixation Dwell Ring",
  shortTitle: "Eye Gaze",
  tagline: "Aim with spike-filtered iris eye gaze and dwell to hit the ISO-9241 ring",
  coachingText:
    "Click Center Eyes, look at the center crosshair during countdown, then look at the glowing ring & hold steady",
  categories: ["face"],
  defaultBackdrop: "canvas-pip",
  recommendedClip: "wide-angle-face-gaze",
  relevantActions: ["aim", "select"],
  soloActionBindings: {
    aim: { enabled: true, primitiveId: "eye-gaze" },
    select: { enabled: true, primitiveId: "dwell-hold" },
  },
  stageTools: ["center-head"],
  stageLayerOverrides: { face: true, gazeTarget: false },
  createState: () => ({
    fitts: createFittsRingState(),
    yawDeg: 0,
    pitchDeg: 0,
    rollDeg: 0,
    gazeYawDeg: 0,
    gazePitchDeg: 0,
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
      state.gazeYawDeg = Number((face.gaze?.yawDeg ?? 0).toFixed(1));
      state.gazePitchDeg = Number((face.gaze?.pitchDeg ?? 0).toFixed(1));
      state.gazeConf = face.gaze?.confidence ?? 0;
      state.bsCount = face.blendshapes ? Object.keys(face.blendshapes).length : 0;
    }
    const dirH = state.gazeYawDeg > 4 ? "→" : state.gazeYawDeg < -4 ? "←" : "•";
    const dirV = state.gazePitchDeg > 4 ? "↑" : state.gazePitchDeg < -4 ? "↓" : "";
    return {
      statusLine: `${state.fitts.hits} Hits · Gaze ${dirH}${dirV} (${state.gazeYawDeg}°, ${state.gazePitchDeg}°) · ${state.hasIris ? `Iris (${Math.round(state.gazeConf * 100)}%)` : "Head Fallback"}`,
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

    // Subtle center calibration crosshair (look here during Center Eyes lead-in!)
    const cx = w * 0.5;
    const cy = h * 0.48;
    ctx.strokeStyle = "rgba(56, 189, 248, 0.25)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx - 10, cy - 28);
    ctx.lineTo(cx + 10, cy - 28);
    ctx.moveTo(cx, cy - 38);
    ctx.lineTo(cx, cy - 18);
    ctx.stroke();

    ctx.textAlign = "center";
    ctx.fillStyle = "#e0f2fe";
    ctx.font = "600 15px ui-sans-serif, system-ui, sans-serif";
    ctx.fillText(`${st.hits} ${st.hits === 1 ? "Hit" : "Hits"}`, cx, cy - 4);
    ctx.fillStyle = "#94a3b8";
    ctx.font = "11px ui-sans-serif, system-ui, sans-serif";
    ctx.fillText(
      `Gaze ${state.gazeYawDeg}° / ${state.gazePitchDeg}° · Head ${state.yawDeg}° / ${state.pitchDeg}°`,
      cx,
      cy + 14,
    );
    ctx.textAlign = "left";

    // Focused Gaze Direction & Telemetry Pill (bottom-left)
    const dirLabel = [
      state.gazeYawDeg > 4 ? "RIGHT →" : state.gazeYawDeg < -4 ? "← LEFT" : "CENTER H",
      state.gazePitchDeg > 4 ? "UP ↑" : state.gazePitchDeg < -4 ? "DOWN ↓" : "CENTER V",
    ].join(" · ");

    ctx.save();
    ctx.fillStyle = "rgba(8, 12, 20, 0.86)";
    ctx.strokeStyle = "rgba(56, 189, 248, 0.25)";
    ctx.lineWidth = 1;
    fillRoundRect(ctx, 16, h - 72, 286, 56, 12);
    strokeRoundRect(ctx, 16, h - 72, 286, 56, 12);
    ctx.fillStyle = state.hasIris ? "#38bdf8" : "#cbd5e1";
    ctx.font = "600 10px ui-monospace, monospace";
    ctx.fillText(
      state.hasIris
        ? `IRIS GAZE · ${dirLabel}`
        : "HEAD-POSE FALLBACK (NO IRIS GAZE)",
      28,
      h - 49,
    );
    ctx.fillStyle = "#94a3b8";
    ctx.font = "9.5px ui-monospace, monospace";
    ctx.fillText(
      `GAZE (${state.gazeYawDeg}°, ${state.gazePitchDeg}°) · CONF ${Math.round(state.gazeConf * 100)}% · ${state.bsCount} BS`,
      28,
      h - 30,
    );
    ctx.restore();
  },
};
