import type { GymScenarioPlugin } from "../../../core/plugin-types";
import type { AcousticTriggerKind } from "../../../protocol";
import { fillRoundRect, strokeRoundRect } from "../../helpers";

interface AcousticTarget {
  kind: AcousticTriggerKind;
  x: number;
  y: number;
  label: string;
}

interface AcousticGymState {
  hits: number;
  streak: number;
  target: AcousticTarget;
  lastTriggerAtMs: number;
  lastTriggerKind: AcousticTriggerKind | null;
  shockwaveRadius: number;
  shockwaveColor: string;
  recentTriggers: Array<{ kind: AcousticTriggerKind; score: number; atMs: number }>;
  transcript: string | null;
}

const TARGET_KINDS: readonly AcousticTriggerKind[] = ["snap", "clap", "knock", "double-knock"];

function nextTarget(idx: number): AcousticTarget {
  const kind = TARGET_KINDS[idx % TARGET_KINDS.length];
  const positions = [
    { x: 0.28, y: 0.34 },
    { x: 0.72, y: 0.36 },
    { x: 0.5, y: 0.28 },
    { x: 0.36, y: 0.54 },
  ];
  const pos = positions[idx % positions.length];
  const label =
    kind === "snap"
      ? "SNAP FINGERS"
      : kind === "clap"
        ? "CLAP HANDS"
        : kind === "double-knock"
          ? "DOUBLE-KNOCK DESK"
          : "KNOCK DESK";
  return { kind, x: pos.x, y: pos.y, label };
}

export const soloAcousticScenario: GymScenarioPlugin<AcousticGymState> = {
  id: "solo-acoustic",
  kind: "solo",
  title: "Snap-Shot Acoustic Target Range",
  shortTitle: "Acoustic Range",
  tagline: "Test finger snaps, claps, desk knocks, double-knocks & local voice commands",
  coachingText: "Enable Mic above, then snap your fingers, clap, or knock twice on your desk to pop targets",
  categories: ["acoustic"],
  defaultBackdrop: "ar-camera",
  recommendedClip: "viewport-navigation",
  stageTools: ["mic-vad"],
  badge: "BIO",
  createState: () => ({
    hits: 0,
    streak: 0,
    target: nextTarget(0),
    lastTriggerAtMs: 0,
    lastTriggerKind: null,
    shockwaveRadius: 0,
    shockwaveColor: "#fde047",
    recentTriggers: [],
    transcript: null,
  }),
  step: (state, frame, { dtSec }) => {
    const ac = frame.acoustic;
    state.shockwaveRadius = Math.max(0, state.shockwaveRadius - dtSec * 220);

    if (ac) {
      if (ac.transcript) state.transcript = ac.transcript;
      const latest = ac.triggers[ac.triggers.length - 1];
      if (latest && latest.atMs > state.lastTriggerAtMs) {
        state.lastTriggerAtMs = latest.atMs;
        state.lastTriggerKind = latest.kind;
        state.recentTriggers = [
          ...state.recentTriggers.slice(-5),
          { kind: latest.kind, score: latest.score, atMs: latest.atMs },
        ];
        state.shockwaveRadius = 110;
        const matched =
          latest.kind === state.target.kind ||
          (state.target.kind === "knock" && latest.kind === "double-knock") ||
          (state.target.kind === "snap" && latest.kind === "clap" && latest.score > 0.72);
        if (matched) {
          state.hits += 1;
          state.streak += 1;
          state.shockwaveColor = "#34d399";
          state.target = nextTarget(state.hits);
        } else {
          state.shockwaveColor = "#fde047";
        }
      }
    }

    return {
      statusLine: `Hits: ${state.hits} · Target: ${state.target.label}${state.lastTriggerKind ? ` · Last: ${state.lastTriggerKind}` : ""}${state.transcript ? ` · "${state.transcript.slice(0, 28)}"` : ""}`,
    };
  },
  render: (ctx, state, frame, viewport) => {
    const { width: w, height: h, toPt } = viewport;
    const pt = toPt(state.target.x, state.target.y);

    ctx.save();
    // Pulsing target ring
    const pulse = 1 + Math.sin(performance.now() * 0.006) * 0.08;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, 44 * pulse, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(250, 204, 21, 0.14)";
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = "#facc15";
    ctx.stroke();

    ctx.fillStyle = "#fef08a";
    ctx.font = "700 11px ui-monospace, monospace";
    ctx.textAlign = "center";
    ctx.fillText(state.target.label, pt.x, pt.y + 4);

    if (state.shockwaveRadius > 2) {
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 130 - state.shockwaveRadius, 0, Math.PI * 2);
      ctx.strokeStyle = state.shockwaveColor;
      ctx.globalAlpha = Math.max(0.1, state.shockwaveRadius / 110);
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // Bottom HUD
    ctx.textAlign = "left";
    ctx.fillStyle = "rgba(8, 12, 20, 0.88)";
    ctx.strokeStyle = "rgba(250, 204, 21, 0.35)";
    ctx.lineWidth = 1;
    fillRoundRect(ctx, 16, h - 98, Math.min(350, w - 32), 82, 12);
    strokeRoundRect(ctx, 16, h - 98, Math.min(350, w - 32), 82, 12);
    ctx.fillStyle = "#fde047";
    ctx.font = "600 10.5px ui-monospace, monospace";
    ctx.fillText(`ACOUSTIC HITS: ${state.hits} · STREAK: ${state.streak}`, 28, h - 76);

    const recentText =
      state.recentTriggers.length > 0
        ? state.recentTriggers
            .slice(-3)
            .map((t) => `${t.kind}(${Math.round(t.score * 100)}%)`)
            .join(" · ")
        : "Listening for snap, clap, knock or double-knock…";
    ctx.fillStyle = "#e2e8f0";
    ctx.font = "10px ui-monospace, monospace";
    ctx.fillText(recentText.slice(0, 48), 28, h - 54);

    const topCls = frame.acoustic?.topClasses?.[0];
    ctx.fillStyle = "#94a3b8";
    ctx.fillText(
      state.transcript
        ? `STT: "${state.transcript.slice(0, 40)}"`
        : topCls
          ? `YAMNet: ${topCls.label} (${Math.round(topCls.score * 100)}%)`
          : "Tip: click Mic button in header to arm live triggers",
      28,
      h - 34,
    );
    ctx.restore();
  },
};
