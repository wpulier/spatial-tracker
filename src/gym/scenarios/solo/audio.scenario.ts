import type { GymScenarioPlugin } from "../../../core/plugin-types";
import {
  createDarkRoomAudioState,
  stepDarkRoomAudio,
  type DarkRoomAudioState,
} from "../../../processors/scenarios-multimodal";
import { fillRoundRect, strokeRoundRect } from "../../helpers";

export const soloAudioScenario: GymScenarioPlugin<DarkRoomAudioState> = {
  id: "solo-audio",
  kind: "solo",
  title: "Voice Activity Gate & Speaker Lock",
  shortTitle: "Voice VAD",
  tagline: "Real-time microphone speech gate (WebAudio or Silero VAD ONNX) & active speaker arbitration",
  coachingText: "Enable Mic VAD above and speak — compare WebAudio RMS gate vs Silero VAD neural speech detection",
  categories: ["audio"],
  defaultBackdrop: "canvas-pip",
  recommendedClip: "dark-room-lowlight",
  stageTools: ["mic-vad"],
  createState: () => createDarkRoomAudioState(),
  step: (state, frame) => {
    stepDarkRoomAudio(state, frame);
    return {
      statusLine: `Mic ${state.rmsDb} dB · ${state.vadActive ? "SPEAKING ●" : "Quiet ○"}${state.activeSpeakerTrackId ? ` · Active Speaker: ${state.activeSpeakerTrackId}` : ""}`,
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: (ctx, st, _frame, { width: w, height: h }) => {
    const cx = w * 0.5;
    const cy = h * 0.44;
    const levelNorm = Math.max(0.05, Math.min(1, (st.rmsDb + 72) / 56));
    const ringR = 54 + levelNorm * 48;

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
    ctx.fillStyle = st.vadActive ? "rgba(163, 230, 53, 0.20)" : "rgba(148, 163, 184, 0.08)";
    ctx.fill();
    ctx.strokeStyle = st.vadActive ? "#a3e635" : "rgba(148, 163, 184, 0.35)";
    ctx.lineWidth = st.vadActive ? 3 : 1.5;
    ctx.stroke();

    ctx.textAlign = "center";
    ctx.fillStyle = st.vadActive ? "#d9f99d" : "#e2e8f0";
    ctx.font = "700 14px ui-monospace, monospace";
    ctx.fillText(st.vadActive ? "SPEECH ACTIVE" : "LISTENING / QUIET", cx, cy - 2);
    ctx.fillStyle = "#94a3b8";
    ctx.font = "11px ui-monospace, monospace";
    ctx.fillText(
      `${st.rmsDb} dB${st.activeSpeakerTrackId ? ` · Speaker ${st.activeSpeakerTrackId}` : ""}`,
      cx,
      cy + 18,
    );
    ctx.textAlign = "left";

    // Center-bottom 48-bar live VU waveform strip
    const cardW = Math.min(w - 40, 380);
    const cardX = (w - cardW) * 0.5;
    ctx.fillStyle = "rgba(8, 12, 20, 0.88)";
    ctx.strokeStyle = st.vadActive ? "rgba(163, 230, 53, 0.5)" : "rgba(255,255,255,0.12)";
    ctx.lineWidth = 1;
    fillRoundRect(ctx, cardX, h - 90, cardW, 68, 12);
    strokeRoundRect(ctx, cardX, h - 90, cardW, 68, 12);

    const bars = st.rmsHistory;
    const barAreaW = cardW - 24;
    const barW = barAreaW / 48;
    for (let i = 0; i < bars.length; i++) {
      const norm = Math.max(0.06, Math.min(1, (bars[i] + 72) / 56));
      const bh = norm * 42;
      ctx.fillStyle = bars[i] > -42 ? "#a3e635" : "rgba(148, 163, 184, 0.38)";
      ctx.fillRect(cardX + 12 + i * barW, h - 32 - bh, Math.max(2, barW - 1.5), bh);
    }
    ctx.restore();
  },
};
