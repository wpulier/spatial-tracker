import type { GymScenarioPlugin } from "../../../core/plugin-types";
import { fillRoundRect, strokeRoundRect } from "../../helpers";

interface OpticsStudioState {
  lightDir: { x: number; y: number; z: number };
  kelvin: number;
  sharpness: number;
  smudgeScore: number;
  aestheticsScore: number | null;
  flickerHz: number | null;
  attentionCount: number;
  objectnessCount: number;
}

function kelvinToRgb(k: number): [number, number, number] {
  const t = Math.max(2500, Math.min(9000, k));
  if (t < 4500) {
    const f = (t - 2500) / 2000;
    return [255, Math.round(170 + f * 65), Math.round(105 + f * 105)];
  }
  const f = (t - 4500) / 4500;
  return [Math.round(255 - f * 48), Math.round(238 - f * 10), 255];
}

export const soloOpticsStudioScenario: GymScenarioPlugin<OpticsStudioState> = {
  id: "solo-optics-studio",
  kind: "solo",
  dimensionId: "optics:saliency-studio",
  requestedSignals: ["objectnessSaliency"],
  title: "Chrome/Matte/Glass Relit Spheres, Dual Saliency & Aesthetics Coach",
  shortTitle: "Saliency & Flicker",
  tagline: "Relight Chrome/Matte/Glass PBR preview spheres from live room lightDir + Kelvin, compare Attention vs Objectness saliency boxes & monitor smudge/flicker",
  coachingText: "Move a desk lamp or turn toward a window to watch the Chrome/Matte/Glass spheres match room lighting, while Attention vs Objectness boxes lock subjects",
  categories: ["optics"],
  defaultBackdrop: "ar-camera",
  recommendedClip: "workspace-objects-tags",
  badge: "DUAL MAP",
  hideGlobalReticle: true,
  stageLayerOverrides: { saliency: true },
  createState: () => ({
    lightDir: { x: 0, y: 0.35, z: 0.93 },
    kelvin: 5500,
    sharpness: 0.8,
    smudgeScore: 0,
    aestheticsScore: null,
    flickerHz: null,
    attentionCount: 0,
    objectnessCount: 0,
  }),
  step: (state, frame) => {
    const op = frame.optics;
    if (op) {
      state.lightDir = op.lightDir;
      state.kelvin = op.kelvin;
      state.sharpness = op.sharpness;
      state.smudgeScore = op.smudgeScore;
      state.aestheticsScore = op.aestheticsScore;
      state.flickerHz = op.flickerHz ?? null;
      state.attentionCount = op.salientBoxes?.length ?? 0;
      state.objectnessCount = op.objectnessBoxes?.length ?? 0;
    }

    return {
      statusLine: `${Math.round(state.kelvin)}K · Focus ${Math.round(state.sharpness * 100)}% · Smudge ${Math.round(state.smudgeScore * 100)}% · Attention ${state.attentionCount} vs Objectness ${state.objectnessCount}${state.aestheticsScore != null ? ` · Aesthetics ${state.aestheticsScore.toFixed(2)}` : ""}${state.flickerHz ? ` · ${state.flickerHz}Hz AC` : ""}`,
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: (ctx, state, frame, viewport) => {
    const { width: w, height: h } = viewport;
    const op = frame.optics;

    ctx.save();
    // 1. Attention Saliency Boxes (Cyan solid) vs Objectness Saliency Boxes (Amber dashed)
    for (const box of op?.salientBoxes ?? []) {
      const tl = viewport.toPt(box.x, box.y);
      const br = viewport.toPt(box.x + box.w, box.y + box.h);
      ctx.strokeStyle = "#22d3ee";
      ctx.lineWidth = 2.2;
      strokeRoundRect(ctx, tl.x, tl.y, Math.max(16, br.x - tl.x), Math.max(16, br.y - tl.y), 8);
      ctx.fillStyle = "#22d3ee";
      ctx.font = "700 8.5px ui-monospace, monospace";
      ctx.fillText("ATTENTION", tl.x + 6, Math.max(14, tl.y - 4));
    }
    for (const box of op?.objectnessBoxes ?? []) {
      const tl = viewport.toPt(box.x, box.y);
      const br = viewport.toPt(box.x + box.w, box.y + box.h);
      ctx.strokeStyle = "#fbbf24";
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      strokeRoundRect(ctx, tl.x, tl.y, Math.max(16, br.x - tl.x), Math.max(16, br.y - tl.y), 8);
      ctx.setLineDash([]);
      ctx.fillStyle = "#fde047";
      ctx.font = "700 8.5px ui-monospace, monospace";
      ctx.fillText("OBJECTNESS", tl.x + 6, br.y + 12);
    }

    // 2. Top-Right PBR Material Comparison Strip (Chrome · Matte · Glass lit by real room lightDir + Kelvin!)
    const [kr, kg, kb] = kelvinToRgb(state.kelvin);
    const lx = state.lightDir.x;
    const ly = -state.lightDir.y;
    const stripW = 224;
    const stripH = 104;
    const sx = w - stripW - 16;
    const sy = 48;
    ctx.fillStyle = "rgba(8, 12, 20, 0.9)";
    ctx.strokeStyle = `rgba(${kr},${kg},${kb},0.45)`;
    fillRoundRect(ctx, sx, sy, stripW, stripH, 12);
    strokeRoundRect(ctx, sx, sy, stripW, stripH, 12);

    const spheres: Array<{ label: string; cx: number; spec: number; alpha: number }> = [
      { label: "CHROME", cx: sx + 42, spec: 0.95, alpha: 1 },
      { label: "MATTE", cx: sx + 112, spec: 0.25, alpha: 1 },
      { label: "GLASS", cx: sx + 182, spec: 0.85, alpha: 0.45 },
    ];
    for (const sp of spheres) {
      const cy = sy + 46;
      const rad = 24;
      const hx = sp.cx + lx * rad * 0.55;
      const hy = cy + ly * rad * 0.55;
      const g = ctx.createRadialGradient(hx, hy, 2, sp.cx, cy, rad);
      g.addColorStop(0, `rgba(${kr},${kg},${kb},${sp.spec})`);
      g.addColorStop(0.5, `rgba(${Math.round(kr * 0.45)},${Math.round(kg * 0.48)},${Math.round(kb * 0.55)},${sp.alpha})`);
      g.addColorStop(1, `rgba(12,18,30,${sp.alpha})`);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(sp.cx, cy, rad, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "rgba(255,255,255,0.22)";
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = "#cbd5e1";
      ctx.font = "700 8.5px ui-monospace, monospace";
      ctx.textAlign = "center";
      ctx.fillText(sp.label, sp.cx, sy + 88);
    }
    ctx.textAlign = "left";

    // 3. Bottom-Left Lens Health & Framing Aesthetics Card
    ctx.fillStyle = "rgba(8, 12, 20, 0.9)";
    ctx.strokeStyle = state.smudgeScore > 0.4 ? "#f43f5e" : "rgba(56, 189, 248, 0.35)";
    fillRoundRect(ctx, 16, h - 98, 296, 82, 12);
    strokeRoundRect(ctx, 16, h - 98, 296, 82, 12);
    ctx.fillStyle = "#7dd3fc";
    ctx.font = "700 10px ui-monospace, monospace";
    ctx.fillText(
      `OPTICS STUDIO · ${Math.round(state.kelvin)}K · FOCUS ${Math.round(state.sharpness * 100)}%`,
      26,
      h - 76,
    );
    ctx.fillStyle = state.smudgeScore > 0.4 ? "#fda4af" : "#6ee7b7";
    ctx.font = "600 9.5px ui-monospace, monospace";
    ctx.fillText(
      `LENS SMUDGE: ${Math.round(state.smudgeScore * 100)}% ${state.smudgeScore > 0.4 ? "(WIPE LENS)" : "(CLEAN ✓)"} · ${state.flickerHz ? `${state.flickerHz}Hz` : "NO FLICKER"}`,
      26,
      h - 56,
    );
    ctx.fillStyle = "#cbd5e1";
    ctx.fillText(
      `AESTHETICS: ${state.aestheticsScore != null ? state.aestheticsScore.toFixed(2) : "switch to Apple Aesthetics"} · ATTN ${state.attentionCount} / OBJ ${state.objectnessCount}`,
      26,
      h - 34,
    );
    ctx.restore();
  },
};
