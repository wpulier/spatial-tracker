import type { OverlayRendererPlugin } from "../../core/plugin-types";
import { resolveCoverRect } from "./heatmap-helpers";

export const groundingPinsOverlayPlugin: OverlayRendererPlugin = {
  id: "overlay:grounding-pins",
  categoryId: "grounding",
  zOrder: 78,
  isVisible: (layers, frame) =>
    Boolean(
      layers.grounding &&
        frame.grounding &&
        (frame.grounding.points.length > 0 || frame.grounding.boxes.length > 0),
    ),
  draw({ ctx, frame, width, height, compact, coverRect }) {
    const gr = frame.grounding;
    if (!gr) return;
    const { x: rx, y: ry, width: rw, height: rh } = resolveCoverRect(coverRect, width, height);

    ctx.save();
    // 2D Grounding boxes
    for (const box of gr.boxes) {
      const bx = rx + box.x * rw;
      const by = ry + box.y * rh;
      const bw = box.w * rw;
      const bh = box.h * rh;
      ctx.strokeStyle = "#38bdf8";
      ctx.lineWidth = 2;
      ctx.strokeRect(bx, by, bw, bh);
      if (!compact) {
        const label = `${box.label}${box.score ? ` ${Math.round(box.score * 100)}%` : ""}`;
        ctx.font = "600 9.5px ui-monospace, monospace";
        const tw = ctx.measureText(label).width + 10;
        const ty = Math.max(2, by - 16);
        ctx.fillStyle = "rgba(8, 16, 28, 0.9)";
        ctx.fillRect(bx, ty, tw, 15);
        ctx.fillStyle = "#7dd3fc";
        ctx.fillText(label, bx + 5, ty + 11);
      }
    }

    // Molmo / pixel-exact grounding pins
    const pulse = 1 + Math.sin(performance.now() * 0.008) * 0.16;
    for (let i = 0; i < gr.points.length; i++) {
      const p = gr.points[i];
      const px = rx + p.x * rw;
      const py = ry + p.y * rh;
      ctx.beginPath();
      ctx.arc(px, py, 13 * pulse, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(56, 189, 248, 0.85)";
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(px, py, 4, 0, Math.PI * 2);
      ctx.fillStyle = "#38bdf8";
      ctx.fill();

      if (!compact) {
        const label = `#${i + 1} ${p.label}`.slice(0, 26);
        ctx.font = "600 9.5px ui-monospace, monospace";
        const tw = ctx.measureText(label).width + 10;
        ctx.fillStyle = "rgba(8, 16, 28, 0.9)";
        ctx.fillRect(px + 12, py - 8, tw, 15);
        ctx.fillStyle = "#bae6fd";
        ctx.fillText(label, px + 17, py + 3);
      }
    }
    ctx.restore();
  },
};
