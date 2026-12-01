import type { OverlayRendererPlugin } from "../../core/plugin-types";

export const biometricsBadgeOverlayPlugin: OverlayRendererPlugin = {
  id: "overlay:biometrics-badge",
  categoryId: "biometrics",
  zOrder: 82,
  isVisible: (_layers, frame) => Boolean(frame.biometrics?.roiBox),
  draw({ ctx, frame, width, height, compact }) {
    const bio = frame.biometrics;
    if (!bio?.roiBox || compact) return;

    const bx = bio.roiBox.x * width;
    const by = bio.roiBox.y * height;
    const bw = bio.roiBox.w * width;
    const bh = bio.roiBox.h * height;

    ctx.save();
    ctx.strokeStyle = bio.ready ? "rgba(248, 113, 113, 0.75)" : "rgba(250, 204, 21, 0.65)";
    ctx.setLineDash([4, 3]);
    ctx.lineWidth = 1.4;
    ctx.strokeRect(bx, by, bw, bh);
    ctx.restore();
  },
};
