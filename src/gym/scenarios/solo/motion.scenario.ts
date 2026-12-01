import type { GymScenarioPlugin } from "../../../core/plugin-types";
import { fillRoundRect, strokeRoundRect } from "../../helpers";

interface MotionParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  hue: string;
}

interface MotionSoloState {
  particles: MotionParticle[];
  flowMag: number;
  peakFlowMag: number;
  meanVx: number;
  meanVy: number;
  trailsCount: number;
}

export const soloMotionScenario: GymScenarioPlugin<MotionSoloState> = {
  id: "solo-motion",
  kind: "solo",
  title: "Optical Flow & Point Trail Field",
  shortTitle: "Motion & Flow",
  tagline: "Wave or pan across the view — flow velocity vectors push particles and track LK point trails",
  coachingText: "Sweep your hand or pan the camera — compare dense optical flow vectors & point trail continuity",
  categories: ["motion"],
  defaultBackdrop: "ar-camera",
  recommendedClip: "viewport-navigation",
  badge: "AR",
  stageLayerOverrides: { flow: true, points: true },
  createState: () => {
    const palette = ["#818cf8", "#38bdf8", "#34d399", "#c084fc"];
    return {
      particles: Array.from({ length: 64 }, (_, i) => ({
        x: ((i * 29 + 11) % 100) / 100,
        y: ((i * 47 + 19) % 100) / 100,
        vx: 0,
        vy: 0,
        hue: palette[i % palette.length],
      })),
      flowMag: 0,
      peakFlowMag: 0,
      meanVx: 0,
      meanVy: 0,
      trailsCount: 0,
    };
  },
  step: (state, frame, { dtSec }) => {
    const safeDt = Math.max(0.004, Math.min(0.06, dtSec));
    const flow = frame.motionFlow;
    if (flow) {
      state.meanVx = flow.meanVx;
      state.meanVy = flow.meanVy;
      state.flowMag = Number(Math.hypot(flow.meanVx, flow.meanVy).toFixed(3));
      state.peakFlowMag = Math.max(state.peakFlowMag, state.flowMag);
    } else {
      state.flowMag = Number((state.flowMag * 0.88).toFixed(3));
    }
    state.trailsCount = frame.trackedPoints.length;

    for (const p of state.particles) {
      if (flow) {
        p.vx = p.vx * 0.82 + flow.meanVx * 0.45;
        p.vy = p.vy * 0.82 + flow.meanVy * 0.45;
      }
      p.x = (p.x + p.vx * safeDt + 1) % 1;
      p.y = (p.y + p.vy * safeDt + 1) % 1;
      p.vx *= 0.93;
      p.vy *= 0.93;
    }

    return {
      statusLine: `Flow Mag ${state.flowMag} (Peak ${state.peakFlowMag.toFixed(3)}) · Tracked Point Trails: ${state.trailsCount}`,
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: (ctx, st, _frame, { width: w, height: h }) => {
    for (const p of st.particles) {
      ctx.fillStyle = p.hue;
      ctx.beginPath();
      ctx.arc(p.x * w, p.y * h, 3.2, 0, Math.PI * 2);
      ctx.fill();
    }

    // Center velocity compass vector
    const cx = w * 0.5;
    const cy = h * 0.5;
    const vxPx = st.meanVx * 260;
    const vyPx = st.meanVy * 260;
    ctx.save();
    ctx.strokeStyle = "rgba(129, 140, 248, 0.35)";
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(cx, cy, 44, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = "#818cf8";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + vxPx, cy + vyPx);
    ctx.stroke();
    ctx.restore();

    ctx.save();
    ctx.fillStyle = "rgba(8, 12, 20, 0.86)";
    ctx.strokeStyle = "rgba(129, 140, 248, 0.35)";
    ctx.lineWidth = 1;
    fillRoundRect(ctx, 16, h - 92, 256, 76, 12);
    strokeRoundRect(ctx, 16, h - 92, 256, 76, 12);
    ctx.fillStyle = "#a5b4fc";
    ctx.font = "600 10.5px ui-monospace, monospace";
    ctx.fillText(`OPTICAL FLOW MAG: ${st.flowMag}`, 28, h - 68);
    ctx.fillStyle = "#e2e8f0";
    ctx.font = "10px ui-monospace, monospace";
    ctx.fillText(`POINT TRAILS: ${st.trailsCount} · PEAK: ${st.peakFlowMag.toFixed(3)}`, 28, h - 46);
    ctx.restore();
  },
};
