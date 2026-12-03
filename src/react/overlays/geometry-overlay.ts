import type { OverlayCoverRect, OverlayRendererPlugin } from "../../core/plugin-types";
import type { SpatialSurface } from "../../protocol";
import { drawHeatmapGrid, resolveCoverRect } from "./heatmap-helpers";

export interface DrawLockedSurfacesOptions {
  compact?: boolean;
  /** Optional map of surfaceId -> impact flash intensity (0..1) for live collision glow */
  impactGlow?: ReadonlyMap<string, number> | null;
  /** Optional hovered surface ID for interactive toggle/delete feedback */
  hoveredId?: string | null;
  /** Show subtle upward bounce normal tick marks (default true) */
  showNormals?: boolean;
}

const SURFACE_PALETTE: Record<SpatialSurface["kind"], { stroke: string; glow: string }> = {
  ledge: { stroke: "#34d399", glow: "rgba(52, 211, 153, 0.35)" },
  ramp: { stroke: "#38bdf8", glow: "rgba(56, 189, 248, 0.35)" },
  wall: { stroke: "#fbbf24", glow: "rgba(251, 191, 36, 0.32)" },
  contour: { stroke: "#c084fc", glow: "rgba(192, 132, 252, 0.3)" },
};

/**
 * Draws stabilized & locked edge surfaces (`SpatialSurface[]`) cleanly projected
 * through CSS `object-cover` (`coverRect`) so physics colliders stay pixel-locked
 * onto real-world edges at any stage aspect ratio.
 */
