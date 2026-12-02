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
  draw({ ctx, frame, layers, width, height, compact, coverRect }) {
    const rx = coverRect?.x ?? 0;
    const ry = coverRect?.y ?? 0;
    const rw = coverRect?.width ?? width;
    const rh = coverRect?.height ?? height;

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
          const ox = rx + ((c + 0.5) / cols) * rw;
          const oy = ry + ((r + 0.5) / rows) * rh;
          const scale = compact ? 1.8 : 2.8;
          ctx.beginPath();
          ctx.moveTo(ox, oy);
          ctx.lineTo(ox + v.vx * rw * scale, oy + v.vy * rh * scale);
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
          ctx.moveTo(rx + pt.trail[0].x * rw, ry + pt.trail[0].y * rh);
          for (let i = 1; i < pt.trail.length; i++) {
            ctx.lineTo(rx + pt.trail[i].x * rw, ry + pt.trail[i].y * rh);
          }
          ctx.stroke();
        }
        ctx.fillStyle = pt.occluded ? "rgba(251, 113, 133, 0.65)" : "#f472b6";
        ctx.beginPath();
        ctx.arc(rx + pt.x * rw, ry + pt.y * rh, compact ? 2.4 : 3.8, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  },
};
