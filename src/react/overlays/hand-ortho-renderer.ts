/**
 * Shared 3-View Orthographic Hand Renderer (`FRONT X·Y`, `SIDE Z·Y`, `TOP X·Z`).
 *
 * Extracted from the 3D Metric Hand Gym scenario so both Studio Gym (dark) and
 * downstream apps (light or dark) render the exact same crisp 3-plane orthographic
 * hand stage at 60 fps.
 */

import type { SpatialLandmark } from "../../protocol";

export const HAND_ORTHO_BONES: ReadonlyArray<readonly [number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

export interface HandOrthoRenderEntry {
  /** Metric 3D points (meters, ~21 joints). May include translational displacement offset! */
  points: SpatialLandmark[];
  /** Primary stroke color for this hand */
  color: string;
  /** Optional short badge label ("L" / "R") */
  label?: string;
  /** Optional recent fingertip trail in metric coordinates (meters, oldest -> newest) */
  trail?: ReadonlyArray<{ x: number; y: number; z: number }>;
  /** True when points are synthetic 2D-only fallback (Z is flat 0) */
  is2dFallback?: boolean;
}

export interface DrawHandOrthoPanelOptions {
  x: number;
  y: number;
  width: number;
  height: number;
  title: string;
  subtitle?: string;
  axisA: "x" | "y" | "z";
  axisB: "x" | "y" | "z";
  accentColor: string;
  hands: readonly HandOrthoRenderEntry[];
  /** Visual surface theme ("dark" for Studio Gym, "light" for airy Apple-style apps) */
  theme?: "dark" | "light";
  /** Scale multiplier relative to min(width, height); default 3.1 matches Gym 3D Hand Ortho */
  scaleFactor?: number;
  emptyLabel?: string;
}

function fillRoundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
  ctx.fill();
}

function strokeRoundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
  ctx.stroke();
}

