import { decodeUint8Base64 } from "../../protocol";
import type { OverlayRendererPlugin } from "../../core/plugin-types";
import { resolveCoverRect } from "./heatmap-helpers";

export const opticsSaliencyOverlayPlugin: OverlayRendererPlugin = {
  id: "overlay:optics-saliency",
  categoryId: "optics",
  zOrder: 32,
  isVisible: (layers, frame) =>
    Boolean(
      layers.saliency &&
        frame.optics &&
        (frame.optics.saliencyGridBase64 || (frame.optics.salientBoxes && frame.optics.salientBoxes.length > 0)),
    ),
  draw({ ctx, offscreen, frame, width, height, compact, coverRect }) {
    const op = frame.optics;
    if (!op) return;
    const { x: rx, y: ry, width: rw, height: rh } = resolveCoverRect(coverRect, width, height);

    if (op.saliencyGridBase64 && op.saliencyWidth && op.saliencyHeight) {
      const bytes = decodeUint8Base64(op.saliencyGridBase64);
      const sw = op.saliencyWidth;
      const sh = op.saliencyHeight;
      if (bytes.length >= sw * sh) {
        offscreen.width = sw;
        offscreen.height = sh;
        const octx = offscreen.getContext("2d");
        if (octx) {
          const img = octx.createImageData(sw, sh);
          for (let i = 0; i < sw * sh; i++) {
            const v = bytes[i];
            const p = i * 4;
            img.data[p] = 251;
            img.data[p + 1] = Math.round(140 + (v / 255) * 90);
            img.data[p + 2] = 36;
            img.data[p + 3] = v > 48 ? Math.round((v / 255) * 140) : 0;
          }
          octx.putImageData(img, 0, 0);
          ctx.save();
          ctx.imageSmoothingEnabled = true;
          ctx.drawImage(offscreen, rx, ry, rw, rh);
          ctx.restore();
        }
      }
    }

    if (op.salientBoxes && op.salientBoxes.length > 0) {
      ctx.save();
      ctx.strokeStyle = "rgba(253, 224, 71, 0.85)";
      ctx.setLineDash([5, 4]);
      ctx.lineWidth = 1.6;
      for (let i = 0; i < op.salientBoxes.length; i++) {
        const b = op.salientBoxes[i];
        const bx = rx + b.x * rw;
        const by = ry + b.y * rh;
        const bw = b.w * rw;
        const bh = b.h * rh;
        ctx.strokeRect(bx, by, bw, bh);
        if (!compact) {
          ctx.fillStyle = "rgba(15, 18, 26, 0.82)";
          ctx.fillRect(bx, Math.max(2, by - 14), 72, 13);
          ctx.fillStyle = "#fde047";
          ctx.font = "600 9px ui-monospace, monospace";
          ctx.fillText(`FOCUS #${i + 1}`, bx + 4, Math.max(11, by - 4));
        }
      }
      ctx.restore();
    }
  },
};
