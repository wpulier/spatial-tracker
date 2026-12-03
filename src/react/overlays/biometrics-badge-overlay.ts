import type { OverlayRendererPlugin } from "../../core/plugin-types";
import { resolveCoverRect } from "./heatmap-helpers";

export const biometricsBadgeOverlayPlugin: OverlayRendererPlugin = {
  id: "overlay:biometrics-badge",
  categoryId: "biometrics",
  zOrder: 82,
  isVisible: (_layers, frame) => Boolean(frame.biometrics?.roiBox),
  draw({ ctx, frame, width, height, compact, coverRect }) {
    const bio = frame.biometrics;
    if (!bio?.roiBox || compact) return;
    const { x: rx, y: ry, width: rw, height: rh } = resolveCoverRect(coverRect, width, height);

    const bx = rx + bio.roiBox.x * rw;
    const by = ry + bio.roiBox.y * rh;
    const bw = bio.roiBox.w * rw;
    const bh = bio.roiBox.h * rh;

    ctx.save();
    ctx.strokeStyle = bio.ready ? "rgba(248, 113, 113, 0.75)" : "rgba(250, 204, 21, 0.65)";
    ctx.setLineDash([4, 3]);
    ctx.lineWidth = 1.4;
    ctx.strokeRect(bx, by, bw, bh);
    ctx.restore();
  },
};
