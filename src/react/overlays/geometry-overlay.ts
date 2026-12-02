import type { OverlayRendererPlugin } from "../../core/plugin-types";
import { drawHeatmapGrid } from "./heatmap-helpers";

export const geometryOverlayPlugin: OverlayRendererPlugin = {
  id: "overlay:geometry",
  categoryId: "geometry",
  zOrder: 30,
  isVisible: (layers, frame) =>
    Boolean(
      (layers.edges && frame.edges) ||
        (layers.lines && frame.lines.length > 0) ||
        (layers.horizon3d && frame.calibration3d),
    ),
  draw({ ctx, offscreen, frame, layers, width, height, compact, coverRect }) {
    if (layers.edges && frame.edges) {
      drawHeatmapGrid(
        ctx,
        offscreen,
        frame.edges.gridBase64,
        frame.edges.width,
        frame.edges.height,
        width,
        height,
        "edges",
        0.92,
        coverRect,
      );
    }

    if (layers.lines && frame.lines.length > 0) {
      ctx.save();
      ctx.lineCap = "round";
      for (const seg of frame.lines) {
        ctx.strokeStyle = `rgba(251, 191, 36, ${0.35 + seg.strength * 0.6})`;
        ctx.lineWidth = compact ? 1.4 : 2.1;
        ctx.beginPath();
        ctx.moveTo(seg.x1 * width, seg.y1 * height);
        ctx.lineTo(seg.x2 * width, seg.y2 * height);
        ctx.stroke();
      }
      ctx.restore();
    }

    if (layers.horizon3d && frame.calibration3d) {
      const cal = frame.calibration3d;
      const hy = cal.horizonYNorm * height;
      const rollRad = (cal.rollDeg * Math.PI) / 180;
      const dx = Math.cos(rollRad) * width * 0.45;
      const dy = Math.sin(rollRad) * width * 0.45;
      ctx.save();
      ctx.strokeStyle = "rgba(34, 211, 238, 0.72)";
      ctx.setLineDash([6, 4]);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(width * 0.5 - dx, hy - dy);
      ctx.lineTo(width * 0.5 + dx, hy + dy);
      ctx.stroke();
      ctx.setLineDash([]);
      if (!compact) {
        ctx.fillStyle = "rgba(34, 211, 238, 0.9)";
        ctx.font = "600 9.5px ui-monospace, SFMono-Regular, monospace";
        ctx.fillText(
          `HORIZON · roll ${cal.rollDeg.toFixed(1)}° pitch ${cal.pitchDeg.toFixed(1)}°`,
          12,
          Math.max(16, hy - 6),
        );
      }
      ctx.restore();
    }
  },
};
