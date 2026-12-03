import type { OverlayRendererPlugin } from "../../core/plugin-types";
import type { SpatialGestureConnection, Vec2 } from "../../protocol";

export interface GestureConnectionDrawOptions {
  compact?: boolean;
  nightVision?: boolean;
  /** Optional cover-crop projection for Live AR stage canvases */
  toPt?: (nx: number, ny: number) => Vec2;
  /**
   * Optional normalized viewport anchor (0..1) for non-camera canvases (e.g. sky / abstract stage).
   * When `connection.coordSpace === "camera"`, translates `(pointB - pointA)` cleanly around this anchor!
   */
  skyAnchorNorm?: Vec2 | null;
}

/** Structural duck type so host apps (e.g. /motor SkyHudOverlay) can pass their own lightweight connection object */
export type DrawableGestureConnection = Pick<
  SpatialGestureConnection,
  | "channel"
  | "topology"
  | "phase"
  | "coordSpace"
  | "pointA"
  | "pointB"
  | "anchorSpanNorm"
  | "liveSpanNorm"
  | "metric"
  | "label"
>;

function pickSpanAccent(conn: DrawableGestureConnection, nightVision: boolean): string {
  if (nightVision) return "#ff5252";
  if (conn.phase === "approaching") return "#a78bfa";
  const band = conn.metric?.band;
  if (band === "wide") return "#fbbf24";
  if (band === "shoulder") return "#c084fc";
  if (band === "head") return "#38bdf8";
  return "#34d399";
}

function formatSpanBadge(conn: DrawableGestureConnection): string {
  if (conn.phase === "approaching") return "CONNECTING";
  const m = conn.metric;
  if (!m) return conn.label;
  if (m.unit === "×") {
    if (m.value >= 1.04) {
      return `${m.value >= 10 ? m.value.toFixed(0) : m.value.toFixed(1)}×`;
    }
    if (m.value <= 0.96 && m.value > 0.001) {
      const inv = 1 / m.value;
      return `÷${inv >= 10 ? inv.toFixed(0) : inv.toFixed(1)}`;
    }
    return "1.0×";
  }
  return `${Math.round(m.value)}${m.unit}`;
}

function resolvePoints(
  conn: DrawableGestureConnection,
  width: number,
  height: number,
  opts: GestureConnectionDrawOptions,
): { a: Vec2; b: Vec2 | null } {
  const mapNorm = (p: Vec2): Vec2 => {
    if (conn.coordSpace === "camera" && opts.toPt) {
      return opts.toPt(p.x, p.y);
    }
    return { x: p.x * width, y: p.y * height };
  };

  // Explicit camera -> viewport/sky translation when rendering a camera-space connection over a sky/abstract stage
  if (conn.coordSpace === "camera" && opts.skyAnchorNorm) {
    const anchorPx = {
      x: opts.skyAnchorNorm.x * width,
      y: opts.skyAnchorNorm.y * height,
    };
    if (conn.pointB) {
      const dxPx = (conn.pointB.x - conn.pointA.x) * width;
      const dyPx = (conn.pointB.y - conn.pointA.y) * height;
      return {
        a: { x: anchorPx.x - dxPx * 0.5, y: anchorPx.y - dyPx * 0.5 },
        b: { x: anchorPx.x + dxPx * 0.5, y: anchorPx.y + dyPx * 0.5 },
      };
    }
    return { a: anchorPx, b: null };
  }

  return {
    a: mapNorm(conn.pointA),
    b: conn.pointB ? mapNorm(conn.pointB) : null,
  };
}

/**
 * Pure Canvas2D renderer for physical spatial gesture connections:
 * - `span`: Luminous elastic Two-Hand Zoom Connection Band with anchor ticks & live multiplier pill
 * - `tether`: Calm Pan/Grab anchor origin + elastic tether line
 * - `point`: Tightening fingertip pinch contact ring
 * - `arc`: Radial Dwell / Open-Palm charge ring
 * - `depth-axis`: Concentric forward depth compression ring
 * - `pulse`: Crisp discrete confirm / dismiss ring
 */
