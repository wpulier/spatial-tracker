import type { OverlayRendererPlugin } from "../../core/plugin-types";
import { drawHeatmapGrid } from "./heatmap-helpers";

export const depthOverlayPlugin: OverlayRendererPlugin = {
  id: "overlay:depth",
  categoryId: "depth",
  zOrder: 10,
  isVisible: (layers, frame) => Boolean(layers.depth && frame.depth),
  draw({ ctx, offscreen, frame, layers, width, height, splitWipe, coverRect }) {
    if (!frame.depth) return;
    if (splitWipe.enabled && frame.compareVisual?.altDepth) {
      const splitPx = Math.round(width * splitWipe.x);
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, splitPx, height);
      ctx.clip();
      drawHeatmapGrid(
        ctx,
        offscreen,
        frame.depth.gridBase64,
        frame.depth.width,
        frame.depth.height,
        width,
        height,
        "depth",
        layers.camera ? 0.56 : 0.88,
        coverRect,
      );
      ctx.restore();

      ctx.save();
      ctx.beginPath();
      ctx.rect(splitPx, 0, width - splitPx, height);
      ctx.clip();
      const rd = frame.compareVisual.altDepth;
      drawHeatmapGrid(
        ctx,
        offscreen,
        rd.gridBase64,
        rd.width,
        rd.height,
        width,
        height,
        "depth",
        layers.camera ? 0.56 : 0.88,
        coverRect,
      );
      ctx.restore();
    } else {
      drawHeatmapGrid(
        ctx,
        offscreen,
        frame.depth.gridBase64,
        frame.depth.width,
        frame.depth.height,
        width,
        height,
        "depth",
        layers.camera ? 0.52 : 0.88,
        coverRect,
      );
    }
  },
};
