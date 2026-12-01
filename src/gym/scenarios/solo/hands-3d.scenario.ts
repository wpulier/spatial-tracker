import type { GymScenarioPlugin } from "../../../core/plugin-types";
import type { SpatialLandmark } from "../../../protocol";
import { drawHandOrthoPanel } from "../../../react/overlays/hand-ortho-renderer";
import { fillRoundRect, strokeRoundRect } from "../../helpers";

interface Hands3dState {
  hasWorld3d: boolean;
  worldLms: SpatialLandmark[];
  flexion: {
    index: { pip: number; dip: number };
    middle: { pip: number; dip: number };
    ring: { pip: number; dip: number };
    pinky: { pip: number; dip: number };
  };
  tremorHz: number;
  caliperCm: number | null;
  prevCaliperCm: number | null;
  clapVelMps: number;
  peakClapMps: number;
}

function drawOrthoView(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  title: string,
  pts: SpatialLandmark[],
  axisA: "x" | "y" | "z",
  axisB: "x" | "y" | "z",
  color: string,
): void {
  drawHandOrthoPanel(ctx, {
    x,
    y,
    width: size,
    height: size,
    title,
    axisA,
    axisB,
    accentColor: color,
    hands: pts.length >= 21 ? [{ points: pts, color }] : [],
    emptyLabel: "No metric 3D joints",
  });
}

