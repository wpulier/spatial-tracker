import type { OverlayRendererPlugin } from "../../core/plugin-types";
import { resolveCoverRect } from "./heatmap-helpers";

/**
 * Built-in overlay renderer for declarative Spatial Recipe 2D Zones & Tripwires (`frame.zones`).
 * Pixel-locked through CSS `object-cover` (`coverRect`) for both Hub and standalone web deploys.
 */
export const zonesOverlayPlugin: OverlayRendererPlugin = {
  id: "builtin:zones",
  categoryId: "geometry",
  zOrder: 68,
  isVisible(layers, frame) {
    if (layers.zones === false) return false;
    return Boolean(frame.zones && Object.keys(frame.zones).length > 0);
  },
  draw({ ctx, frame, width, height, compact, coverRect }) {
    const zones = frame.zones;
    if (!zones) return;
    const { x: rx, y: ry, width: rw, height: rh } = resolveCoverRect(coverRect, width, height);
    const toPx = (nx: number, ny: number): [number, number] => [rx + nx * rw, ry + ny * rh];

    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    for (const z of Object.values(zones)) {
      const baseColor = z.color || (z.kind === "line-2d" ? "#38bdf8" : "#34d399");
      const active = z.inside || z.crossedThisFrame !== null;

      if (z.kind === "polygon-2d" && z.points && z.points.length >= 3) {
        ctx.beginPath();
        const [sx, sy] = toPx(z.points[0].x, z.points[0].y);
        ctx.moveTo(sx, sy);
        for (let i = 1; i < z.points.length; i++) {
          const [px, py] = toPx(z.points[i].x, z.points[i].y);
          ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fillStyle = active ? "rgba(52, 211, 153, 0.24)" : "rgba(56, 189, 248, 0.10)";
        ctx.fill();
        ctx.strokeStyle = active ? "#34d399" : baseColor;
        ctx.lineWidth = active ? 2.5 : 1.75;
        ctx.stroke();

        if (!compact) {
          const cx = z.points.reduce((s, p) => s + p.x, 0) / z.points.length;
          const cy = z.points.reduce((s, p) => s + p.y, 0) / z.points.length;
          const [lx, ly] = toPx(cx, cy);
          const badge = active
            ? `${z.label || z.id} · INSIDE ${(z.dwellMs / 1000).toFixed(1)}s`
            : z.label || z.id;
          ctx.font = "600 11px ui-monospace, SFMono-Regular, Menlo, monospace";
          const tw = ctx.measureText(badge).width;
          ctx.fillStyle = active ? "rgba(6, 78, 59, 0.88)" : "rgba(7, 10, 18, 0.78)";
          ctx.fillRect(lx - tw / 2 - 6, ly - 10, tw + 12, 18);
          ctx.fillStyle = active ? "#a7f3d0" : "#e2e8f0";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(badge, lx, ly - 1);
        }
      } else if (z.kind === "line-2d" && z.a && z.b) {
        const [ax, ay] = toPx(z.a.x, z.a.y);
        const [bx, by] = toPx(z.b.x, z.b.y);
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
        ctx.strokeStyle = z.crossedThisFrame ? "#fbbf24" : baseColor;
        ctx.lineWidth = z.crossedThisFrame ? 3.5 : 2.25;
        ctx.stroke();

        // Direction arrow(s) along normal at midpoint
        const mx = (ax + bx) * 0.5;
        const my = (ay + by) * 0.5;
        const dx = bx - ax;
        const dy = by - ay;
        const len = Math.hypot(dx, dy) || 1;
        const nx = -dy / len;
        const ny = dx / len;
        const dirSigns: number[] =
          z.direction === "positive" ? [1] : z.direction === "negative" ? [-1] : [1, -1];
        ctx.strokeStyle = "#f8fafc";
        ctx.lineWidth = 1.5;
        for (const dirSign of dirSigns) {
          const tipX = mx + nx * 16 * dirSign;
          const tipY = my + ny * 16 * dirSign;
          ctx.beginPath();
          ctx.moveTo(mx, my);
          ctx.lineTo(tipX, tipY);
          ctx.stroke();
        }

        if (!compact) {
          const badge = `${z.label || z.id} · ×${z.crossCount}`;
          ctx.font = "600 11px ui-monospace, SFMono-Regular, Menlo, monospace";
          const tw = ctx.measureText(badge).width;
          ctx.fillStyle = z.crossedThisFrame ? "rgba(120, 53, 15, 0.9)" : "rgba(7, 10, 18, 0.78)";
          ctx.fillRect(mx - tw / 2 - 6, my - 24, tw + 12, 18);
          ctx.fillStyle = z.crossedThisFrame ? "#fde68a" : "#bae6fd";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(badge, mx, my - 15);
        }
      }
    }

    ctx.restore();
  },
};
