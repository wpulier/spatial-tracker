import type { GymScenarioPlugin } from "../../../core/plugin-types";
import { drawObjectBoxes, fillRoundRect, strokeRoundRect } from "../../helpers";

interface Objects6DofState {
  fiducialCount: number;
  maskCount: number;
  heldCount: number;
  gazedCount: number;
  qrPayloads: string[];
  bestReprojPx: number | null;
  bestEuler: { x: number; y: number; z: number } | null;
}

/** Projects a local 3D point rotated by unit quaternion [qx,qy,qz,qw] + translated by positionM */
function projectTagVertex(
  v: [number, number, number],
  quat: [number, number, number, number],
  pos: { x: number; y: number; z: number },
): { x: number; y: number } {
  const [qx, qy, qz, qw] = quat;
  // q * v * q^-1
  const ix = qw * v[0] + qy * v[2] - qz * v[1];
  const iy = qw * v[1] + qz * v[0] - qx * v[2];
  const iz = qw * v[2] + qx * v[1] - qy * v[0];
  const iw = -qx * v[0] - qy * v[1] - qz * v[2];
  const rx = ix * qw + iw * -qx + iy * -qz - iz * -qy + pos.x;
  const ry = iy * qw + iw * -qy + iz * -qx - ix * -qz + pos.y;
  const rz = Math.max(0.15, iz * qw + iw * -qz + ix * -qy - iy * -qx + pos.z);
  const fx = 0.92;
  const fy = 0.92 * (16 / 9);
  return { x: 0.5 + (rx * fx) / rz, y: 0.5 + (ry * fy) / rz };
}

