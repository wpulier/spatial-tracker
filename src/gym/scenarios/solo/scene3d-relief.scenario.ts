import type { GymScenarioPlugin } from "../../../core/plugin-types";
import { decodeUint8Base64 } from "../../../protocol";
import { fillRoundRect, strokeRoundRect } from "../../helpers";

interface Scene3DReliefState {
  yawDeg: number;
  pitchDeg: number;
  wireframe: boolean;
  pointCount: number;
  usingLiveDepth: boolean;
  lastExportSeq: number;
  exportToast: string | null;
}

export const soloScene3DReliefScenario: GymScenarioPlugin<Scene3DReliefState> = {
  id: "solo-scene3d-relief",
  kind: "solo",
  dimensionId: "scene3d:live-relief",
  title: "Live 3D Depth Relief Mesh, Orbit Cloud & 1-Click .PLY Export",
  shortTitle: "Live Relief & PLY",
  tagline: "Drag to orbit either a live streaming 3D depth relief mesh or captured RGBD point cloud, toggle wireframe/points & export standard .PLY",
  coachingText: "Drag across the stage to orbit in 3D, click Capture 3D for RGBD points, or click Export .PLY to download a Blender/MeshLab point cloud",
  categories: ["scene3d"],
  defaultBackdrop: "canvas-pip",
  recommendedClip: "room-geometry",
  badge: ".PLY",
  hideGlobalReticle: true,
  stageTools: ["capture-3d", "wireframe-toggle", "copy-export"],
  createState: () => ({
    yawDeg: 20,
    pitchDeg: 18,
    wireframe: true,
    pointCount: 0,
    usingLiveDepth: false,
    lastExportSeq: 0,
    exportToast: null,
  }),
  step: (state, frame, { orbitYawDeg, orbitPitchDeg, wireframeEnabled, exportTriggerSeq }) => {
    if (typeof orbitYawDeg === "number") state.yawDeg = orbitYawDeg;
    if (typeof orbitPitchDeg === "number") state.pitchDeg = orbitPitchDeg;
    state.wireframe = wireframeEnabled ?? true;

    const cloud = frame.scene3d;
    if (cloud && cloud.points.length > 0) {
      state.pointCount = cloud.points.length;
      state.usingLiveDepth = false;
    } else if (frame.depth?.gridBase64) {
      state.pointCount = 32 * 18;
      state.usingLiveDepth = true;
    } else {
      state.pointCount = 0;
      state.usingLiveDepth = false;
    }

    if (exportTriggerSeq && exportTriggerSeq !== state.lastExportSeq) {
      state.lastExportSeq = exportTriggerSeq;
      const pts = cloud?.points ?? [];
      if (pts.length > 0 && typeof document !== "undefined") {
        const lines = [
          "ply",
          "format ascii 1.0",
          `element vertex ${pts.length}`,
          "property float x",
          "property float y",
          "property float z",
          "property uchar red",
          "property uchar green",
          "property uchar blue",
          "end_header",
          ...pts.map((p) => `${p.x.toFixed(4)} ${(-p.y).toFixed(4)} ${(-p.z).toFixed(4)} ${p.r} ${p.g} ${p.b}`),
        ];
        try {
          const blob = new Blob([lines.join("\n") + "\n"], { type: "text/plain" });
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download = "spatial-scene-3d.ply";
          a.click();
          URL.revokeObjectURL(url);
          state.exportToast = `Exported ${pts.length} pts (.PLY)`;
        } catch {
          state.exportToast = `.PLY ready (${pts.length} pts)`;
        }
      } else {
        state.exportToast = "Click Capture 3D first to export .PLY";
      }
    }

    return {
      statusLine: `${state.usingLiveDepth ? "Live Depth Relief" : "Captured 3D Cloud"} · ${state.pointCount} pts · Orbit (${Math.round(state.yawDeg)}°, ${Math.round(state.pitchDeg)}°) · ${state.wireframe ? "Wireframe" : "Points"}`,
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: (ctx, state, frame, viewport) => {
    const { width: w, height: h } = viewport;
    const yaw = (state.yawDeg * Math.PI) / 180;
    const pitch = (state.pitchDeg * Math.PI) / 180;
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);

    const project = (x: number, y: number, z: number): { sx: number; sy: number; depth: number } => {
      const zc = z - 1.5;
      const rx = x * cy + zc * sy;
      const rz1 = -x * sy + zc * cy;
      const ry = y * cp - rz1 * sp;
      const rz = y * sp + rz1 * cp + 2.4;
      const f = Math.min(w, h) * 0.72;
      const inv = f / Math.max(0.45, rz);
      return { sx: w * 0.5 + rx * inv, sy: h * 0.5 + ry * inv, depth: rz };
    };

    ctx.save();
    const cloud = frame.scene3d;
    if (cloud && cloud.points.length > 0) {
      // Orbit captured colored RGBD 3D cloud
      for (let i = 0; i < cloud.points.length; i++) {
        const p = cloud.points[i];
        const pr = project(p.x, p.y, p.z);
        const rad = Math.max(1.5, Math.min(5, 3.8 / Math.max(0.6, pr.depth)));
        ctx.fillStyle = `rgb(${p.r},${p.g},${p.b})`;
        ctx.fillRect(pr.sx - rad * 0.5, pr.sy - rad * 0.5, rad, rad);
      }
    } else if (frame.depth?.gridBase64 && frame.depth.width >= 16) {
      // Live streaming 3D wireframe / elevation contour relief directly from depth map!
      const bytes = decodeUint8Base64(frame.depth.gridBase64);
      const dw = frame.depth.width;
      const dh = frame.depth.height;
      const cols = 28;
      const rows = 16;
      const grid: Array<Array<{ sx: number; sy: number; v: number }>> = [];
      for (let r = 0; r < rows; r++) {
        const rowArr: Array<{ sx: number; sy: number; v: number }> = [];
        const gy = Math.min(dh - 1, Math.floor((r / (rows - 1)) * dh));
        for (let c = 0; c < cols; c++) {
          const gx = Math.min(dw - 1, Math.floor((c / (cols - 1)) * dw));
          const v = (bytes[gy * dw + gx] ?? 128) / 255;
          const x = (c / (cols - 1) - 0.5) * 1.9;
          const y = (r / (rows - 1) - 0.5) * 1.1;
          const z = 2.2 - v * 1.3;
          const pr = project(x, y, z);
          rowArr.push({ sx: pr.sx, sy: pr.sy, v });
        }
        grid.push(rowArr);
      }

      if (state.wireframe) {
        ctx.lineWidth = 1.1;
        for (let r = 0; r < rows; r++) {
          ctx.beginPath();
          for (let c = 0; c < cols; c++) {
            const pt = grid[r][c];
            if (c === 0) ctx.moveTo(pt.sx, pt.sy);
            else ctx.lineTo(pt.sx, pt.sy);
          }
          ctx.strokeStyle = `rgba(56, 189, 248, ${(0.35 + (r / rows) * 0.45).toFixed(2)})`;
          ctx.stroke();
        }
        for (let c = 0; c < cols; c += 2) {
          ctx.beginPath();
          for (let r = 0; r < rows; r++) {
            const pt = grid[r][c];
            if (r === 0) ctx.moveTo(pt.sx, pt.sy);
            else ctx.lineTo(pt.sx, pt.sy);
          }
          ctx.strokeStyle = "rgba(52, 211, 153, 0.35)";
          ctx.stroke();
        }
      } else {
        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) {
            const pt = grid[r][c];
            const hue = Math.round(210 - pt.v * 150);
            ctx.fillStyle = `hsl(${hue}, 88%, 62%)`;
            ctx.fillRect(pt.sx - 2, pt.sy - 2, 4, 4);
          }
        }
      }
    } else {
      ctx.fillStyle = "#94a3b8";
      ctx.font = "600 12px ui-monospace, monospace";
      ctx.textAlign = "center";
      ctx.fillText("Click 'Capture 3D' above to project a live colored 3D room cloud", w * 0.5, h * 0.5);
      ctx.textAlign = "left";
    }

    // Bottom-left HUD
    ctx.fillStyle = "rgba(8, 12, 20, 0.9)";
    ctx.strokeStyle = "rgba(56, 189, 248, 0.4)";
    fillRoundRect(ctx, 16, h - 86, 306, 70, 12);
    strokeRoundRect(ctx, 16, h - 86, 306, 70, 12);
    ctx.fillStyle = "#7dd3fc";
    ctx.font = "700 10px ui-monospace, monospace";
    ctx.fillText(
      `3D RELIEF · ${state.pointCount} VERTICES · YAW ${Math.round(state.yawDeg)}° PITCH ${Math.round(state.pitchDeg)}°`,
      26,
      h - 64,
    );
    ctx.fillStyle = "#cbd5e1";
    ctx.font = "600 9px ui-monospace, monospace";
    ctx.fillText(
      state.exportToast ?? "Drag to orbit · Click 'Copy / Export' above to download .PLY",
      26,
      h - 42,
    );
    ctx.restore();
  },
};
