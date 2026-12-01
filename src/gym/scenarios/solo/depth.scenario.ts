import type { GymScenarioPlugin } from "../../../core/plugin-types";
import {
  createDepthBrushState,
  stepDepthBrush,
  type DepthBrushState,
} from "../../../processors/scenarios-multimodal";
import { sampleDepthGridAt } from "../../../protocol";
import { fillRoundRect, strokeRoundRect } from "../../helpers";

interface DepthSoloState {
  brush: DepthBrushState;
  centerDepth: number | null;
  gridSize: string;
  nearRangePct: number;
  farRangePct: number;
  samples: Array<{ x: number; y: number; d: number }>;
}

export const soloDepthScenario: GymScenarioPlugin<DepthSoloState> = {
  id: "solo-depth",
  kind: "solo",
  title: "Depth Map & Z-Proximity Rangefinder",
  shortTitle: "Depth Map",
  tagline: "Move closer or farther to inspect live depth response, dynamic range & Z-flicker RMS",
  coachingText: "Move your hand or body toward and away from the camera — inspect Z-flicker RMS & heatmap clarity",
  categories: ["depth"],
  defaultBackdrop: "ar-camera",
  recommendedClip: "room-geometry",
  badge: "AR",
  stageLayerOverrides: { depth: true },
  createState: () => ({
    brush: createDepthBrushState(),
    centerDepth: null,
    gridSize: "—",
    nearRangePct: 0,
    farRangePct: 100,
    samples: [],
  }),
  step: (state, frame) => {
    stepDepthBrush(state.brush, frame);
    if (frame.depth) {
      state.gridSize = `${frame.depth.width}×${frame.depth.height}`;
      const center = sampleDepthGridAt(frame.depth, 0.5, 0.5, 2);
      state.centerDepth = center;
      const probes = [
        { x: 0.25, y: 0.5 },
        { x: 0.5, y: 0.5 },
        { x: 0.75, y: 0.5 },
      ];
      state.samples = probes
        .map((p) => ({ x: p.x, y: p.y, d: sampleDepthGridAt(frame.depth!, p.x, p.y, 1) ?? 0 }))
        .filter((s) => Number.isFinite(s.d));
      state.nearRangePct = Math.round(state.brush.maxObserved * 100);
      state.farRangePct = Math.round(state.brush.minObserved * 100);
    } else {
      state.centerDepth = null;
      state.samples = [];
    }
    const livePct =
      state.centerDepth !== null
        ? Math.round(state.centerDepth * 100)
        : Math.round(state.brush.currentDepth * 100);
    return {
      statusLine: frame.depth
        ? `Depth ${livePct}% · Grid ${state.gridSize} · Flicker RMS ${state.brush.flickerRms} · Range ${state.farRangePct}–${state.nearRangePct}%`
        : "Waiting for live Depth Map frames — switch model above or start camera",
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: (ctx, state, frame, viewport) => {
    const { height: h } = viewport;

    // 3 calm horizontal depth probes across the frame
    for (const s of state.samples) {
      const pt = viewport.toPt(s.x, s.y);
      const color = s.d > 0.68 ? "#facc15" : s.d > 0.38 ? "#34d399" : "#38bdf8";
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 14, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = "rgba(8, 12, 20, 0.85)";
      fillRoundRect(ctx, pt.x - 24, pt.y + 18, 48, 18, 9);
      ctx.fillStyle = color;
      ctx.font = "600 9.5px ui-monospace, monospace";
      ctx.textAlign = "center";
      ctx.fillText(`${Math.round(s.d * 100)}%`, pt.x, pt.y + 30);
      ctx.restore();
    }

    // Bottom-left Depth Telemetry Card
    const liveDepth = state.centerDepth ?? state.brush.currentDepth;
    ctx.save();
    ctx.fillStyle = "rgba(8, 12, 20, 0.86)";
    ctx.strokeStyle = "rgba(251, 191, 36, 0.32)";
    ctx.lineWidth = 1;
    fillRoundRect(ctx, 16, h - 98, 244, 82, 12);
    strokeRoundRect(ctx, 16, h - 98, 244, 82, 12);
    ctx.fillStyle = "#fde68a";
    ctx.font = "600 10.5px ui-monospace, monospace";
    ctx.fillText(
      `CENTER DEPTH ${Math.round(liveDepth * 100)}% · ${state.gridSize}`,
      28,
      h - 76,
    );
    ctx.fillStyle = "rgba(255,255,255,0.08)";
    fillRoundRect(ctx, 28, h - 66, 218, 6, 3);
    ctx.fillStyle = liveDepth > 0.68 ? "#facc15" : liveDepth > 0.38 ? "#34d399" : "#38bdf8";
    fillRoundRect(ctx, 28, h - 66, 218 * Math.max(0.04, Math.min(1, liveDepth)), 6, 3);
    ctx.fillStyle = "#cbd5e1";
    ctx.font = "10px ui-monospace, monospace";
    ctx.fillText(
      `FLICKER RMS ${state.brush.flickerRms} · ${frame.depth ? "LIVE DEPTH GRID" : "NO DEPTH FRAME"}`,
      28,
      h - 42,
    );
    ctx.restore();
  },
};
