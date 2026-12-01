import type { GymScenarioPlugin } from "../../../core/plugin-types";
import { fillRoundRect, strokeRoundRect } from "../../helpers";

const CHORD_DEFS = [
  { key: "index" as const, label: "INDEX", note: "C4", freq: 261.63, color: "#34d399" },
  { key: "middle" as const, label: "MIDDLE", note: "E4", freq: 329.63, color: "#38bdf8" },
  { key: "ring" as const, label: "RING", note: "G4", freq: 392.0, color: "#a78bfa" },
  { key: "pinky" as const, label: "PINKY", note: "B4", freq: 493.88, color: "#f472b6" },
];

let sharedAudioCtx: AudioContext | null = null;
function playSynthTone(freq: number): void {
  if (typeof window === "undefined") return;
  try {
    const AudioCtor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtor) return;
    if (!sharedAudioCtx) sharedAudioCtx = new AudioCtor();
    if (sharedAudioCtx.state === "suspended") void sharedAudioCtx.resume();
    const osc = sharedAudioCtx.createOscillator();
    const gain = sharedAudioCtx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(freq, sharedAudioCtx.currentTime);
    gain.gain.setValueAtTime(0.08, sharedAudioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, sharedAudioCtx.currentTime + 0.24);
    osc.connect(gain);
    gain.connect(sharedAudioCtx.destination);
    osc.start();
    osc.stop(sharedAudioCtx.currentTime + 0.25);
  } catch {
    // ignore headless/autoplay blocks
  }
}

interface HandsChordsState {
  pinches: Record<"index" | "middle" | "ring" | "pinky", number>;
  activeChords: Record<"index" | "middle" | "ring" | "pinky", boolean>;
  hits: Record<"index" | "middle" | "ring" | "pinky", number>;
  curls: Record<"thumb" | "index" | "middle" | "ring" | "pinky", number>;
  wristRollDeg: number;
  palmFacing: number;
  semanticSign: string | null;
  semanticScore: number | null;
  totalChords: number;
}

