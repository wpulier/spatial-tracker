import type { GymScenarioPlugin } from "../../../core/plugin-types";
import { drawSubjectBoxes, fillRoundRect, strokeRoundRect } from "../../helpers";

interface SubjectsRadarState {
  subjectCount: number;
  maxDwellSec: number;
  speakingId: string | null;
  reIdMatches: number;
  trails: Map<string, Array<{ x: number; z: number }>>;
}

export const soloSubjectsRadarScenario: GymScenarioPlugin<SubjectsRadarState> = {
  id: "solo-subjects-radar",
  kind: "solo",
  dimensionId: "subjects:room-radar",
  title: "Top-Down Room Radar, Velocity Vectors, Dwell & Re-ID Gallery",
  shortTitle: "Room Radar",
  tagline: "Plot every person on a bird's-eye room floorplan with live velocity vectors (vx, vy), continuous dwell timers, speaker halo & Re-ID cosine similarity",
  coachingText: "Walk across the room or have a second person enter to inspect bird's-eye trajectories, velocity arrows, dwell timers & Re-ID score",
  categories: ["subjects"],
  defaultBackdrop: "ar-camera",
  recommendedClip: "multi-person-crossing",
  badge: "RADAR",
  hideGlobalReticle: true,
  stageTools: ["operator-pin"],
  stageLayerOverrides: { subjects: true },
  createState: () => ({
    subjectCount: 0,
    maxDwellSec: 0,
    speakingId: null,
    reIdMatches: 0,
    trails: new Map(),
  }),
  step: (state, frame) => {
    const subs = frame.subjects ?? [];
    state.subjectCount = subs.length;
    state.maxDwellSec = subs.reduce((m, s) => Math.max(m, s.dwellSec ?? 0), 0);
    state.speakingId = subs.find((s) => s.speaking?.active)?.trackId ?? null;
    state.reIdMatches = subs.filter((s) => (s.reIdSimilarity ?? 0) >= 0.62).length;

    for (const s of subs) {
      const cx = s.bbox.x + s.bbox.w * 0.5;
      const zEst = s.worldPositionM?.z ?? Math.max(0.6, Math.min(4.2, 1.35 / Math.max(0.18, s.bbox.h)));
      const arr = state.trails.get(s.trackId) ?? [];
      arr.push({ x: cx, z: zEst });
      if (arr.length > 40) arr.shift();
      state.trails.set(s.trackId, arr);
    }

    return {
      statusLine: `${state.subjectCount} tracked · Max dwell ${state.maxDwellSec.toFixed(1)}s · Re-ID locked ${state.reIdMatches}${state.speakingId ? ` · Speaking ${state.speakingId}` : ""}`,
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: (ctx, state, frame, viewport) => {
    const { width: w } = viewport;
    const subs = frame.subjects ?? [];

    drawSubjectBoxes(ctx, frame, viewport);

    ctx.save();
    // 1. Velocity arrows + Dwell / Re-ID telemetry badges directly on each person
    for (const s of subs) {
      const c = viewport.toPt(s.bbox.x + s.bbox.w * 0.5, s.bbox.y + s.bbox.h * 0.5);
      const vx = s.velocity?.x ?? 0;
      const vy = s.velocity?.y ?? 0;
      const spd = Math.hypot(vx, vy);
      if (spd > 0.03) {
        ctx.strokeStyle = s.accentColor || "#38bdf8";
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.moveTo(c.x, c.y);
        ctx.lineTo(c.x + vx * 90, c.y + vy * 90);
        ctx.stroke();
      }
      const meta = `${(s.dwellSec ?? 0).toFixed(1)}s${s.reIdSimilarity != null ? ` · ReID ${Math.round(s.reIdSimilarity * 100)}%` : ""}${s.speaking?.active ? " · 🎙" : ""}`;
      ctx.font = "600 9.5px ui-monospace, monospace";
      const mw = ctx.measureText(meta).width + 12;
      ctx.fillStyle = "rgba(8, 12, 20, 0.86)";
      fillRoundRect(ctx, c.x - mw * 0.5, c.y + 8, mw, 18, 6);
      ctx.fillStyle = "#e2e8f0";
      ctx.textAlign = "center";
      ctx.fillText(meta, c.x, c.y + 20);
      ctx.textAlign = "left";
    }

    // 2. Top-Right Bird's-Eye Room Radar (4.5m depth cone)
    const rw = 210;
    const rh = 160;
    const rx = w - rw - 16;
    const ry = 48;
    ctx.fillStyle = "rgba(8, 12, 20, 0.92)";
    ctx.strokeStyle = "rgba(52, 211, 153, 0.45)";
    fillRoundRect(ctx, rx, ry, rw, rh, 12);
    strokeRoundRect(ctx, rx, ry, rw, rh, 12);

    // Camera cone & range arcs
    const camX = rx + rw * 0.5;
    const camY = ry + rh - 18;
    ctx.strokeStyle = "rgba(52, 211, 153, 0.18)";
    ctx.lineWidth = 1;
    for (const rFrac of [0.3, 0.6, 0.9]) {
      ctx.beginPath();
      ctx.arc(camX, camY, rFrac * (rh - 32), Math.PI * 1.18, Math.PI * 1.82);
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.moveTo(camX, camY);
    ctx.lineTo(rx + 18, ry + 26);
    ctx.moveTo(camX, camY);
    ctx.lineTo(rx + rw - 18, ry + 26);
    ctx.stroke();

    // Plot each person's trail + live dot
    for (const s of subs) {
      const trail = state.trails.get(s.trackId) ?? [];
      const col = s.isPrimaryOperator ? "#34d399" : s.accentColor || "#38bdf8";
      if (trail.length > 1) {
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        trail.forEach((pt, idx) => {
          const px = rx + 20 + pt.x * (rw - 40);
          const py = camY - Math.min(1, pt.z / 4.5) * (rh - 38);
          if (idx === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        });
        ctx.stroke();
      }
      const last = trail[trail.length - 1];
      if (last) {
        const px = rx + 20 + last.x * (rw - 40);
        const py = camY - Math.min(1, last.z / 4.5) * (rh - 38);
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.arc(px, py, s.isPrimaryOperator ? 6 : 4.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#f8fafc";
        ctx.font = "700 8.5px ui-monospace, monospace";
        ctx.fillText(s.trackId, px + 8, py + 3);
      }
    }
    ctx.fillStyle = "#6ee7b7";
    ctx.font = "700 9px ui-monospace, monospace";
    ctx.fillText(`ROOM RADAR (${state.subjectCount} ACTIVE · 4.5m)`, rx + 10, ry + 16);
    ctx.restore();
  },
};
