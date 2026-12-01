import type { GymScenarioPlugin } from "../../../core/plugin-types";
import {
  createDepthBrushState,
  stepDepthBrush,
  type DepthBrushState,
} from "../../../processors/scenarios-multimodal";
import { fillRoundRect, strokeRoundRect } from "../../helpers";

export const stackDepthBrushScenario: GymScenarioPlugin<DepthBrushState> = {
  id: "stack-depth-brush",
  kind: "stacked",
  title: "Depth Brush Studio (Hands + Depth)",
  shortTitle: "Depth Brush",
  tagline: "Paint with live depth: closer = thicker glowing stroke, farther = razor-thin line",
  coachingText: "Pinch & sweep anywhere — move closer for thicker glowing strokes, farther for fine lines",
  categories: ["hands", "depth"],
  defaultStackId: "depth-creative",
  defaultBackdrop: "canvas-pip",
  recommendedClip: "viewport-navigation",
  relevantActions: ["aim", "select"],
  createState: () => createDepthBrushState(),
  step: (state, frame) => {
    stepDepthBrush(state, frame);
    return {
      statusLine: `Depth ${Math.round(state.currentDepth * 100)}% (${state.depthSource === "dense-depth" ? "Live Depth Map" : "Hand Scale"}) · Brush ${state.previewWidthPx.toFixed(0)}px · Flicker RMS ${state.flickerRms}`,
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: true },
    };
  },
  render: (ctx, st, frame, { width: w, height: h }) => {
    const drawStroke = (pts: typeof st.activeStroke) => {
      if (!pts || pts.length < 2) return;
      ctx.save();
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      for (let i = 1; i < pts.length; i++) {
        const p0 = pts[i - 1];
        const p1 = pts[i];
        ctx.strokeStyle = p1.hue;
        ctx.lineWidth = p1.widthPx;
        ctx.beginPath();
        ctx.moveTo(p0.x * w, p0.y * h);
        ctx.lineTo(p1.x * w, p1.y * h);
        ctx.stroke();
      }
      ctx.restore();
    };
    for (const s of st.strokes) drawStroke(s);
    drawStroke(st.activeStroke);

    const ptr = frame.controls.pointer;
    if (ptr) {
      const px = ptr.x * w;
      const py = ptr.y * h;
      const previewHue =
        st.currentDepth > 0.68 ? "#facc15" : st.currentDepth > 0.38 ? "#34d399" : "#38bdf8";
      ctx.save();
      ctx.beginPath();
      ctx.arc(px, py, Math.max(4, st.previewWidthPx * 0.5), 0, Math.PI * 2);
      ctx.fillStyle = st.isPainting ? `${previewHue}cc` : `${previewHue}28`;
      ctx.fill();
      ctx.strokeStyle = previewHue;
      ctx.lineWidth = st.isPainting ? 2.4 : 1.5;
      ctx.stroke();
      ctx.restore();
    }

    ctx.save();
    ctx.fillStyle = "rgba(8, 12, 20, 0.84)";
    ctx.strokeStyle = "rgba(255, 255, 255, 0.12)";
    ctx.lineWidth = 1;
    fillRoundRect(ctx, 16, h - 98, 210, 82, 12);
    strokeRoundRect(ctx, 16, h - 98, 210, 82, 12);

    const barPct = Math.max(0.05, Math.min(1, st.currentDepth));
    ctx.fillStyle = "#f1f5f9";
    ctx.font = "600 11px ui-monospace, monospace";
    ctx.fillText(
      `DEPTH ${Math.round(st.currentDepth * 100)}% · BRUSH ${st.previewWidthPx.toFixed(0)}px`,
      28,
      h - 76,
    );

    ctx.fillStyle = "rgba(255,255,255,0.08)";
    fillRoundRect(ctx, 28, h - 66, 186, 6, 3);
    ctx.fillStyle =
      st.currentDepth > 0.68 ? "#facc15" : st.currentDepth > 0.38 ? "#34d399" : "#38bdf8";
    fillRoundRect(ctx, 28, h - 66, 186 * barPct, 6, 3);

    ctx.fillStyle = "#94a3b8";
    ctx.font = "10px ui-monospace, monospace";
    ctx.fillText(`FLICKER RMS ${st.flickerRms} · ${st.strokes.length} STROKES`, 28, h - 44);
    ctx.fillStyle = st.depthSource === "dense-depth" ? "#34d399" : "#fbbf24";
    ctx.fillText(
      st.depthSource === "dense-depth" ? "● LIVE DEPTH MAP" : "○ HAND SCALE PROXY",
      28,
      h - 27,
    );
    ctx.restore();
  },
};
