import type { OverlayRendererPlugin } from "../../core/plugin-types";

export const reticleWipeOverlayPlugin: OverlayRendererPlugin = {
  id: "overlay:reticle-wipe",
  categoryId: "hands",
  zOrder: 90,
  isVisible: (layers, frame) =>
    Boolean(
      (layers.reticle && (frame.ghostPointer || (frame.controls.active && frame.controls.pointer))) ||
        frame.compareVisual,
    ),
  draw({ ctx, frame, layers, width, height, compact, splitWipe }) {
    if (layers.reticle && frame.ghostPointer) {
      const gx = frame.ghostPointer.x * width;
      const gy = frame.ghostPointer.y * height;
      ctx.save();
      ctx.strokeStyle = "rgba(56, 189, 248, 0.85)";
      ctx.setLineDash([3, 3]);
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(gx, gy, compact ? 9 : 14, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = "#38bdf8";
      ctx.font = "600 9px ui-monospace, SFMono-Regular, monospace";
      ctx.textAlign = "center";
      ctx.fillText(frame.ghostPointer.label, gx, gy - (compact ? 12 : 18));
      ctx.restore();
    }

    if (layers.reticle && frame.controls.active && frame.controls.pointer) {
      const px = frame.controls.pointer.x * width;
      const py = frame.controls.pointer.y * height;
      const pinch = frame.controls.pinchStrength;
      const radius = (compact ? 10 : 16) * (1 - pinch * 0.42);
      ctx.save();
      ctx.strokeStyle =
        frame.controls.gesture === "pinch-tap"
          ? "#facc15"
          : frame.controls.gesture === "grab-pan"
            ? "#38bdf8"
            : frame.controls.gesture === "two-hand-scale"
              ? "#c084fc"
              : "#34d399";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(px, py, radius, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(px, py, compact ? 2 : 3, 0, Math.PI * 2);
      ctx.fill();

      const vx = frame.controls.panVelocity.x;
      const vy = frame.controls.panVelocity.y;
      if (Math.hypot(vx, vy) > 0.04) {
        ctx.strokeStyle = "#38bdf8";
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(px + vx * (compact ? 30 : 64), py + vy * (compact ? 30 : 64));
        ctx.stroke();
      }
      ctx.restore();
    }

    if (splitWipe.enabled && !compact) {
      const sx = Math.round(width * splitWipe.x);
      ctx.save();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.85)";
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, height);
      ctx.stroke();
      ctx.fillStyle = "rgba(7, 9, 14, 0.85)";
      ctx.fillRect(Math.max(8, sx - 86), 10, 78, 18);
      ctx.fillRect(Math.min(width - 86, sx + 8), 10, 78, 18);
      ctx.fillStyle = "#34d399";
      ctx.font = "700 9.5px ui-monospace, SFMono-Regular, monospace";
      ctx.fillText(frame.compareVisual?.labelA ?? "METHOD A", Math.max(14, sx - 80), 22);
      ctx.fillStyle = "#38bdf8";
      ctx.fillText(frame.compareVisual?.labelB ?? "METHOD B", Math.min(width - 80, sx + 14), 22);
      ctx.restore();
    }
  },
};
