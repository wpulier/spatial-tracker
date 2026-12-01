import type { GymScenarioPlugin } from "../../../core/plugin-types";
import { decodeUint8Base64, sampleDepthGridAt } from "../../../protocol";
import { fillRoundRect, strokeRoundRect } from "../../helpers";

interface RelightArState {
  orbX: number;
  orbY: number;
  orbZNorm: number;
  occluded: boolean;
  kelvin: number;
  lightDir: { x: number; y: number; z: number };
  hasNormals: boolean;
  fgCoveragePct: number;
}

function kelvinRgb(k: number): [number, number, number] {
  const t = Math.max(2500, Math.min(9000, k));
  if (t < 4500) {
    const f = (t - 2500) / 2000;
    return [255, Math.round(170 + f * 65), Math.round(105 + f * 105)];
  }
  const f = (t - 4500) / 4500;
  return [Math.round(255 - f * 48), Math.round(238 - f * 10), 255];
}

export const stackRelightArScenario: GymScenarioPlugin<RelightArState> = {
  id: "stack-relight-ar",
  kind: "stacked",
  requestedSignals: ["depthNormals"],
  title: "Relit PBR AR Orb + Live Depth & Cutout Occlusion",
  shortTitle: "Relight AR",
  tagline: "Match a virtual chrome AR sphere to your room's exact light direction & Kelvin temperature while letting your real body/hand pass in front via depth + segmentation",
  coachingText: "Step in front of or behind the floating AR orb — Depth + Segmentation automatically occludes it behind you while Optics relights its specular highlight",
  categories: ["depth", "optics", "segmentation"],
  defaultStackId: "relight-ar",
  defaultBackdrop: "ar-camera",
  recommendedClip: "room-geometry",
  badge: "3-WAY",
  hideGlobalReticle: true,
  stageLayerOverrides: { depth: false, segmentation: true },
  createState: () => ({
    orbX: 0.5,
    orbY: 0.48,
    orbZNorm: 0.54,
    occluded: false,
    kelvin: 5400,
    lightDir: { x: 0.25, y: 0.35, z: 0.9 },
    hasNormals: false,
    fgCoveragePct: 0,
  }),
  step: (state, frame, { nowMs }) => {
    // Gentle figure-8 orbital hover
    const t = nowMs * 0.0007;
    state.orbX = 0.5 + Math.sin(t) * 0.16;
    state.orbY = 0.48 + Math.sin(t * 2) * 0.06;

    if (frame.optics) {
      state.kelvin = frame.optics.kelvin;
      state.lightDir = frame.optics.lightDir;
    }
    state.hasNormals = Boolean(frame.normals?.rgbBase64);
    state.fgCoveragePct = Math.round((frame.segmentation?.coverage ?? 0) * 100);

    const depthAtOrb = frame.depth ? (sampleDepthGridAt(frame.depth, state.orbX, state.orbY, 2) ?? 0) : 0;
    let maskAtOrb = 0;
    if (frame.segmentation?.gridBase64 && frame.segmentation.width > 1 && frame.segmentation.height > 1) {
      const bytes = decodeUint8Base64(frame.segmentation.gridBase64);
      const gx = Math.max(0, Math.min(frame.segmentation.width - 1, Math.floor(state.orbX * frame.segmentation.width)));
      const gy = Math.max(0, Math.min(frame.segmentation.height - 1, Math.floor(state.orbY * frame.segmentation.height)));
      maskAtOrb = (bytes[gy * frame.segmentation.width + gx] ?? 0) / 255;
    }

    // Occlude orb whenever real person foreground mask overlaps AND is closer than orb's virtual plane!
    state.occluded = maskAtOrb > 0.55 && (depthAtOrb > state.orbZNorm || !frame.depth);

    return {
      statusLine: `Orb ${state.occluded ? "OCCLUDED BEHIND YOU ✓" : "IN FRONT"} · Light ${Math.round(state.kelvin)}K (${state.lightDir.x.toFixed(1)}, ${state.lightDir.y.toFixed(1)}) · ${state.hasNormals ? "3D Normals ✓" : "Depth"} · Cutout ${state.fgCoveragePct}%`,
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: (ctx, state, _frame, viewport) => {
    const { height: h } = viewport;
    const p = viewport.toPt(state.orbX, state.orbY);
    const rad = 52;
    const [kr, kg, kb] = kelvinRgb(state.kelvin);

    ctx.save();
    ctx.globalAlpha = state.occluded ? 0.22 : 0.96;
    const hx = p.x + state.lightDir.x * rad * 0.55;
    const hy = p.y - state.lightDir.y * rad * 0.55;
    const grad = ctx.createRadialGradient(hx, hy, 4, p.x, p.y, rad);
    grad.addColorStop(0, `rgb(${kr},${kg},${kb})`);
    grad.addColorStop(0.42, `rgb(${Math.round(kr * 0.48)},${Math.round(kg * 0.54)},${Math.round(kb * 0.65)})`);
    grad.addColorStop(1, "rgb(10, 16, 28)");
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(p.x, p.y, rad, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = state.occluded ? "rgba(56, 189, 248, 0.5)" : `rgba(${kr},${kg},${kb},0.75)`;
    ctx.lineWidth = 2.2;
    ctx.setLineDash(state.occluded ? [5, 5] : []);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;

    ctx.fillStyle = state.occluded ? "#7dd3fc" : "#f8fafc";
    ctx.font = "700 9.5px ui-monospace, monospace";
    ctx.textAlign = "center";
    ctx.fillText(state.occluded ? "BEHIND PERSON (OCCLUDED)" : "RELIT AR ORB", p.x, p.y + rad + 18);
    ctx.textAlign = "left";

    // Bottom HUD
    ctx.fillStyle = "rgba(8, 12, 20, 0.9)";
    ctx.strokeStyle = `rgba(${kr},${kg},${kb},0.45)`;
    fillRoundRect(ctx, 16, h - 84, 326, 68, 12);
    strokeRoundRect(ctx, 16, h - 84, 326, 68, 12);
    ctx.fillStyle = "#fde68a";
    ctx.font = "700 10px ui-monospace, monospace";
    ctx.fillText(
      `RELIGHT AR · ${Math.round(state.kelvin)}K · LIGHT (${state.lightDir.x.toFixed(2)}, ${state.lightDir.y.toFixed(2)})`,
      26,
      h - 62,
    );
    ctx.fillStyle = "#cbd5e1";
    ctx.font = "600 9px ui-monospace, monospace";
    ctx.fillText(
      `OCCLUSION: ${state.occluded ? "ACTIVE ✓" : "CLEAR"} · NORMALS ${state.hasNormals ? "ON" : "STANDBY"} · MASK ${state.fgCoveragePct}%`,
      26,
      h - 38,
    );
    ctx.restore();
  },
};
