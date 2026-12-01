import type { OverlayRendererPlugin } from "../../core/plugin-types";

export const motionOverlayPlugin: OverlayRendererPlugin = {
  id: "overlay:motion",
  categoryId: "motion",
  zOrder: 40,
  isVisible: (layers, frame) =>
    Boolean(
      (layers.flow && frame.motionFlow?.vectors && frame.motionFlow.gridCols && frame.motionFlow.gridRows) ||
        (layers.points && frame.trackedPoints.length > 0),
    ),
  draw({ ctx, frame, layers, width, height, compact }) {
    if (layers.flow && frame.motionFlow?.vectors && frame.motionFlow.gridCols && frame.motionFlow.gridRows) {
      const cols = frame.motionFlow.gridCols;
      const rows = frame.motionFlow.gridRows;
      const vecs = frame.motionFlow.vectors;
      ctx.save();
      ctx.strokeStyle = "rgba(129, 140, 248, 0.78)";
      ctx.lineWidth = compact ? 1.1 : 1.5;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const v = vecs[r * cols + c];
          if (!v) continue;
          const mag = Math.hypot(v.vx, v.vy);
          if (mag < 0.0025) continue;
          const ox = ((c + 0.5) / cols) * width;
          const oy = ((r + 0.5) / rows) * height;
          const scale = compact ? 1.8 : 2.8;
          ctx.beginPath();
          ctx.moveTo(ox, oy);
          ctx.lineTo(ox + v.vx * width * scale, oy + v.vy * height * scale);
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    if (layers.points && frame.trackedPoints.length > 0) {
      ctx.save();
      for (const pt of frame.trackedPoints) {
        if (pt.trail && pt.trail.length > 1) {
          ctx.strokeStyle = "rgba(244, 114, 182, 0.55)";
          ctx.lineWidth = compact ? 1.2 : 1.7;
          ctx.beginPath();
          ctx.moveTo(pt.trail[0].x * width, pt.trail[0].y * height);
          for (let i = 1; i < pt.trail.length; i++) {
            ctx.lineTo(pt.trail[i].x * width, pt.trail[i].y * height);
          }
          ctx.stroke();
        }
        ctx.fillStyle = pt.occluded ? "rgba(251, 113, 133, 0.65)" : "#f472b6";
        ctx.beginPath();
        ctx.arc(pt.x * width, pt.y * height, compact ? 2.4 : 3.8, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  },
};
