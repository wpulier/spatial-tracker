import type { GymScenarioPlugin } from "../../../core/plugin-types";
import { fillRoundRect, strokeRoundRect } from "../../helpers";

interface FaceHead3dState {
  yawDeg: number;
  pitchDeg: number;
  rollDeg: number;
  distanceCm: number | null;
  captureQuality: number | null;
  estimatedAge: number | null;
  estimatedGender: string | null;
  embeddingNorm: number | null;
  landmarkCount: number;
  wireframeOn: boolean;
}

export const soloFaceHead3dScenario: GymScenarioPlugin<FaceHead3dState> = {
  id: "solo-face-head3d",
  kind: "solo",
  dimensionId: "face:head-6dof",
  requestedSignals: ["faceMesh478"],
  title: "Head 6DoF Window, Metric Iris Distance & 478-pt Mesh",
  shortTitle: "Head 6DoF & Mesh",
  tagline: "Move your head left, right, or closer to peek inside an off-axis 3D window + inspect 478-pt geometry & bio metadata",
  coachingText: "Move your head side-to-side or lean closer to shift the 3D off-axis portal — toggle 478 Wire above for dense mesh",
  categories: ["face"],
  defaultBackdrop: "canvas-pip",
  recommendedClip: "wide-angle-face-gaze",
  stageTools: ["center-head", "wireframe-toggle"],
  stageLayerOverrides: { face: true },
  hideGlobalReticle: true,
  createState: () => ({
    yawDeg: 0,
    pitchDeg: 0,
    rollDeg: 0,
    distanceCm: null,
    captureQuality: null,
    estimatedAge: null,
    estimatedGender: null,
    embeddingNorm: null,
    landmarkCount: 0,
    wireframeOn: false,
  }),
  step: (state, frame, { wireframeEnabled }) => {
    state.wireframeOn = Boolean(wireframeEnabled);
    const face = frame.face ?? frame.faces?.[0] ?? null;
    if (face) {
      state.yawDeg = Number(face.yawDeg.toFixed(1));
      state.pitchDeg = Number(face.pitchDeg.toFixed(1));
      state.rollDeg = Number(face.rollDeg.toFixed(1));
      state.distanceCm = face.metricDistanceCm ?? null;
      state.captureQuality = face.captureQuality ?? null;
      state.estimatedAge = face.age ?? null;
      state.estimatedGender = face.gender ?? null;
      state.embeddingNorm = face.embeddingNorm ?? null;
      state.landmarkCount = face.landmarks?.length ?? 0;
    } else {
      state.landmarkCount = 0;
    }
    return {
      statusLine: `6DoF (${state.yawDeg}°, ${state.pitchDeg}°, ${state.rollDeg}°) · Dist ${state.distanceCm != null ? `${state.distanceCm} cm` : "—"} · ${state.landmarkCount} landmarks`,
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: (ctx, state, frame, { width: w, height: h }) => {
    const face = frame.face ?? frame.faces?.[0] ?? null;
    const headX = face ? (face.center.x - 0.5) * 2 : 0;
    const headY = face ? (face.center.y - 0.5) * 2 : 0;
    const distScale = state.distanceCm ? Math.max(0.65, Math.min(1.5, 65 / state.distanceCm)) : 1;

    // 1. Off-axis 3D Parallax Virtual Window (receding depth planes)
    ctx.save();
    const layers = 7;
    for (let i = 0; i < layers; i++) {
      const t = i / (layers - 1);
      const shrink = 1 - t * 0.68;
      const rw = w * 0.72 * shrink * (0.94 + distScale * 0.06);
      const rh = h * 0.7 * shrink * (0.94 + distScale * 0.06);
      const shiftX = -headX * t * w * 0.16 - (state.yawDeg / 45) * t * 38;
      const shiftY = -headY * t * h * 0.14 + (state.pitchDeg / 45) * t * 28;
      const rx = w * 0.5 - rw * 0.5 + shiftX;
      const ry = h * 0.48 - rh * 0.5 + shiftY;
      ctx.strokeStyle = `rgba(56, 189, 248, ${(0.08 + (1 - t) * 0.28).toFixed(2)})`;
      ctx.lineWidth = i === 0 ? 2 : 1.1;
      strokeRoundRect(ctx, rx, ry, rw, rh, 10);
    }

    // Floating parallax target spheres inside the portal
    const spheres = [
      { bx: -0.22, by: -0.1, depth: 0.25, color: "#34d399", r: 18 },
      { bx: 0.22, by: 0.08, depth: 0.55, color: "#38bdf8", r: 14 },
      { bx: 0.0, by: -0.02, depth: 0.82, color: "#f59e0b", r: 11 },
    ];
    for (const sp of spheres) {
      const px = w * (0.5 + sp.bx) - headX * sp.depth * w * 0.2;
      const py = h * (0.48 + sp.by) - headY * sp.depth * h * 0.16;
      const rad = sp.r * distScale;
      ctx.fillStyle = `${sp.color}33`;
      ctx.strokeStyle = sp.color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(px, py, rad, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();

    // 2. Dense 478-pt (or 76/106-pt) Relit Face Point Cloud Preview when landmarks are live
    if (face?.landmarks && face.landmarks.length > 10) {
      ctx.save();
      const boxSize = Math.min(200, h * 0.42);
      const bx = w - boxSize - 16;
      const by = 48;
      ctx.fillStyle = "rgba(8, 12, 22, 0.86)";
      ctx.strokeStyle = state.wireframeOn ? "rgba(56, 189, 248, 0.55)" : "rgba(255,255,255,0.12)";
      fillRoundRect(ctx, bx, by, boxSize, boxSize, 12);
      strokeRoundRect(ctx, bx, by, boxSize, boxSize, 12);

      let minX = 1, maxX = 0, minY = 1, maxY = 0;
      for (const p of face.landmarks) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
      const span = Math.max(0.08, maxX - minX, maxY - minY);
      const cx = (minX + maxX) * 0.5;
      const cy = (minY + maxY) * 0.5;
      const pad = 22;
      const drawW = boxSize - pad * 2;
      const r = face.landmarks.length > 100 ? 1.25 : 2.1;

      for (let i = 0; i < face.landmarks.length; i++) {
        const p = face.landmarks[i];
        const px = bx + boxSize * 0.5 + ((p.x - cx) / span) * drawW;
        const py = by + boxSize * 0.5 + ((p.y - cy) / span) * drawW;
        // Relit pseudo-shading using landmark z depth
        const shade = Math.max(0.35, Math.min(1, 0.72 - (p.z ?? 0) * 4));
        ctx.fillStyle = `rgba(56, 189, 248, ${shade.toFixed(2)})`;
        ctx.beginPath();
        ctx.arc(px, py, r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = "#7dd3fc";
      ctx.font = "600 9px ui-monospace, monospace";
      ctx.fillText(`${face.landmarks.length} PTS · RELIT MESH`, bx + 10, by + boxSize - 8);
      ctx.restore();
    }

    // 3. Bottom-left 6DoF + Metric Distance + Bio/Quality Card
    ctx.save();
    ctx.fillStyle = "rgba(8, 12, 20, 0.88)";
    ctx.strokeStyle = "rgba(56, 189, 248, 0.3)";
    fillRoundRect(ctx, 16, h - 108, 280, 92, 12);
    strokeRoundRect(ctx, 16, h - 108, 280, 92, 12);

    ctx.fillStyle = "#38bdf8";
    ctx.font = "600 10px ui-monospace, monospace";
    ctx.fillText(
      `HEAD 6DoF · YAW ${state.yawDeg}° · PITCH ${state.pitchDeg}° · ROLL ${state.rollDeg}°`,
      26,
      h - 86,
    );
    ctx.fillStyle = "#6ee7b7";
    ctx.font = "700 13px ui-monospace, monospace";
    ctx.fillText(
      state.distanceCm != null ? `IRIS DISTANCE: ${state.distanceCm} cm` : "IRIS DISTANCE: —",
      26,
      h - 62,
    );
    ctx.fillStyle = "#cbd5e1";
    ctx.font = "9.5px ui-monospace, monospace";
    const metaParts: string[] = [];
    if (state.captureQuality != null) metaParts.push(`QUALITY ${Math.round(state.captureQuality * 100)}%`);
    if (state.estimatedAge != null) metaParts.push(`AGE ~${Math.round(state.estimatedAge)}`);
    if (state.estimatedGender) metaParts.push(state.estimatedGender.toUpperCase());
    if (state.embeddingNorm != null) metaParts.push(`RE-ID ‖e‖=${state.embeddingNorm.toFixed(1)}`);
    ctx.fillText(
      metaParts.length > 0 ? metaParts.join(" · ") : "Switch to Vision/InsightFace for Quality & Bio",
      26,
      h - 36,
    );
    ctx.restore();
  },
};
