import type { GymScenarioPlugin } from "../../../core/plugin-types";
import { fillRoundRect, strokeRoundRect } from "../../helpers";

interface BiometricsGymState {
  pulsePhase: number;
  peakBpm: number | null;
  lockedSeconds: number;
}

export const soloBiometricsScenario: GymScenarioPlugin<BiometricsGymState> = {
  id: "solo-biometrics",
  kind: "solo",
  title: "Contactless Pulse & Breath Biofeedback",
  shortTitle: "Pulse Halo",
  tagline: "Real-time webcam rPPG heart rate (BPM), HRV & breathing rate from forehead/cheek micro-pulse",
  coachingText: "Sit steadily in even room light for ~6 seconds — watch your live PPG waveform and BPM pulse lock in",
  categories: ["biometrics", "face"],
  defaultBackdrop: "ar-camera",
  recommendedClip: "wide-angle-face-gaze",
  badge: "BIO",
  stageLayerOverrides: { face: false },
  createState: () => ({
    pulsePhase: 0,
    peakBpm: null,
    lockedSeconds: 0,
  }),
  step: (state, frame, { dtSec }) => {
    const bio = frame.biometrics;
    const hz = bio?.bpm ? bio.bpm / 60 : 1.1;
    state.pulsePhase = (state.pulsePhase + dtSec * hz * Math.PI * 2) % (Math.PI * 2);
    if (bio?.ready && bio.bpm) {
      state.lockedSeconds += dtSec;
      state.peakBpm = state.peakBpm === null ? bio.bpm : Math.max(state.peakBpm, bio.bpm);
    }
    return {
      statusLine: bio
        ? bio.ready && bio.bpm !== null
          ? `Heart Rate: ${Math.round(bio.bpm)} BPM · Breath: ${bio.breathingRpm ? `${bio.breathingRpm.toFixed(0)} RPM` : "—"} · HRV: ${bio.hrvMs ? `${Math.round(bio.hrvMs)}ms` : "—"} · SNR ${bio.snr.toFixed(1)}`
          : `Calibrating rPPG buffer (${bio.waveform.length}/64 samples) — hold face steady in light…`
        : "Waiting for face ROI to sample contactless pulse…",
    };
  },
  render: (ctx, state, frame, viewport) => {
    const { width: w, height: h, toPt } = viewport;
    const bio = frame.biometrics;

    ctx.save();
    // Draw forehead/cheek ROI box if present
    if (bio?.roiBox) {
      const tl = toPt(bio.roiBox.x, bio.roiBox.y);
      const br = toPt(bio.roiBox.x + bio.roiBox.w, bio.roiBox.y + bio.roiBox.h);
      const beatScale = 0.5 + 0.5 * Math.sin(state.pulsePhase);
      ctx.strokeStyle = bio.ready ? `rgba(248, 113, 113, ${0.45 + beatScale * 0.5})` : "rgba(250, 204, 21, 0.7)";
      ctx.lineWidth = 2;
      strokeRoundRect(ctx, tl.x, tl.y, Math.max(12, br.x - tl.x), Math.max(12, br.y - tl.y), 8);
      ctx.fillStyle = bio.ready ? "#fca5a5" : "#fde047";
      ctx.font = "600 9.5px ui-monospace, monospace";
      ctx.fillText(bio.ready && bio.bpm ? `♥ ${Math.round(bio.bpm)} BPM` : "rPPG ROI", tl.x, Math.max(14, tl.y - 6));
    }

    // Biofeedback ECG card bottom-left
    const cardW = Math.min(360, w - 32);
    const cardH = 112;
    const x0 = 16;
    const y0 = h - cardH - 16;
    ctx.fillStyle = "rgba(8, 12, 20, 0.9)";
    ctx.strokeStyle = "rgba(248, 113, 113, 0.4)";
    ctx.lineWidth = 1;
    fillRoundRect(ctx, x0, y0, cardW, cardH, 12);
    strokeRoundRect(ctx, x0, y0, cardW, cardH, 12);

    const beat = 0.5 + 0.5 * Math.sin(state.pulsePhase);
    ctx.beginPath();
    ctx.arc(x0 + 26, y0 + 26, 7 + beat * 3.5, 0, Math.PI * 2);
    ctx.fillStyle = bio?.ready ? "#f87171" : "#fbbf24";
    ctx.fill();

    ctx.fillStyle = "#fecaca";
    ctx.font = "700 12px ui-monospace, monospace";
    ctx.fillText(
      bio?.bpm != null ? `${Math.round(bio.bpm)} BPM` : "CALIBRATING…",
      x0 + 44,
      y0 + 30,
    );
    ctx.fillStyle = "#94a3b8";
    ctx.font = "10px ui-monospace, monospace";
    ctx.fillText(
      `HRV ${bio?.hrvMs != null ? `${Math.round(bio.hrvMs)}ms` : "—"} · BREATH ${bio?.breathingRpm != null ? `${bio.breathingRpm.toFixed(0)} rpm` : "—"} · SNR ${(bio?.snr ?? 0).toFixed(1)}`,
      x0 + 132,
      y0 + 30,
    );

    // Live PPG waveform trace
    const wave = bio?.waveform ?? [];
    if (wave.length >= 2) {
      ctx.beginPath();
      const plotX = x0 + 14;
      const plotY = y0 + 50;
      const plotW = cardW - 28;
      const plotH = 48;
      for (let i = 0; i < wave.length; i++) {
        const px = plotX + (i / Math.max(1, wave.length - 1)) * plotW;
        const py = plotY + plotH - Math.max(0, Math.min(1, wave[i])) * plotH;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.strokeStyle = "#34d399";
      ctx.lineWidth = 2;
      ctx.stroke();
    } else {
      ctx.fillStyle = "#64748b";
      ctx.font = "10px ui-monospace, monospace";
      ctx.fillText("Collecting forehead green-channel samples…", x0 + 16, y0 + 78);
    }
    ctx.restore();
  },
};
