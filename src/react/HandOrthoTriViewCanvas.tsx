"use client";

import { useEffect, useRef, useState } from "react";
import type { SpatialStreamChannel } from "../channel";
import type { SpatialHand, SpatialLandmark } from "../protocol";
import { drawHandOrthoPanel, type HandOrthoRenderEntry } from "./overlays/hand-ortho-renderer";

const ANATOMICAL_PALM_METERS = 0.085; // Wrist (#0) -> Middle MCP (#9) ≈ 85 mm

export interface HandOrthoTriViewCanvasProps {
  channel: SpatialStreamChannel;
  /** Visual surface theme ("dark" for Studio, "light" for airy Apple-style apps) */
  theme?: "dark" | "light";
  /** Render both Left & Right hands simultaneously (default true) */
  showBothHands?: boolean;
  /** Draw fading index-fingertip motion trail in all 3 views (default true) */
  showTrails?: boolean;
  /**
   * Offset palm-centered MediaPipe worldLandmarks by calibrated camera-frame translational
   * displacement (meters around resting anchor) so real whole-hand shaking moves all 3 views!
   */
  showTranslationalOffset?: boolean;
  /** Optional visual amplification for translational displacement (default 1.8 for tremor legibility) */
  displacementGain?: number;
  /** Optional callback offered when a 2D-only model is active and user wants 3D metric landmarks */
  onSwitchTo3dModel?: () => void;
  className?: string;
}

interface HandAnchorState {
  anchorX: number;
  anchorY: number;
  anchorScale: number;
  trail: Array<{ x: number; y: number; z: number }>;
  lastSeenMs: number;
}

function buildMetricPointsWithOffset(
  hand: SpatialHand,
  anchor: HandAnchorState,
  showTranslationalOffset: boolean,
  displacementGain: number,
  nowMs: number,
): { points: SpatialLandmark[]; is2dFallback: boolean } {
  const wristOrPalm = hand.landmarks[9] ?? hand.palmCenter;
  const scaleNorm = Math.max(0.035, hand.scaleNorm || 0.14);

  if (nowMs - anchor.lastSeenMs > 900 || anchor.anchorScale <= 0) {
    anchor.anchorX = wristOrPalm.x;
    anchor.anchorY = wristOrPalm.y;
    anchor.anchorScale = scaleNorm;
    anchor.trail = [];
  } else {
    const alpha = 0.025;
    anchor.anchorX += (wristOrPalm.x - anchor.anchorX) * alpha;
    anchor.anchorY += (wristOrPalm.y - anchor.anchorY) * alpha;
    anchor.anchorScale += (scaleNorm - anchor.anchorScale) * alpha;
  }
  anchor.lastSeenMs = nowMs;

  let dxM = 0;
  let dyM = 0;
  let dzM = 0;
  if (showTranslationalOffset) {
    const metersPerNorm = ANATOMICAL_PALM_METERS / Math.max(0.035, anchor.anchorScale);
    dxM = Math.max(-0.06, Math.min(0.06, (wristOrPalm.x - anchor.anchorX) * metersPerNorm * displacementGain));
    dyM = Math.max(-0.06, Math.min(0.06, (wristOrPalm.y - anchor.anchorY) * metersPerNorm * displacementGain));
    const relScale = (scaleNorm - anchor.anchorScale) / Math.max(0.04, anchor.anchorScale);
    dzM = Math.max(-0.06, Math.min(0.06, -relScale * 0.42 * displacementGain));
  }

  const hasWorld3d = Boolean(hand.worldLandmarks && hand.worldLandmarks.length >= 21);
  if (hasWorld3d && hand.worldLandmarks) {
    const pts: SpatialLandmark[] = hand.worldLandmarks.slice(0, 21).map((lm) => ({
      x: lm.x + dxM,
      y: lm.y + dyM,
      z: lm.z + dzM,
      visibility: lm.visibility,
    }));
    const tip = pts[8];
    if (tip) {
      anchor.trail.push({ x: tip.x, y: tip.y, z: tip.z });
      if (anchor.trail.length > 48) anchor.trail.shift();
    }
    return { points: pts, is2dFallback: false };
  }

  const ref = hand.landmarks[9] ?? hand.landmarks[0] ?? hand.palmCenter;
  const metersPerNorm = ANATOMICAL_PALM_METERS / scaleNorm;
  const pts: SpatialLandmark[] = hand.landmarks.slice(0, 21).map((lm) => ({
    x: (lm.x - ref.x) * metersPerNorm + dxM,
    y: (lm.y - ref.y) * metersPerNorm + dyM,
    z: dzM,
    visibility: lm.visibility,
  }));
  const tip = pts[8];
  if (tip) {
    anchor.trail.push({ x: tip.x, y: tip.y, z: tip.z });
    if (anchor.trail.length > 48) anchor.trail.shift();
  }
  return { points: pts, is2dFallback: true };
}

/**
 * Zero-React-re-render 60 fps 3-View Orthographic Hand Stage:
 *   FRONT (X · Y)  |  SIDE (Z · Y)  |  TOP (X · Z)
 */
