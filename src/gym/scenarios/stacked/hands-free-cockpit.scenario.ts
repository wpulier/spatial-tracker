import type { GymScenarioPlugin } from "../../../core/plugin-types";
import { fillRoundRect, strokeRoundRect } from "../../helpers";

interface CockpitTile {
  id: string;
  label: string;
  x: number;
  y: number;
  hits: number;
}

interface HandsFreeCockpitState {
  tiles: CockpitTile[];
  gazePt: { x: number; y: number } | null;
  hoveredId: string | null;
  totalHits: number;
  lastTriggerSource: string;
  lastTapSeq: number;
  lastSoundMs: number;
  vadActive: boolean;
  vadProb: number | null;
}

export const stackHandsFreeCockpitScenario: GymScenarioPlugin<HandsFreeCockpitState> = {
  id: "stack-hands-free-cockpit",
  kind: "stacked",
  title: "Zero-Hands Eye-Gaze + Wink / Cheek-Puff + Acoustic Cockpit",
  shortTitle: "Hands-Free Cockpit",
  tagline: "Aim strictly with Eye Gaze, click with Left/Right Wink, Cheek Puff, Jaw Drop, or YAMNet Sound Trigger, with live Silero VAD voice gate",
  coachingText: "Look at any of the 6 cockpit buttons and trigger it hands-free with a Wink, Cheek Puff, Snap, Clap, or Voice Command!",
  categories: ["face", "acoustic", "audio"],
  defaultStackId: "hands-free-cockpit",
  defaultBackdrop: "canvas-pip",
  recommendedClip: "wide-angle-face-gaze",
  badge: "3-WAY",
  stageTools: ["mic-vad", "yamnet-picker"],
  relevantActions: ["aim", "select", "close"],
  createState: () => ({
    tiles: [
      { id: "c1", label: "NAV", x: 0.25, y: 0.34, hits: 0 },
      { id: "c2", label: "LOCK", x: 0.5, y: 0.34, hits: 0 },
      { id: "c3", label: "SCAN", x: 0.75, y: 0.34, hits: 0 },
      { id: "c4", label: "ZOOM", x: 0.25, y: 0.64, hits: 0 },
      { id: "c5", label: "LOG", x: 0.5, y: 0.64, hits: 0 },
      { id: "c6", label: "PARK", x: 0.75, y: 0.64, hits: 0 },
    ],
    gazePt: null,
    hoveredId: null,
    totalHits: 0,
    lastTriggerSource: "Waiting for wink, puff, or snap...",
    lastTapSeq: 0,
    lastSoundMs: 0,
    vadActive: false,
    vadProb: null,
  }),
  step: (state, frame) => {
    const gaze = frame.face?.gaze?.screenNorm ?? frame.controls.pointer ?? null;
    state.gazePt = gaze ? { x: gaze.x, y: gaze.y } : null;
    state.vadActive = Boolean(frame.audio?.vadActive);
    state.vadProb = frame.audio?.vadProb ?? null;

    let hovered: CockpitTile | null = null;
    if (state.gazePt) {
      for (const tile of state.tiles) {
        if (Math.abs(state.gazePt.x - tile.x) < 0.11 && Math.abs(state.gazePt.y - tile.y) < 0.12) {
          hovered = tile;
          break;
        }
      }
    }
    state.hoveredId = hovered?.id ?? null;

    let firedBy: string | null = null;
    if (frame.controls.primaryTapSeq !== state.lastTapSeq) {
      state.lastTapSeq = frame.controls.primaryTapSeq;
      firedBy = frame.controls.faceGesture && frame.controls.faceGesture !== "neutral"
        ? frame.controls.faceGesture
        : "gaze-select";
    }
    const sndAt = frame.acoustic?.lastTriggerAtMs ?? 0;
    if (sndAt > state.lastSoundMs) {
      state.lastSoundMs = sndAt;
      firedBy = frame.acoustic?.triggers?.[0]?.label ?? frame.acoustic?.lastTriggerKind ?? "acoustic";
    }

    if (firedBy && hovered) {
      hovered.hits += 1;
      state.totalHits += 1;
      state.lastTriggerSource = `${hovered.label} fired by ${firedBy}!`;
    } else if (firedBy) {
      state.lastTriggerSource = `${firedBy} detected (look at a tile)`;
    }

    return {
      statusLine: `${state.totalHits} cockpit hits · ${state.lastTriggerSource} · VAD ${state.vadActive ? "SPEAKING" : "QUIET"}`,
      hitContext: {
        hoveringTarget: Boolean(hovered),
        suppressFreeSpaceDwell: true,
      },
    };
  },
  render: (ctx, state, _frame, viewport) => {
    const { width: w, height: h } = viewport;

    ctx.save();
    for (const tile of state.tiles) {
      const tx = tile.x * w;
      const ty = tile.y * h;
      const tw = Math.min(136, w * 0.2);
      const th = 72;
      const isHover = state.hoveredId === tile.id;
      ctx.fillStyle = isHover ? "rgba(52, 211, 153, 0.24)" : "rgba(15, 23, 42, 0.86)";
      ctx.strokeStyle = isHover ? "#34d399" : "rgba(148, 163, 184, 0.3)";
      ctx.lineWidth = isHover ? 2.8 : 1.5;
      fillRoundRect(ctx, tx - tw * 0.5, ty - th * 0.5, tw, th, 14);
      strokeRoundRect(ctx, tx - tw * 0.5, ty - th * 0.5, tw, th, 14);

      ctx.fillStyle = isHover ? "#6ee7b7" : "#f1f5f9";
      ctx.font = "700 13px ui-monospace, monospace";
      ctx.textAlign = "center";
      ctx.fillText(tile.label, tx, ty - 2);
      ctx.fillStyle = "#94a3b8";
      ctx.font = "600 9.5px ui-monospace, monospace";
      ctx.fillText(`${tile.hits}×`, tx, ty + 18);
    }
    ctx.textAlign = "left";

    // Bottom cockpit status console
    ctx.fillStyle = "rgba(8, 12, 20, 0.9)";
    ctx.strokeStyle = state.vadActive ? "#34d399" : "rgba(56, 189, 248, 0.4)";
    fillRoundRect(ctx, 16, h - 78, 344, 62, 12);
    strokeRoundRect(ctx, 16, h - 78, 344, 62, 12);
    ctx.fillStyle = "#7dd3fc";
    ctx.font = "700 10px ui-monospace, monospace";
    ctx.fillText(
      `HANDS-FREE COCKPIT · ${state.totalHits} HITS · VAD ${state.vadActive ? "LIVE" : "IDLE"}${state.vadProb != null ? ` (${Math.round(state.vadProb * 100)}%)` : ""}`,
      26,
      h - 56,
    );
    ctx.fillStyle = "#6ee7b7";
    ctx.font = "600 9.5px ui-monospace, monospace";
    ctx.fillText(state.lastTriggerSource.slice(0, 48), 26, h - 34);
    ctx.restore();
  },
};
