import type { OverlayRendererPlugin } from "../../core/plugin-types";
import { resolveCoverRect } from "./heatmap-helpers";

export const pointTrackOverlayPlugin: OverlayRendererPlugin = {
  id: "overlay:point-track",
  categoryId: "pointTrack",
  zOrder: 76,
  isVisible: (layers, frame) =>
    Boolean(layers.pointTrack && frame.pointTrack && (frame.pointTrack.active || frame.pointTrack.trail.length > 0)),
  draw({ ctx, frame, width, height, compact, coverRect }) {
    const pt = frame.pointTrack;
    if (!pt) return;
    const { x: rx, y: ry, width: rw, height: rh } = resolveCoverRect(coverRect, width, height);

    ctx.save();
    // Fading motion ribbon trail
    if (pt.trail.length >= 2) {
      for (let i = 1; i < pt.trail.length; i++) {
        const a = pt.trail[i - 1];
        const b = pt.trail[i];
        const frac = i / pt.trail.length;
        ctx.beginPath();
        ctx.moveTo(rx + a.x * rw, ry + a.y * rh);
        ctx.lineTo(rx + b.x * rw, ry + b.y * rh);
        ctx.strokeStyle = `rgba(52, 211, 153, ${(frac * 0.85).toFixed(2)})`;
        ctx.lineWidth = 1.5 + frac * 2.2;
        ctx.stroke();
      }
    }

    // Tracked box + sticky AR pin tether
    if (pt.bbox) {
      const bx = rx + pt.bbox.x * rw;
      const by = ry + pt.bbox.y * rh;
      const bw = pt.bbox.w * rw;
      const bh = pt.bbox.h * rh;
      const cx = bx + bw * 0.5;
      const cy = by + bh * 0.5;

      ctx.strokeStyle = pt.active ? "#34d399" : "#f59e0b";
      ctx.lineWidth = 2;
      ctx.strokeRect(bx, by, bw, bh);

      // Center pin crosshair
      ctx.beginPath();
      ctx.arc(cx, cy, 5, 0, Math.PI * 2);
      ctx.fillStyle = pt.active ? "#34d399" : "#f59e0b";
      ctx.fill();

      if (!compact) {
        const tagX = Math.max(4, Math.min(width - 118, cx + 18));
        const tagY = Math.max(18, by - 22);
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(tagX, tagY + 8);
        ctx.strokeStyle = "rgba(110, 231, 183, 0.75)";
        ctx.lineWidth = 1.2;
        ctx.stroke();

        const label = `PIN ${Math.round(pt.confidence * 100)}%`;
        ctx.font = "600 9.5px ui-monospace, monospace";
        const tw = ctx.measureText(label).width + 12;
        ctx.fillStyle = "rgba(6, 14, 22, 0.9)";
        ctx.fillRect(tagX, tagY, tw, 16);
        ctx.strokeStyle = "rgba(52, 211, 153, 0.65)";
        ctx.lineWidth = 1;
        ctx.strokeRect(tagX, tagY, tw, 16);
        ctx.fillStyle = "#6ee7b7";
        ctx.fillText(label, tagX + 6, tagY + 11.5);
      }
    }
    ctx.restore();
  },
};