export function drawLockedSurfaces(
  ctx: CanvasRenderingContext2D,
  surfaces: readonly SpatialSurface[],
  width: number,
  height: number,
  coverRect?: OverlayCoverRect,
  opts: DrawLockedSurfacesOptions = {},
): void {
  if (!surfaces || surfaces.length === 0) return;
  const { x: rx, y: ry, width: rw, height: rh } = resolveCoverRect(coverRect, width, height);
  const compact = Boolean(opts.compact);
  const showNormals = opts.showNormals !== false && !compact;

  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  for (const surf of surfaces) {
    if (surf.points.length < 2) continue;
    const enabled = surf.enabled !== false;
    const isHovered = opts.hoveredId === surf.id;
    const flash = opts.impactGlow?.get(surf.id) ?? 0;
    const pal = SURFACE_PALETTE[surf.kind] ?? SURFACE_PALETTE.ledge;

    const pts = surf.points.map((p) => ({
      x: rx + p.x * rw,
      y: ry + p.y * rh,
    }));

    if (!enabled) {
      ctx.save();
      ctx.strokeStyle = isHovered ? "rgba(248, 113, 113, 0.8)" : "rgba(148, 163, 184, 0.32)";
      ctx.lineWidth = isHovered ? 2.2 : 1.4;
      ctx.setLineDash([4, 5]);
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
      ctx.stroke();
      ctx.restore();
      continue;
    }

    // 1. Soft outer beam when locked or flashing on impact
    if (surf.locked || flash > 0.05) {
      ctx.save();
      ctx.strokeStyle = flash > 0.05 ? "#ffffff" : pal.stroke;
      ctx.globalAlpha = flash > 0.05 ? 0.35 + flash * 0.45 : surf.occludedByForeground ? 0.16 : 0.24;
      ctx.lineWidth = (compact ? 4 : 7) + flash * 6;
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
      ctx.stroke();
      ctx.restore();
    }

    // 2. Core surface edge
    ctx.save();
    ctx.strokeStyle = flash > 0.2 ? "#ffffff" : isHovered ? "#f8fafc" : pal.stroke;
    ctx.globalAlpha = surf.locked ? (surf.occludedByForeground ? 0.6 : 0.96) : 0.72;
    ctx.lineWidth = surf.locked ? (compact ? 2.2 : 3.0) : compact ? 1.5 : 2.0;
    if (!surf.locked) {
      ctx.setLineDash([7, 5]);
    }
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.stroke();
    ctx.setLineDash([]);

    // 3. Endpoint lock pins for locked/manual surfaces
    if (surf.locked || surf.manual) {
      const r = compact ? 2.2 : 3.2;
      ctx.fillStyle = surf.manual ? "#f8fafc" : pal.stroke;
      for (const ep of [pts[0], pts[pts.length - 1]]) {
        ctx.beginPath();
        ctx.arc(ep.x, ep.y, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 4. Subtle bounce-side normal chevron at midpoint
    if (showNormals && pts.length >= 2) {
      const a = pts[0];
      const b = pts[pts.length - 1];
      const mx = (a.x + b.x) * 0.5;
      const my = (a.y + b.y) * 0.5;
      const nLen = surf.locked ? 11 : 7;
      ctx.strokeStyle = pal.stroke;
      ctx.globalAlpha = surf.locked ? 0.85 : 0.5;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(mx, my);
      ctx.lineTo(mx + surf.normal.x * nLen, my + surf.normal.y * nLen);
      ctx.stroke();
    }
    ctx.restore();
  }

  ctx.restore();
}

export const geometryOverlayPlugin: OverlayRendererPlugin = {
  id: "overlay:geometry",
  categoryId: "geometry",
  zOrder: 30,
  isVisible: (layers, frame) =>
    Boolean(
      (layers.edges && frame.edges) ||
        (layers.lines && frame.lines.length > 0) ||
        (layers.surfaces !== false && frame.surfaces && frame.surfaces.length > 0) ||
        (layers.horizon3d && frame.calibration3d),
    ),
  draw({ ctx, offscreen, frame, layers, width, height, compact, coverRect }) {
    const { x: rx, y: ry, width: rw, height: rh } = resolveCoverRect(coverRect, width, height);

    if (layers.edges && frame.edges) {
      drawHeatmapGrid(
        ctx,
        offscreen,
        frame.edges.gridBase64,
        frame.edges.width,
        frame.edges.height,
        width,
        height,
        "edges",
        0.92,
        coverRect,
      );
    }

    if (layers.lines && frame.lines.length > 0) {
      ctx.save();
      ctx.lineCap = "round";
      for (const seg of frame.lines) {
        ctx.strokeStyle = `rgba(251, 191, 36, ${0.35 + seg.strength * 0.6})`;
        ctx.lineWidth = compact ? 1.4 : 2.1;
        ctx.beginPath();
        ctx.moveTo(rx + seg.x1 * rw, ry + seg.y1 * rh);
        ctx.lineTo(rx + seg.x2 * rw, ry + seg.y2 * rh);
        ctx.stroke();
      }
      ctx.restore();
    }

    if (layers.horizon3d && frame.calibration3d) {
      const cal = frame.calibration3d;
      const cx = rx + rw * 0.5;
      const hy = ry + cal.horizonYNorm * rh;
      const rollRad = (cal.rollDeg * Math.PI) / 180;
      const dx = Math.cos(rollRad) * width * 0.45;
      const dy = Math.sin(rollRad) * width * 0.45;
      ctx.save();
      ctx.strokeStyle = "rgba(34, 211, 238, 0.72)";
      ctx.setLineDash([6, 4]);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(cx - dx, hy - dy);
      ctx.lineTo(cx + dx, hy + dy);
      ctx.stroke();
      ctx.setLineDash([]);
      if (!compact) {
        ctx.fillStyle = "rgba(34, 211, 238, 0.9)";
        ctx.font = "600 9.5px ui-monospace, SFMono-Regular, monospace";
        ctx.fillText(
          `HORIZON · roll ${cal.rollDeg.toFixed(1)}° pitch ${cal.pitchDeg.toFixed(1)}°`,
          12,
          Math.max(16, hy - 6),
        );
      }
      ctx.restore();
    }

    if (layers.surfaces !== false && frame.surfaces && frame.surfaces.length > 0) {
      drawLockedSurfaces(ctx, frame.surfaces, width, height, coverRect, { compact });
    }
  },
};
