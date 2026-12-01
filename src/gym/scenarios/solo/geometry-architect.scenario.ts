import type { GymScenarioPlugin } from "../../../core/plugin-types";
import { drawHorizonOverlay, fillRoundRect, strokeRoundRect } from "../../helpers";

interface GeometryArchitectState {
  rollDeg: number;
  pitchDeg: number;
  vfovDeg: number;
  vpCount: number;
  rectCount: number;
  contourCount: number;
  axisCounts: { x: number; y: number; z: number };
  lastExportSeq: number;
  exportedLabel: string | null;
}

export const soloGeometryArchitectScenario: GymScenarioPlugin<GeometryArchitectState> = {
  id: "solo-geometry-architect",
  kind: "solo",
  dimensionId: "geometry:manhattan-vp",
  requestedSignals: ["contoursSvg", "rectangles"],
  title: "3-Axis Manhattan VP, Gravity Spirit Level & Vector SVG Contours",
  shortTitle: "Architect & SVG",
  tagline: "Color-code room edges into X/Y/Z Manhattan axes, triangulate vanishing points + vertical FOV, level camera roll & copy SVG contours",
  coachingText: "Point at room walls, monitors, or a whiteboard to see X/Y/Z Manhattan axes, vanishing points, detected rectangles & vector contours",
  categories: ["geometry"],
  defaultBackdrop: "ar-camera",
  recommendedClip: "room-geometry",
  badge: "SVG",
  hideGlobalReticle: true,
  stageTools: ["copy-export"],
  stageLayerOverrides: { lines: true, edges: false, horizon3d: true },
  createState: () => ({
    rollDeg: 0,
    pitchDeg: 0,
    vfovDeg: 58,
    vpCount: 0,
    rectCount: 0,
    contourCount: 0,
    axisCounts: { x: 0, y: 0, z: 0 },
    lastExportSeq: 0,
    exportedLabel: null,
  }),
  step: (state, frame, { exportTriggerSeq }) => {
    const cal = frame.calibration3d;
    state.rollDeg = cal?.rollDeg ?? 0;
    state.pitchDeg = cal?.pitchDeg ?? 0;
    state.vfovDeg = cal?.vfovDeg ?? 58;
    state.vpCount = cal?.vanishingPoints?.length ?? 0;
    state.rectCount = cal?.rectangles?.length ?? 0;
    state.contourCount = cal?.contours?.length ?? 0;

    let x = 0;
    let y = 0;
    let z = 0;
    for (const seg of frame.lines ?? []) {
      if (seg.axisGroup === "x") x++;
      else if (seg.axisGroup === "y") y++;
      else z++;
    }
    state.axisCounts = { x, y, z };

    if (exportTriggerSeq && exportTriggerSeq !== state.lastExportSeq) {
      state.lastExportSeq = exportTriggerSeq;
      const contours = cal?.contours ?? [];
      const paths = contours
        .map((c) => {
          const pts = c.points.map((p) => `${(p.x * 1000).toFixed(1)},${(p.y * 562.5).toFixed(1)}`).join(" L ");
          return `<path d="M ${pts} Z" fill="none" stroke="#38bdf8" stroke-width="2"/>`;
        })
        .join("\n");
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 562.5">\n${paths}\n</svg>`;
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(svg).catch(() => {});
      }
      state.exportedLabel = `Copied SVG (${contours.length} contours)`;
    }

    const levelOk = Math.abs(state.rollDeg) <= 1.5;
    return {
      statusLine: `Roll ${state.rollDeg.toFixed(1)}° ${levelOk ? "LEVEL ✓" : ""} · VFOV ${state.vfovDeg.toFixed(0)}° · ${state.vpCount} VPs · X/Y/Z ${x}/${y}/${z} · ${state.rectCount} rects · ${state.contourCount} contours`,
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: (ctx, state, frame, viewport) => {
    const { width: w, height: h } = viewport;
    const cal = frame.calibration3d;

    ctx.save();
    // 1. Color-coded Manhattan X (cyan) / Y (emerald) / Z (amber) segments with stroke width from LSD widthPx
    for (const seg of frame.lines ?? []) {
      const p1 = viewport.toPt(seg.x1, seg.y1);
      const p2 = viewport.toPt(seg.x2, seg.y2);
      ctx.strokeStyle =
        seg.axisGroup === "y"
          ? "#34d399"
          : seg.axisGroup === "x"
            ? "#38bdf8"
            : "#fbbf24";
      ctx.lineWidth = Math.max(1.4, Math.min(4.5, seg.widthPx ?? 2.0));
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();
    }

    // 2. Vector SVG Contours (magenta wireframe paths)
    for (const c of cal?.contours ?? []) {
      if (c.points.length < 3) continue;
      ctx.strokeStyle = "rgba(232, 121, 249, 0.72)";
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      c.points.forEach((pt, idx) => {
        const s = viewport.toPt(pt.x, pt.y);
        if (idx === 0) ctx.moveTo(s.x, s.y);
        else ctx.lineTo(s.x, s.y);
      });
      ctx.closePath();
      ctx.stroke();
    }

    // 3. Planar Rectangles (monitors / whiteboards / pages)
    for (const rect of cal?.rectangles ?? []) {
      if (rect.corners.length < 4) continue;
      ctx.strokeStyle = "#facc15";
      ctx.fillStyle = "rgba(250, 204, 21, 0.12)";
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      rect.corners.forEach((pt, idx) => {
        const s = viewport.toPt(pt.x, pt.y);
        if (idx === 0) ctx.moveTo(s.x, s.y);
        else ctx.lineTo(s.x, s.y);
      });
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }

    // 4. Manhattan Vanishing Points (clamped to stage border when offscreen)
    (cal?.vanishingPoints ?? []).forEach((vp, idx) => {
      const clampedX = Math.max(0.04, Math.min(0.96, vp.x));
      const clampedY = Math.max(0.06, Math.min(0.94, vp.y));
      const p = viewport.toPt(clampedX, clampedY);
      const col = idx === 0 ? "#fbbf24" : idx === 1 ? "#38bdf8" : "#34d399";
      ctx.strokeStyle = col;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 9, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = col;
      ctx.font = "700 9px ui-monospace, monospace";
      ctx.fillText(`VP${idx + 1}`, p.x + 12, p.y + 3);
    });

    // 5. Gravity Horizon + Spirit Bubble Level
    if (cal) {
      drawHorizonOverlay(ctx, w, h, cal.horizonYNorm, cal.rollDeg, cal.pitchDeg);
    }

    // 6. Spirit Level + Intrinsics HUD (bottom-left)
    const isLevel = Math.abs(state.rollDeg) <= 1.5;
    ctx.fillStyle = "rgba(8, 12, 20, 0.9)";
    ctx.strokeStyle = isLevel ? "#34d399" : "rgba(56, 189, 248, 0.35)";
    fillRoundRect(ctx, 16, h - 108, 286, 92, 12);
    strokeRoundRect(ctx, 16, h - 108, 286, 92, 12);
    ctx.fillStyle = isLevel ? "#6ee7b7" : "#7dd3fc";
    ctx.font = "700 10px ui-monospace, monospace";
    ctx.fillText(
      `SPIRIT LEVEL ${state.rollDeg >= 0 ? "+" : ""}${state.rollDeg.toFixed(1)}° · VFOV ${state.vfovDeg.toFixed(0)}°`,
      26,
      h - 86,
    );
    // Bubble bar
    const barX = 26;
    const barY = h - 74;
    const barW = 262;
    ctx.fillStyle = "rgba(255,255,255,0.08)";
    fillRoundRect(ctx, barX, barY, barW, 12, 6);
    const bubbleOffset = Math.max(-1, Math.min(1, state.rollDeg / 20)) * (barW * 0.44);
    ctx.fillStyle = isLevel ? "#34d399" : "#fbbf24";
    ctx.beginPath();
    ctx.arc(barX + barW * 0.5 + bubbleOffset, barY + 6, 5.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#cbd5e1";
    ctx.font = "600 9px ui-monospace, monospace";
    ctx.fillText(
      `AXES X:${state.axisCounts.x}  Y:${state.axisCounts.y}  Z:${state.axisCounts.z}  · RECTS ${state.rectCount} · CONTOURS ${state.contourCount}`,
      26,
      h - 44,
    );
    ctx.fillStyle = "#94a3b8";
    ctx.fillText(
      state.exportedLabel ?? "Click Copy / Export above to copy SVG vector contours",
      26,
      h - 26,
    );
    ctx.restore();
  },
};