export const soloHands3dScenario: GymScenarioPlugin<Hands3dState> = {
  id: "solo-hands-3d",
  kind: "solo",
  dimensionId: "hands:skeleton-3d",
  title: "3D Metric Hand Ortho, PIP/DIP Flexion & Bimanual Caliper",
  shortTitle: "3D Metric Hand",
  tagline: "Inspect Front/Side/Top metric 3D worldLandmarks, exact PIP/DIP angles, fine-motor tremor Hz & 2-hand virtual caliper",
  coachingText: "Rotate your hand to inspect 3D ortho views — bring both hands up to measure virtual caliper width & clap velocity",
  categories: ["hands"],
  defaultBackdrop: "canvas-pip",
  recommendedClip: "viewport-navigation",
  stageLayerOverrides: { hands: true },
  hideGlobalReticle: true,
  createState: () => ({
    hasWorld3d: false,
    worldLms: [],
    flexion: {
      index: { pip: 0, dip: 0 },
      middle: { pip: 0, dip: 0 },
      ring: { pip: 0, dip: 0 },
      pinky: { pip: 0, dip: 0 },
    },
    tremorHz: 0,
    caliperCm: null,
    prevCaliperCm: null,
    clapVelMps: 0,
    peakClapMps: 0,
  }),
  step: (state, frame, { dtSec }) => {
    const h0 = frame.hands[0] ?? null;
    const h1 = frame.hands[1] ?? null;
    if (h0) {
      state.hasWorld3d = Boolean(h0.worldLandmarks && h0.worldLandmarks.length >= 21);
      state.worldLms = h0.worldLandmarks ?? [];
      if (h0.fingerFlexionDeg) state.flexion = h0.fingerFlexionDeg;
      state.tremorHz = h0.tremorHz ?? 0;
    } else {
      state.hasWorld3d = false;
      state.worldLms = [];
    }

    if (h0 && h1) {
      // Scale inter-palm norm distance by average hand scale (~8.5 cm wrist->middleMCP anatomical constant)
      const meanScale = Math.max(0.04, (h0.scaleNorm + h1.scaleNorm) * 0.5);
      const normDist = Math.hypot(h0.palmCenter.x - h1.palmCenter.x, h0.palmCenter.y - h1.palmCenter.y);
      const cm = Number(((normDist / meanScale) * 8.5).toFixed(1));
      if (state.prevCaliperCm !== null && dtSec > 0.005) {
        const closingMps = Math.max(0, (state.prevCaliperCm - cm) / 100 / dtSec);
        state.clapVelMps = Number(closingMps.toFixed(2));
        if (closingMps > state.peakClapMps) state.peakClapMps = state.clapVelMps;
      }
      state.prevCaliperCm = cm;
      state.caliperCm = cm;
    } else {
      state.caliperCm = null;
      state.prevCaliperCm = null;
      state.clapVelMps = 0;
    }

    return {
      statusLine: `${state.hasWorld3d ? "Metric 3D Active" : "2D Rig (Switch to MediaPipe for 3D)"} · Index PIP ${state.flexion.index.pip}° · Tremor ${state.tremorHz} Hz${state.caliperCm != null ? ` · Caliper ${state.caliperCm} cm` : ""}`,
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: (ctx, state, _frame, { width: w, height: h }) => {
    const gap = 12;
    const viewSize = Math.min(185, (w - 48 - gap * 2) / 3, h * 0.44);
    const totalW = viewSize * 3 + gap * 2;
    const startX = (w - totalW) * 0.5;
    const topY = 52;

    drawOrthoView(ctx, startX, topY, viewSize, "FRONT (X · Y)", state.worldLms, "x", "y", "#34d399");
    drawOrthoView(ctx, startX + viewSize + gap, topY, viewSize, "SIDE (Z · Y)", state.worldLms, "z", "y", "#38bdf8");
    drawOrthoView(ctx, startX + (viewSize + gap) * 2, topY, viewSize, "TOP (X · Z)", state.worldLms, "x", "z", "#a78bfa");

    // Bottom Cards: PIP/DIP Joint Goniometer + Tremor/Caliper Telemetry
    const botY = topY + viewSize + 18;
    const botH = Math.max(106, h - botY - 18);
    const leftW = totalW * 0.56;
    const rightW = totalW - leftW - 12;

    ctx.save();
    ctx.fillStyle = "rgba(9, 13, 24, 0.88)";
    ctx.strokeStyle = "rgba(255,255,255,0.1)";
    fillRoundRect(ctx, startX, botY, leftW, botH, 12);
    strokeRoundRect(ctx, startX, botY, leftW, botH, 12);
    ctx.fillStyle = "#e2e8f0";
    ctx.font = "600 10px ui-monospace, monospace";
    ctx.fillText("EXACT PIP / DIP JOINT FLEXION (°)", startX + 12, botY + 20);

    const rows = [
      ["INDEX", state.flexion.index],
      ["MIDDLE", state.flexion.middle],
      ["RING", state.flexion.ring],
      ["PINKY", state.flexion.pinky],
    ] as const;
    rows.forEach(([name, f], idx) => {
      const ry = botY + 40 + idx * 17;
      ctx.fillStyle = "#94a3b8";
      ctx.font = "600 9.5px ui-monospace, monospace";
      ctx.fillText(name, startX + 12, ry);
      ctx.fillStyle = "#34d399";
      ctx.fillText(`PIP ${String(Math.round(f.pip)).padStart(3, " ")}°`, startX + 78, ry);
      ctx.fillStyle = "#38bdf8";
      ctx.fillText(`DIP ${String(Math.round(f.dip)).padStart(3, " ")}°`, startX + 148, ry);
    });

    const rx = startX + leftW + 12;
    ctx.fillStyle = "rgba(9, 13, 24, 0.88)";
    ctx.strokeStyle = "rgba(52, 211, 153, 0.25)";
    fillRoundRect(ctx, rx, botY, rightW, botH, 12);
    strokeRoundRect(ctx, rx, botY, rightW, botH, 12);
    ctx.fillStyle = "#6ee7b7";
    ctx.font = "600 10px ui-monospace, monospace";
    ctx.fillText("TREMOR & 2-HAND CALIPER", rx + 12, botY + 20);
    ctx.fillStyle = "#f8fafc";
    ctx.font = "700 13px ui-monospace, monospace";
    ctx.fillText(`TREMOR: ${state.tremorHz.toFixed(1)} Hz`, rx + 12, botY + 46);
    ctx.fillStyle = state.caliperCm != null ? "#38bdf8" : "#64748b";
    ctx.fillText(
      state.caliperCm != null ? `SPAN: ${state.caliperCm} cm` : "SPAN: Show 2 hands",
      rx + 12,
      botY + 70,
    );
    ctx.fillStyle = "#fbbf24";
    ctx.font = "600 9.5px ui-monospace, monospace";
    ctx.fillText(
      `CLAP VEL ${state.clapVelMps.toFixed(2)} m/s (PEAK ${state.peakClapMps.toFixed(2)})`,
      rx + 12,
      botY + 92,
    );
    ctx.restore();
  },
};
