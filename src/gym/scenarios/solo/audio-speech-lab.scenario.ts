import type { GymScenarioPlugin } from "../../../core/plugin-types";
import { fillRoundRect, strokeRoundRect } from "../../helpers";

interface AudioSpeechLabState {
  vadHistory: number[];
  rmsDb: number;
  vadProb: number | null;
  vadActive: boolean;
  pitchHz: number | null;
  noteName: string | null;
  centroidHz: number | null;
  bands: { low: number; voice: number; high: number };
  speakerCount: number;
}

const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

function hzToNote(hz: number): string {
  const midi = Math.round(69 + 12 * Math.log2(hz / 440));
  const name = NOTE_NAMES[((midi % 12) + 12) % 12];
  const octave = Math.floor(midi / 12) - 1;
  return `${name}${octave}`;
}

export const soloAudioSpeechLabScenario: GymScenarioPlugin<AudioSpeechLabState> = {
  id: "solo-audio-speech-lab",
  kind: "solo",
  dimensionId: "audio:speech-pitch",
  title: "Silero VAD Probability Scope, Vocal Pitch Tuner & 3-Band EQ",
  shortTitle: "Scope & Pitch",
  tagline: "Plot continuous Silero ONNX vadProb oscilloscope, track live vocal fundamental pitch F0 (Hz + musical note), 3-band voice EQ & active speaker lock",
  coachingText: "Enable Mic above, speak or hum to see Silero VAD probability waveform, live vocal pitch tuner (F0 Hz) & Low/Voice/High energy",
  categories: ["audio"],
  defaultBackdrop: "canvas-pip",
  recommendedClip: "dark-room-lowlight",
  badge: "PITCH",
  hideGlobalReticle: true,
  stageTools: ["mic-vad"],
  createState: () => ({
    vadHistory: new Array(96).fill(0),
    rmsDb: -60,
    vadProb: null,
    vadActive: false,
    pitchHz: null,
    noteName: null,
    centroidHz: null,
    bands: { low: 0, voice: 0, high: 0 },
    speakerCount: 0,
  }),
  step: (state, frame) => {
    const a = frame.audio;
    state.rmsDb = a?.rmsDb ?? -60;
    state.vadActive = Boolean(a?.vadActive);
    state.vadProb = a?.vadProb ?? null;
    state.pitchHz = a?.pitchHz ?? null;
    state.noteName = state.pitchHz != null && state.pitchHz > 50 ? hzToNote(state.pitchHz) : null;
    state.centroidHz = a?.spectralCentroidHz ?? null;
    state.bands = a?.bandEnergy ?? { low: 0, voice: 0, high: 0 };
    state.speakerCount = Object.keys(a?.speakerScores ?? {}).length;

    const sampleVal =
      state.vadProb != null
        ? state.vadProb
        : Math.max(0, Math.min(1, (state.rmsDb + 60) / 50));
    state.vadHistory.push(sampleVal);
    if (state.vadHistory.length > 96) state.vadHistory.shift();

    return {
      statusLine: `${state.vadActive ? "SPEAKING" : "QUIET"} · ${state.vadProb != null ? `Silero ${Math.round(state.vadProb * 100)}%` : `${state.rmsDb.toFixed(0)} dB`}${state.pitchHz != null ? ` · Pitch ${state.pitchHz} Hz (${state.noteName})` : ""}${state.centroidHz != null ? ` · Centroid ${Math.round(state.centroidHz)} Hz` : ""}`,
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: (ctx, state, frame, viewport) => {
    const { width: w, height: h } = viewport;

    ctx.save();
    // 1. Center Oscilloscope Card (Silero vadProb 0..1 with 0.45 threshold line)
    const sw = Math.min(540, w - 64);
    const sh = 176;
    const sx = (w - sw) * 0.5;
    const sy = Math.max(64, h * 0.16);
    ctx.fillStyle = "rgba(8, 12, 20, 0.9)";
    ctx.strokeStyle = state.vadActive ? "#34d399" : "rgba(56, 189, 248, 0.35)";
    fillRoundRect(ctx, sx, sy, sw, sh, 14);
    strokeRoundRect(ctx, sx, sy, sw, sh, 14);

    ctx.fillStyle = state.vadActive ? "#6ee7b7" : "#7dd3fc";
    ctx.font = "700 10.5px ui-monospace, monospace";
    ctx.fillText(
      `SILERO VAD OSCILLOSCOPE · ${state.vadProb != null ? `PROB ${Math.round(state.vadProb * 100)}%` : `LEVEL ${state.rmsDb.toFixed(1)} dB`} · ${state.vadActive ? "GATE OPEN" : "STANDBY"}`,
      sx + 16,
      sy + 22,
    );

    // Threshold line at 0.45
    const plotX = sx + 16;
    const plotY = sy + 36;
    const plotW = sw - 32;
    const plotH = sh - 52;
    const threshY = plotY + plotH * (1 - 0.45);
    ctx.strokeStyle = "rgba(250, 204, 21, 0.45)";
    ctx.setLineDash([5, 5]);
    ctx.beginPath();
    ctx.moveTo(plotX, threshY);
    ctx.lineTo(plotX + plotW, threshY);
    ctx.stroke();
    ctx.setLineDash([]);

    // Waveform polyline
    ctx.strokeStyle = state.vadActive ? "#34d399" : "#38bdf8";
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    state.vadHistory.forEach((v, idx) => {
      const px = plotX + (idx / Math.max(1, state.vadHistory.length - 1)) * plotW;
      const py = plotY + (1 - Math.max(0, Math.min(1, v))) * plotH;
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    // 2. Pitch F0 Musical Tuner + 3-Band Voice Spectrum (below oscilloscope)
    const rowY = sy + sh + 18;
    const cardW = (sw - 16) * 0.5;
    // Left: Pitch F0 Tuner
    ctx.fillStyle = "rgba(8, 12, 20, 0.9)";
    ctx.strokeStyle = "rgba(192, 132, 252, 0.4)";
    fillRoundRect(ctx, sx, rowY, cardW, 114, 12);
    strokeRoundRect(ctx, sx, rowY, cardW, 114, 12);
    ctx.fillStyle = "#e9d5ff";
    ctx.font = "700 9.5px ui-monospace, monospace";
    ctx.fillText("VOCAL PITCH TUNER (F0)", sx + 14, rowY + 20);
    ctx.fillStyle = state.pitchHz != null ? "#f8fafc" : "#64748b";
    ctx.font = "700 28px ui-monospace, monospace";
    ctx.fillText(state.noteName ?? "—", sx + 14, rowY + 62);
    ctx.fillStyle = "#c084fc";
    ctx.font = "600 12px ui-monospace, monospace";
    ctx.fillText(state.pitchHz != null ? `${state.pitchHz.toFixed(1)} Hz` : "Hum or speak (70–450 Hz)", sx + 88, rowY + 58);
    ctx.fillStyle = "#94a3b8";
    ctx.font = "600 9px ui-monospace, monospace";
    ctx.fillText(
      `CENTROID: ${state.centroidHz != null ? `${Math.round(state.centroidHz)} Hz` : "—"} · ${state.speakerCount} SPEAKERS`,
      sx + 14,
      rowY + 96,
    );

    // Right: 3-Band EQ (Low <300Hz, Voice 300-3400Hz, High >3400Hz)
    const eqX = sx + cardW + 16;
    ctx.fillStyle = "rgba(8, 12, 20, 0.9)";
    ctx.strokeStyle = "rgba(56, 189, 248, 0.35)";
    fillRoundRect(ctx, eqX, rowY, cardW, 114, 12);
    strokeRoundRect(ctx, eqX, rowY, cardW, 114, 12);
    ctx.fillStyle = "#7dd3fc";
    ctx.font = "700 9.5px ui-monospace, monospace";
    ctx.fillText("3-BAND SPECTRAL ENERGY", eqX + 14, rowY + 20);
    const items: Array<[string, number, string]> = [
      ["LOW <300Hz", state.bands.low, "#38bdf8"],
      ["VOICE 0.3–3.4k", state.bands.voice, "#34d399"],
      ["HIGH >3.4kHz", state.bands.high, "#fbbf24"],
    ];
    items.forEach(([lbl, val, col], idx) => {
      const y = rowY + 42 + idx * 24;
      ctx.fillStyle = "#cbd5e1";
      ctx.font = "600 8.5px ui-monospace, monospace";
      ctx.fillText(lbl, eqX + 14, y);
      const bx = eqX + 102;
      const bw = Math.max(40, cardW - 118);
      ctx.fillStyle = "rgba(255,255,255,0.08)";
      fillRoundRect(ctx, bx, y - 9, bw, 10, 4);
      ctx.fillStyle = col;
      fillRoundRect(ctx, bx, y - 9, Math.max(2, bw * Math.min(1, val)), 10, 4);
    });

    if (frame.audio?.lastTranscript) {
      ctx.fillStyle = "#fde68a";
      ctx.font = "600 10px ui-monospace, monospace";
      ctx.textAlign = "center";
      ctx.fillText(`"${frame.audio.lastTranscript}"`, w * 0.5, rowY + 138);
      ctx.textAlign = "left";
    }
    ctx.restore();
  },
};
