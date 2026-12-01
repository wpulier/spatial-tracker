import type { GymScenarioPlugin } from "../../../core/plugin-types";
import { fillRoundRect, strokeRoundRect } from "../../helpers";

interface AcousticRadarState {
  topClasses: Array<{ label: string; score: number }>;
  recentEvents: Array<{ label: string; kind: string; atMs: number; score: number }>;
  lastTriggerMs: number;
  transcript: string | null;
  command: string | null;
  audioCtx: AudioContext | null;
}

function playPingTone(state: AcousticRadarState, freq: number): void {
  if (typeof window === "undefined") return;
  try {
    const AudioCtor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtor) return;
    if (!state.audioCtx) state.audioCtx = new AudioCtor();
    if (state.audioCtx.state === "suspended") void state.audioCtx.resume();
    const osc = state.audioCtx.createOscillator();
    const gain = state.audioCtx.createGain();
    osc.type = "triangle";
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.08, state.audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, state.audioCtx.currentTime + 0.14);
    osc.connect(gain);
    gain.connect(state.audioCtx.destination);
    osc.start();
    osc.stop(state.audioCtx.currentTime + 0.15);
  } catch {
    // ignore audio sandbox errors
  }
}

export const soloAcousticRadarScenario: GymScenarioPlugin<AcousticRadarState> = {
  id: "solo-acoustic-radar",
  kind: "solo",
  dimensionId: "acoustic:yamnet-521",
  requestedSignals: ["yamnetTop20"],
  title: "521-Class YAMNet Sound Radar & Custom Sound Trigger Mapper",
  shortTitle: "521 Sound Radar",
  tagline: "Inspect live top-20 AudioSet classes (typing, laughter, dog bark, bell, music, cough) and map any custom sound class into a spatial trigger",
  coachingText: "Enable Mic above and snap, clap, type, whistle, or pick a custom YAMNet AudioSet class to watch all 521 sound scores respond live",
  categories: ["acoustic"],
  defaultBackdrop: "canvas-pip",
  recommendedClip: "dark-room-lowlight",
  badge: "521 CLS",
  hideGlobalReticle: true,
  stageTools: ["mic-vad", "yamnet-picker", "audio-synth"],
  createState: () => ({
    topClasses: [],
    recentEvents: [],
    lastTriggerMs: 0,
    transcript: null,
    command: null,
    audioCtx: null,
  }),
  step: (state, frame, { audioSynthEnabled }) => {
    const ac = frame.acoustic;
    state.topClasses = (ac?.topClasses ?? []).slice(0, 16);
    state.transcript = ac?.transcript ?? state.transcript;
    state.command = ac?.command ?? state.command;

    const latestAt = ac?.lastTriggerAtMs ?? 0;
    if (latestAt > state.lastTriggerMs && ac?.triggers?.length) {
      state.lastTriggerMs = latestAt;
      const t0 = ac.triggers[0];
      state.recentEvents = [
        { label: t0.label ?? t0.kind, kind: t0.kind, atMs: t0.atMs, score: t0.score },
        ...state.recentEvents,
      ].slice(0, 6);
      if (audioSynthEnabled) {
        const freq = t0.kind === "snap" ? 880 : t0.kind === "clap" ? 660 : t0.kind === "whistle" ? 1046 : 523;
        playPingTone(state, freq);
      }
    }

    const lead = state.topClasses[0];
    return {
      statusLine: lead
        ? `Top Sound: ${lead.label} (${Math.round(lead.score * 100)}%) · ${state.topClasses.length} active classes · ${state.recentEvents.length} triggers${state.command ? ` · CMD: ${state.command}` : ""}`
        : "Enable Mic above to stream live 521-class YAMNet AudioSet classification",
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: (ctx, state, _frame, viewport) => {
    const { width: w, height: h } = viewport;

    ctx.save();
    // 1. Center-Left 2-Column Top-16 AudioSet Sound Bars
    const panelW = Math.min(540, w - 48);
    const panelH = Math.min(340, h - 130);
    const px = (w - panelW) * 0.5;
    const py = 58;
    ctx.fillStyle = "rgba(8, 12, 20, 0.92)";
    ctx.strokeStyle = "rgba(56, 189, 248, 0.4)";
    fillRoundRect(ctx, px, py, panelW, panelH, 14);
    strokeRoundRect(ctx, px, py, panelW, panelH, 14);

    ctx.fillStyle = "#7dd3fc";
    ctx.font = "700 10.5px ui-monospace, monospace";
    ctx.fillText("YAMNET 521-CLASS LIVE AUDIOSET RADAR (TOP 16)", px + 16, py + 22);

    if (state.topClasses.length === 0) {
      ctx.fillStyle = "#94a3b8";
      ctx.font = "600 11px ui-monospace, monospace";
      ctx.fillText("Waiting for microphone PCM — click Mic above to classify 521 room sounds.", px + 16, py + 66);
    } else {
      const colW = (panelW - 44) * 0.5;
      state.topClasses.slice(0, 16).forEach((cls, idx) => {
        const col = idx < 8 ? 0 : 1;
        const row = idx % 8;
        const x = px + 16 + col * (colW + 12);
        const y = py + 44 + row * 28;
        const pct = Math.round(cls.score * 100);
        ctx.fillStyle = "rgba(255,255,255,0.06)";
        fillRoundRect(ctx, x, y - 12, colW, 20, 5);
        ctx.fillStyle = idx === 0 ? "rgba(52, 211, 153, 0.35)" : "rgba(56, 189, 248, 0.24)";
        fillRoundRect(ctx, x, y - 12, Math.max(4, colW * Math.min(1, cls.score)), 20, 5);
        ctx.fillStyle = idx === 0 ? "#6ee7b7" : "#f1f5f9";
        ctx.font = "600 9.5px ui-monospace, monospace";
        ctx.fillText(cls.label.slice(0, 22), x + 8, y + 2);
        ctx.fillStyle = "#cbd5e1";
        ctx.textAlign = "right";
        ctx.fillText(`${pct}%`, x + colW - 8, y + 2);
        ctx.textAlign = "left";
      });
    }

    // 2. Bottom Recent Trigger Chips + Speech Command Log
    const logY = py + panelH - 54;
    ctx.fillStyle = "#94a3b8";
    ctx.font = "700 9px ui-monospace, monospace";
    ctx.fillText("RECENT TRIGGERS:", px + 16, logY);
    let chipX = px + 124;
    for (const ev of state.recentEvents.slice(0, 4)) {
      const text = `${ev.label} ${Math.round(ev.score * 100)}%`;
      const tw = ctx.measureText(text).width + 14;
      if (chipX + tw > px + panelW - 16) break;
      ctx.fillStyle = "rgba(52, 211, 153, 0.2)";
      ctx.strokeStyle = "#34d399";
      fillRoundRect(ctx, chipX, logY - 11, tw, 16, 6);
      strokeRoundRect(ctx, chipX, logY - 11, tw, 16, 6);
      ctx.fillStyle = "#6ee7b7";
      ctx.fillText(text, chipX + 7, logY);
      chipX += tw + 6;
    }
    if (state.transcript) {
      ctx.fillStyle = "#fde68a";
      ctx.font = "600 9.5px ui-monospace, monospace";
      ctx.fillText(
        `SPEECH: "${state.transcript.slice(0, 52)}"${state.command ? ` → [${state.command.toUpperCase()}]` : ""}`,
        px + 16,
        logY + 24,
      );
    }
    ctx.restore();
  },
};
