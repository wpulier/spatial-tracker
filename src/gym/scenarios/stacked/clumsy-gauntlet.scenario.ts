import type { GymGauntletContext, GymScenarioPlugin } from "../../../core/plugin-types";
import {
  createNavMasteryState,
  createTabletopArenaState,
  stepNavMastery,
  stepTabletopArena,
  type NavMasteryState,
  type TabletopArenaState,
} from "../../../processors/scenarios-multimodal";
import { fillRoundRect, strokeRoundRect } from "../../helpers";

const GAUNTLET_STEPS = [
  { id: "neutral-shield", label: "1 Neutral" },
  { id: "aim-step", label: "2 Aim" },
  { id: "select-step", label: "3 Select" },
  { id: "zoom-step", label: "4 Zoom" },
  { id: "pan-step", label: "5 Pan" },
  { id: "grab-throw-step", label: "6 Grab" },
  { id: "close-step", label: "7 Close" },
] as const;

interface ClumsyGauntletState {
  nav: NavMasteryState;
  tabletop: TabletopArenaState;
  gauntlet: GymGauntletContext;
  scorecardGrade: string;
}

export const stackClumsyGauntletScenario: GymScenarioPlugin<ClumsyGauntletState> = {
  id: "stack-clumsy-gauntlet",
  kind: "stacked",
  title: "7-Step Clumsy-Proof Gauntlet",
  shortTitle: "Gauntlet",
  tagline: "Follow each prompted step — zero accidental false triggers earns an A+ Clumsy-Proof Grade",
  coachingText: "Follow each prompted step — zero accidental false triggers earns an A+ Grade",
  categories: ["hands"],
  defaultStackId: "relaxed-fist-pan",
  defaultBackdrop: "canvas-pip",
  recommendedClip: "viewport-navigation",
  relevantActions: ["aim", "select", "pan", "zoom", "grabThrow", "close"],
  createState: () => ({
    nav: createNavMasteryState(),
    tabletop: createTabletopArenaState(0.76),
    gauntlet: {
      step: "neutral-shield",
      stepIndex: 1,
      progress: 0,
      completed: false,
      prompt: "Step 1: Keep hands relaxed — zero false triggers",
    },
    scorecardGrade: "A",
  }),
  step: (state, frame, { dtSec, gauntlet, scorecardGrade }) => {
    stepNavMastery(state.nav, frame, dtSec);
    stepTabletopArena(state.tabletop, frame, dtSec, true);
    if (gauntlet) state.gauntlet = gauntlet;
    if (scorecardGrade) state.scorecardGrade = scorecardGrade;
    return {
      statusLine: state.gauntlet.prompt,
      hitContext: {
        hoveringGrabbable: Boolean(state.tabletop.hoveredObjectId || state.tabletop.heldObjectId),
        hoveredObjectId: state.tabletop.heldObjectId ?? state.tabletop.hoveredObjectId,
        continuousStrokeMode: false,
      },
    };
  },
  render: (ctx, state, frame, { width: w, height: h }) => {
    const g = state.gauntlet;
    const st = state.nav;
    const c = frame.controls;

    // 7-step progress breadcrumb bar at top-center
    const pillW = Math.min(w - 32, 560);
    const pillX = (w - pillW) * 0.5;
    ctx.fillStyle = "rgba(9, 13, 24, 0.86)";
    ctx.strokeStyle = "rgba(255,255,255,0.12)";
    ctx.lineWidth = 1;
    fillRoundRect(ctx, pillX, 14, pillW, 28, 14);
    strokeRoundRect(ctx, pillX, 14, pillW, 28, 14);

    const segW = pillW / GAUNTLET_STEPS.length;
    ctx.font = "600 9.5px ui-monospace, monospace";
    ctx.textAlign = "center";
    GAUNTLET_STEPS.forEach((stepDef, idx) => {
      const isCur = g.step === stepDef.id;
      const isDone = g.completed || idx < g.stepIndex - 1;
      ctx.fillStyle = isCur ? "#34d399" : isDone ? "#94a3b8" : "rgba(255,255,255,0.34)";
      ctx.fillText(
        isDone ? `✓ ${stepDef.label.slice(2)}` : stepDef.label,
        pillX + segW * (idx + 0.5),
        31,
      );
    });

    if (g.step === "neutral-shield") {
      const shieldOk = c.gesture === "idle";
      ctx.beginPath();
      ctx.arc(w * 0.5, h * 0.5, 96, 0, Math.PI * 2);
      ctx.fillStyle = shieldOk ? "rgba(52,211,153,0.10)" : "rgba(244,63,94,0.24)";
      ctx.fill();
      ctx.strokeStyle = shieldOk ? "#34d399" : "#fb7185";
      ctx.lineWidth = 3;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(w * 0.5, h * 0.5, 108, -Math.PI * 0.5, -Math.PI * 0.5 + g.progress * Math.PI * 2);
      ctx.strokeStyle = shieldOk ? "#6ee7b7" : "#fda4af";
      ctx.lineWidth = 4;
      ctx.stroke();

      ctx.fillStyle = "#ffffff";
      ctx.font = "700 13px ui-monospace, monospace";
      ctx.fillText(
        shieldOk ? `NEUTRAL SHIELD ${Math.round(g.progress * 100)}%` : `FALSE TRIGGER: ${c.gesture}`,
        w * 0.5,
        h * 0.5 - 2,
      );
      ctx.fillStyle = "rgba(255,255,255,0.6)";
      ctx.font = "10.5px ui-monospace, monospace";
      ctx.fillText("Relax hands, talk or blink — 0 triggers allowed", w * 0.5, h * 0.5 + 18);
    } else if (g.step === "aim-step" || g.step === "select-step") {
      const isAim = g.step === "aim-step";
      ctx.beginPath();
      ctx.arc(w * 0.5, h * 0.5, 68, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(52,211,153,0.14)";
      ctx.fill();
      ctx.strokeStyle = "#34d399";
      ctx.lineWidth = 2.5;
      ctx.stroke();
      ctx.fillStyle = "#ffffff";
      ctx.font = "700 12px ui-monospace, monospace";
      ctx.fillText(
        isAim ? `AIM SWEEP ${Math.round(g.progress * 100)}%` : "TAP SELECT NOW",
        w * 0.5,
        h * 0.5 + 4,
      );
    } else if (g.step === "zoom-step" || g.step === "pan-step") {
      const scale = Math.min(w, h) * 0.85 * st.zoom;
      const cx = w * 0.5 + st.panX * scale;
      const cy = h * 0.5 + st.panY * scale;
      ctx.strokeStyle = "rgba(192,132,252,0.45)";
      ctx.lineWidth = 2;
      for (const r of [scale * 0.2, scale * 0.4]) {
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.fillStyle = "#f1f5f9";
      ctx.font = "700 12px ui-monospace, monospace";
      ctx.fillText(
        g.step === "zoom-step"
          ? `2-HAND ZOOM (${st.zoom.toFixed(2)}× · ${Math.round(g.progress * 100)}%)`
          : `1:1 PAN DRAG (${Math.round(g.progress * 100)}%)`,
        w * 0.5,
        h * 0.5 + 4,
      );
    } else if (g.step === "grab-throw-step") {
      const orb = state.tabletop.objects[1];
      const ox = orb.x * w;
      const oy = orb.y * h;
      ctx.beginPath();
      ctx.arc(ox, oy, 28, 0, Math.PI * 2);
      ctx.fillStyle = orb.held ? "#f59e0b" : "rgba(245,158,11,0.34)";
      ctx.fill();
      ctx.strokeStyle = "#fde68a";
      ctx.lineWidth = 2.5;
      ctx.stroke();
      ctx.fillStyle = "#ffffff";
      ctx.font = "600 10.5px ui-monospace, monospace";
      ctx.fillText(orb.held ? "RELEASE OR TOSS!" : "GRAB ORB", ox, oy + 44);
    } else if (g.step === "close-step") {
      ctx.fillStyle = "rgba(15, 23, 42, 0.9)";
      ctx.strokeStyle = "#38bdf8";
      ctx.lineWidth = 2;
      fillRoundRect(ctx, w * 0.5 - 120, h * 0.5 - 42, 240, 84, 14);
      strokeRoundRect(ctx, w * 0.5 - 120, h * 0.5 - 42, 240, 84, 14);
      ctx.fillStyle = "#ffffff";
      ctx.font = "700 12px ui-monospace, monospace";
      ctx.fillText("CLOSE THIS CARD", w * 0.5, h * 0.5 - 6);
      ctx.fillStyle = "#94a3b8";
      ctx.font = "10px ui-monospace, monospace";
      ctx.fillText("Hold Open Palm 450ms or Swipe Away", w * 0.5, h * 0.5 + 16);
    } else {
      ctx.fillStyle = "#34d399";
      ctx.font = "700 16px ui-monospace, monospace";
      ctx.fillText(`GAUNTLET COMPLETE · GRADE ${state.scorecardGrade}`, w * 0.5, h * 0.5 - 4);
      ctx.fillStyle = "#cbd5e1";
      ctx.font = "11px ui-monospace, monospace";
      ctx.fillText("Save this stack as default above if it felt rock-solid", w * 0.5, h * 0.5 + 18);
    }
    ctx.textAlign = "left";
  },
};
