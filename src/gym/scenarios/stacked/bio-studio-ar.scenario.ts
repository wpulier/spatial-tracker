import type { GymScenarioPlugin } from "../../../core/plugin-types";
import { fillRoundRect, strokeRoundRect } from "../../helpers";

interface BioStudioArState {
  orbX: number;
  orbY: number;
  orbRadius: number;
  pulsePhase: number;
  lightX: number;
  lightY: number;
  kelvin: number;
}

export const stackBioStudioArScenario: GymScenarioPlugin<BioStudioArState> = {
  id: "stack-bio-studio-ar",
  kind: "stacked",
  title: "Real-Light AR Orb + Contactless Biometrics",
  shortTitle: "Bio Studio AR",
  tagline: "Hand depth controls orb size, spherical room optics shade its metallic reflection, and your heart rate pulses its halo",
  coachingText: "Move your open hand closer/farther while sitting in steady light — watch the orb match room light & pulse with your BPM",
  categories: ["hands", "depth", "optics", "biometrics", "face"],
  defaultStackId: "bio-studio-ar",
  defaultBackdrop: "ar-camera",
  recommendedClip: "viewport-navigation",
  relevantActions: ["aim", "zoom"],
  badge: "STACK",
  hideGlobalReticle: true,
  stageLayerOverrides: { hands: true, saliency: false },
  createState: () => ({
    orbX: 0.5,
    orbY: 0.48,
    orbRadius: 46,
    pulsePhase: 0,
    lightX: 0.25,
    lightY: 0.45,
    kelvin: 5400,
  }),
  step: (state, frame, { dtSec }) => {
    const hand = frame.hands[0];
    if (hand) {
      state.orbX = state.orbX * 0.72 + hand.palmCenter.x * 0.28;
      state.orbY = state.orbY * 0.72 + hand.palmCenter.y * 0.28;
    }
    const closeness = frame.depth?.subjectDepthNorm ?? (hand ? Math.min(1, hand.scaleNorm * 4) : 0.45);
    const targetR = 28 + closeness * 44;
    state.orbRadius = state.orbRadius * 0.8 + targetR * 0.2;

    if (frame.optics) {
      state.lightX = state.lightX * 0.85 + frame.optics.lightDir.x * 0.15;
      state.lightY = state.lightY * 0.85 + frame.optics.lightDir.y * 0.15;
      state.kelvin = state.kelvin * 0.85 + frame.optics.kelvin * 0.15;
    }

    const hz = frame.biometrics?.bpm ? frame.biometrics.bpm / 60 : 1.1;
    state.pulsePhase = (state.pulsePhase + dtSec * hz * Math.PI * 2) % (Math.PI * 2);

    return {
      statusLine: `Orb Depth ${Math.round(closeness * 100)}% · Light ${Math.round(state.kelvin)}K · Pulse ${frame.biometrics?.bpm ? `${Math.round(frame.biometrics.bpm)} BPM` : "Calibrating…"}`,
    };
  },
  render: (ctx, state, frame, viewport) => {
    const { height: h, toPt } = viewport;
    const pt = toPt(state.orbX, state.orbY);
    const beat = 0.5 + 0.5 * Math.sin(state.pulsePhase);
    const r = state.orbRadius + beat * 4;

    ctx.save();
    // Biometric outer halo
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, r + 12 + beat * 8, 0, Math.PI * 2);
    ctx.strokeStyle = frame.biometrics?.ready
      ? `rgba(248, 113, 113, ${0.25 + beat * 0.45})`
      : `rgba(56, 189, 248, ${0.2 + beat * 0.3})`;
    ctx.lineWidth = 2.5;
    ctx.stroke();

    // Real-light shaded metallic AR orb
    const hlX = pt.x + state.lightX * r * 0.55;
    const hlY = pt.y - state.lightY * r * 0.55;
    const warm = Math.max(0, Math.min(1, (state.kelvin - 2500) / 6500));
    const cr = Math.round(255 - Math.max(0, warm - 0.5) * 80);
    const cg = Math.round(215 + (1 - Math.abs(warm - 0.5) * 2) * 35);
    const cb = Math.round(160 + warm * 95);

    const grad = ctx.createRadialGradient(hlX, hlY, r * 0.08, pt.x, pt.y, r);
    grad.addColorStop(0, `rgb(${cr}, ${cg}, ${cb})`);
    grad.addColorStop(0.55, `rgb(${Math.round(cr * 0.5)}, ${Math.round(cg * 0.52)}, ${Math.round(cb * 0.62)})`);
    grad.addColorStop(1, "rgb(15, 23, 42)");

    ctx.beginPath();
    ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,0.35)";
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // HUD
    ctx.fillStyle = "rgba(8, 12, 20, 0.88)";
    ctx.strokeStyle = "rgba(248, 113, 113, 0.35)";
    ctx.lineWidth = 1;
    fillRoundRect(ctx, 16, h - 84, 336, 68, 12);
    strokeRoundRect(ctx, 16, h - 84, 336, 68, 12);
    ctx.fillStyle = "#fca5a5";
    ctx.font = "600 10.5px ui-monospace, monospace";
    ctx.fillText(
      `BIO STUDIO AR · ♥ ${frame.biometrics?.bpm ? `${Math.round(frame.biometrics.bpm)} BPM` : "CAL…"} · ${Math.round(state.kelvin)}K`,
      28,
      h - 62,
    );
    ctx.fillStyle = "#94a3b8";
    ctx.font = "10px ui-monospace, monospace";
    ctx.fillText(
      `HANDS: ${frame.hands.length} · DEPTH: ${frame.depth ? Math.round(frame.depth.subjectDepthNorm * 100) + "%" : "—"} · LIGHT (${state.lightX.toFixed(1)}, ${state.lightY.toFixed(1)})`,
      28,
      h - 40,
    );
    ctx.restore();
  },
};