export function HandOrthoTriViewCanvas({
  channel,
  theme = "dark",
  showBothHands = true,
  showTrails = true,
  showTranslationalOffset = true,
  displacementGain = 1.8,
  onSwitchTo3dModel,
  className = "",
}: HandOrthoTriViewCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [is2dOnlyActive, setIs2dOnlyActive] = useState(false);

  const anchorsRef = useRef<Record<string, HandAnchorState>>({
    left: { anchorX: 0.5, anchorY: 0.5, anchorScale: 0, trail: [], lastSeenMs: 0 },
    right: { anchorX: 0.5, anchorY: 0.5, anchorScale: 0, trail: [], lastSeenMs: 0 },
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    let rafId = 0;
    let last2dReport = false;
    const isLight = theme === "light";

    const resize = () => {
      const rect = container.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.max(300, Math.round(rect.width));
      const h = Math.max(180, Math.round(rect.height));
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
    };
    resize();

    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
    ro?.observe(container);

    const draw = () => {
      rafId = requestAnimationFrame(draw);
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = canvas.width / dpr;
      const h = canvas.height / dpr;

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, w, h);

      const frame = channel.getLatestFrame();
      const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
      const hands = showBothHands ? frame.hands.slice(0, 2) : frame.hands.slice(0, 1);

      let any2dFallback = false;
      const builtHands: Array<{
        key: "left" | "right";
        points: SpatialLandmark[];
        trail: ReadonlyArray<{ x: number; y: number; z: number }>;
        label: string;
        is2dFallback: boolean;
      }> = [];

      hands.forEach((hand, idx) => {
        const key: "left" | "right" =
          hand.handedness === "Left"
            ? "left"
            : hand.handedness === "Right"
              ? "right"
              : idx === 0
                ? "left"
                : "right";
        const anchor = anchorsRef.current[key];
        const built = buildMetricPointsWithOffset(
          hand,
          anchor,
          showTranslationalOffset,
          displacementGain,
          nowMs,
        );
        if (built.is2dFallback) any2dFallback = true;
        builtHands.push({
          key,
          points: built.points,
          trail: showTrails ? anchor.trail : [],
          label: key === "left" ? "L" : "R",
          is2dFallback: built.is2dFallback,
        });
      });

      if (any2dFallback !== last2dReport) {
        last2dReport = any2dFallback;
        setIs2dOnlyActive(any2dFallback);
      }

      const pad = isLight ? 2 : 12;
      const gap = 14;
      const panelW = Math.max(96, (w - pad * 2 - gap * 2) / 3);
      const panelH = Math.max(140, h - pad * 2);

      const views: Array<{
        title: string;
        subtitle?: string;
        axisA: "x" | "y" | "z";
        axisB: "x" | "y" | "z";
        leftColor: string;
        rightColor: string;
      }> = isLight
        ? [
            { title: "Front", subtitle: "X · Y", axisA: "x", axisB: "y", leftColor: "#059669", rightColor: "#0071E3" },
            { title: "Side", subtitle: "Z · Y", axisA: "z", axisB: "y", leftColor: "#059669", rightColor: "#0071E3" },
            { title: "Top", subtitle: "X · Z", axisA: "x", axisB: "z", leftColor: "#059669", rightColor: "#0071E3" },
          ]
        : [
            { title: "FRONT (X · Y)", axisA: "x", axisB: "y", leftColor: "#34d399", rightColor: "#fbbf24" },
            { title: "SIDE (Z · Y)", axisA: "z", axisB: "y", leftColor: "#38bdf8", rightColor: "#f472b6" },
            { title: "TOP (X · Z)", axisA: "x", axisB: "z", leftColor: "#a78bfa", rightColor: "#fb923c" },
          ];

      views.forEach((v, idx) => {
        const entries: HandOrthoRenderEntry[] = builtHands.map((bh) => ({
          points: bh.points,
          trail: bh.trail,
          label: builtHands.length > 1 ? bh.label : undefined,
          color: bh.key === "left" ? v.leftColor : v.rightColor,
          is2dFallback: bh.is2dFallback,
        }));
        drawHandOrthoPanel(ctx, {
          x: pad + idx * (panelW + gap),
          y: pad,
          width: panelW,
          height: panelH,
          title: v.title,
          subtitle: v.subtitle,
          axisA: v.axisA,
          axisB: v.axisB,
          accentColor: v.leftColor,
          hands: entries,
          theme,
          emptyLabel: hands.length === 0 ? "Raise both hands" : "Waiting for 3D hands",
        });
      });

      ctx.restore();
    };

    rafId = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(rafId);
      ro?.disconnect();
    };
  }, [channel, theme, showBothHands, showTrails, showTranslationalOffset, displacementGain]);

  const isLight = theme === "light";

  return (
    <div
      ref={containerRef}
      data-testid="hand-ortho-triview"
      className={`relative h-full w-full overflow-hidden ${
        isLight
          ? "bg-transparent"
          : "rounded-2xl border border-white/[0.08] bg-[#060911]"
      } ${className}`}
    >
      <canvas ref={canvasRef} className="block h-full w-full" />

      {is2dOnlyActive && (
        <div
          className={`absolute right-3 bottom-3 flex items-center gap-2 rounded-full border px-3 py-1.5 text-[11.5px] shadow-sm backdrop-blur-md ${
            isLight
              ? "border-black/10 bg-white/92 text-[#1D1D1F]"
              : "border-amber-400/30 bg-[#0B0F19]/92 text-amber-100"
          }`}
        >
          <span>2D tracking active</span>
          {onSwitchTo3dModel && (
            <button
              type="button"
              onClick={onSwitchTo3dModel}
              className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium transition ${
                isLight
                  ? "bg-[#1D1D1F] text-white hover:bg-black"
                  : "bg-emerald-400 text-[#05080D] hover:bg-emerald-300"
              }`}
            >
              Switch to 3D
            </button>
          )}
        </div>
      )}
    </div>
  );
}
