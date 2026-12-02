import type { GymScenarioPlugin } from "../../../core/plugin-types";
import { fillRoundRect, strokeRoundRect } from "../../helpers";

interface FluidParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
}

interface MotionPhysicsState {
  particles: FluidParticle[];
  divSmooth: number;
  curlSmooth: number;
  ttcSec: number | null;
  foe: { x: number; y: number } | null;
  loomAlert: boolean;
  loomCount: number;
  homography: { dx: number; dy: number; scale: number; rotDeg: number } | null;
  meanConfidence: number;
  pointCount: number;
  activityGrid: Float32Array;
}

function seedParticles(count: number): FluidParticle[] {
  const out: FluidParticle[] = [];
  for (let i = 0; i < count; i++) {
    out.push({
      x: ((i * 73) % 100) / 100,
      y: ((i * 41 + 17) % 100) / 100,
      vx: 0,
      vy: 0,
      life: 0.4 + ((i * 19) % 60) / 100,
    });
  }
  return out;
}

export const soloMotionPhysicsScenario: GymScenarioPlugin<MotionPhysicsState> = {
  id: "solo-motion-physics",
  kind: "solo",
  dimensionId: "motion:physics",
  requestedSignals: ["flowPhysics", "trajectories", "homography"],
  title: "Fluid Wind Tunnel, Optical Loom/TTC & Curl Vortex",
  shortTitle: "Flow Physics",
  tagline: "Advect 96 fluid particles through dense optical flow, detect looming approach (TTC brake), measure vortex spin (curl) & inspect camera ego-motion",
  coachingText: "Wave your hand in circles for Curl vortex spin, push palm toward camera for Loom/TTC brake, or pan camera for Homography",
  categories: ["motion"],
  defaultBackdrop: "ar-camera",
  recommendedClip: "viewport-navigation",
  badge: "PHYS",
  hideGlobalReticle: true,
  stageLayerOverrides: { flow: true, points: true },
  createState: () => ({
    particles: seedParticles(96),
    divSmooth: 0,
    curlSmooth: 0,
    ttcSec: null,
    foe: null,
    loomAlert: false,
    loomCount: 0,
    homography: null,
    meanConfidence: 0,
    pointCount: 0,
    activityGrid: new Float32Array(16 * 9),
  }),
  step: (state, frame, { dtSec }) => {
    const dt = Math.min(0.08, Math.max(0.008, dtSec));
    const mf = frame.motionFlow;
    const cols = mf?.gridCols ?? 16;
    const rows = mf?.gridRows ?? 9;
    const vecs = mf?.vectors ?? [];

    // Decay 10s motion activity heatmap
    const decay = Math.max(0, 1 - dt * 0.25);
    for (let i = 0; i < state.activityGrid.length; i++) {
      state.activityGrid[i] *= decay;
    }

    if (vecs.length >= cols * rows) {
      for (let i = 0; i < Math.min(state.activityGrid.length, vecs.length); i++) {
        const spd = Math.hypot(vecs[i].vx, vecs[i].vy);
        state.activityGrid[i] = Math.min(1, state.activityGrid[i] + spd * 4.5);
      }
    }

    // Advect fluid particles along live vector field
    for (let i = 0; i < state.particles.length; i++) {
      const p = state.particles[i];
      let fx = mf?.meanVx ?? 0;
      let fy = mf?.meanVy ?? 0;
      if (vecs.length >= cols * rows) {
        const c = Math.max(0, Math.min(cols - 1, Math.floor(p.x * cols)));
        const r = Math.max(0, Math.min(rows - 1, Math.floor(p.y * rows)));
        const v = vecs[r * cols + c];
        if (v) {
          fx = v.vx;
          fy = v.vy;
        }
      }
      p.vx = p.vx * 0.72 + fx * 18 * 0.28;
      p.vy = p.vy * 0.72 + fy * 18 * 0.28;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.life -= dt * 0.35;
      if (p.life <= 0 || p.x < 0 || p.x > 1 || p.y < 0 || p.y > 1) {
        p.x = ((i * 53 + Math.round(frame.frameSeq * 7)) % 100) / 100;
        p.y = ((i * 29 + Math.round(frame.frameSeq * 11)) % 100) / 100;
        p.vx = 0;
        p.vy = 0;
        p.life = 0.8 + ((i * 13) % 20) / 100;
      }
    }

    const rawDiv = mf?.divergence ?? 0;
    const rawCurl = mf?.curl ?? 0;
    state.divSmooth = state.divSmooth * 0.78 + rawDiv * 0.22;
    state.curlSmooth = state.curlSmooth * 0.78 + rawCurl * 0.22;
    state.ttcSec = mf?.ttcSec ?? null;
    state.foe = mf?.foe ?? null;
    state.homography = mf?.homographyDelta ?? null;

    const nowLoom = state.divSmooth > 0.032 || (state.ttcSec != null && state.ttcSec < 1.8);
    if (nowLoom && !state.loomAlert) state.loomCount += 1;
    state.loomAlert = nowLoom;

    const pts = frame.trackedPoints ?? [];
    state.pointCount = pts.length;
    state.meanConfidence =
      pts.length > 0
        ? pts.reduce((acc, pt) => acc + (pt.confidence ?? 0.5), 0) / pts.length
        : 0;

    return {
      statusLine: `Div ${state.divSmooth >= 0 ? "+" : ""}${state.divSmooth.toFixed(3)} · Curl ${state.curlSmooth >= 0 ? "+" : ""}${state.curlSmooth.toFixed(3)}${state.ttcSec != null ? ` · TTC ${state.ttcSec.toFixed(1)}s` : ""} · ${state.pointCount} LK pts (${Math.round(state.meanConfidence * 100)}% conf)`,
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: (ctx, state, frame, viewport) => {
    const { width: w, height: h } = viewport;

    // 1. Subtle 10s motion activity heatmap cells (cover-aligned with live camera)
    ctx.save();
    for (let r = 0; r < 9; r++) {
      for (let c = 0; c < 16; c++) {
        const heat = state.activityGrid[r * 16 + c];
        if (heat < 0.08) continue;
        const p0 = viewport.toPt(c / 16, r / 9);
        const p1 = viewport.toPt((c + 1) / 16, (r + 1) / 9);
        ctx.fillStyle = `rgba(56, 189, 248, ${Math.min(0.28, heat * 0.26).toFixed(3)})`;
        ctx.fillRect(p0.x, p0.y, p1.x - p0.x, p1.y - p0.y);
      }
    }

    // 2. Fluid particle streamlines
    for (const p of state.particles) {
      const head = viewport.toPt(p.x, p.y);
      const px = head.x;
      const py = head.y;
      const spd = Math.hypot(p.vx, p.vy);
      const alpha = Math.min(0.95, Math.max(0.22, p.life * (0.4 + spd * 1.4)));
      ctx.strokeStyle =
        spd > 0.35 ? `rgba(52, 211, 153, ${alpha.toFixed(2)})` : `rgba(125, 211, 252, ${alpha.toFixed(2)})`;
      ctx.lineWidth = Math.min(3.5, 1.3 + spd * 3);
      ctx.beginPath();
      ctx.moveTo(px - p.vx * 18, py - p.vy * 18);
      ctx.lineTo(px, py);
      ctx.stroke();
    }

    // 3. Focus of Expansion (FOE) reticle
    if (state.foe) {
      const fp = viewport.toPt(
        Math.max(0.05, Math.min(0.95, state.foe.x)),
        Math.max(0.05, Math.min(0.95, state.foe.y)),
      );
      ctx.strokeStyle = state.loomAlert ? "#f43f5e" : "#fbbf24";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(fp.x, fp.y, 16, 0, Math.PI * 2);
      ctx.moveTo(fp.x - 22, fp.y);
      ctx.lineTo(fp.x + 22, fp.y);
      ctx.moveTo(fp.x, fp.y - 22);
      ctx.lineTo(fp.x, fp.y + 22);
      ctx.stroke();
      ctx.fillStyle = state.loomAlert ? "#fda4af" : "#fde68a";
      ctx.font = "700 9px ui-monospace, monospace";
      ctx.fillText(state.ttcSec != null ? `FOE · TTC ${state.ttcSec.toFixed(1)}s` : "FOE", fp.x + 20, fp.y - 6);
    }

    // 4. Confidence-colored PyrLK trails
    for (const pt of frame.trackedPoints ?? []) {
      const conf = pt.confidence ?? 0.5;
      const col = conf >= 0.75 ? "#34d399" : conf >= 0.45 ? "#fbbf24" : "#f43f5e";
      if (pt.trail && pt.trail.length > 1) {
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        pt.trail.forEach((tp, idx) => {
          const s = viewport.toPt(tp.x, tp.y);
          if (idx === 0) ctx.moveTo(s.x, s.y);
          else ctx.lineTo(s.x, s.y);
        });
        ctx.stroke();
      }
      const p = viewport.toPt(pt.x, pt.y);
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 3, 0, Math.PI * 2);
      ctx.fill();
    }

    // 5. Parabolic throw trajectories (when emitted)
    for (const tr of frame.motionFlow?.trajectories ?? []) {
      if (tr.points.length < 2) continue;
      ctx.strokeStyle = "#f472b6";
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      tr.points.forEach((tp, idx) => {
        const s = viewport.toPt(tp.x, tp.y);
        if (idx === 0) ctx.moveTo(s.x, s.y);
        else ctx.lineTo(s.x, s.y);
      });
      ctx.stroke();
    }

    // 6. Telemetry Card (bottom-left)
    ctx.fillStyle = "rgba(8, 12, 20, 0.9)";
    ctx.strokeStyle = state.loomAlert ? "#f43f5e" : "rgba(56, 189, 248, 0.35)";
    fillRoundRect(ctx, 16, h - 114, 296, 98, 12);
    strokeRoundRect(ctx, 16, h - 114, 296, 98, 12);
    ctx.fillStyle = state.loomAlert ? "#fda4af" : "#7dd3fc";
    ctx.font = "700 10px ui-monospace, monospace";
    ctx.fillText(
      state.loomAlert ? `⚠ LOOM BRAKE ACTIVE (${state.loomCount}×)` : `FLOW PHYSICS · LOOM TRIGGERS: ${state.loomCount}`,
      26,
      h - 92,
    );
    ctx.fillStyle = "#e2e8f0";
    ctx.font = "600 9.5px ui-monospace, monospace";
    ctx.fillText(
      `DIVERGENCE ${state.divSmooth >= 0 ? "+" : ""}${state.divSmooth.toFixed(3)}   CURL ${state.curlSmooth >= 0 ? "+" : ""}${state.curlSmooth.toFixed(3)}`,
      26,
      h - 72,
    );
    ctx.fillStyle = "#94a3b8";
    const homoStr = state.homography
      ? `EGO Δ(${state.homography.dx.toFixed(2)}, ${state.homography.dy.toFixed(2)}) · ROT ${state.homography.rotDeg}° · ×${state.homography.scale}`
      : "HOMOGRAPHY: standby (pan camera on ANE)";
    ctx.fillText(homoStr, 26, h - 52);
    ctx.fillText(
      `LK TRAILS: ${state.pointCount} pts · MEAN CONF ${Math.round(state.meanConfidence * 100)}%`,
      26,
      h - 32,
    );
    ctx.restore();
  },
};
