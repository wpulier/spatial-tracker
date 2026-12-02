import type { GymScenarioPlugin } from "../../../core/plugin-types";
import { sampleDepthGridAt } from "../../../protocol";
import { fillRoundRect, strokeRoundRect } from "../../helpers";

interface DepthPokeState {
  activeZone: number;
  zoneDepths: [number, number, number];
  threshold: number;
  armed: boolean;
  hits: number;
  lastHitZone: number | null;
  flashUntilMs: number;
  peakDepth: number;
}

const ZONE_X = [0.24, 0.5, 0.76] as const;
const ZONE_LABELS = ["LEFT Z-PAD", "CENTER Z-PAD", "RIGHT Z-PAD"] as const;

export const soloDepthPokeScenario: GymScenarioPlugin<DepthPokeState> = {
  id: "solo-depth-poke",
  kind: "solo",
  dimensionId: "depth:push-click",
  title: "Push-to-Click Z-Wall Glass Plane",
  shortTitle: "Push-to-Click",
  tagline: "Push your hand or lean forward past the live Z-plane threshold to pop floating depth targets",
  coachingText:
    "Push forward into the glowing Z-Pad past the 65% depth wall to pop it, then pull slightly back to re-arm",
  categories: ["depth"],
  defaultBackdrop: "ar-camera",
  recommendedClip: "room-geometry",
  hideGlobalReticle: true,
  badge: "AR",
  stageLayerOverrides: { depth: true },
  createState: () => ({
    activeZone: 1,
    zoneDepths: [0, 0, 0],
    threshold: 0.65,
    armed: true,
    hits: 0,
    lastHitZone: null,
    flashUntilMs: 0,
    peakDepth: 0,
  }),
  step: (state, frame, { nowMs }) => {
    if (frame.depth) {
      const d0 = sampleDepthGridAt(frame.depth, ZONE_X[0], 0.5, 2) ?? 0;
      const d1 = sampleDepthGridAt(frame.depth, ZONE_X[1], 0.5, 2) ?? 0;
      const d2 = sampleDepthGridAt(frame.depth, ZONE_X[2], 0.5, 2) ?? 0;
      state.zoneDepths = [d0, d1, d2];
      const activeDepth = state.zoneDepths[state.activeZone];
      state.peakDepth = Math.max(state.peakDepth * 0.995, activeDepth);

      // Hysteresis glass-wall trigger (push >= 65% to fire, pull back < 55% to re-arm)
      if (state.armed && activeDepth >= state.threshold) {
        state.hits += 1;
        state.armed = false;
        state.lastHitZone = state.activeZone;
        state.flashUntilMs = nowMs + 650;
        state.activeZone = (state.activeZone + 1) % 3;
      } else if (!state.armed && activeDepth < state.threshold - 0.1) {
        state.armed = true;
      }
    } else {
      state.zoneDepths = [0, 0, 0];
    }

    const activePct = Math.round(state.zoneDepths[state.activeZone] * 100);
    return {
      statusLine: frame.depth
        ? `Pushes: ${state.hits} · ${ZONE_LABELS[state.activeZone]}: ${activePct}% (Wall ${Math.round(state.threshold * 100)}%) · ${state.armed ? "Armed" : "Pull back to re-arm"}`
        : "Waiting for live Depth Map frames — switch model above or start camera",
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: (ctx, state, _frame, viewport) => {
    const { width: w, height: h, toPt } = viewport;
    const now = performance.now();

    for (let i = 0; i < 3; i++) {
      const pt = toPt(ZONE_X[i], 0.5);
      const depth = state.zoneDepths[i];
      const isTarget = i === state.activeZone;
      const isFlashing = state.lastHitZone === i && state.flashUntilMs > now;
      const r = isTarget ? 46 : 34;

      ctx.save();
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
      ctx.fillStyle = isFlashing
        ? "rgba(52, 211, 153, 0.38)"
        : isTarget
          ? "rgba(250, 204, 21, 0.16)"
          : "rgba(8, 12, 20, 0.55)";
      ctx.fill();
      ctx.strokeStyle = isFlashing
        ? "#34d399"
        : isTarget
          ? "#facc15"
          : "rgba(255, 255, 255, 0.24)";
      ctx.lineWidth = isTarget || isFlashing ? 2.5 : 1.2;
      ctx.stroke();

      // Inner expanding proximity ring proportional to live Z depth
      const fillFrac = Math.min(1, depth / state.threshold);
      if (fillFrac > 0.05) {
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, Math.max(4, r * fillFrac), 0, Math.PI * 2);
        ctx.fillStyle = isTarget ? "rgba(250, 204, 21, 0.28)" : "rgba(56, 189, 248, 0.16)";
        ctx.fill();
      }

      ctx.textAlign = "center";
      ctx.fillStyle = "#ffffff";
      ctx.font = "700 12px ui-monospace, monospace";
      ctx.fillText(isFlashing ? "CLICK!" : `${Math.round(depth * 100)}%`, pt.x, pt.y + 4);
      ctx.fillStyle = isTarget ? "#fde68a" : "rgba(255,255,255,0.6)";
      ctx.font = "600 9.5px ui-monospace, monospace";
      ctx.fillText(ZONE_LABELS[i], pt.x, pt.y + r + 16);
      ctx.restore();
    }

    // Bottom-left Z-Wall gauge
    const activeD = state.zoneDepths[state.activeZone];
    ctx.save();
    ctx.fillStyle = "rgba(8, 12, 20, 0.88)";
    ctx.strokeStyle = "rgba(250, 204, 21, 0.35)";
    ctx.lineWidth = 1;
    fillRoundRect(ctx, 16, h - 88, 270, 72, 12);
    strokeRoundRect(ctx, 16, h - 88, 270, 72, 12);
    ctx.fillStyle = "#fde68a";
    ctx.font = "600 10px ui-monospace, monospace";
    ctx.fillText(`Z-WALL PUSH CLICKS: ${state.hits} · ${state.armed ? "ARMED" : "RE-ARMING"}`, 28, h - 66);
    ctx.fillStyle = "rgba(255,255,255,0.1)";
    fillRoundRect(ctx, 28, h - 52, 244, 8, 4);
    ctx.fillStyle = activeD >= state.threshold ? "#34d399" : "#facc15";
    fillRoundRect(ctx, 28, h - 52, Math.max(4, 244 * Math.min(1, activeD)), 8, 4);
    // Threshold notch at 65%
    const wallX = 28 + 244 * state.threshold;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(wallX - 1, h - 56, 2, 16);
    ctx.fillStyle = "#94a3b8";
    ctx.font = "9.5px ui-monospace, monospace";
    ctx.fillText(`DEPTH ${Math.round(activeD * 100)}% / WALL ${Math.round(state.threshold * 100)}%`, 28, h - 28);
    ctx.restore();
  },
};
