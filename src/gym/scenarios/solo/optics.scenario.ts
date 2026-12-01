import type { GymScenarioPlugin } from "../../../core/plugin-types";
import { fillRoundRect, strokeRoundRect } from "../../helpers";

interface OpticsGymState {
  smoothLight: { x: number; y: number; z: number };
  smoothKelvin: number;
}

function kelvinToRgb(k: number): [number, number, number] {
  const clamped = Math.max(2500, Math.min(9000, k));
  const t = (clamped - 2500) / 6500;
  const r = Math.round(255 - Math.max(0, t - 0.5) * 90);
  const g = Math.round(200 + (1 - Math.abs(t - 0.5) * 2) * 52);
  const b = Math.round(145 + t * 110);
  return [r, g, b];
}

export const soloOpticsScenario: GymScenarioPlugin<OpticsGymState> = {
  id: "solo-optics",
  kind: "solo",
  title: "Real-Light AR Chrome Sphere & Lens Health",
  shortTitle: "Optics & Light",
  tagline: "Real-time spherical light vector, Kelvin warmth, attention saliency & lens smudge check",
  coachingText: "Turn toward a lamp or window — watch the floating chrome AR sphere match your room's exact light & color temp",
  categories: ["optics"],
  defaultBackdrop: "ar-camera",
  recommendedClip: "room-geometry",
  badge: "AR",
  stageLayerOverrides: { saliency: true },
  createState: () => ({
    smoothLight: { x: 0.25, y: 0.45, z: 0.85 },
    smoothKelvin: 5400,
  }),
  step: (state, frame) => {
    const op = frame.optics;
    if (op) {
      state.smoothLight.x = state.smoothLight.x * 0.82 + op.lightDir.x * 0.18;
      state.smoothLight.y = state.smoothLight.y * 0.82 + op.lightDir.y * 0.18;
      state.smoothLight.z = state.smoothLight.z * 0.82 + op.lightDir.z * 0.18;
      state.smoothKelvin = state.smoothKelvin * 0.85 + op.kelvin * 0.15;
    }
    return {
      statusLine: op
        ? `Light: ${Math.round(op.kelvin)}K · Focus ${Math.round(op.sharpness * 100)}% · Haze ${Math.round(op.smudgeScore * 100)}%${op.aestheticsScore != null ? ` · Aesthetics ${op.aestheticsScore.toFixed(2)}` : ""}${op.salientBoxes?.length ? ` · Salient: ${op.salientBoxes.length}` : ""}`
        : "Estimating room illumination, sharpness & saliency…",
    };
  },
  render: (ctx, state, frame, viewport) => {
    const { width: w, height: h } = viewport;
    const op = frame.optics;

    ctx.save();
    // Draw Real-Light Chrome Sphere top-right
    const radius = Math.min(54, Math.max(36, Math.min(w, h) * 0.11));
    const cx = w - radius - 28;
    const cy = radius + 28;
    const [kr, kg, kb] = kelvinToRgb(state.smoothKelvin);
    const hlX = cx + state.smoothLight.x * radius * 0.55;
    const hlY = cy - state.smoothLight.y * radius * 0.55;

    const grad = ctx.createRadialGradient(hlX, hlY, radius * 0.08, cx, cy, radius);
    grad.addColorStop(0, `rgb(${Math.min(255, kr + 35)}, ${Math.min(255, kg + 35)}, ${Math.min(255, kb + 35)})`);
    grad.addColorStop(0.45, `rgb(${Math.round(kr * 0.65)}, ${Math.round(kg * 0.65)}, ${Math.round(kb * 0.68)})`);
    grad.addColorStop(1, "rgb(15, 23, 42)");

    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,0.28)";
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Light direction arrow from sphere center
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(hlX, hlY);
    ctx.strokeStyle = "#fde68a";
    ctx.lineWidth = 2;
    ctx.stroke();

    // Bottom HUD
    ctx.fillStyle = "rgba(8, 12, 20, 0.88)";
    ctx.strokeStyle = "rgba(251, 191, 36, 0.35)";
    ctx.lineWidth = 1;
    fillRoundRect(ctx, 16, h - 94, 332, 78, 12);
    strokeRoundRect(ctx, 16, h - 94, 332, 78, 12);
    ctx.fillStyle = "#fde68a";
    ctx.font = "600 10.5px ui-monospace, monospace";
    ctx.fillText(
      `LIGHT: ${Math.round(state.smoothKelvin)}K · VEC (${state.smoothLight.x.toFixed(2)}, ${state.smoothLight.y.toFixed(2)})`,
      28,
      h - 72,
    );
    ctx.fillStyle = "#e2e8f0";
    ctx.font = "10px ui-monospace, monospace";
    const sharpPct = Math.round((op?.sharpness ?? 0) * 100);
    const smudgePct = Math.round((op?.smudgeScore ?? 0) * 100);
    ctx.fillText(
      `FOCUS: ${sharpPct}% · LENS HAZE: ${smudgePct}%${op?.aestheticsScore != null ? ` · SCORE: ${op.aestheticsScore.toFixed(2)}` : ""}`,
      28,
      h - 50,
    );
    ctx.fillStyle = smudgePct > 55 ? "#fda4af" : "#6ee7b7";
    ctx.fillText(
      smudgePct > 55
        ? "Lens looks hazy or out-of-focus — wipe lens"
        : "Optics clean — AR sphere shading locked to room",
      28,
      h - 30,
    );
    ctx.restore();
  },
};
