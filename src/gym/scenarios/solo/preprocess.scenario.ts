import type { GymScenarioPlugin } from "../../../core/plugin-types";
import {
  createDarkRoomAudioState,
  stepDarkRoomAudio,
  type DarkRoomAudioState,
} from "../../../processors/scenarios-multimodal";
import { fillRoundRect, strokeRoundRect } from "../../helpers";

export const soloPreprocessScenario: GymScenarioPlugin<DarkRoomAudioState> = {
  id: "solo-preprocess",
  kind: "solo",
  title: "Low-Light Boost & Dark-Room Lock",
  shortTitle: "Low-Light",
  tagline: "Measures scene luminance, boost overhead (ms) & tracking lock stability in dim rooms",
  coachingText: "Dim the lights (or load Dark Demo Clip) and toggle Dark Boost to compare CLAHE+γ vs Zero-DCE++",
  categories: ["preprocess"],
  defaultBackdrop: "ar-camera",
  recommendedClip: "dark-room-lowlight",
  stageTools: ["dark-boost"],
  badge: "AR",
  createState: () => createDarkRoomAudioState(),
  step: (state, frame) => {
    stepDarkRoomAudio(state, frame);
    return {
      statusLine: `Luma ${state.meanLuma} · Boost ${state.boostApplied ? `ON (+${state.addedLatencyMs}ms)` : "OFF"} · Mode ${state.preprocessMode} · Lock ${state.detectionLockPct}%`,
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: (ctx, st, _frame, { height: h }) => {
    ctx.save();
    ctx.fillStyle = "rgba(8, 12, 20, 0.88)";
    ctx.strokeStyle = st.boostApplied ? "rgba(250, 204, 21, 0.45)" : "rgba(148, 163, 184, 0.3)";
    ctx.lineWidth = 1.2;
    fillRoundRect(ctx, 16, h - 106, 280, 90, 12);
    strokeRoundRect(ctx, 16, h - 106, 280, 90, 12);

    ctx.fillStyle = st.boostApplied ? "#fde047" : "#e2e8f0";
    ctx.font = "600 10.5px ui-monospace, monospace";
    ctx.fillText(
      `SCENE LUMA ${st.meanLuma} / 255 · ${st.boostApplied ? `BOOST +${st.addedLatencyMs}ms` : "RAW PASSTHROUGH"}`,
      28,
      h - 82,
    );

    const lumaPct = Math.max(0.04, Math.min(1, st.meanLuma / 255));
    ctx.fillStyle = "rgba(255,255,255,0.08)";
    fillRoundRect(ctx, 28, h - 70, 254, 7, 3.5);
    ctx.fillStyle = st.meanLuma < 55 ? "#fb7185" : st.meanLuma < 110 ? "#facc15" : "#34d399";
    fillRoundRect(ctx, 28, h - 70, 254 * lumaPct, 7, 3.5);

    ctx.fillStyle = "#cbd5e1";
    ctx.font = "10px ui-monospace, monospace";
    ctx.fillText(
      `MODE: ${st.preprocessMode.toUpperCase()} · TRACKING LOCK ${st.detectionLockPct}%`,
      28,
      h - 38,
    );
    ctx.restore();
  },
};
