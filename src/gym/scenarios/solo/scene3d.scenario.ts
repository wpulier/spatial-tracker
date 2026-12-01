import type { GymScenarioPlugin } from "../../../core/plugin-types";
import { fillRoundRect, strokeRoundRect } from "../../helpers";

interface Scene3DGymState {
  autoYawDeg: number;
  userYawDeg: number;
  userPitchDeg: number;
  capturedCount: number;
}

export const soloScene3dScenario: GymScenarioPlugin<Scene3DGymState> = {
  id: "solo-scene3d",
  kind: "solo",
  title: "Freeze-Frame 3D Room Orbit",
  shortTitle: "3D Scene",
  tagline: "Capture a 3D point cloud or Gaussian Splat of your room and orbit around it live",
  coachingText: "Click 'Capture 3D' above, then drag across the stage (or watch auto-orbit) to inspect your room in 3D",
  categories: ["scene3d"],
  defaultBackdrop: "canvas-pip",
  recommendedClip: "room-geometry",
  stageTools: ["capture-3d"],
  badge: "3D",
  hideGlobalReticle: true,
  createState: () => ({
    autoYawDeg: 0,
    userYawDeg: 0,
    userPitchDeg: -8,
    capturedCount: 0,
  }),
  step: (state, frame, { dtSec, orbitYawDeg, orbitPitchDeg }) => {
    state.autoYawDeg = (state.autoYawDeg + dtSec * 14) % 360;
    if (typeof orbitYawDeg === "number") state.userYawDeg = orbitYawDeg;
    if (typeof orbitPitchDeg === "number") state.userPitchDeg = orbitPitchDeg;
    const s3 = frame.scene3d;
    if (s3 && s3.points.length > 0) {
      state.capturedCount = s3.points.length;
    }
    return {
      statusLine: s3 && s3.points.length > 0
        ? `3D ${s3.mode === "gaussian-splat" ? "Gaussian Splat" : "Point Cloud"} · ${s3.points.length.toLocaleString()} pts · Drag stage to orbit`
        : "Click 'Capture 3D' in the header to project a rotatable 3D room snapshot",
    };
  },
  render: (ctx, state, frame, viewport) => {
    const { width: w, height: h } = viewport;
    const s3 = frame.scene3d;

    ctx.save();
    // Deep studio 3D background
    ctx.fillStyle = "rgba(5, 8, 16, 0.92)";
    ctx.fillRect(0, 0, w, h);

    // Subtle floor reference grid
    const yawRad = ((state.userYawDeg !== 0 ? state.userYawDeg : Math.sin((state.autoYawDeg * Math.PI) / 180) * 28) * Math.PI) / 180;
    const pitchRad = (state.userPitchDeg * Math.PI) / 180;
    const cosY = Math.cos(yawRad);
    const sinY = Math.sin(yawRad);
    const cosP = Math.cos(pitchRad);
    const sinP = Math.sin(pitchRad);

    const focal = Math.min(w, h) * 0.95;
    const cx = w * 0.5;
    const cy = h * 0.5;
    const camZ = 2.15;

    if (s3 && s3.points.length > 0) {
      // Perspective-project points with coarse depth sorting (back-to-front)
      const projected: Array<{ sx: number; sy: number; z: number; r: number; g: number; b: number; sz: number }> = [];
      for (let i = 0; i < s3.points.length; i++) {
        const p = s3.points[i];
        // Center around z=1.15m so orbit pivots cleanly inside the scene
        const px = p.x;
        const py = p.y;
        const pz = p.z - 1.15;
        const rx = px * cosY - pz * sinY;
        const rz1 = px * sinY + pz * cosY;
        const ry = py * cosP - rz1 * sinP;
        const rz = py * sinP + rz1 * cosP + camZ;
        if (rz <= 0.15) continue;
        const invZ = focal / rz;
        projected.push({
          sx: cx + rx * invZ,
          sy: cy + ry * invZ,
          z: rz,
          r: p.r,
          g: p.g,
          b: p.b,
          sz: Math.max(1.8, Math.min(8, ((p.size ?? 1.0) * 4.5) / rz)),
        });
      }
      projected.sort((a, b) => b.z - a.z);
      for (let i = 0; i < projected.length; i++) {
        const pt = projected[i];
        ctx.fillStyle = `rgb(${pt.r},${pt.g},${pt.b})`;
        ctx.fillRect(pt.sx - pt.sz * 0.5, pt.sy - pt.sz * 0.5, pt.sz, pt.sz);
      }
    } else {
      ctx.textAlign = "center";
      ctx.fillStyle = "#c084fc";
      ctx.font = "700 13px ui-monospace, monospace";
      ctx.fillText("3D SCENE VIEWPORT READY", cx, cy - 10);
      ctx.fillStyle = "#94a3b8";
      ctx.font = "11px ui-monospace, monospace";
      ctx.fillText("Click 'Capture 3D' above to freeze & orbit your room in 3D", cx, cy + 14);
    }

    // HUD
    ctx.textAlign = "left";
    ctx.fillStyle = "rgba(8, 12, 20, 0.88)";
    ctx.strokeStyle = "rgba(192, 132, 252, 0.4)";
    ctx.lineWidth = 1;
    fillRoundRect(ctx, 16, h - 84, 326, 68, 12);
    strokeRoundRect(ctx, 16, h - 84, 326, 68, 12);
    ctx.fillStyle = "#d8b4fe";
    ctx.font = "600 10.5px ui-monospace, monospace";
    ctx.fillText(
      `3D ${s3?.mode === "gaussian-splat" ? "GAUSSIAN SPLAT" : "POINT CLOUD"} · ${(s3?.points.length ?? 0).toLocaleString()} PTS`,
      28,
      h - 62,
    );
    ctx.fillStyle = "#94a3b8";
    ctx.font = "10px ui-monospace, monospace";
    ctx.fillText(
      s3?.plyPath ? `Saved: ${s3.plyPath.slice(-36)}` : "Drag horizontally/vertically to orbit 3D view",
      28,
      h - 40,
    );
    ctx.restore();
  },
};
