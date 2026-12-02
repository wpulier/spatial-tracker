import type { OverlayRendererPlugin } from "../../core/plugin-types";
import { drawHeatmapGrid, drawInstanceMaskSet } from "./heatmap-helpers";

export const segmentationOverlayPlugin: OverlayRendererPlugin = {
  id: "overlay:segmentation",
  categoryId: "segmentation",
  zOrder: 20,
  isVisible: (layers, frame) =>
    Boolean(
      (layers.mattingCutout && frame.segmentation) ||
        (layers.segmentation && (frame.segmentation || frame.instanceMasks)) ||
        (layers.bodyParts && frame.bodyParts),
    ),
  draw({ ctx, offscreen, frame, layers, width, height, splitWipe, coverRect }) {
    if (layers.mattingCutout && frame.segmentation) {
      drawHeatmapGrid(
        ctx,
        offscreen,
        frame.segmentation.gridBase64,
        frame.segmentation.width,
        frame.segmentation.height,
        width,
        height,
        "cutout",
        1,
        coverRect,
      );
    } else if (layers.segmentation) {
      if (splitWipe.enabled && frame.compareVisual?.altMask && frame.segmentation) {
        const splitPx = Math.round(width * splitWipe.x);
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, splitPx, height);
        ctx.clip();
        if (frame.instanceMasks) {
          drawInstanceMaskSet(ctx, offscreen, frame.instanceMasks, width, height, 0.92, coverRect);
        } else {
          drawHeatmapGrid(
            ctx,
            offscreen,
            frame.segmentation.gridBase64,
            frame.segmentation.width,
            frame.segmentation.height,
            width,
            height,
            "seg",
            0.9,
            coverRect,
          );
        }
        ctx.restore();

        ctx.save();
        ctx.beginPath();
        ctx.rect(splitPx, 0, width - splitPx, height);
        ctx.clip();
        const rm = frame.compareVisual.altMask;
        drawHeatmapGrid(ctx, offscreen, rm.gridBase64, rm.width, rm.height, width, height, "seg", 0.9, coverRect);
        ctx.restore();
      } else if (frame.instanceMasks) {
        drawInstanceMaskSet(ctx, offscreen, frame.instanceMasks, width, height, 0.92, coverRect);
      } else if (frame.segmentation) {
        drawHeatmapGrid(
          ctx,
          offscreen,
          frame.segmentation.gridBase64,
          frame.segmentation.width,
          frame.segmentation.height,
          width,
          height,
          "seg",
          0.9,
          coverRect,
        );
      }
    }

    if (layers.bodyParts && frame.bodyParts) {
      drawHeatmapGrid(
        ctx,
        offscreen,
        frame.bodyParts.classMapBase64,
        frame.bodyParts.width,
        frame.bodyParts.height,
        width,
        height,
        "bodyparts",
        0.78,
        coverRect,
      );
    }
  },
};