export function drawGestureConnection(
  ctx: CanvasRenderingContext2D,
  connection: DrawableGestureConnection | null | undefined,
  width: number,
  height: number,
  opts: GestureConnectionDrawOptions = {},
): void {
  if (!connection) return;
  const compact = Boolean(opts.compact);
  const nightVision = Boolean(opts.nightVision);
  const { a, b } = resolvePoints(connection, width, height, opts);
  const alphaMul = connection.phase === "grace" ? 0.65 : 1;

  ctx.save();
  ctx.globalAlpha = alphaMul;

  if (connection.topology === "span" && b) {
    const accent = pickSpanAccent(connection, nightVision);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const distPx = Math.hypot(dx, dy);
    const mx = (a.x + b.x) * 0.5;
    const my = (a.y + b.y) * 0.5;
    const ux = distPx > 1 ? dx / distPx : 1;
    const uy = distPx > 1 ? dy / distPx : 0;
    const nx = -uy;
    const ny = ux;

    if (connection.phase === "approaching") {
      // Soft dashed preview thread while the two hands lock on
      const prog = Math.max(0.1, Math.min(1, connection.metric?.normalized ?? 0.4));
      ctx.strokeStyle = nightVision ? "rgba(255, 82, 82, 0.55)" : "rgba(192, 132, 252, 0.58)";
      ctx.lineWidth = compact ? 1.4 : 2;
      ctx.setLineDash([5, 5]);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      ctx.setLineDash([]);

      const r = compact ? 6 : 10;
      for (const pt of [a, b]) {
        ctx.strokeStyle = accent;
        ctx.lineWidth = compact ? 1.5 : 2;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, r, -Math.PI * 0.5, -Math.PI * 0.5 + Math.PI * 2 * prog);
        ctx.stroke();
      }
      ctx.restore();
      return;
    }

    // Locked (or Grace) Elastic Tension Band!
    const tension = Math.max(0, Math.min(1, connection.metric?.normalized ?? 0));
    const coreWidth = (compact ? 1.8 : 2.6) + tension * (compact ? 1.0 : 1.6);

    // 1. Soft outer luminous halo
    ctx.save();
    ctx.strokeStyle = accent;
    ctx.globalAlpha = 0.24 * alphaMul;
    ctx.lineWidth = coreWidth + (compact ? 5 : 8);
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.restore();

    // 2. Subtle graduated elastic double-rail filaments flanking the core when stretched
    if (!compact && distPx > 40) {
      const railSpread = 2.5 + (1 - tension) * 2.5;
      ctx.save();
      ctx.strokeStyle = accent;
      ctx.globalAlpha = 0.32 * alphaMul;
      ctx.lineWidth = 1;
      for (const side of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.quadraticCurveTo(
          mx + nx * side * railSpread,
          my + ny * side * railSpread,
          b.x,
          b.y,
        );
        ctx.stroke();
      }
      ctx.restore();
    }

    // 3. Crisp inner tension band
    ctx.save();
    ctx.strokeStyle = accent;
    ctx.shadowColor = accent;
    ctx.shadowBlur = compact ? 6 : 12;
    ctx.lineWidth = coreWidth;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.restore();

    // 4. Baseline anchor tick markers (show original engage width relative to live stretched band!)
    if (
      connection.anchorSpanNorm &&
      connection.liveSpanNorm &&
      connection.liveSpanNorm > 0.02 &&
      distPx > 36
    ) {
      const ratio = Math.min(0.92, connection.anchorSpanNorm / connection.liveSpanNorm);
      const halfAnchorPx = distPx * 0.5 * ratio;
      const tickHalf = compact ? 4 : 6.5;
      ctx.strokeStyle = "rgba(255, 255, 255, 0.72)";
      ctx.lineWidth = compact ? 1.2 : 1.6;
      for (const sign of [-1, 1]) {
        const tx = mx + ux * halfAnchorPx * sign;
        const ty = my + uy * halfAnchorPx * sign;
        ctx.beginPath();
        ctx.moveTo(tx - nx * tickHalf, ty - ny * tickHalf);
        ctx.lineTo(tx + nx * tickHalf, ty + ny * tickHalf);
        ctx.stroke();
      }
    }

    // 5. Crisp lock rings at both pinched fingertips
    const endR = compact ? 5.5 : 9;
    for (const pt of [a, b]) {
      ctx.fillStyle = "rgba(6, 9, 16, 0.75)";
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, endR, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = accent;
      ctx.lineWidth = compact ? 1.8 : 2.2;
      ctx.stroke();
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, compact ? 1.8 : 2.8, 0, Math.PI * 2);
      ctx.fill();
    }

    // 6. Calm centered floating multiplier pill (disappears immediately when let go!)
    if (distPx > (compact ? 26 : 44)) {
      const badgeText = formatSpanBadge(connection);
      ctx.font = compact
        ? "700 9.5px ui-monospace, SFMono-Regular, monospace"
        : "700 11px ui-monospace, SFMono-Regular, monospace";
      const tw = ctx.measureText(badgeText).width;
      const pillW = tw + (compact ? 10 : 16);
      const pillH = compact ? 16 : 22;
      const px = mx - pillW * 0.5;
      const py = my - pillH * 0.5;
      ctx.fillStyle = nightVision ? "rgba(32, 6, 6, 0.9)" : "rgba(6, 10, 18, 0.88)";
      ctx.beginPath();
      ctx.roundRect(px, py, pillW, pillH, pillH * 0.5);
      ctx.fill();
      ctx.strokeStyle = accent;
      ctx.lineWidth = 1.25;
      ctx.stroke();
      ctx.fillStyle = nightVision ? "#ff8a80" : "#f8fafc";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(badgeText, mx, my + 0.5);
    }
  } else if (connection.topology === "tether" && b) {
    const accent = nightVision ? "#ff5252" : "#38bdf8";
    const distPx = Math.hypot(b.x - a.x, b.y - a.y);

    // Subtle anchor dot at pan/grab origin
    ctx.strokeStyle = accent;
    ctx.fillStyle = nightVision ? "rgba(255, 82, 82, 0.2)" : "rgba(56, 189, 248, 0.18)";
    ctx.lineWidth = compact ? 1.3 : 1.7;
    ctx.beginPath();
    ctx.arc(a.x, a.y, compact ? 4.5 : 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Soft elastic tether line while dragging
    if (distPx > 6) {
      ctx.strokeStyle = nightVision ? "rgba(255, 82, 82, 0.65)" : "rgba(56, 189, 248, 0.65)";
      ctx.lineWidth = compact ? 1.4 : 2;
      ctx.setLineDash(connection.phase === "approaching" ? [3, 4] : [6, 4]);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  } else if (connection.topology === "point") {
    const accent = nightVision ? "#ff5252" : "#facc15";
    const norm = Math.max(0.1, Math.min(1, connection.metric?.normalized ?? 1));
    const r =
      connection.phase === "locked"
        ? compact
          ? 7
          : 11
        : (compact ? 12 : 18) * (1 - norm * 0.45);
    ctx.strokeStyle = accent;
    ctx.lineWidth = connection.phase === "locked" ? (compact ? 2 : 2.6) : 1.5;
    ctx.beginPath();
    ctx.arc(a.x, a.y, r, 0, Math.PI * 2);
    ctx.stroke();
    if (connection.phase === "locked") {
      ctx.fillStyle = nightVision ? "rgba(255, 82, 82, 0.25)" : "rgba(250, 204, 21, 0.22)";
      ctx.fill();
    }
  } else if (connection.topology === "arc") {
    const accent = nightVision
      ? "#ff5252"
      : connection.channel === "close"
        ? "#fb7185"
        : "#38bdf8";
    const prog = Math.max(0.05, Math.min(1, connection.metric?.normalized ?? 0));
    const r = compact ? 11 : 19;
    ctx.strokeStyle = "rgba(255, 255, 255, 0.16)";
    ctx.lineWidth = compact ? 2 : 2.6;
    ctx.beginPath();
    ctx.arc(a.x, a.y, r, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = accent;
    ctx.lineWidth = compact ? 2.2 : 3;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.arc(a.x, a.y, r, -Math.PI * 0.5, -Math.PI * 0.5 + Math.PI * 2 * prog);
    ctx.stroke();
  } else if (connection.topology === "depth-axis") {
    const accent = nightVision ? "#ff5252" : "#34d399";
    const norm = Math.max(0.05, Math.min(1, connection.metric?.normalized ?? 0));
    const outerR = compact ? 12 : 20;
    const innerR = Math.max(3, outerR * (1 - norm * 0.72));
    ctx.strokeStyle = "rgba(52, 211, 153, 0.35)";
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(a.x, a.y, outerR, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = accent;
    ctx.lineWidth = compact ? 2 : 2.5;
    ctx.beginPath();
    ctx.arc(a.x, a.y, innerR, 0, Math.PI * 2);
    ctx.stroke();
  } else if (connection.topology === "pulse") {
    const accent = nightVision
      ? "#ff5252"
      : connection.channel === "close"
        ? "#fb7185"
        : "#facc15";
    ctx.strokeStyle = accent;
    ctx.lineWidth = compact ? 2 : 2.8;
    ctx.beginPath();
    ctx.arc(a.x, a.y, compact ? 13 : 22, 0, Math.PI * 2);
    ctx.stroke();
  }

  ctx.restore();
}

export const gestureConnectionOverlayPlugin: OverlayRendererPlugin = {
  id: "overlay:gesture-connection",
  categoryId: "hands",
  zOrder: 92,
  isVisible: (layers, frame) =>
    Boolean(layers.gestureConnections !== false && frame.controls.connection),
  draw({ ctx, frame, width, height, compact, coverRect }) {
    const toPt = coverRect
      ? (nx: number, ny: number) => ({
          x: coverRect.x + nx * coverRect.width,
          y: coverRect.y + ny * coverRect.height,
        })
      : undefined;
    drawGestureConnection(ctx, frame.controls.connection, width, height, { compact, toPt });
  },
};
