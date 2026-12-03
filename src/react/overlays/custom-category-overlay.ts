import type { OverlayRendererPlugin } from "../../core/plugin-types";
import { drawHeatmapGrid, resolveCoverRect } from "./heatmap-helpers";

/**
 * Generic Auto-Overlay for ANY user-registered custom perception category (`frame.customOutputs[catId]`).
 * Automatically renders heatmaps, bounding boxes, points, labels, and scalar HUD readouts
 * with zero custom frontend code required!
 */
export const customCategoryOverlayPlugin: OverlayRendererPlugin = {
  id: "overlay:custom-categories",
  categoryId: "custom",
  zOrder: 95,
  isVisible: (_layers, frame) => Boolean(frame.customOutputs && Object.keys(frame.customOutputs).length > 0),
  draw({ ctx, offscreen, frame, width, height, compact, coverRect }) {
    const outputs = frame.customOutputs;
    if (!outputs) return;
    const { x: rx, y: ry, width: rw, height: rh } = resolveCoverRect(coverRect, width, height);

    let scalarRow = 0;
    for (const [catId, out] of Object.entries(outputs)) {
      if (!out) continue;

      if (out.heatmapBase64 && out.width && out.height) {
        drawHeatmapGrid(
          ctx,
          offscreen,
          out.heatmapBase64,
          out.width,
          out.height,
          width,
          height,
          "depth",
          0.45,
          coverRect,
        );
      }

      if (out.boxes && out.boxes.length > 0) {
        ctx.save();
        for (const box of out.boxes) {
          const bx = rx + box.x * rw;
          const by = ry + box.y * rh;
          const bw = box.w * rw;
          const bh = box.h * rh;
          const col = box.color || "#2dd4bf";
          ctx.strokeStyle = col;
          ctx.lineWidth = compact ? 1.5 : 2;
          ctx.strokeRect(bx, by, bw, bh);
          if (!compact && box.label) {
            const txt = `${box.label}${typeof box.score === "number" ? ` ${Math.round(box.score * 100)}%` : ""}`;
            ctx.font = "600 9.5px ui-monospace, SFMono-Regular, monospace";
            const tw = ctx.measureText(txt).width + 8;
            const ty = Math.max(2, by - 15);
            ctx.fillStyle = "rgba(8, 12, 18, 0.88)";
            ctx.fillRect(bx, ty, tw, 14);
            ctx.fillStyle = col;
            ctx.fillText(txt, bx + 4, ty + 10.5);
          }
        }
        ctx.restore();
      }

      if (out.points && out.points.length > 0) {
        ctx.save();
        for (const pt of out.points) {
          const px = rx + pt.x * rw;
          const py = ry + pt.y * rh;
          ctx.fillStyle = pt.color || "#34d399";
          ctx.beginPath();
          ctx.arc(px, py, compact ? 2.5 : 4, 0, Math.PI * 2);
          ctx.fill();
          if (!compact && pt.label) {
            ctx.font = "600 9px ui-monospace, SFMono-Regular, monospace";
            ctx.fillStyle = "#e2e8f0";
            ctx.fillText(pt.label, px + 6, py + 3);
          }
        }
        ctx.restore();
      }

      if (!compact && typeof out.scalar === "number") {
        const txt = `${out.label || catId}: ${out.scalar}${out.scalarUnit ? ` ${out.scalarUnit}` : ""}`;
        ctx.save();
        ctx.font = "600 10px ui-monospace, SFMono-Regular, monospace";
        const tw = ctx.measureText(txt).width + 12;
        const y = 12 + scalarRow * 22;
        ctx.fillStyle = "rgba(8, 12, 18, 0.85)";
        ctx.fillRect(10, y, tw, 18);
        ctx.strokeStyle = "rgba(45, 212, 191, 0.5)";
        ctx.lineWidth = 1;
        ctx.strokeRect(10, y, tw, 18);
        ctx.fillStyle = "#5eead4";
        ctx.fillText(txt, 16, y + 12.5);
        ctx.restore();
        scalarRow += 1;
      }
    }
  },
};
