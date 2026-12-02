import type { GymScenarioPlugin } from "../../../core/plugin-types";
import { fillRoundRect, strokeRoundRect } from "../../helpers";

interface DeckCard {
  readonly id: string;
  readonly title: string;
  readonly subtitle: string;
  readonly accent: string;
}

const DECK_CARDS: readonly DeckCard[] = [
  { id: "c1", title: "Live Weather Layer", subtitle: "Wave right -> next · Wave left -> prev", accent: "#38bdf8" },
  { id: "c2", title: "Camera Exposure Deck", subtitle: "Pure optical flow — zero hand skeleton needed", accent: "#34d399" },
  { id: "c3", title: "Media Timeline", subtitle: "Fast swipe advances · Push palm toward lens to brake", accent: "#a78bfa" },
  { id: "c4", title: "Studio Lighting Scene", subtitle: "Works in gloves, low detail, or full-room gestures", accent: "#fbbf24" },
  { id: "c5", title: "Focus Timer", subtitle: "Lunge forward triggers Flow Loom Emergency Brake", accent: "#fb7185" },
];

interface MotionSwipeState {
  cardIndex: number;
  slideOffset: number;
  swipeCount: number;
  brakeCount: number;
  braked: boolean;
  lastDismissSeq: number;
  swipeCooldownSec: number;
  smoothVx: number;
  smoothDiv: number;
  lastActionLabel: string | null;
  lastActionUntilMs: number;
}

const SWIPE_VX_THRESHOLD = 0.036;
const LOOM_DIV_THRESHOLD = 0.035;

