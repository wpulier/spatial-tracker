import type { GymScenarioPlugin } from "../../../core/plugin-types";
import {
  createSunOrbState,
  stepSunOrb,
  type SunOrbState,
} from "../../../processors/scenarios-multimodal";
import { fillRoundRect } from "../../helpers";

export const stackSunOrbScenario: GymScenarioPlugin<SunOrbState> = {
  id: "stack-sun-orb",
  kind: "stacked",
  title: "Luminous Sun Orb AR (Hands + Depth)",
  shortTitle: "Sun Orb AR",
  tagline: "Hold a glowing sun in your real hand — closer = brighter corona, exposing Z-jitter & lag",
  coachingText: "Hold your hand in view and move closer or farther — watch the solar corona react to live depth",
  categories: ["hands", "depth"],
  defaultStackId: "depth-creative",
  defaultBackdrop: "ar-camera",
  recommendedClip: "viewport-navigation",
  relevantActions: ["aim"],
  badge: "AR",
  hideGlobalReticle: true,
  createState: () => createSunOrbState(),
  step: (state, frame) => {
    stepSunOrb(state, frame);
    return {
      statusLine: `Proximity ${Math.round(state.fusedDepth * 100)}% · Corona ${state.coronaRadiusPx}px · Z-Jitter RMS ${state.zJitterRms}`,
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: (ctx, st, _frame, viewport) => {
    const { height: h } = viewport;
    const pos = viewport.toPt(st.x, st.y);
    const sx = pos.x;
    const sy = pos.y;
    const r = st.coronaRadiusPx;

    const outer = ctx.createRadialGradient(sx, sy, r * 0.08, sx, sy, r * 2.15);
    outer.addColorStop(0, `rgba(255, 252, 226, ${0.78 + st.brightness * 0.22})`);
    outer.addColorStop(0.28, `rgba(251, 191, 36, ${0.46 + st.brightness * 0.46})`);
    outer.addColorStop(0.62, `rgba(249, 115, 22, ${0.18 + st.brightness * 0.36})`);
    outer.addColorStop(1, "rgba(234, 88, 12, 0)");
    ctx.fillStyle = outer;
    ctx.beginPath();
    ctx.arc(sx, sy, r * 2.15, 0, Math.PI * 2);
    ctx.fill();

    const core = ctx.createRadialGradient(sx - r * 0.14, sy - r * 0.14, 2, sx, sy, r * 0.54);
    core.addColorStop(0, "#ffffff");
    core.addColorStop(0.62, st.fusedDepth > 0.62 ? "#fef08a" : "#fb923c");
    core.addColorStop(1, "#ea580c");
    ctx.fillStyle = core;
    ctx.beginPath();
    ctx.arc(sx, sy, r * 0.54, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = "rgba(255,255,255,0.34)";
    ctx.lineWidth = 1.2;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.arc(sx, sy, r * 0.8, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    const sunLabel = st.tracked
      ? `PROXIMITY ${Math.round(st.fusedDepth * 100)}% · Z-JITTER ${st.zJitterRms}`
      : "RAISE HAND TO HOLD SUN ORB";
    ctx.font = "600 10.5px ui-monospace, monospace";
    const tw = ctx.measureText(sunLabel).width + 20;
    const py = Math.min(h - 32, sy + r * 0.85 + 16);
    ctx.fillStyle = "rgba(7, 10, 18, 0.82)";
    fillRoundRect(ctx, sx - tw * 0.5, py - 12, tw, 22, 11);
    ctx.fillStyle = "#fef9c3";
    ctx.textAlign = "center";
    ctx.fillText(sunLabel, sx, py + 3);
    ctx.textAlign = "left";
  },
};
