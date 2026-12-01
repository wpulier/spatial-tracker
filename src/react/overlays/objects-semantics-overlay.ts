import type { OverlayRendererPlugin } from "../../core/plugin-types";

export const objectsSemanticsOverlayPlugin: OverlayRendererPlugin = {
  id: "overlay:objects-semantics",
  categoryId: "objects",
  zOrder: 60,
  isVisible: (layers, frame) =>
    Boolean(
      (layers.objects && frame.objects && frame.objects.length > 0) ||
        (layers.fiducials && frame.semantics?.fiducials && frame.semantics.fiducials.length > 0) ||
        (layers.ocr && frame.semantics?.ocrBlocks && frame.semantics.ocrBlocks.length > 0),
    ),
  draw({ ctx, frame, layers, width, height, compact }) {
    if (layers.objects && frame.objects && frame.objects.length > 0) {
      ctx.save();
      for (const obj of frame.objects) {
        const ox = obj.bbox.x * width;
        const oy = obj.bbox.y * height;
        const ow = obj.bbox.w * width;
        const oh = obj.bbox.h * height;
        const isHeld = Boolean(obj.heldBySubjectId);
        const isGazed = Boolean(obj.gazedBySubjectIds && obj.gazedBySubjectIds.length > 0);
        ctx.strokeStyle = isHeld ? "#fb923c" : isGazed ? "#38bdf8" : "#f59e0b";
        ctx.lineWidth = isHeld || isGazed ? 2.4 : 1.7;
        ctx.strokeRect(ox, oy, ow, oh);

        if (!compact) {
          const distTag = obj.pose6DoF ? ` ${obj.pose6DoF.positionM.z.toFixed(2)}m` : "";
          const gazeTag = isGazed ? " · GAZED" : "";
          const txt = `${obj.label} ${Math.round(obj.score * 100)}%${distTag}${isHeld ? ` · HELD(${obj.heldBySubjectId})` : ""}${gazeTag}`;
          ctx.font = "600 9.5px ui-monospace, SFMono-Regular, monospace";
          const tw = ctx.measureText(txt).width + 8;
          const ty = Math.max(2, oy - 15);
          ctx.fillStyle = "rgba(15, 18, 26, 0.88)";
          ctx.fillRect(ox, ty, tw, 14);
          ctx.fillStyle = isHeld ? "#fdba74" : isGazed ? "#7dd3fc" : "#fcd34d";
          ctx.fillText(txt, ox + 4, ty + 10.5);
        }

        if (obj.pose6DoF) {
          const cx = ox + ow * 0.5;
          const cy = oy + oh * 0.5;
          const axisLen = compact ? 14 : 26;
          const [qx, qy, qz, qw] = obj.pose6DoF.rotationQuat;
          const r00 = 1 - 2 * (qy * qy + qz * qz);
          const r10 = 2 * (qx * qy + qz * qw);
          const r01 = 2 * (qx * qy - qz * qw);
          const r11 = 1 - 2 * (qx * qx + qz * qz);
          const r02 = 2 * (qx * qz + qy * qw);
          const r12 = 2 * (qy * qz - qx * qw);
          const axes: Array<[number, number, string]> = [
            [r00, r10, "#ef4444"],
            [r01, r11, "#22c55e"],
            [r02, r12, "#3b82f6"],
          ];
          ctx.lineWidth = 2;
          for (const [ax, ay, col] of axes) {
            ctx.strokeStyle = col;
            ctx.beginPath();
            ctx.moveTo(cx, cy);
            ctx.lineTo(cx + ax * axisLen, cy + ay * axisLen);
            ctx.stroke();
          }
        }
      }
      ctx.restore();
    }

    if (layers.fiducials && frame.semantics?.fiducials && frame.semantics.fiducials.length > 0) {
      ctx.save();
      for (const fid of frame.semantics.fiducials) {
        if (fid.corners.length === 4) {
          ctx.strokeStyle = "#34d399";
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(fid.corners[0].x * width, fid.corners[0].y * height);
          for (let i = 1; i < 4; i++) {
            ctx.lineTo(fid.corners[i].x * width, fid.corners[i].y * height);
          }
          ctx.closePath();
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    if (layers.ocr && frame.semantics?.ocrBlocks && frame.semantics.ocrBlocks.length > 0) {
      ctx.save();
      ctx.font = "600 9.5px ui-monospace, SFMono-Regular, monospace";
      for (const blk of frame.semantics.ocrBlocks) {
        const bx = blk.bbox.x * width;
        const by = blk.bbox.y * height;
        const bw = blk.bbox.w * width;
        const bh = blk.bbox.h * height;
        ctx.strokeStyle = "rgba(244, 114, 182, 0.85)";
        ctx.lineWidth = 1.4;
        if (blk.quad && blk.quad.length === 4) {
          ctx.beginPath();
          ctx.moveTo(blk.quad[0].x * width, blk.quad[0].y * height);
          for (let qi = 1; qi < 4; qi++) {
            ctx.lineTo(blk.quad[qi].x * width, blk.quad[qi].y * height);
          }
          ctx.closePath();
          ctx.stroke();
        } else {
          ctx.strokeRect(bx, by, bw, bh);
        }
        if (!compact) {
          const label = blk.text.slice(0, 32);
          const tw = ctx.measureText(label).width + 8;
          ctx.fillStyle = "rgba(18, 12, 24, 0.88)";
          ctx.fillRect(bx, Math.max(2, by - 14), tw, 13);
          ctx.fillStyle = "#f9a8d4";
          ctx.fillText(label, bx + 4, Math.max(11.5, by - 4));
        }
      }
      ctx.restore();
    }
  },
};
