import type { OverlayRendererPlugin } from "../../core/plugin-types";

export const wildlifeDocsOverlayPlugin: OverlayRendererPlugin = {
  id: "overlay:wildlife-docs",
  categoryId: "wildlifeDocs",
  zOrder: 66,
  isVisible: (layers, frame) =>
    Boolean(
      layers.wildlifeDocs &&
        frame.wildlifeDocs &&
        (frame.wildlifeDocs.animals.length > 0 ||
          (frame.wildlifeDocs.documentQuad && frame.wildlifeDocs.documentQuad.length >= 4)),
    ),
  draw({ ctx, frame, width, height, compact }) {
    const wd = frame.wildlifeDocs;
    if (!wd) return;

    ctx.save();
    // Perspective document quad
    if (wd.documentQuad && wd.documentQuad.length >= 4) {
      ctx.beginPath();
      ctx.moveTo(wd.documentQuad[0].x * width, wd.documentQuad[0].y * height);
      for (let i = 1; i < wd.documentQuad.length; i++) {
        ctx.lineTo(wd.documentQuad[i].x * width, wd.documentQuad[i].y * height);
      }
      ctx.closePath();
      ctx.fillStyle = "rgba(45, 212, 191, 0.14)";
      ctx.fill();
      ctx.strokeStyle = "#2dd4bf";
      ctx.lineWidth = 2.4;
      ctx.stroke();

      for (const corner of wd.documentQuad) {
        ctx.beginPath();
        ctx.arc(corner.x * width, corner.y * height, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = "#5eead4";
        ctx.fill();
      }
    }

    // 25-joint cat/dog animal pose skeletons
    for (const animal of wd.animals) {
      if (animal.bbox) {
        const bx = animal.bbox.x * width;
        const by = animal.bbox.y * height;
        const bw = animal.bbox.w * width;
        const bh = animal.bbox.h * height;
        ctx.strokeStyle = "#2dd4bf";
        ctx.lineWidth = 1.8;
        ctx.strokeRect(bx, by, bw, bh);
        if (!compact) {
          const txt = `${animal.species} ${Math.round(animal.score * 100)}% (${animal.joints.length}j)`;
          ctx.font = "600 9.5px ui-monospace, monospace";
          const tw = ctx.measureText(txt).width + 8;
          ctx.fillStyle = "rgba(8, 16, 22, 0.88)";
          ctx.fillRect(bx, Math.max(2, by - 15), tw, 14);
          ctx.fillStyle = "#5eead4";
          ctx.fillText(txt, bx + 4, Math.max(11.5, by - 4));
        }
      }

      for (const j of animal.joints) {
        ctx.beginPath();
        ctx.arc(j.x * width, j.y * height, 3.2, 0, Math.PI * 2);
        ctx.fillStyle = "#5eead4";
        ctx.fill();
      }
    }
    ctx.restore();
  },
};
