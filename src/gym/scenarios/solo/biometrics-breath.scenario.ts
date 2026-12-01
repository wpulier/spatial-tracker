import type { GymScenarioPlugin } from "../../../core/plugin-types";
import { fillRoundRect, strokeRoundRect } from "../../helpers";

interface BiometricsBreathState {
  phaseRad: number;
  bpm: number | null;
  hrvMs: number | null;
  breathingRpm: number | null;
  snr: number;
  ready: boolean;
  bpmHistory: number[];
  waveform: number[];
}

export const soloBiometricsBreathScenario: GymScenarioPlugin<BiometricsBreathState> = {
  id: "solo-biometrics-breath",
  kind: "solo",
  dimensionId: "biometrics:breath-hrv",
  title: "Coherent Breath-Pacer, rPPG Pulse & HRV Coherence Studio",
  shortTitle: "Breath & HRV",
  tagline: "Follow a resonant 6-BPM coherent breathing ring while tracking contactless rPPG heart rate, HRV tachogram & forehead ROI signal quality (SNR)",
  coachingText: "Sit steadily in even light with your forehead inside the ROI box; breathe in as the ring expands (4s) and exhale as it contracts (6s)",
  categories: ["biometrics"],
  defaultBackdrop: "ar-camera",
  recommendedClip: "wide-angle-face-gaze",
  badge: "HRV",
  hideGlobalReticle: true,
  createState: () => ({
    phaseRad: 0,
    bpm: null,
    hrvMs: null,
    breathingRpm: null,
    snr: 0,
    ready: false,
    bpmHistory: [],
    waveform: [],
  }),
  step: (state, frame, { dtSec }) => {
    // 10-second resonant cycle = 6 breaths/min (0.1 Hz coherence)
    state.phaseRad = (state.phaseRad + Math.min(0.1, dtSec) * ((Math.PI * 2) / 10)) % (Math.PI * 2);
    const bio = frame.biometrics;
    state.bpm = bio?.bpm ?? null;
    state.hrvMs = bio?.hrvMs ?? null;
    state.breathingRpm = bio?.breathingRpm ?? null;
    state.snr = bio?.snr ?? 0;
    state.ready = Boolean(bio?.ready);
    state.waveform = bio?.waveform ?? [];
    if (state.bpm != null && frame.frameSeq % 6 === 0) {
      state.bpmHistory.push(state.bpm);
      if (state.bpmHistory.length > 48) state.bpmHistory.shift();
    }

    const cycleFrac = state.phaseRad / (Math.PI * 2);
    const cue = cycleFrac < 0.4 ? "INHALE (4s)" : "EXHALE (6s)";
    return {
      statusLine: `${cue} · ${state.bpm != null ? `${Math.round(state.bpm)} BPM` : "Warming rPPG..."} · HRV ${state.hrvMs != null ? `${Math.round(state.hrvMs)} ms` : "—"} · Breath ${state.breathingRpm != null ? `${state.breathingRpm.toFixed(1)} RPM` : "—"} · SNR ${state.snr.toFixed(1)} dB`,
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: (ctx, state, frame, viewport) => {
    const { width: w, height: h } = viewport;

    ctx.save();
    // 1. Forehead rPPG ROI highlight on camera
    const roi = frame.biometrics?.roiBox;
    if (roi) {
      const tl = viewport.toPt(roi.x, roi.y);
      const br = viewport.toPt(roi.x + roi.w, roi.y + roi.h);
      ctx.strokeStyle = state.snr >= 2 ? "#34d399" : "#fbbf24";
      ctx.lineWidth = 2;
      strokeRoundRect(ctx, tl.x, tl.y, Math.max(16, br.x - tl.x), Math.max(12, br.y - tl.y), 6);
    }

    // 2. Resonant Coherent Breathing Pacer Ring (top-right)
    const cycleFrac = state.phaseRad / (Math.PI * 2);
    const inhale = cycleFrac < 0.4;
    const expand = inhale ? cycleFrac / 0.4 : 1 - (cycleFrac - 0.4) / 0.6;
    const cx = w - 104;
    const cy = 128;
    const r = 28 + expand * 34;

    ctx.fillStyle = "rgba(8, 12, 20, 0.85)";
    ctx.strokeStyle = inhale ? "rgba(56, 189, 248, 0.5)" : "rgba(52, 211, 153, 0.5)";
    fillRoundRect(ctx, cx - 80, cy - 80, 160, 160, 16);
    strokeRoundRect(ctx, cx - 80, cy - 80, 160, 160, 16);

    const grad = ctx.createRadialGradient(cx, cy, 4, cx, cy, r);
    grad.addColorStop(0, inhale ? "rgba(56, 189, 248, 0.55)" : "rgba(52, 211, 153, 0.55)");
    grad.addColorStop(1, "rgba(15, 23, 42, 0.05)");
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = inhale ? "#38bdf8" : "#34d399";
    ctx.lineWidth = 2.4;
    ctx.stroke();

    ctx.fillStyle = "#f8fafc";
    ctx.font = "700 10px ui-monospace, monospace";
    ctx.textAlign = "center";
    ctx.fillText(inhale ? "INHALE" : "EXHALE", cx, cy + 4);
    ctx.fillStyle = "#94a3b8";
    ctx.font = "600 8.5px ui-monospace, monospace";
    ctx.fillText("6 BPM COHERENCE", cx, cy + 70);
    ctx.textAlign = "left";

    // 3. Bottom-Left PPG Waveform + HRV + SQI Ring Card
    const cardW = 310;
    const cardH = 114;
    const bx = 16;
    const by = h - cardH - 16;
    ctx.fillStyle = "rgba(8, 12, 20, 0.9)";
    ctx.strokeStyle = state.ready ? "#34d399" : "rgba(250, 204, 21, 0.4)";
    fillRoundRect(ctx, bx, by, cardW, cardH, 12);
    strokeRoundRect(ctx, bx, by, cardW, cardH, 12);

    ctx.fillStyle = state.ready ? "#6ee7b7" : "#fde047";
    ctx.font = "700 10px ui-monospace, monospace";
    ctx.fillText(
      `rPPG BIO · ${state.bpm != null ? `${Math.round(state.bpm)} BPM` : "CALIBRATING"} · HRV ${state.hrvMs != null ? `${Math.round(state.hrvMs)}ms` : "—"} · SNR ${state.snr.toFixed(1)}dB`,
      bx + 12,
      by + 20,
    );

    if (state.waveform.length > 2) {
      ctx.strokeStyle = "#f43f5e";
      ctx.lineWidth = 2;
      ctx.beginPath();
      state.waveform.forEach((v, idx) => {
        const px = bx + 12 + (idx / (state.waveform.length - 1)) * (cardW - 24);
        const py = by + 76 - Math.max(0, Math.min(1, v)) * 42;
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
    } else {
      ctx.fillStyle = "#64748b";
      ctx.font = "600 9.5px ui-monospace, monospace";
      ctx.fillText("Hold face steady ~5s to lock optical pulse waveform...", bx + 12, by + 62);
    }

    ctx.fillStyle = "#94a3b8";
    ctx.font = "600 9px ui-monospace, monospace";
    ctx.fillText(
      `RESPIRATION: ${state.breathingRpm != null ? `${state.breathingRpm.toFixed(1)} breaths/min` : "estimating..."} · SQI ${state.snr >= 2 ? "GOOD ✓" : "HOLD STILL"}`,
      bx + 12,
      by + 98,
    );
    ctx.restore();
  },
};
