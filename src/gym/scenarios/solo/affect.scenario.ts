import type { GymScenarioPlugin } from "../../../core/plugin-types";
import { fillRoundRect, strokeRoundRect } from "../../helpers";

type AffectPromptKind = "nod" | "shake" | "smile";

interface AffectGymState {
  promptIndex: number;
  prompt: AffectPromptKind;
  completed: number;
  lastNodSeq: number;
  lastShakeSeq: number;
  flashText: string | null;
  flashUntilMs: number;
}

const PROMPTS: readonly AffectPromptKind[] = ["nod", "shake", "smile"];

export const soloAffectScenario: GymScenarioPlugin<AffectGymState> = {
  id: "solo-affect",
  kind: "solo",
  title: "Nod/Shake & Expression Reflex",
  shortTitle: "Affect & Nod",
  tagline: "Calibrated head-nod YES, head-shake NO, valence/arousal quadrant & blink fatigue",
  coachingText: "Nod YES, shake head NO, or smile to clear reflex cards — watch valence, arousal & focus respond live",
  categories: ["affect", "face"],
  defaultBackdrop: "ar-camera",
  recommendedClip: "wide-angle-face-gaze",
  badge: "BIO",
  stageLayerOverrides: { face: true },
  createState: () => ({
    promptIndex: 0,
    prompt: "nod",
    completed: 0,
    lastNodSeq: 0,
    lastShakeSeq: 0,
    flashText: null,
    flashUntilMs: 0,
  }),
  step: (state, frame, { nowMs }) => {
    const af = frame.affect;
    if (af) {
      let hit = false;
      if (af.nodSeq > state.lastNodSeq) {
        state.lastNodSeq = af.nodSeq;
        if (state.prompt === "nod") {
          hit = true;
          state.flashText = "NOD YES ✓";
        }
      }
      if (af.shakeSeq > state.lastShakeSeq) {
        state.lastShakeSeq = af.shakeSeq;
        if (state.prompt === "shake") {
          hit = true;
          state.flashText = "SHAKE NO ✓";
        }
      }
      if (state.prompt === "smile" && af.valence >= 0.35) {
        hit = true;
        state.flashText = "SMILE ✓";
      }
      if (hit) {
        state.completed += 1;
        state.promptIndex = (state.promptIndex + 1) % PROMPTS.length;
        state.prompt = PROMPTS[state.promptIndex];
        state.flashUntilMs = nowMs + 1100;
      }
    }

    const promptLabel =
      state.prompt === "nod" ? "Nod YES" : state.prompt === "shake" ? "Shake NO" : "Smile";
    return {
      statusLine: af
        ? `Cleared: ${state.completed} · Prompt: ${promptLabel} · Mood: ${af.dominantEmotion} · Focus ${Math.round(af.focusScore * 100)}% · Blinks ${af.blinkRatePerMin.toFixed(0)}/m`
        : "Waiting for face landmarks to compute affect & nod/shake…",
    };
  },
  render: (ctx, state, frame, viewport) => {
    const { width: w, height: h } = viewport;
    const af = frame.affect;
    const now = performance.now();

    ctx.save();
    // Prompt banner top-center
    const cardW = 240;
    const cardX = (w - cardW) / 2;
    ctx.fillStyle = "rgba(15, 23, 42, 0.86)";
    ctx.strokeStyle = state.flashUntilMs > now ? "#34d399" : "rgba(251, 113, 133, 0.55)";
    ctx.lineWidth = 1.5;
    fillRoundRect(ctx, cardX, 18, cardW, 50, 12);
    strokeRoundRect(ctx, cardX, 18, cardW, 50, 12);
    ctx.textAlign = "center";
    ctx.fillStyle = state.flashUntilMs > now ? "#6ee7b7" : "#fda4af";
    ctx.font = "700 12px ui-monospace, monospace";
    const promptText =
      state.flashUntilMs > now && state.flashText
        ? state.flashText
        : state.prompt === "nod"
          ? "ACTION: NOD HEAD (YES)"
          : state.prompt === "shake"
            ? "ACTION: SHAKE HEAD (NO)"
            : "ACTION: SMILE AT CAMERA";
    ctx.fillText(promptText, w / 2, 40);
    ctx.fillStyle = "#94a3b8";
    ctx.font = "10px ui-monospace, monospace";
    ctx.fillText(`CLEARED: ${state.completed} · NODS: ${af?.nodSeq ?? 0} · SHAKES: ${af?.shakeSeq ?? 0}`, w / 2, 57);

    // Valence/Arousal mini-radar bottom-right
    const rx = w - 122;
    const ry = h - 122;
    const rSize = 104;
    ctx.fillStyle = "rgba(8, 12, 20, 0.88)";
    ctx.strokeStyle = "rgba(148, 163, 184, 0.3)";
    ctx.lineWidth = 1;
    fillRoundRect(ctx, rx, ry, rSize, rSize, 12);
    strokeRoundRect(ctx, rx, ry, rSize, rSize, 12);
    const cx = rx + rSize / 2;
    const cy = ry + rSize / 2;
    ctx.strokeStyle = "rgba(148, 163, 184, 0.25)";
    ctx.beginPath();
    ctx.moveTo(rx + 10, cy);
    ctx.lineTo(rx + rSize - 10, cy);
    ctx.moveTo(cx, ry + 10);
    ctx.lineTo(cx, ry + rSize - 10);
    ctx.stroke();

    if (af) {
      const dotX = cx + Math.max(-1, Math.min(1, af.valence)) * 36;
      const dotY = cy - (Math.max(0, Math.min(1, af.arousal)) * 2 - 1) * 36;
      ctx.beginPath();
      ctx.arc(dotX, dotY, 6, 0, Math.PI * 2);
      ctx.fillStyle = "#fb7185";
      ctx.fill();
    }

    // Bottom-left readout
    ctx.textAlign = "left";
    ctx.fillStyle = "rgba(8, 12, 20, 0.88)";
    ctx.strokeStyle = "rgba(251, 113, 133, 0.35)";
    fillRoundRect(ctx, 16, h - 92, 310, 76, 12);
    strokeRoundRect(ctx, 16, h - 92, 310, 76, 12);
    ctx.fillStyle = "#fda4af";
    ctx.font = "600 10.5px ui-monospace, monospace";
    ctx.fillText(
      `MOOD: ${(af?.dominantEmotion ?? "waiting").toUpperCase()} · FOCUS: ${Math.round((af?.focusScore ?? 0) * 100)}%`,
      28,
      h - 70,
    );
    ctx.fillStyle = "#e2e8f0";
    ctx.font = "10px ui-monospace, monospace";
    ctx.fillText(
      `VALENCE: ${(af?.valence ?? 0).toFixed(2)} · AROUSAL: ${(af?.arousal ?? 0).toFixed(2)} · FATIGUE: ${Math.round((af?.fatigueScore ?? 0) * 100)}%`,
      28,
      h - 48,
    );
    ctx.fillStyle = "#94a3b8";
    ctx.fillText(`BLINK RATE: ${(af?.blinkRatePerMin ?? 0).toFixed(0)} / min`, 28, h - 29);
    ctx.restore();
  },
};