export function drawHandOrthoPanel(
  ctx: CanvasRenderingContext2D,
  opts: DrawHandOrthoPanelOptions,
): void {
  const {
    x,
    y,
    width,
    height,
    title,
    subtitle,
    axisA,
    axisB,
    accentColor,
    hands,
    theme = "dark",
    scaleFactor = 3.1,
    emptyLabel = "No metric 3D joints",
  } = opts;

  const isLight = theme === "light";

  ctx.save();
  ctx.fillStyle = isLight ? "#FFFFFF" : "rgba(9, 13, 24, 0.9)";
  ctx.strokeStyle = isLight ? "rgba(15, 23, 42, 0.08)" : "rgba(255,255,255,0.1)";
  ctx.lineWidth = 1;
  fillRoundRect(ctx, x, y, width, height, isLight ? 18 : 14);
  strokeRoundRect(ctx, x, y, width, height, isLight ? 18 : 14);

  // Subtle metric grid + crosshair axes
  const cx = x + width * 0.5;
  const cy = y + height * 0.54;
  ctx.strokeStyle = isLight ? "rgba(15, 23, 42, 0.06)" : "rgba(255,255,255,0.06)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cx, y + 32);
  ctx.lineTo(cx, y + height - 14);
  ctx.moveTo(x + 14, cy);
  ctx.lineTo(x + width - 14, cy);
  ctx.stroke();

  // Concentric calibration rings
  const baseDim = Math.min(width, height);
  const scale = baseDim * scaleFactor;
  ctx.strokeStyle = isLight ? "rgba(15, 23, 42, 0.045)" : "rgba(255,255,255,0.035)";
  for (const ringM of [0.02, 0.05, 0.085]) {
    ctx.beginPath();
    ctx.arc(cx, cy, ringM * scale, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Calm Header
  ctx.textAlign = "left";
  if (isLight) {
    ctx.fillStyle = "#1D1D1F";
    ctx.font = "600 12px -apple-system, BlinkMacSystemFont, 'SF Pro Text', system-ui, sans-serif";
    ctx.fillText(title, x + 15, y + 22);
    if (subtitle) {
      ctx.fillStyle = "#86868B";
      ctx.font = "500 10.5px -apple-system, BlinkMacSystemFont, 'SF Pro Text', system-ui, sans-serif";
      ctx.textAlign = "right";
      ctx.fillText(subtitle, x + width - 15, y + 22);
      ctx.textAlign = "left";
    }
  } else {
    ctx.fillStyle = accentColor;
    ctx.font = "600 10px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillText(title, x + 12, y + 18);
  }

  const validHands = hands.filter((h) => h.points.length >= 21);
  if (validHands.length > 0) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(x + 2, y + 28, width - 4, height - 30);
    ctx.clip();

    const multi = validHands.length > 1;
    validHands.forEach((hand, hIdx) => {
      const spreadShift = multi ? (hIdx === 0 ? -width * 0.17 : width * 0.17) : 0;
      const hx = cx + spreadShift;
      const hy = cy;
      const localScale = multi ? scale * 0.8 : scale;

      const proj = (lm: { x: number; y: number; z: number }) => ({
        px: hx + (lm[axisA] ?? 0) * localScale,
        py: hy + (lm[axisB] ?? 0) * localScale,
      });

      // Draw fading fingertip micro-motion trail
      if (hand.trail && hand.trail.length > 1) {
        const len = hand.trail.length;
        ctx.lineCap = "round";
        for (let i = 1; i < len; i++) {
          const prev = proj(hand.trail[i - 1]);
          const cur = proj(hand.trail[i]);
          const alpha = (i / len) * (isLight ? 0.5 : 0.65);
          ctx.strokeStyle = hand.color;
          ctx.globalAlpha = alpha;
          ctx.lineWidth = isLight ? 2.1 : 1.6;
          ctx.beginPath();
          ctx.moveTo(prev.px, prev.py);
          ctx.lineTo(cur.px, cur.py);
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
      }

      // Draw hand skeleton
      ctx.strokeStyle = hand.color;
      ctx.lineWidth = isLight ? 2.2 : 2;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.beginPath();
      for (const [a, b] of HAND_ORTHO_BONES) {
        const pa = proj(hand.points[a]);
        const pb = proj(hand.points[b]);
        ctx.moveTo(pa.px, pa.py);
        ctx.lineTo(pb.px, pb.py);
      }
      ctx.stroke();

      // Draw landmarks
      for (let i = 0; i < 21; i++) {
        const p = proj(hand.points[i]);
        const tip = i === 4 || i === 8 || i === 12 || i === 16 || i === 20;
        if (isLight && tip) {
          ctx.fillStyle = "#FFFFFF";
          ctx.strokeStyle = hand.color;
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          ctx.arc(p.px, p.py, 3.6, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        } else {
          ctx.fillStyle = tip ? "#ffffff" : hand.color;
          ctx.beginPath();
          ctx.arc(p.px, p.py, tip ? 3.2 : 2.1, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      if (hand.label) {
        const wrist = proj(hand.points[0]);
        ctx.fillStyle = isLight ? "#6E6E73" : hand.color;
        ctx.font = "600 10px -apple-system, BlinkMacSystemFont, system-ui, sans-serif";
        ctx.fillText(hand.label, wrist.px - 4, Math.min(y + height - 10, wrist.py + 16));
      }
    });

    ctx.restore();
  } else {
    ctx.fillStyle = isLight ? "rgba(110, 110, 115, 0.55)" : "rgba(148,163,184,0.5)";
    ctx.font = isLight
      ? "500 12px -apple-system, BlinkMacSystemFont, 'SF Pro Text', system-ui, sans-serif"
      : "11px ui-monospace, monospace";
    ctx.textAlign = "center";
    ctx.fillText(emptyLabel, cx, cy + 4);
    ctx.textAlign = "left";
  }

  ctx.restore();
}