export const soloObjects6DofWandScenario: GymScenarioPlugin<Objects6DofState> = {
  id: "solo-objects-6dof-wand",
  kind: "solo",
  dimensionId: "objects:6dof-wand",
  requestedSignals: ["yoloeMasks"],
  title: "6DoF AprilTag 3D Cube, YOLOE Masks, Visual Exemplar & HOI Graph",
  shortTitle: "6DoF & Exemplar",
  tagline: "Render a live 3D wireframe cube on AprilTag markers (Shepperd quaternion), inspect YOLOE-26 pixel masks, lock visual exemplars & track HELD/GAZED HOI",
  coachingText: "Hold an AprilTag/ArUco or QR code for 6DoF 3D cube + Euler angles, or click 'Visual Exemplar' above to search for any desk object",
  categories: ["objects"],
  defaultBackdrop: "ar-camera",
  recommendedClip: "workspace-objects-tags",
  badge: "6DoF",
  hideGlobalReticle: true,
  stageTools: ["objects-prompt", "exemplar-box"],
  stageLayerOverrides: { objects: true, fiducials: true },
  createState: () => ({
    fiducialCount: 0,
    maskCount: 0,
    heldCount: 0,
    gazedCount: 0,
    qrPayloads: [],
    bestReprojPx: null,
    bestEuler: null,
  }),
  step: (state, frame) => {
    const fids = frame.semantics?.fiducials ?? [];
    const objs = frame.objects ?? [];
    state.fiducialCount = fids.length;
    state.maskCount = frame.instanceMasks?.instances.filter((i) => i.kind === "object" || i.objectTrackId).length ?? 0;
    state.heldCount = objs.filter((o) => Boolean(o.heldBySubjectId)).length;
    state.gazedCount = objs.filter((o) => Boolean(o.gazedBySubjectIds?.length)).length;
    state.qrPayloads = fids
      .map((f) => f.payload)
      .filter((p): p is string => Boolean(p && p.trim()))
      .slice(0, 3);

    const firstPose = fids.find((f) => f.pose6DoF)?.pose6DoF ?? objs.find((o) => o.pose6DoF)?.pose6DoF ?? null;
    state.bestReprojPx = firstPose?.reprojErrorPx ?? null;
    state.bestEuler = firstPose?.eulerDeg ?? null;

    return {
      statusLine: `${objs.length} objects · ${state.fiducialCount} tags/QR · ${state.maskCount} YOLOE masks · ${state.heldCount} HELD · ${state.gazedCount} GAZED${state.bestReprojPx != null ? ` · PnP err ${state.bestReprojPx}px` : ""}`,
      hitContext: { hoveringGrabbable: false, continuousStrokeMode: false },
    };
  },
  render: (ctx, state, frame, viewport) => {
    const { height: h } = viewport;

    drawObjectBoxes(ctx, frame, viewport);

    // Render 3D wireframe cube + RGB XYZ axes on every 6DoF AprilTag/ArUco marker!
    const fids = frame.semantics?.fiducials ?? [];
    const half = 0.06;
    const cubeVerts: Array<[number, number, number]> = [
      [-half, -half, 0],
      [half, -half, 0],
      [half, half, 0],
      [-half, half, 0],
      [-half, -half, -half * 2],
      [half, -half, -half * 2],
      [half, half, -half * 2],
      [-half, half, -half * 2],
    ];
    const edges: Array<[number, number]> = [
      [0, 1], [1, 2], [2, 3], [3, 0],
      [4, 5], [5, 6], [6, 7], [7, 4],
      [0, 4], [1, 5], [2, 6], [3, 7],
    ];

    ctx.save();
    for (const fid of fids) {
      if (fid.corners.length >= 4) {
        ctx.strokeStyle = "#22d3ee";
        ctx.lineWidth = 2;
        ctx.beginPath();
        fid.corners.forEach((c, idx) => {
          const p = viewport.toPt(c.x, c.y);
          if (idx === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        });
        ctx.closePath();
        ctx.stroke();
      }
      if (fid.pose6DoF) {
        const { rotationQuat: q, positionM: pos } = fid.pose6DoF;
        const proj = cubeVerts.map((v) => {
          const uv = projectTagVertex(v, q, pos);
          return viewport.toPt(uv.x, uv.y);
        });
        ctx.strokeStyle = "#34d399";
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        for (const [a, b] of edges) {
          ctx.moveTo(proj[a].x, proj[a].y);
          ctx.lineTo(proj[b].x, proj[b].y);
        }
        ctx.stroke();
        // RGB local XYZ triad
        const o = viewport.toPt(
          projectTagVertex([0, 0, 0], q, pos).x,
          projectTagVertex([0, 0, 0], q, pos).y,
        );
        const axes: Array<[[number, number, number], string]> = [
          [[0.09, 0, 0], "#f43f5e"],
          [[0, 0.09, 0], "#34d399"],
          [[0, 0, -0.09], "#38bdf8"],
        ];
        for (const [vec, col] of axes) {
          const tipUv = projectTagVertex(vec, q, pos);
          const tip = viewport.toPt(tipUv.x, tipUv.y);
          ctx.strokeStyle = col;
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.moveTo(o.x, o.y);
          ctx.lineTo(tip.x, tip.y);
          ctx.stroke();
        }
      }
    }

    // Bottom-left 6DoF + HOI + QR Payload card
    ctx.fillStyle = "rgba(8, 12, 20, 0.9)";
    ctx.strokeStyle = "rgba(251, 146, 60, 0.4)";
    fillRoundRect(ctx, 16, h - 108, 304, 92, 12);
    strokeRoundRect(ctx, 16, h - 108, 304, 92, 12);
    ctx.fillStyle = "#fdba74";
    ctx.font = "700 10px ui-monospace, monospace";
    ctx.fillText(
      `6DoF + HOI GRAPH · ${state.heldCount} HELD · ${state.gazedCount} GAZED · ${state.maskCount} MASKS`,
      26,
      h - 86,
    );
    ctx.fillStyle = "#e2e8f0";
    ctx.font = "600 9.5px ui-monospace, monospace";
    const eulerText = state.bestEuler
      ? `EULER R:${state.bestEuler.x}° P:${state.bestEuler.y}° Y:${state.bestEuler.z}° · ERR ${state.bestReprojPx ?? 0}px`
      : "SHOW APRILTAG / ARUCO MARKER FOR 6DoF CUBE";
    ctx.fillText(eulerText, 26, h - 66);
    ctx.fillStyle = "#7dd3fc";
    ctx.font = "600 9px ui-monospace, monospace";
    ctx.fillText(
      state.qrPayloads.length > 0 ? `QR/TAG: ${state.qrPayloads.join(" · ").slice(0, 44)}` : "QR/BARCODE: scanning live on ANE",
      26,
      h - 46,
    );
    ctx.fillStyle = "#94a3b8";
    ctx.fillText("Click 'Visual Exemplar' above to lock any custom object box", 26, h - 28);
    ctx.restore();
  },
};
