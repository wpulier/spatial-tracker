import type { GymScenarioPlugin } from "../../../core/plugin-types";
import {
  createNavMasteryState,
  NAV_BEACONS,
  stepNavMastery,
  type NavMasteryState,
} from "../../../processors/scenarios-multimodal";
import { fillRoundRect, strokeRoundRect } from "../../helpers";

export const soloHandsNavScenario: GymScenarioPlugin<NavMasteryState> = {
  id: "solo-hands-nav",
  kind: "solo",
  dimensionId: "hands:pan-zoom",
  title: "1:1 Pan, Rotate & Two-Hand Zoom",
  shortTitle: "Pan & Zoom",
  tagline: "Open-hand aim, 1:1 pinch-drag panning, 1×–100× two-hand zoom & swipe-away dismiss",
  coachingText:
    "Pinch & drag to pan beacons into center, spread 2 pinched hands to zoom 1×–100×, and swipe away to close cards",
  categories: ["hands"],
  defaultBackdrop: "canvas-pip",
  recommendedClip: "viewport-navigation",
  relevantActions: ["aim", "pan", "zoom", "close"],
  soloActionBindings: {
    aim: { enabled: true, primitiveId: "palm-center" },
    pan: { enabled: true, primitiveId: "pinch-drag" },
    zoom: { enabled: true, primitiveId: "two-hand-pinch" },
    close: { enabled: true, primitiveId: "swipe-away" },
  },
  createState: () => createNavMasteryState(),
  step: (state, frame, { dtSec }) => {
    stepNavMastery(state, frame, dtSec);
    const closedCount = state.openCards.filter((card) => card.closed).length;
    const zt = frame.controls.zoomTelemetry;
    const zoomLabel =
      state.zoom >= 10 ? `${state.zoom.toFixed(0)}×` : `${state.zoom.toFixed(1)}×`;
    const bandSuffix =
      zt && frame.controls.gesture === "two-hand-scale"
        ? ` (${zt.activeBand})`
        : "";
    return {
      statusLine: `Zoom ${zoomLabel}${bandSuffix} · Beacons ${state.visitedBeacons.length}/4 · Cards Closed ${closedCount}/3`,
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: (ctx, st, frame, { width: w, height: h }) => {
    const scale = Math.min(w, h) * 0.88 * st.zoom;
    const cx = w * 0.5 + st.panX * scale;
    const cy = h * 0.5 + st.panY * scale;

    ctx.strokeStyle = "rgba(255,255,255,0.08)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx, 0);
    ctx.lineTo(cx, h);
    ctx.moveTo(0, cy);
    ctx.lineTo(w, cy);
    ctx.stroke();

    const ringScales = [0.004, 0.012, 0.036, 0.1, 0.22, 0.44, 0.68];
    for (const frac of ringScales) {
      const r = scale * frac;
      if (r < 8 || r > Math.max(w, h) * 1.6) continue;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
    }

    for (const b of NAV_BEACONS) {
      const bx = cx + b.x * scale;
      const by = cy + b.y * scale;
      const visited = st.visitedBeacons.includes(b.id);
      ctx.beginPath();
      ctx.arc(bx, by, visited ? 20 : 15, 0, Math.PI * 2);
      ctx.fillStyle = visited ? `${b.color}55` : `${b.color}22`;
      ctx.fill();
      ctx.strokeStyle = visited ? "#ffffff" : b.color;
      ctx.lineWidth = visited ? 2.4 : 1.6;
      ctx.stroke();
      ctx.fillStyle = "#ffffff";
      ctx.font = "600 10.5px ui-monospace, monospace";
      ctx.textAlign = "center";
      ctx.fillText(visited ? `✓ ${b.label}` : b.label, bx, by + 32);
    }

    ctx.strokeStyle = "rgba(52,211,153,0.45)";
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(w * 0.5, h * 0.5, 22, 0, Math.PI * 2);
    ctx.stroke();

    const gaugeW = Math.min(280, w - 36);
    const gaugeX = (w - gaugeW) * 0.5;
    const gaugeY = h - 38;
    const logMax = Math.log(120);
    const logPos = Math.max(0, Math.min(1, Math.log(Math.max(1, st.zoom)) / logMax));
    const isZooming = frame.controls.gesture === "two-hand-scale";
    ctx.fillStyle = isZooming ? "rgba(6, 14, 24, 0.9)" : "rgba(10, 14, 24, 0.72)";
    ctx.strokeStyle = isZooming ? "rgba(52, 211, 153, 0.55)" : "rgba(148, 163, 184, 0.22)";
    ctx.lineWidth = 1;
    fillRoundRect(ctx, gaugeX, gaugeY, gaugeW, 24, 8);
    strokeRoundRect(ctx, gaugeX, gaugeY, gaugeW, 24, 8);

    const barX = gaugeX + 10;
    const barW = gaugeW - 20;
    ctx.fillStyle = "rgba(255,255,255,0.1)";
    fillRoundRect(ctx, barX, gaugeY + 14, barW, 4, 2);
    ctx.fillStyle = isZooming ? "#34d399" : "#38bdf8";
    fillRoundRect(ctx, barX, gaugeY + 14, Math.max(4, barW * logPos), 4, 2);

    ctx.font = "600 9px ui-monospace, monospace";
    for (const [label, mult] of [
      ["1×", 1],
      ["10×", 10],
      ["30×", 30],
      ["100×", 100],
    ] as const) {
      const tx = barX + (Math.log(mult) / logMax) * barW;
      ctx.fillStyle = st.zoom >= mult * 0.9 ? "#34d399" : "rgba(255,255,255,0.45)";
      ctx.textAlign = "center";
      ctx.fillText(label, tx, gaugeY + 10);
    }

    let cardY = 52;
    for (const card of st.openCards) {
      if (card.closed) continue;
      ctx.fillStyle = "rgba(15, 23, 42, 0.88)";
      ctx.strokeStyle = "rgba(148, 163, 184, 0.32)";
      ctx.lineWidth = 1.2;
      fillRoundRect(ctx, 18, cardY, 178, 40, 10);
      strokeRoundRect(ctx, 18, cardY, 178, 40, 10);
      ctx.fillStyle = "#f8fafc";
      ctx.font = "600 10.5px ui-monospace, monospace";
      ctx.textAlign = "left";
      ctx.fillText(card.title, 28, cardY + 17);
      ctx.fillStyle = "#94a3b8";
      ctx.font = "9.5px ui-monospace, monospace";
      ctx.fillText("Swipe Away to Close", 28, cardY + 31);
      cardY += 48;
    }
    ctx.textAlign = "left";
  },
};