export const soloHandsChordsScenario: GymScenarioPlugin<HandsChordsState> = {
  id: "solo-hands-chords",
  kind: "solo",
  dimensionId: "hands:chords",
  title: "5-Finger Chords, Wrist-Roll Dial & Palm-Flip",
  shortTitle: "Chords & Dial",
  tagline: "Tap your thumb to Index, Middle, Ring, or Pinky as 4 distinct buttons, rotate your wrist as a dial, and flip palm/back",
  coachingText: "Touch thumb to each of the 4 fingers to fire distinct chords, twist your wrist like a volume knob, or toggle Sound ON",
  categories: ["hands"],
  defaultBackdrop: "canvas-pip",
  recommendedClip: "viewport-navigation",
  relevantActions: [],
  stageTools: ["audio-synth"],
  stageLayerOverrides: { hands: true },
  hideGlobalReticle: true,
  createState: () => ({
    pinches: { index: 1, middle: 1, ring: 1, pinky: 1 },
    activeChords: { index: false, middle: false, ring: false, pinky: false },
    hits: { index: 0, middle: 0, ring: 0, pinky: 0 },
    curls: { thumb: 0, index: 0, middle: 0, ring: 0, pinky: 0 },
    wristRollDeg: 0,
    palmFacing: 0,
    semanticSign: null,
    semanticScore: null,
    totalChords: 0,
  }),
  step: (state, frame, { audioSynthEnabled }) => {
    const hand = frame.hands[0] ?? null;
    if (hand) {
      const pd = hand.pinchDistances ?? { index: hand.pinchRatio ?? 1, middle: 1, ring: 1, pinky: 1 };
      state.pinches = { ...pd };
      if (hand.fingerCurls) state.curls = { ...hand.fingerCurls };
      state.wristRollDeg = hand.wristRollDeg ?? 0;
      state.palmFacing = hand.palmFacing ?? 0;
      state.semanticSign = hand.semanticGesture ?? null;
      state.semanticScore = hand.semanticGestureScore ?? null;

      for (const ch of CHORD_DEFS) {
        const d = pd[ch.key];
        const was = state.activeChords[ch.key];
        const nowOn = was ? d < 0.44 : d < 0.34;
        if (nowOn && !was) {
          state.hits[ch.key] += 1;
          state.totalChords += 1;
          if (audioSynthEnabled) playSynthTone(ch.freq);
        }
        state.activeChords[ch.key] = nowOn;
      }
    } else {
      state.activeChords = { index: false, middle: false, ring: false, pinky: false };
    }
    const palmLabel = state.palmFacing > 0.15 ? "PALM" : state.palmFacing < -0.15 ? "BACK" : "EDGE";
    return {
      statusLine: `${state.totalChords} Chords · Wrist Roll ${state.wristRollDeg}° · ${palmLabel}${state.semanticSign ? ` · Sign: ${state.semanticSign}` : ""}`,
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: (ctx, state, _frame, { width: w, height: h }) => {
    // 1. 4-Button Chord Pad (top half)
    const padGap = 14;
    const totalPadW = Math.min(w - 40, 580);
    const padW = (totalPadW - padGap * 3) / 4;
    const startX = (w - totalPadW) * 0.5;
    const padY = 58;
    const padH = Math.min(130, h * 0.28);

    ctx.save();
    CHORD_DEFS.forEach((ch, idx) => {
      const x = startX + idx * (padW + padGap);
      const active = state.activeChords[ch.key];
      const dist = state.pinches[ch.key];
      const prox = Math.max(0, Math.min(1, 1 - (dist - 0.25) / 0.85));

      ctx.fillStyle = active ? `${ch.color}38` : "rgba(11, 15, 26, 0.88)";
      ctx.strokeStyle = active ? ch.color : "rgba(255,255,255,0.12)";
      ctx.lineWidth = active ? 2.6 : 1.2;
      fillRoundRect(ctx, x, padY, padW, padH, 14);
      strokeRoundRect(ctx, x, padY, padW, padH, 14);

      ctx.fillStyle = active ? "#ffffff" : ch.color;
      ctx.font = "700 11px ui-monospace, monospace";
      ctx.textAlign = "center";
      ctx.fillText(`THUMB + ${ch.label}`, x + padW * 0.5, padY + 26);

      ctx.fillStyle = "#ffffff";
      ctx.font = "700 22px ui-monospace, monospace";
      ctx.fillText(active ? ch.note : `${state.hits[ch.key]}`, x + padW * 0.5, padY + padH * 0.58);

      // Proximity fill bar
      ctx.fillStyle = "rgba(255,255,255,0.08)";
      fillRoundRect(ctx, x + 14, padY + padH - 22, padW - 28, 7, 3.5);
      ctx.fillStyle = ch.color;
      fillRoundRect(ctx, x + 14, padY + padH - 22, (padW - 28) * prox, 7, 3.5);
    });

    // 2. Bottom-Left: 5-Finger Curl Piano Bars
    const pianoY = padY + padH + 26;
    const pianoW = Math.min(280, w * 0.44);
    const pianoH = Math.max(120, h - pianoY - 24);
    ctx.textAlign = "left";
    ctx.fillStyle = "rgba(11, 15, 26, 0.86)";
    ctx.strokeStyle = "rgba(255,255,255,0.1)";
    fillRoundRect(ctx, startX, pianoY, pianoW, pianoH, 14);
    strokeRoundRect(ctx, startX, pianoY, pianoW, pianoH, 14);
    ctx.fillStyle = "#cbd5e1";
    ctx.font = "600 10px ui-monospace, monospace";
    ctx.fillText("5-FINGER CURL PIANO (0=OPEN · 1=CURLED)", startX + 12, pianoY + 20);

    const fingers = ["thumb", "index", "middle", "ring", "pinky"] as const;
    const barGap = 8;
    const barW = (pianoW - 24 - barGap * 4) / 5;
    const maxBarH = pianoH - 54;
    fingers.forEach((f, i) => {
      const val = Math.max(0, Math.min(1, state.curls[f]));
      const bx = startX + 12 + i * (barW + barGap);
      const by = pianoY + 32;
      ctx.fillStyle = "rgba(255,255,255,0.06)";
      fillRoundRect(ctx, bx, by, barW, maxBarH, 6);
      const fh = Math.max(4, maxBarH * val);
      ctx.fillStyle = val < 0.38 ? "#34d399" : val > 0.62 ? "#38bdf8" : "#fbbf24";
      fillRoundRect(ctx, bx, by + maxBarH - fh, barW, fh, 6);
      ctx.fillStyle = "#94a3b8";
      ctx.font = "600 8.5px ui-monospace, monospace";
      ctx.textAlign = "center";
      ctx.fillText(f.slice(0, 3).toUpperCase(), bx + barW * 0.5, by + maxBarH + 14);
    });

    // 3. Bottom-Right: Rotary Wrist-Roll Dial + Palm-Flip Latch + 7 Canonical Signs
    const dialX = startX + pianoW + 16;
    const dialW = Math.max(180, totalPadW - pianoW - 16);
    ctx.textAlign = "left";
    ctx.fillStyle = "rgba(11, 15, 26, 0.86)";
    ctx.strokeStyle = "rgba(56, 189, 248, 0.25)";
    fillRoundRect(ctx, dialX, pianoY, dialW, pianoH, 14);
    strokeRoundRect(ctx, dialX, pianoY, dialW, pianoH, 14);

    const knobCx = dialX + Math.min(82, dialW * 0.34);
    const knobCy = pianoY + pianoH * 0.56;
    const knobR = Math.min(44, pianoH * 0.34);
    ctx.strokeStyle = "rgba(255,255,255,0.14)";
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.arc(knobCx, knobCy, knobR, 0, Math.PI * 2);
    ctx.stroke();

    const angRad = ((state.wristRollDeg - 90) * Math.PI) / 180;
    ctx.strokeStyle = "#38bdf8";
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(knobCx, knobCy);
    ctx.lineTo(knobCx + Math.cos(angRad) * (knobR - 4), knobCy + Math.sin(angRad) * (knobR - 4));
    ctx.stroke();
    ctx.fillStyle = "#e0f2fe";
    ctx.font = "700 10.5px ui-monospace, monospace";
    ctx.textAlign = "center";
    ctx.fillText(`${Math.round(state.wristRollDeg)}°`, knobCx, knobCy + knobR + 15);

    const infoX = knobCx + knobR + 18;
    ctx.textAlign = "left";
    const isPalm = state.palmFacing >= 0;
    ctx.fillStyle = isPalm ? "rgba(16, 185, 129, 0.2)" : "rgba(168, 85, 247, 0.2)";
    fillRoundRect(ctx, infoX, pianoY + 24, Math.max(88, dialX + dialW - infoX - 12), 34, 9);
    ctx.fillStyle = isPalm ? "#6ee7b7" : "#d8b4fe";
    ctx.font = "700 11px ui-monospace, monospace";
    ctx.fillText(isPalm ? "PALM FRONT" : "BACK OF HAND", infoX + 10, pianoY + 45);

    ctx.fillStyle = "#94a3b8";
    ctx.font = "600 9px ui-monospace, monospace";
    ctx.fillText("7 CANONICAL SIGNS:", infoX, pianoY + 78);
    ctx.fillStyle = state.semanticSign ? "#fbbf24" : "#64748b";
    ctx.font = "700 12px ui-monospace, monospace";
    ctx.fillText(
      state.semanticSign
        ? `${state.semanticSign}${state.semanticScore != null ? ` ${Math.round(state.semanticScore * 100)}%` : ""}`
        : "Switch to MP Gesture",
      infoX,
      pianoY + 96,
    );
    ctx.restore();
  },
};
