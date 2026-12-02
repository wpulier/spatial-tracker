import type { GymScenarioPlugin } from "../../../core/plugin-types";
import {
  createFittsRingState,
  stepFittsRing,
  type FittsRingState,
} from "../../../processors/scenarios-multimodal";
import { fillRoundRect, strokeRoundRect } from "../../helpers";

const ISO_RING_ORDER = [0, 4, 1, 5, 2, 6, 3, 7] as const;

interface HeadSteerWinkState {
  fitts: FittsRingState;
  yawDeg: number;
  pitchDeg: number;
  rollDeg: number;
  winkLeft: number;
  winkRight: number;
  hasWinkMuscles: boolean;
}

export const soloFaceHeadSteerScenario: GymScenarioPlugin<HeadSteerWinkState> = {
  id: "solo-face-head-steer",
  kind: "solo",
  dimensionId: "face:head-steer",
  title: "Head-Tilt Steering & Wink Click",
  shortTitle: "Head Tilt & Wink",
  tagline: "Deadzoned head-tilt cursor aiming with hands-free one-eye wink confirmation",
  coachingText:
    "Tap Center Head, tilt gently toward the glowing ring, then wink one eye to click",
  categories: ["face"],
  defaultBackdrop: "canvas-pip",
  recommendedClip: "wide-angle-face-gaze",
  relevantActions: ["aim", "select"],
  soloActionBindings: {
    aim: { enabled: true, primitiveId: "head-steer" },
    select: { enabled: true, primitiveId: "wink" },
  },
  stageTools: ["center-head"],
  stageLayerOverrides: { face: true },
  createState: () => ({
    fitts: createFittsRingState(),
    yawDeg: 0,
    pitchDeg: 0,
    rollDeg: 0,
    winkLeft: 0,
    winkRight: 0,
    hasWinkMuscles: false,
  }),
  step: (state, frame) => {
    stepFittsRing(state.fitts, frame);
    if (frame.face) {
      state.yawDeg = Number(frame.face.yawDeg.toFixed(1));
      state.pitchDeg = Number(frame.face.pitchDeg.toFixed(1));
      state.rollDeg = Number(frame.face.rollDeg.toFixed(1));
      const bs = frame.face.blendshapes ?? {};
      state.winkLeft = bs.eyeBlinkLeft ?? 0;
      state.winkRight = bs.eyeBlinkRight ?? 0;
      state.hasWinkMuscles =
        bs.eyeBlinkLeft !== undefined || bs.eyeBlinkRight !== undefined;
    } else {
      state.winkLeft *= 0.8;
      state.winkRight *= 0.8;
    }
    const winkPct = Math.round(Math.max(state.winkLeft, state.winkRight) * 100);
    return {
      statusLine: `${state.fitts.hits} Hits · Yaw ${state.yawDeg}° · Pitch ${state.pitchDeg}° · ${state.hasWinkMuscles ? `Wink ${winkPct}%` : "Head Pose Only"}`,
      hitContext: {
        hoveringGrabbable: false,
        hoveringTarget: state.fitts.hoverSinceMs !== null,
        suppressFreeSpaceDwell: true,
        continuousStrokeMode: false,
      },
    };
  },
  render: (ctx, state, frame, { width: w, height: h }) => {
    const st = state.fitts;
    const activeIdx = ISO_RING_ORDER[st.activeOrderIdx % ISO_RING_ORDER.length];
    const minDim = Math.min(w, h);

    ctx.strokeStyle = "rgba(167, 139, 250, 0.16)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.ellipse(w * 0.5, h * 0.5, w * 0.28 * 0.78, h * 0.28, 0, 0, Math.PI * 2);
    ctx.stroke();

    // Subtle central head-tilt deadzone halo
    ctx.strokeStyle = "rgba(148, 163, 184, 0.14)";
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.arc(w * 0.5, h * 0.5, Math.max(24, minDim * 0.065), 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    for (const t of st.targets) {
      const tx = t.x * w;
      const ty = t.y * h;
      const tr = t.radius * minDim;
      const isTarget = t.index === activeIdx;

      ctx.beginPath();
      ctx.arc(tx, ty, tr, 0, Math.PI * 2);
      ctx.fillStyle = isTarget
        ? st.hoverLocked
          ? "rgba(167, 139, 250, 0.38)"
          : "rgba(167, 139, 250, 0.18)"
        : "rgba(255, 255, 255, 0.04)";
      ctx.fill();
      ctx.strokeStyle = isTarget ? "#a78bfa" : "rgba(255,255,255,0.16)";
      ctx.lineWidth = isTarget ? 2.5 : 1.2;
      ctx.stroke();

      ctx.fillStyle = isTarget ? "#ffffff" : "rgba(255,255,255,0.45)";
      ctx.font = "600 10.5px ui-monospace, monospace";
      ctx.textAlign = "center";
      ctx.fillText(isTarget ? (st.hoverLocked ? "WINK!" : "TILT") : `${t.index + 1}`, tx, ty + 4);
    }

    ctx.textAlign = "center";
    ctx.fillStyle = "#f1f5f9";
    ctx.font = "600 15px ui-sans-serif, system-ui, sans-serif";
    ctx.fillText(`${st.hits} ${st.hits === 1 ? "Hit" : "Hits"}`, w * 0.5, h * 0.5 - 6);
    ctx.fillStyle = "#94a3b8";
    ctx.font = "11px ui-sans-serif, system-ui, sans-serif";
    ctx.fillText(
      frame.face
        ? `Yaw ${state.yawDeg}° · Pitch ${state.pitchDeg}° · Roll ${state.rollDeg}°`
        : "Look toward camera to lock head angle",
      w * 0.5,
      h * 0.5 + 14,
    );

    // Bottom-left Head Tilt + L/R Wink meter card
    ctx.save();
    ctx.fillStyle = "rgba(8, 12, 20, 0.86)";
    ctx.strokeStyle = "rgba(167, 139, 250, 0.34)";
    ctx.lineWidth = 1;
    fillRoundRect(ctx, 16, h - 94, 248, 78, 12);
    strokeRoundRect(ctx, 16, h - 94, 248, 78, 12);
    ctx.textAlign = "left";
    ctx.fillStyle = "#c4b5fd";
    ctx.font = "600 10px ui-monospace, monospace";
    ctx.fillText("HEAD TILT + ONE-EYE WINK", 28, h - 73);

    const drawBar = (label: string, val: number, y: number, color: string) => {
      ctx.fillStyle = "#94a3b8";
      ctx.font = "600 9.5px ui-monospace, monospace";
      ctx.fillText(label, 28, y + 7);
      ctx.fillStyle = "rgba(255,255,255,0.08)";
      fillRoundRect(ctx, 84, y, 136, 7, 3.5);
      ctx.fillStyle = color;
      fillRoundRect(ctx, 84, y, Math.max(3, 136 * Math.min(1, val)), 7, 3.5);
      ctx.fillStyle = "#e2e8f0";
      ctx.fillText(`${Math.round(val * 100)}%`, 226, y + 7);
    };
    drawBar("L WINK", state.winkLeft, h - 58, "#38bdf8");
    drawBar("R WINK", state.winkRight, h - 38, "#34d399");
    ctx.restore();
    ctx.textAlign = "left";
  },
};
