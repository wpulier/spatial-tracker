import type { GymScenarioPlugin } from "../../../core/plugin-types";
import {
  createDarkRoomAudioState,
  createRoomGeometryFlowState,
  stepDarkRoomAudio,
  stepRoomGeometryFlow,
  type DarkRoomAudioState,
  type RoomGeometryFlowState,
} from "../../../processors/scenarios-multimodal";
import { drawHorizonOverlay, drawSubjectBoxes, fillRoundRect, strokeRoundRect } from "../../helpers";

interface Dark3WallState {
  dark: DarkRoomAudioState;
  geo: RoomGeometryFlowState;
}

export const stackDark3WallScenario: GymScenarioPlugin<Dark3WallState> = {
  id: "stack-dark-3wall",
  kind: "stacked",
  title: "Dark Room & 3-Wall Projector",
  shortTitle: "Dark 3-Wall",
  tagline: "Low-Light Boost + Room Lines Horizon + Hands + People Lock + Voice VU in dim rooms",
  coachingText: "Dim the lights (or load Dark Demo Clip) — verify CLAHE/Zero-DCE boost, horizon lock & voice VU",
  categories: ["preprocess", "hands", "geometry", "subjects", "audio"],
  defaultStackId: "dark-room-3wall",
  defaultBackdrop: "ar-camera",
  recommendedClip: "dark-room-lowlight",
  relevantActions: ["aim", "select", "pan", "zoom"],
  stageTools: ["dark-boost", "mic-vad"],
  badge: "AR",
  stageLayerOverrides: { edges: true, lines: true, horizon3d: true, subjects: true },
  createState: () => ({
    dark: createDarkRoomAudioState(),
    geo: createRoomGeometryFlowState(),
  }),
  step: (state, frame) => {
    stepDarkRoomAudio(state.dark, frame);
    stepRoomGeometryFlow(state.geo, frame);
    const d = state.dark;
    const g = state.geo;
    return {
      statusLine: `Luma ${d.meanLuma} · Boost ${d.boostApplied ? `ON (+${d.addedLatencyMs}ms)` : "OFF"} · Lock ${d.detectionLockPct}% · Lines ${g.linesCount} · Mic ${d.rmsDb}dB ${d.vadActive ? "SPEAKING" : "quiet"}`,
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: (ctx, state, frame, viewport) => {
    const { width: w, height: h } = viewport;
    drawSubjectBoxes(ctx, frame, viewport);
    drawHorizonOverlay(ctx, w, h, state.geo.dominantHorizonY, state.geo.rollDeg, state.geo.pitchDeg);

    const st = state.dark;
    ctx.save();
    ctx.fillStyle = "rgba(8, 12, 20, 0.88)";
    ctx.strokeStyle = st.vadActive ? "rgba(163, 230, 53, 0.55)" : "rgba(251, 191, 36, 0.34)";
    ctx.lineWidth = 1.2;
    fillRoundRect(ctx, 16, h - 112, 286, 96, 12);
    strokeRoundRect(ctx, 16, h - 112, 286, 96, 12);
    ctx.fillStyle = st.boostApplied ? "#fde047" : "#cbd5e1";
    ctx.font = "600 10.5px ui-monospace, monospace";
    ctx.fillText(
      `LUMA ${st.meanLuma} · BOOST ${st.boostApplied ? `ON (+${st.addedLatencyMs}ms)` : "OFF"} · LOCK ${st.detectionLockPct}%`,
      28,
      h - 90,
    );
    ctx.fillStyle = st.vadActive ? "#bef264" : "#94a3b8";
    ctx.font = "10px ui-monospace, monospace";
    ctx.fillText(
      `MIC ${st.rmsDb} dB · ${st.vadActive ? "● VOICE ACTIVE" : "○ QUIET"}${st.activeSpeakerTrackId ? ` · SPK ${st.activeSpeakerTrackId}` : ""}`,
      28,
      h - 70,
    );
    const bars = st.rmsHistory;
    const barAreaW = 260;
    const barW = barAreaW / 48;
    for (let i = 0; i < bars.length; i++) {
      const norm = Math.max(0.06, Math.min(1, (bars[i] + 72) / 56));
      const bh = norm * 28;
      ctx.fillStyle = bars[i] > -42 ? "#a3e635" : "rgba(148, 163, 184, 0.4)";
      ctx.fillRect(28 + i * barW, h - 26 - bh, Math.max(2, barW - 1.5), bh);
    }
    ctx.restore();
  },
};