export const soloMotionSwipeScenario: GymScenarioPlugin<MotionSwipeState> = {
  id: "solo-motion-swipe",
  kind: "solo",
  dimensionId: "motion:wave-brake",
  requestedSignals: ["flowPhysics"],
  title: "Wave Swipe Deck & Loom Emergency Brake",
  shortTitle: "Wave & Loom Brake",
  tagline:
    "Skeleton-free optical-flow card swiping (wave left/right) plus lunge-forward Loom Emergency Brake",
  coachingText:
    "Wave sharply left or right to flip cards — push your palm or lean toward the lens to trigger the Loom Emergency Brake",
  categories: ["motion"],
  defaultBackdrop: "ar-camera",
  recommendedClip: "viewport-navigation",
  relevantActions: ["close"],
  soloActionBindings: {
    close: { enabled: true, primitiveId: "flow-loom-brake" },
  },
  badge: "AR",
  stageLayerOverrides: { flow: true },
  createState: () => ({
    cardIndex: 0,
    slideOffset: 0,
    swipeCount: 0,
    brakeCount: 0,
    braked: false,
    lastDismissSeq: 0,
    swipeCooldownSec: 0,
    smoothVx: 0,
    smoothDiv: 0,
    lastActionLabel: null,
    lastActionUntilMs: 0,
  }),
  step: (state, frame, { dtSec, nowMs }) => {
    const safeDt = Math.max(0.008, Math.min(0.08, dtSec));
    state.swipeCooldownSec = Math.max(0, state.swipeCooldownSec - safeDt);
    state.slideOffset *= Math.pow(0.004, safeDt);
    if (Math.abs(state.slideOffset) < 0.005) state.slideOffset = 0;

    const mf = frame.motionFlow;
    const rawVx = mf?.meanVx ?? 0;
    const rawDiv = mf?.divergence ?? 0;
    state.smoothVx = state.smoothVx * 0.6 + rawVx * 0.4;
    state.smoothDiv = state.smoothDiv * 0.72 + rawDiv * 0.28;

    // 1. Loom Emergency Brake (via wired flow-loom-brake close channel or direct optical divergence/TTC)
    const dismissTriggered = frame.controls.dismissSeq > state.lastDismissSeq;
    if (dismissTriggered) {
      state.lastDismissSeq = frame.controls.dismissSeq;
    }
    const directLoom =
      state.smoothDiv > LOOM_DIV_THRESHOLD ||
      (mf?.ttcSec != null && mf.ttcSec > 0 && mf.ttcSec < 1.5);

    if (dismissTriggered || (directLoom && !state.braked)) {
      state.braked = true;
      state.brakeCount += 1;
      state.swipeCooldownSec = 0.75;
      state.lastActionLabel = "LOOM EMERGENCY BRAKE";
      state.lastActionUntilMs = nowMs + 1300;
    } else if (!directLoom && state.braked && state.lastActionUntilMs <= nowMs) {
      state.braked = false;
    }

    // 2. Left / Right optical-flow swipe deck
    if (!state.braked && state.swipeCooldownSec <= 0 && Math.abs(state.smoothVx) >= SWIPE_VX_THRESHOLD) {
      if (state.smoothVx > 0) {
        state.cardIndex = (state.cardIndex + 1) % DECK_CARDS.length;
        state.slideOffset = 1;
        state.lastActionLabel = "WAVE RIGHT · NEXT CARD";
      } else {
        state.cardIndex = (state.cardIndex - 1 + DECK_CARDS.length) % DECK_CARDS.length;
        state.slideOffset = -1;
        state.lastActionLabel = "WAVE LEFT · PREV CARD";
      }
      state.swipeCount += 1;
      state.swipeCooldownSec = 0.55;
      state.lastActionUntilMs = nowMs + 950;
    }

    return {
      statusLine: `Card ${state.cardIndex + 1}/${DECK_CARDS.length} · Swipes ${state.swipeCount} · Loom Brakes ${state.brakeCount} · Flow Vx ${state.smoothVx >= 0 ? "+" : ""}${state.smoothVx.toFixed(3)}`,
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: (ctx, state, _frame, { width: w, height: h }) => {
    const now = performance.now();
    const card = DECK_CARDS[state.cardIndex % DECK_CARDS.length];
    const prevCard = DECK_CARDS[(state.cardIndex - 1 + DECK_CARDS.length) % DECK_CARDS.length];
    const nextCard = DECK_CARDS[(state.cardIndex + 1) % DECK_CARDS.length];

    const cx = w * 0.5;
    const cy = h * 0.48;
    const mainW = Math.min(340, w * 0.52);
    const mainH = 152;
    const sideW = mainW * 0.72;
    const sideH = mainH * 0.78;
    const shiftPx = state.slideOffset * 90;

    ctx.save();
    // Neighbor preview cards (left & right)
    const drawSide = (c: DeckCard, x: number, dirLabel: string) => {
      ctx.fillStyle = "rgba(8, 12, 20, 0.62)";
      ctx.strokeStyle = "rgba(255, 255, 255, 0.12)";
      ctx.lineWidth = 1;
      fillRoundRect(ctx, x - sideW * 0.5, cy - sideH * 0.5, sideW, sideH, 16);
      strokeRoundRect(ctx, x - sideW * 0.5, cy - sideH * 0.5, sideW, sideH, 16);
      ctx.textAlign = "center";
      ctx.fillStyle = "rgba(255,255,255,0.4)";
      ctx.font = "600 9.5px ui-monospace, monospace";
      ctx.fillText(dirLabel, x, cy - 12);
      ctx.fillStyle = "rgba(255,255,255,0.68)";
      ctx.font = "600 12px ui-sans-serif, system-ui, sans-serif";
      ctx.fillText(c.title, x, cy + 12);
    };
    drawSide(prevCard, cx - mainW * 0.78 + shiftPx * 0.5, "← WAVE LEFT");
    drawSide(nextCard, cx + mainW * 0.78 + shiftPx * 0.5, "WAVE RIGHT →");

    // Active center card
    const cardX = cx - mainW * 0.5 + shiftPx;
    const cardY = cy - mainH * 0.5;
    ctx.fillStyle = state.braked ? "rgba(45, 10, 18, 0.92)" : "rgba(10, 14, 24, 0.9)";
    ctx.strokeStyle = state.braked ? "#f43f5e" : card.accent;
    ctx.lineWidth = state.braked ? 2.6 : 2;
    fillRoundRect(ctx, cardX, cardY, mainW, mainH, 20);
    strokeRoundRect(ctx, cardX, cardY, mainW, mainH, 20);

    ctx.textAlign = "center";
    ctx.fillStyle = state.braked ? "#fda4af" : card.accent;
    ctx.font = "700 10.5px ui-monospace, monospace";
    ctx.fillText(
      state.braked
        ? "⚠ EMERGENCY BRAKE ENGAGED"
        : `CARD ${state.cardIndex + 1} OF ${DECK_CARDS.length}`,
      cx + shiftPx,
      cardY + 34,
    );

    ctx.fillStyle = "#f8fafc";
    ctx.font = "600 18px ui-sans-serif, system-ui, sans-serif";
    ctx.fillText(card.title, cx + shiftPx, cardY + 74);

    ctx.fillStyle = "#94a3b8";
    ctx.font = "11.5px ui-sans-serif, system-ui, sans-serif";
    ctx.fillText(card.subtitle, cx + shiftPx, cardY + 104);

    // Dot indicator strip
    const dotSpan = (DECK_CARDS.length - 1) * 14;
    for (let i = 0; i < DECK_CARDS.length; i++) {
      ctx.beginPath();
      ctx.arc(cx + shiftPx - dotSpan * 0.5 + i * 14, cardY + mainH - 20, i === state.cardIndex ? 4 : 2.5, 0, Math.PI * 2);
      ctx.fillStyle = i === state.cardIndex ? "#ffffff" : "rgba(255,255,255,0.28)";
      ctx.fill();
    }

    // Horizontal wave velocity meter along bottom
    const barW = Math.min(340, w - 48);
    const barX = (w - barW) * 0.5;
    const barY = h - 46;
    ctx.fillStyle = "rgba(8, 12, 20, 0.86)";
    ctx.strokeStyle =
      state.lastActionUntilMs > now && state.braked
        ? "rgba(244, 63, 94, 0.65)"
        : "rgba(255, 255, 255, 0.14)";
    ctx.lineWidth = 1;
    fillRoundRect(ctx, barX, barY, barW, 28, 10);
    strokeRoundRect(ctx, barX, barY, barW, 28, 10);

    const midX = barX + barW * 0.5;
    const vxNorm = Math.max(-1, Math.min(1, state.smoothVx / (SWIPE_VX_THRESHOLD * 1.4)));
    ctx.fillStyle = Math.abs(vxNorm) >= 0.7 ? "#34d399" : "#38bdf8";
    const segW = vxNorm * (barW * 0.44);
    fillRoundRect(ctx, segW >= 0 ? midX : midX + segW, barY + 17, Math.max(3, Math.abs(segW)), 5, 2.5);

    ctx.fillStyle = state.lastActionUntilMs > now ? "#e2e8f0" : "#94a3b8";
    ctx.font = "600 9.5px ui-monospace, monospace";
    ctx.fillText(
      state.lastActionUntilMs > now && state.lastActionLabel
        ? state.lastActionLabel
        : `SWIPES ${state.swipeCount} · BRAKES ${state.brakeCount} · WAVE LEFT / RIGHT OR LUNGE`,
      w * 0.5,
      barY + 12,
    );
    ctx.textAlign = "left";
    ctx.restore();
  },
};
