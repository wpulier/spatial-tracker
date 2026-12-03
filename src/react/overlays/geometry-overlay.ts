import type { OverlayRendererPlugin } from "../../core/plugin-types";
import { drawHeatmapGrid, resolveCoverRect } from "./heatmap-helpers";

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
    const { x: rx, y: ry, width: rw, height: rh } = resolveCoverRect(coverRect, width, height);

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
        ctx.moveTo(rx + seg.x1 * rw, ry + seg.y1 * rh);
        ctx.lineTo(rx + seg.x2 * rw, ry + seg.y2 * rh);
        ctx.stroke();
      }
      ctx.restore();
    }

    if (layers.horizon3d && frame.calibration3d) {
      const cal = frame.calibration3d;
      const cx = rx + rw * 0.5;
      const hy = ry + cal.horizonYNorm * rh;
      const rollRad = (cal.rollDeg * Math.PI) / 180;
      const dx = Math.cos(rollRad) * width * 0.45;
      const dy = Math.sin(rollRad) * width * 0.45;
      ctx.save();
      ctx.strokeStyle = "rgba(34, 211, 238, 0.72)";
      ctx.setLineDash([6, 4]);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(cx - dx, hy - dy);
      ctx.lineTo(cx + dx, hy + dy);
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
